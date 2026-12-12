"""Isolated HTTP tests for external backup integrity. SPDX-License-Identifier: MIT."""
import copy
import json
import unittest
from unittest.mock import patch
from concurrent.futures import ThreadPoolExecutor
import test_local_server_security as fixtures


class ExternalBackup(unittest.TestCase):
    setUp = fixtures.LocalServerSecurity.setUp
    stop_server = fixtures.LocalServerSecurity.stop_server
    write = fixtures.LocalServerSecurity.write
    request = fixtures.LocalServerSecurity.request
    status = fixtures.LocalServerSecurity.status

    def valid(self):
        return {"app": "enCounter", "schemaVersion": 3, "exportType": "full",
                "library": [{"id": "hero", "name": "Hero", "type": "player"}],
                "encounters": [{"id": "active", "name": "Encounter", "kind": "active", "combatants": []}],
                "settings": [{"key": "app-settings"}], "meta": [{"key": "marker", "value": "original"}]}

    def post(self, payload):
        return self.status("POST", "/api/backup", [("Host", self.host), ("Origin", self.origin),
                           ("Content-Type", "application/json")], json.dumps(payload).encode())

    def latest(self):
        return self.root / "data/backups/backup-latest.json"

    def disk_state(self):
        return {p.name: p.read_bytes() for p in self.latest().parent.iterdir() if p.is_file()}

    def test_valid_disk_round_trip_and_hourly_history(self):
        value = self.valid()
        self.assertEqual(self.post(value), 200)
        status, _, body = self.request("GET", "/api/backup/latest")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), value)
        self.assertEqual(len(list(self.latest().parent.glob("backup-20*.json"))), 1)
        value["library"][0]["name"] = "Updated hero"
        self.assertEqual(self.post(value), 200)
        self.assertEqual(json.loads(self.latest().read_bytes()), value)
        self.assertEqual(len(list(self.latest().parent.glob("backup-20*.json"))), 1)

    def test_reject_invalid_payload_without_touching_existing_backup(self):
        self.assertEqual(self.post(self.valid()), 200)
        before = self.disk_state()
        cases = [{"app": "enCounter"}]
        for field in ("library", "encounters", "settings", "meta"):
            value = self.valid(); del value[field]; cases.append(value)
            value = self.valid(); value[field] = {}; cases.append(value)
        for version in (True, "3", 0, 4, 2.5, None):
            value = self.valid(); value["schemaVersion"] = version; cases.append(value)
        for field, bad in (("exportType", "library"), ("library", [None]),
                           ("library", [{"id":"x", "name":""}]),
                           ("library", [self.valid()["library"][0]] * 2),
                           ("encounters", [{"id":"active", "kind":"saved", "name":"Bad", "combatants":[]}]),
                           ("settings", [{"key":"wrong"}]), ("meta", [{"key":""}]),
                           ("snapshots", [{"encounter": {}}])):
            value = self.valid(); value[field] = bad; cases.append(value)
        for value in cases:
            with self.subTest(payload=value):
                self.assertEqual(self.post(value), 400)
                self.assertEqual(self.disk_state(), before)

    def test_reject_invalid_json_and_nonfinite_values(self):
        self.assertEqual(self.post(self.valid()), 200)
        before = self.disk_state()
        for raw in (b'{', b'\xff', json.dumps({**self.valid(), "extra": float("nan")}).encode(),
                    json.dumps({**self.valid(), "extra": float("inf")}).encode(),
                    json.dumps({**self.valid(), "extra": "\ud800"}).encode(),
                    json.dumps(self.valid()).encode()[:-1] + b',"app":"enCounter"}'):
            with self.subTest(raw=raw):
                self.assertEqual(self.status("POST", "/api/backup", body=raw), 400)
                self.assertEqual(self.disk_state(), before)

    def test_invalid_disk_backup_is_not_returned_as_restorable(self):
        for raw in (b'{', b'\xff', b'{"app":"enCounter"}', b'[]'):
            with self.subTest(raw=raw):
                self.latest().write_bytes(raw)
                self.assertEqual(self.status("GET", "/api/backup/latest"), 500)
                self.assertEqual(self.latest().read_bytes(), raw)

    def test_failed_atomic_replace_preserves_previous_backup(self):
        self.assertEqual(self.post(self.valid()), 200)
        before = self.disk_state()
        with patch.object(self.launcher.os, "replace", side_effect=OSError("simulated failure")):
            self.assertEqual(self.post({**self.valid(), "meta": []}), 500)
        self.assertEqual(self.disk_state(), before)

    def test_concurrent_writes_leave_complete_backup(self):
        values = [{**self.valid(), "meta": [{"key": "marker", "value": i}]} for i in range(8)]
        with ThreadPoolExecutor(max_workers=4) as pool:
            self.assertEqual(list(pool.map(self.post, values)), [200] * len(values))
        self.assertIn(json.loads(self.latest().read_bytes()), values)
        self.assertFalse(list(self.latest().parent.glob("*.tmp")))

    def test_supported_legacy_header_and_explicit_snapshots(self):
        value = self.valid(); del value["exportType"]; value["schemaVersion"] = 2
        value["snapshots"] = [{"encounter": copy.deepcopy(value["encounters"][0])}]
        self.assertEqual(self.post(value), 200)
        self.assertEqual(json.loads(self.latest().read_bytes()), value)

    def test_oversized_disk_backup_rejected(self):
        self.latest().write_bytes(json.dumps(self.valid()).encode())
        with patch.object(self.launcher, "MAX_BACKUP_BYTES", 16):
            self.assertEqual(self.status("GET", "/api/backup/latest"), 500)


if __name__ == "__main__":
    unittest.main()
