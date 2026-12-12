"""enCounter — localhost security regression tests. SPDX-License-Identifier: MIT.

Run with: python -m unittest discover -s tests -p test_local_server_security.py -v
Uses a temporary synthetic project, an ephemeral loopback port, and no upstream API.
"""
import http.client
import importlib.util
import json
from pathlib import Path
import tempfile
import threading
import unittest


LAUNCHER = Path(__file__).resolve().parents[1] / "programs" / "launcher.py"


class LocalServerSecurity(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        spec = importlib.util.spec_from_file_location("encounter_test_launcher", LAUNCHER)
        self.launcher = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.launcher)
        self.launcher.ROOT = self.root
        self.launcher.BACKUP_DIR = self.root / "data/backups"
        self.launcher.EXPORT_DIR = self.root / "data/exports"
        self.launcher.IMPORT_DIR = self.root / "data/imports"
        self.launcher.COMPENDIUM_CACHE_DIR = self.root / "data/cache/compendium"
        self.launcher.console_print = lambda *args, **kwargs: None
        self.launcher.ensure_runtime_layout()
        self.write("programs/app/index.html", b"<!doctype html><title>Test</title>")
        self.write("programs/app/js/example.js", b"// public fixture")
        self.write("programs/launcher.py", b"private launcher fixture")
        self.write("data/backups/backup-latest.json", b'{"app":"enCounter","fixture":true}')
        self.write("assets/branding/theme-art/original-banner.webp", b"RIFFtestWEBPfixture")
        self.write("assets/portraits/custom/test.png", b"\x89PNG\r\n\x1a\nfixture")
        self.server = self.launcher.ReusableTCPServer(("127.0.0.1", 0), self.launcher.EnCounterHandler)
        self.port = self.server.server_address[1]
        self.launcher.PORT = self.port
        self.host = f"127.0.0.1:{self.port}"
        self.origin = f"http://{self.host}"
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop_server)

    def stop_server(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)

    def write(self, relative, data):
        p = self.root / relative
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)
        return p

    def request(self, method, path, headers=None, body=None):
        # Low-level client lets tests send duplicate or absent Host headers.
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        try:
            conn.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
            for key, value in ([("Host", self.host)] if headers is None else headers):
                conn.putheader(key, value)
            if body is not None:
                conn.putheader("Content-Length", str(len(body)))
            conn.endheaders(body)
            response = conn.getresponse()
            return response.status, {k.lower(): v for k, v in response.getheaders()}, response.read()
        finally:
            conn.close()

    def status(self, method, path, headers=None, body=None):
        return self.request(method, path, headers, body)[0]

    def test_loopback_listener(self):
        self.assertEqual(self.server.server_address[0], "127.0.0.1")

    def test_public_app_and_branding(self):
        self.assertEqual(self.status("GET", "/"), 302)
        for path in ("/programs/app/index.html", "/programs/app/js/example.js", "/assets/branding/theme-art/original-banner.webp"):
            for method in ("GET", "HEAD"):
                with self.subTest(path=path, method=method):
                    self.assertEqual(self.status(method, path), 200)
        self.assertEqual(self.status("GET", "/programs/app/index.html", [("Host", f"localhost:{self.port}")]), 200)

    def test_private_paths_blocked(self):
        for path in ("/programs/launcher.py", "/data/backups/backup-latest.json", "/programs/app/", "/assets/", "/programs/app/%2e%2e/launcher.py"):
            for method in ("GET", "HEAD"):
                with self.subTest(path=path, method=method):
                    self.assertEqual(self.status(method, path), 404)

    def test_security_headers_and_cache(self):
        status, headers, _ = self.request("GET", "/programs/app/index.html")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("x-content-type-options"), "nosniff")
        self.assertEqual(headers.get("x-frame-options"), "DENY")
        self.assertEqual(headers.get("cross-origin-resource-policy"), "same-origin")
        self.assertEqual(headers.get("referrer-policy"), "no-referrer")
        self.assertIn("camera=()", headers.get("permissions-policy", ""))
        csp = headers.get("content-security-policy", "")
        self.assertIn("script-src 'self';", csp)
        self.assertIn("frame-ancestors 'none'", csp)
        self.assertEqual(headers.get("cache-control"), "no-store")
        self.assertNotIn("Python", headers.get("server", ""))
        self.assertEqual(self.request("GET", "/programs/app/js/example.js")[1].get("cache-control"), "no-cache")

    def test_nonlocal_and_missing_host_rejected(self):
        for headers in ([], [("Host", "example.invalid")], [("Host", f"localhost.example.invalid:{self.port}")]):
            with self.subTest(headers=headers):
                self.assertEqual(self.status("GET", "/api/assets", headers), 403)

    def test_foreign_origins_rejected_on_reads_and_writes(self):
        for origin in ("https://example.invalid", "null", f"http://127.0.0.1:{self.port+1}"):
            headers = [("Host", self.host), ("Origin", origin)]
            for method, path in (("GET", "/api/backup/latest"), ("POST", "/api/backup"), ("DELETE", "/api/assets/delete?url=/assets/portraits/custom/test.png")):
                with self.subTest(origin=origin, method=method):
                    self.assertEqual(self.status(method, path, headers), 403)
        self.assertTrue((self.root / "assets/portraits/custom/test.png").exists())

    def test_local_origin_and_no_cors(self):
        status, headers, _ = self.request("GET", "/api/assets", [("Host", self.host), ("Origin", self.origin)])
        self.assertEqual(status, 200)
        self.assertNotIn("access-control-allow-origin", headers)
        status, headers, _ = self.request("OPTIONS", "/api/assets", [("Host", self.host), ("Origin", "https://example.invalid")])
        self.assertEqual(status, 405)
        self.assertNotIn("access-control-allow-origin", headers)

    def test_branding_not_listed_or_deletable(self):
        status, _, data = self.request("GET", "/api/assets")
        self.assertEqual(status, 200)
        urls = [a["url"] for a in json.loads(data)["assets"]]
        self.assertIn("/assets/portraits/custom/test.png", urls)
        self.assertFalse(any(u.startswith("/assets/branding/") for u in urls))
        path = "/assets/branding/theme-art/original-banner.webp"
        self.assertEqual(self.status("DELETE", "/api/assets/delete?url=" + path), 403)
        self.assertTrue((self.root / path.lstrip("/")).exists())

    def test_bad_upload_does_not_create_file(self):
        headers = [("Host", self.host), ("Origin", self.origin), ("Content-Type", "image/png")]
        self.assertEqual(self.status("POST", "/api/assets/upload?category=portraits/custom&name=bad.png", headers, b"not a PNG"), 400)
        self.assertFalse((self.root / "assets/portraits/custom/bad.png").exists())

    # Regression targets: these are expected to fail on the unmodified Alpha 3 launcher.
    def test_host_requires_correct_port_and_syntax(self):
        for host in ("localhost:invalid", "127.0.0.1:0", f"127.0.0.1:{self.port}:extra"):
            with self.subTest(host=host):
                self.assertEqual(self.status("GET", "/api/assets", [("Host", host)]), 403)

    def test_duplicate_host_rejected(self):
        self.assertEqual(self.status("GET", "/api/assets", [("Host", self.host), ("Host", "example.invalid")]), 403)

    def test_origin_must_be_origin_not_url(self):
        for origin in (self.origin + "/path", self.origin + "?query=1", f"http://user@{self.host}", self.origin + "#fragment", ""):
            with self.subTest(origin=origin):
                self.assertEqual(self.status("GET", "/api/assets", [("Host", self.host), ("Origin", origin)]), 403)

    def test_cross_site_write_without_origin_rejected(self):
        # A synthetic upload with cross-site fetch metadata, no Origin header.
        # Nothing in this test touches real assets or shuts down the application.
        headers = [("Host", self.host), ("Sec-Fetch-Site", "cross-site"), ("Content-Type", "image/png")]
        data = (self.root / "assets/portraits/custom/test.png").read_bytes()
        path = "/api/assets/upload?category=portraits/custom&name=cross-site.png"
        status = self.status("POST", path, headers, data)
        self.assertEqual(status, 403)
        self.assertFalse((self.root / "assets/portraits/custom/cross-site.png").exists())

    def test_directory_with_public_suffix_is_not_served(self):
        self.write("programs/app/folder.js/private.txt", b"private fixture")
        self.assertEqual(self.status("GET", "/programs/app/folder.js"), 404)
        self.assertEqual(self.status("HEAD", "/programs/app/folder.js"), 404)

    def test_symlink_to_private_file_not_served(self):
        link = self.root / "programs/app/private.js"
        try:
            link.symlink_to(self.root / "data/backups/backup-latest.json")
        except (OSError, NotImplementedError) as exc:
            self.skipTest(f"Symbolic links unavailable: {exc}")
        self.assertEqual(self.status("GET", "/programs/app/private.js"), 404)


if __name__ == "__main__":
    unittest.main()
