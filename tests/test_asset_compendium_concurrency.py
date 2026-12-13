"""Isolated asset and Compendium I/O regressions. SPDX-License-Identifier: MIT.

Uses temporary files, an ephemeral localhost port and synthetic SRD responses.
No real campaign assets, database, or Internet connection are required.
"""
import json
import http.client
import socket
import os
import threading
import time
import unittest
import urllib.parse
import urllib.error
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import test_local_server_security as fixtures


class AssetCompendiumConcurrency(unittest.TestCase):
    setUp = fixtures.LocalServerSecurity.setUp
    stop_server = fixtures.LocalServerSecurity.stop_server
    write = fixtures.LocalServerSecurity.write
    request = fixtures.LocalServerSecurity.request
    status = fixtures.LocalServerSecurity.status

    def upload(self, category, name, mime, data):
        query = urllib.parse.urlencode({"category": category, "name": name})
        return self.request("POST", "/api/assets/upload?" + query,
                            [("Host", self.host), ("Origin", self.origin),
                             ("Content-Type", mime)], data)

    def concurrent_uploads(self, category, name, mime, signature):
        original = self.write(f"assets/{category}/{name}", signature + b"original")
        original_bytes = original.read_bytes()
        payloads = [signature + f"fixture-{i}".encode() for i in range(6)]
        ready = threading.Barrier(len(payloads))
        choose_path = self.launcher.unique_path

        def slow_choice(*args):
            target = choose_path(*args)
            # Enlarge the filename-selection/write window to reproduce the race.
            time.sleep(0.035)
            return target

        def upload_one(payload):
            ready.wait(timeout=3)
            return self.upload(category, name, mime, payload)

        with patch.object(self.launcher, "unique_path", side_effect=slow_choice):
            with ThreadPoolExecutor(max_workers=len(payloads)) as pool:
                replies = list(pool.map(upload_one, payloads))
        self.assertEqual([reply[0] for reply in replies], [200] * len(payloads))
        urls = [json.loads(reply[2])["url"] for reply in replies]
        self.assertEqual(len(set(urls)), len(payloads), "every upload needs its own URL")
        self.assertEqual(original.read_bytes(), original_bytes)
        for url, expected in zip(urls, payloads):
            with self.subTest(url=url):
                status, _, body = self.request("GET", url)
                self.assertEqual(status, 200)
                self.assertEqual(body, expected)
        _, _, body = self.request("GET", "/api/assets")
        listed = {entry["url"] for entry in json.loads(body)["assets"]}
        self.assertTrue(set(urls).issubset(listed))
        self.assertFalse(list(original.parent.glob("*.tmp")))

    def test_concurrent_portrait_uploads_never_overwrite(self):
        self.concurrent_uploads("portraits/custom", "hero.png", "image/png", b"\x89PNG\r\n\x1a\n")

    def test_concurrent_sound_effect_uploads_never_overwrite(self):
        self.concurrent_uploads("sounds/sfx", "damage.mp3", "audio/mpeg", b"ID3")

    def test_background_upload_and_delete_round_trip(self):
        data = b"\x89PNG\r\n\x1a\nbackground"
        status, _, body = self.upload("backgrounds/custom", "Forest & Cave.png", "image/png", data)
        self.assertEqual(status, 200)
        url = json.loads(body)["url"]
        self.assertEqual(self.request("GET", url)[2], data)
        self.assertEqual(self.status("DELETE", "/api/assets/delete?" + urllib.parse.urlencode({"url": url})), 200)
        self.assertEqual(self.status("GET", url), 404)

    def test_failed_asset_publish_leaves_existing_asset_and_no_partial_file(self):
        folder = self.root / "assets/portraits/custom"
        before = {p.name: p.read_bytes() for p in folder.iterdir()}
        with patch.object(self.launcher.os, "replace", side_effect=OSError("simulated disk failure")):
            status, _, _ = self.upload("portraits/custom", "test.png", "image/png", b"\x89PNG\r\n\x1a\nnew")
        self.assertEqual(status, 500)
        self.assertEqual({p.name: p.read_bytes() for p in folder.iterdir()}, before)

    def test_incomplete_upload_does_not_publish_valid_signature_prefix(self):
        data = b"ID3partial"
        request = (f"POST /api/assets/upload?category=sounds/sfx&name=partial.mp3 HTTP/1.1\r\n"
                   f"Host: {self.host}\r\nContent-Type: audio/mpeg\r\n"
                   f"Content-Length: {len(data) + 10}\r\nConnection: close\r\n\r\n").encode() + data
        with socket.create_connection(("127.0.0.1", self.port), timeout=3) as sock:
            sock.sendall(request)
            sock.shutdown(socket.SHUT_WR)
            response = http.client.HTTPResponse(sock)
            try:
                response.begin()
                self.assertEqual(response.status, 400)
                response.read()
            finally:
                response.close()
        self.assertFalse((self.root / "assets/sounds/sfx/partial.mp3").exists())

    def test_asset_not_public_until_complete_file_is_published(self):
        replace = self.launcher.os.replace
        observed = []
        data = b"ID3sound fixture"

        def inspect_publish(source, destination):
            status, _, body = self.request("GET", "/api/assets")
            self.assertEqual(status, 200)
            urls = [entry["url"] for entry in json.loads(body)["assets"]]
            self.assertNotIn("/assets/sounds/sfx/pending.mp3", urls)
            self.assertEqual(self.status("GET", "/assets/sounds/sfx/pending.mp3"), 404)
            self.assertTrue(Path(source).name.startswith("."))
            self.assertEqual(Path(source).read_bytes(), data)
            observed.append(True)
            return replace(source, destination)

        with patch.object(self.launcher.os, "replace", side_effect=inspect_publish):
            status, _, body = self.upload("sounds/sfx", "pending.mp3", "audio/mpeg", data)
        self.assertEqual(status, 200)
        self.assertEqual(observed, [True])
        self.assertEqual(self.request("GET", json.loads(body)["url"])[2], data)

    def test_concurrent_cache_writes_use_unique_temporary_files(self):
        path = self.launcher.compendium_cache_path("monster-goblin")
        values = [{"name": "Goblin", "marker": i, "data": "x" * 1000} for i in range(8)]
        replace = self.launcher.os.replace
        ready = threading.Barrier(len(values))
        sources = []
        messages = []

        def observe(source, destination):
            sources.append(Path(source))
            time.sleep(0.015)
            return replace(source, destination)

        def write_one(value):
            ready.wait(timeout=3)
            self.launcher.write_json_cache(path, value)

        with patch.object(self.launcher.os, "replace", side_effect=observe), \
             patch.object(self.launcher, "console_print", side_effect=lambda *args: messages.append(args)):
            with ThreadPoolExecutor(max_workers=len(values)) as pool:
                list(pool.map(write_one, values))
        self.assertEqual(len(sources), len(values))
        self.assertEqual(len(set(sources)), len(values))
        self.assertEqual(messages, [])
        self.assertIn(self.launcher.read_json_cache(path), values)
        self.assertFalse(list(path.parent.glob("*.tmp")))

    def test_cache_replace_failure_preserves_prior_data_and_cleans_temp(self):
        path = self.launcher.compendium_cache_path("monster-goblin")
        prior = {"name": "Goblin", "hp": 7}
        self.launcher.write_json_cache(path, prior)
        with patch.object(self.launcher.os, "replace", side_effect=OSError("simulated disk failure")):
            self.launcher.write_json_cache(path, {"name": "Goblin", "hp": 99})
        self.assertEqual(self.launcher.read_json_cache(path), prior)
        self.assertFalse(list(path.parent.glob("*.tmp")))

    def test_live_api_response_survives_cache_write_failure(self):
        endpoint = "/api/compendium/dnd5e/monsters/goblin"
        path = self.launcher.compendium_cache_path("monster-goblin")
        prior = {"name": "Goblin", "hit_points": 7}
        updated = {"name": "Goblin", "hit_points": 8}
        self.launcher.write_json_cache(path, prior)
        old = time.time() - self.launcher.SRD_CACHE_MAX_AGE_SECONDS - 10
        os.utime(path, (old, old))
        with patch.object(self.launcher, "fetch_srd_json", return_value=updated), \
             patch.object(self.launcher.os, "replace", side_effect=OSError("simulated disk failure")):
            status, _, raw = self.request("GET", endpoint)
        self.assertEqual(status, 200)
        data = json.loads(raw)
        self.assertEqual(data.pop("_encounter")["source"], "live-api")
        self.assertEqual(data, updated)
        self.assertEqual(self.launcher.read_json_cache(path), prior)
        self.assertFalse(list(path.parent.glob("*.tmp")))

    def test_cache_readers_never_observe_partial_json(self):
        path = self.launcher.compendium_cache_path("monster-goblin")
        values = [{"name": "Goblin", "data": str(i) * 20000} for i in range(6)]
        self.launcher.write_json_cache(path, values[0])
        ready = threading.Barrier(3)
        def writer():
            ready.wait(timeout=3)
            for value in values:
                self.launcher.write_json_cache(path, value)
        def reader():
            ready.wait(timeout=3)
            for _ in range(60):
                self.assertIn(self.launcher.read_json_cache(path), values)
                time.sleep(0.001)
        with ThreadPoolExecutor(max_workers=3) as pool:
            futures = [pool.submit(writer), pool.submit(reader), pool.submit(reader)]
            for future in futures:
                future.result(timeout=5)

    def test_concurrent_compendium_http_requests_and_offline_fallback(self):
        endpoints = ["/api/compendium/dnd5e/monsters", "/api/compendium/dnd5e/monsters/goblin"]
        index = {"count": 1, "results": [{"index": "goblin", "name": "Goblin"}]}
        detail = {"index": "goblin", "name": "Goblin", "hit_points": 7}
        def fetch(path):
            time.sleep(0.02)
            return index if path == self.launcher.SRD_INDEX_PATH else detail
        with patch.object(self.launcher, "fetch_srd_json", side_effect=fetch):
            with ThreadPoolExecutor(max_workers=6) as pool:
                replies = list(pool.map(lambda endpoint: self.request("GET", endpoint), endpoints * 3))
        for endpoint, (status, _, raw) in zip(endpoints * 3, replies):
            self.assertEqual(status, 200)
            data = json.loads(raw)
            data.pop("_encounter")
            self.assertEqual(data, index if endpoint == endpoints[0] else detail)
        with patch.object(self.launcher, "fetch_srd_json", side_effect=urllib.error.URLError("offline")) as upstream:
            for endpoint, name, expected in zip(endpoints, ("monsters-index", "monster-goblin"), (index, detail)):
                path = self.launcher.compendium_cache_path(name)
                self.assertEqual(self.launcher.read_json_cache(path), expected)
                status, _, raw = self.request("GET", endpoint)
                self.assertEqual(status, 200)
                self.assertFalse(json.loads(raw)["_encounter"]["stale"])
                old = time.time() - self.launcher.SRD_CACHE_MAX_AGE_SECONDS - 10
                os.utime(path, (old, old))
                status, _, raw = self.request("GET", endpoint)
                self.assertEqual(status, 200)
                self.assertTrue(json.loads(raw)["_encounter"]["stale"])
            self.assertEqual(upstream.call_count, 2)
        self.assertFalse(list(self.launcher.COMPENDIUM_CACHE_DIR.glob("*.tmp")))

    def test_corrupt_cache_is_a_miss_and_can_be_refreshed(self):
        path = self.launcher.compendium_cache_path("monster-goblin")
        expected = {"index": "goblin", "name": "Goblin"}
        for invalid in (b"\xff", b"[]", b"{"):
            with self.subTest(invalid=invalid):
                path.write_bytes(invalid)
                with patch.object(self.launcher, "fetch_srd_json", return_value=expected):
                    status, _, raw = self.request("GET", "/api/compendium/dnd5e/monsters/goblin")
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(raw)["name"], "Goblin")
                self.assertEqual(self.launcher.read_json_cache(path), expected)


if __name__ == "__main__":
    unittest.main()
