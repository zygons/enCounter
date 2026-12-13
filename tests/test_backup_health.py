"""Backup health and nested-validation HTTP integration tests. SPDX-License-Identifier: MIT."""
import copy
import json
import unittest
from datetime import datetime
from unittest.mock import patch
import test_external_backup as fixtures


class BackupHealth(unittest.TestCase):
    setUp = fixtures.ExternalBackup.setUp
    stop_server = fixtures.ExternalBackup.stop_server
    write = fixtures.ExternalBackup.write
    request = fixtures.ExternalBackup.request
    status = fixtures.ExternalBackup.status
    valid = fixtures.ExternalBackup.valid
    post = fixtures.ExternalBackup.post
    latest = fixtures.ExternalBackup.latest
    disk_state = fixtures.ExternalBackup.disk_state

    def health(self):
        status, headers, raw = self.request('GET', '/api/backup/status')
        self.assertEqual(status, 200)
        self.assertEqual(headers['cache-control'], 'no-store')
        return json.loads(raw)

    def test_missing_status_is_read_only(self):
        self.latest().unlink()
        before = self.disk_state()
        self.assertEqual(self.health(), {'state':'missing','lastSuccessfulAt':None})
        self.assertEqual(self.disk_state(), before)

    def test_invalid_status_does_not_rewrite_corrupt_backup(self):
        before = self.disk_state()
        self.assertEqual(self.health(), {'state':'invalid','lastSuccessfulAt':None})
        self.assertEqual(self.disk_state(), before)

    def test_valid_backup_reports_actual_disk_timestamp(self):
        status, _, raw = self.request('POST','/api/backup',body=json.dumps(self.valid()).encode())
        self.assertEqual(status,200)
        result=json.loads(raw); health=self.health()
        self.assertEqual(health['state'],'ready')
        self.assertEqual(health['lastSuccessfulAt'],result['lastSuccessfulAt'])
        self.assertAlmostEqual(datetime.fromisoformat(health['lastSuccessfulAt']).timestamp(), self.latest().stat().st_mtime, places=5)
        self.assertFalse(result['historyWarning'])

    def test_failed_replacement_preserves_old_timestamp(self):
        self.assertEqual(self.post(self.valid()),200); before=self.health()
        with patch.object(self.launcher.os,'replace',side_effect=OSError('forced failure')):
            self.assertEqual(self.post({**self.valid(),'meta':[]}),500)
        self.assertEqual(self.health(),before)

    def test_history_failure_reports_warning_without_losing_latest(self):
        original=self.launcher.atomic_backup_write
        def fail_history(path, raw):
            if path.name != 'backup-latest.json':
                raise OSError('history failure')
            return original(path,raw)
        with patch.object(self.launcher,'atomic_backup_write',side_effect=fail_history):
            status,_,raw=self.request('POST','/api/backup',body=json.dumps(self.valid()).encode())
        self.assertEqual(status,200);self.assertTrue(json.loads(raw)['historyWarning']);self.assertEqual(self.health()['state'],'ready')

    def test_status_rejects_foreign_origin(self):
        self.assertEqual(self.status('GET','/api/backup/status',[('Host',self.host),('Origin','https://example.invalid')]),403)

    def test_nested_malformed_records_preserve_last_good_backup(self):
        self.assertEqual(self.post(self.valid()),200); before=self.disk_state()
        for patch_values in [{'maxHp':True},{'maxHp':'NaN'},{'stats':{'ac':{}}},{'tags':[{}]},
                             {'abilities':[{'usesMax':[]}]},{'abilities':[{'id':'x'},{'id':'x'}]},
                             {'resources':[{'current':'garbage'}]},{'resources':[{'name':[]}]}]:
            with self.subTest(patch_values=patch_values):
                value=self.valid();value['library'][0].update(patch_values)
                self.assertEqual(self.post(value),400);self.assertEqual(self.disk_state(),before)
        for key, nested in [('round',{}),('soundscape',{'eventTriggers':{'damage':{'volume':'bad'}}}),('soundscape',{'eventTriggers':{'damage':{'asset':[]}}}),('timer',{'durationMs':{}})]:
            with self.subTest(key=key):
                value=self.valid();value['encounters'][0][key]=nested
                self.assertEqual(self.post(value),400);self.assertEqual(self.disk_state(),before)

    def test_legacy_blank_numeric_fields_and_event_sounds_round_trip(self):
        value=self.valid();value['schemaVersion']=2
        value['library'][0].update({'maxHp':'10','stats':{'speed':'30 ft.','custom1':'<b>text</b>'},'tags':['tag'],
                                    'abilities':[{'id':'a','name':'Spell','usesMax':'','usesRemaining':''}],
                                    'resources':[{'id':'r','name':'Mana','current':'2.5','max':5}]})
        value['encounters'][0]['combatants']=[{**copy.deepcopy(value['library'][0]),'id':'c','hp':-1}]
        value['encounters'][0]['soundscape']={'eventTriggers':{'damage':{'asset':'/assets/sounds/sfx/test.mp3','volume':0.5}}}
        self.assertEqual(self.post(value),200)
        self.assertEqual(json.loads(self.latest().read_bytes()),value)
        self.assertEqual(self.health()['state'],'ready')


if __name__ == '__main__':
    unittest.main()
