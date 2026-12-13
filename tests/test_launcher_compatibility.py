"""Local launcher compatibility and ownership checks. SPDX-License-Identifier: MIT."""
import http.client
import http.server
import importlib.util
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

SOURCE = Path(__file__).resolve().parents[1] / 'programs' / 'launcher.py'


class LauncherCompatibility(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        spec = importlib.util.spec_from_file_location('encounter_compat_test', SOURCE)
        self.launcher = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.launcher)
        self.launcher.ROOT = self.root
        self.launcher.console_print = lambda *a, **k: None

    def serve(self, handler):
        server = self.launcher.ReusableTCPServer(('127.0.0.1', 0), handler)
        self.launcher.PORT = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .01}, daemon=True)
        thread.start()
        def cleanup():
            server.shutdown()
            server.server_close()
            thread.join(3)
        self.addCleanup(cleanup)
        return server

    def fake(self, transform=lambda p: p, status=200, raw=None, redirect=None):
        launcher = self.launcher
        requests = []
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass
            def do_GET(self):
                requests.append(self.path)
                body = raw if raw is not None else json.dumps(transform(launcher.server_identity(launcher.PORT))).encode()
                self.send_response(status)
                if redirect:
                    self.send_header('Location', redirect)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except OSError:
                    pass
        self.serve(Handler)
        return requests

    def request(self, path, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.launcher.PORT, timeout=3)
        try:
            conn.request('GET', path, headers=headers or {})
            response = conn.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            conn.close()

    def test_identity_endpoint_no_store_no_path_and_correct_port(self):
        self.serve(self.launcher.EnCounterHandler)
        code, headers, raw = self.request('/api/server/status')
        self.assertEqual(code, 200)
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertEqual(json.loads(raw), self.launcher.server_identity(self.launcher.PORT))
        self.assertNotIn(str(self.root).encode(), raw)
        self.assertTrue(self.launcher.current_server_is_compatible())
        self.assertEqual(self.launcher.startup_check_cli('--check-server'), 10)
        self.assertEqual(self.launcher.startup_check_cli('--wait-for-server'), 0)

    def test_identity_endpoint_rejects_foreign_origin_and_host(self):
        self.serve(self.launcher.EnCounterHandler)
        for headers in ({'Origin':'https://example.invalid'}, {'Host':'example.invalid'}):
            self.assertEqual(self.request('/api/server/status', headers)[0], 403)

    def test_proxy_version_only_is_not_compatible(self):
        self.fake(lambda p: {'ok': True, 'proxyVersion': p['proxyVersion']})
        self.assertEqual(self.launcher.probe_current_server(), 'unrecognized')
        self.assertEqual(self.launcher.startup_check_cli('--check-server'), 11)

    def test_old_app_version_rejected_even_with_same_proxy(self):
        self.fake(lambda p: {**p, 'appVersion':'0.2.0-alpha.1'})
        self.assertEqual(self.launcher.probe_current_server(), 'incompatible')
        self.assertFalse(self.launcher.current_server_is_compatible())

    def test_protocol_mismatch_rejected(self):
        self.fake(lambda p: {**p, 'serverProtocol': p['serverProtocol'] + 1})
        self.assertEqual(self.launcher.probe_current_server(), 'incompatible')

    def test_different_installation_rejected(self):
        self.fake(lambda p: {**p, 'installationId':'0' * 64})
        self.assertEqual(self.launcher.startup_check_cli('--check-server'), 11)

    def test_invalid_identity_types_rejected(self):
        self.fake(lambda p: {**p, 'serverProtocol':True, 'ok':1})
        self.assertEqual(self.launcher.probe_current_server(), 'incompatible')

    def test_redirect_is_not_followed(self):
        requests = self.fake(status=302, redirect='/elsewhere')
        self.assertEqual(self.launcher.probe_current_server(), 'unrecognized')
        self.assertEqual(requests, ['/api/server/status'])

    def test_non_json_or_oversized_response_rejected(self):
        for raw in (b'<html>Other service</html>', b'{' + b' ' * 9000):
            self.fake(raw=raw)
            self.assertEqual(self.launcher.probe_current_server(), 'unrecognized')

    def test_no_proxy_environment_can_redirect_loopback_probe(self):
        self.fake()
        with patch.dict(os.environ, {'HTTP_PROXY':'http://127.0.0.1:1', 'NO_PROXY':''}):
            self.assertTrue(self.launcher.current_server_is_compatible())

    def test_wait_retries_until_compatible_without_shutdown(self):
        with patch.object(self.launcher, 'probe_current_server', side_effect=['absent','unrecognized','compatible']):
            self.assertTrue(self.launcher.wait_for_current_server(seconds=2))
        with patch.object(self.launcher, 'probe_current_server', return_value='incompatible'):
            self.assertFalse(self.launcher.wait_for_current_server(seconds=2))

    def test_readiness_wait_never_claims_starting_server_port(self):
        for error in (TimeoutError, ConnectionRefusedError):
            with self.subTest(error=error), patch.object(
                    http.client.HTTPConnection, 'connect', side_effect=error), patch.object(
                    self.launcher, 'loopback_port_is_bindable', return_value=True) as bind_probe:
                self.assertFalse(self.launcher.wait_for_current_server(seconds=0))
                bind_probe.assert_not_called()

    def test_wait_cli_failure_diagnostics_never_claim_port(self):
        with patch.object(self.launcher, 'wait_for_current_server', return_value=False), patch.object(
                http.client.HTTPConnection, 'connect', side_effect=TimeoutError), patch.object(
                self.launcher, 'loopback_port_is_bindable', return_value=True) as bind_probe:
            self.assertEqual(self.launcher.startup_check_cli('--wait-for-server'), 11)
            bind_probe.assert_not_called()

    def test_headless_windows_startup_error_does_not_open_modal(self):
        ctypes = Mock()
        with patch.dict(sys.modules, {'ctypes': ctypes}), patch.dict(
                os.environ, {'ENCOUNTER_NO_BROWSER': '1'}), patch.object(
                self.launcher.os, 'name', 'nt'), patch.object(
                self.launcher, 'write_startup_error') as log:
            self.launcher.show_startup_error('startup failed')
            log.assert_called_once_with('startup failed')
            ctypes.windll.user32.MessageBoxW.assert_not_called()

    def test_connect_timeout_with_bindable_port_is_available(self):
        # Model Windows timing out before reporting connection refusal.
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            self.launcher.PORT = sock.getsockname()[1]
        with patch.object(http.client.HTTPConnection, 'connect', side_effect=TimeoutError):
            self.assertEqual(self.launcher.probe_current_server(), 'absent')
            self.assertEqual(self.launcher.startup_check_cli('--check-server'), 0)

    def test_connect_timeout_or_refusal_with_occupied_port_is_blocked(self):
        with self.launcher.ReusableTCPServer(('127.0.0.1', 0),
                self.launcher.EnCounterHandler) as reserved:
            self.launcher.PORT = reserved.server_address[1]
            # A failed connect must not override a conflicting bind.
            for failure in (TimeoutError, ConnectionRefusedError):
                with self.subTest(failure=failure), patch.object(
                        http.client.HTTPConnection, 'connect', side_effect=failure):
                    self.assertEqual(self.launcher.probe_current_server(), 'unrecognized')
                    self.assertEqual(self.launcher.startup_check_cli('--check-server'), 11)

    def test_connected_http_failure_never_falls_back_to_bind(self):
        with patch.object(http.client.HTTPConnection, 'connect'), patch.object(
                http.client.HTTPConnection, 'request', side_effect=TimeoutError), patch.object(
                self.launcher, 'loopback_port_is_bindable', return_value=True) as bind_probe:
            self.assertEqual(self.launcher.probe_current_server(), 'unrecognized')
            bind_probe.assert_not_called()

    def test_private_runtime_refusal_precedes_any_server_or_browser_action(self):
        with patch.object(sys, 'argv', ['enCounter.exe']), patch.object(
                self.launcher, 'private_runtime_startup_allowed', return_value=False), patch.object(
                self.launcher, 'probe_current_server') as probe, patch.object(
                self.launcher, 'ensure_runtime_layout') as layout, patch.object(
                self.launcher, 'open_browser') as browser:
            with self.assertRaises(SystemExit) as result:
                self.launcher.main()
            self.assertEqual(result.exception.code, 12)
            probe.assert_not_called()
            layout.assert_not_called()
            browser.assert_not_called()

    def test_source_launch_remains_ungated(self):
        with patch.object(sys, 'frozen', False, create=True):
            self.assertTrue(self.launcher.private_runtime_startup_allowed([]))

    def test_readonly_check_is_not_subject_to_private_runtime_gate(self):
        with patch.object(sys, 'argv', ['enCounter.exe', '--check-server']), patch.object(
                self.launcher, 'startup_check_cli', return_value=0) as check, patch.object(
                self.launcher, 'private_runtime_startup_allowed') as gate:
            with self.assertRaises(SystemExit) as result:
                self.launcher.main()
            self.assertEqual(result.exception.code, 0)
            check.assert_called_once_with('--check-server')
            gate.assert_not_called()

    def test_real_source_process_reuse_and_other_installation_refusal(self):
        for directory in ('one','two'):
            folder = self.root / directory / 'programs'
            folder.mkdir(parents=True)
            shutil.copyfile(SOURCE, folder / 'launcher.py')
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        env = {**os.environ,'ENCOUNTER_PORT':str(port),'ENCOUNTER_NO_BROWSER':'1'}
        first = [sys.executable, str(self.root/'one/programs/launcher.py')]
        second = [sys.executable, str(self.root/'two/programs/launcher.py')]
        def run(args):
            return subprocess.run(args, env=env, capture_output=True, text=True, timeout=15)
        result = run(first+['--check-server'])
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        log_path = self.root / 'first-process.log'
        with log_path.open('wb') as log:
            process = subprocess.Popen([first[0], '-u', first[1]], env=env,
                                       stdout=log, stderr=subprocess.STDOUT)
            def diagnostics(result):
                startup_error = self.root / 'one/data/enCounter-startup-error.log'
                error_text = startup_error.read_text(encoding='utf-8', errors='replace') if startup_error.exists() else '(none)'
                return (f"port={port}; server exit={process.poll()}; command={result.args}\n"
                        f"stdout={result.stdout}\nstderr={result.stderr}\n"
                        f"server output:\n{log_path.read_text(encoding='utf-8', errors='replace')}\n"
                        f"startup error:\n{error_text}")
            def expect(args, code):
                result = run(args)
                if result.returncode != code:
                    self.assertEqual(result.returncode, code, diagnostics(result))
            try:
                expect(first+['--wait-for-server'], 0)
                expect(first+['--check-server'], 10)
                expect(first, 0)
                expect(second+['--check-server'], 11)
                expect(second+['--wait-for-server'], 11)
                self.assertIsNone(process.poll())
                self.assertFalse((self.root/'two/data').exists())
                conn = http.client.HTTPConnection('127.0.0.1', port, timeout=3)
                try:
                    conn.request('POST','/api/shutdown', body=b'')
                    res=conn.getresponse(); self.assertEqual(res.status,200);res.read()
                finally:
                    conn.close()
                self.assertEqual(process.wait(timeout=5),0)
            finally:
                if process.poll() is None:
                    process.terminate()
                    process.wait(timeout=5)



if __name__ == '__main__':
    unittest.main()
