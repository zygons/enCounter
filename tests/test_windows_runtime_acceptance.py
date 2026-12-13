"""Private acceptance preview tests. SPDX-License-Identifier: MIT."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'programs'))
import windows_runtime_acceptance as acceptance

TERMS = 'Example private preview terms, not a legal agreement. ' * 4


class RuntimeAcceptancePreview(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.state = self.root / 'private' / 'acceptance.json'

    def test_draft_extracts_only_user_facing_text(self):
        draft = self.root / 'draft.md'
        draft.write_text('REVIEW DRAFT\n' + acceptance.DRAFT_START + '\n' + TERMS + '\n' + acceptance.DRAFT_END + '\nprivate notes', encoding='utf-8')
        self.assertEqual(acceptance.load_review_terms(draft), TERMS.strip())

    def test_invalid_draft_rejected(self):
        draft = self.root / 'draft.md'
        draft.write_text(TERMS, encoding='utf-8')
        with self.assertRaises(ValueError):
            acceptance.load_review_terms(draft)

    def test_decline_does_not_create_record(self):
        self.assertEqual(acceptance.run_preview(TERMS, self.state, lambda _: False), 'declined')
        self.assertFalse(self.state.exists())

    def test_explicit_acceptance_records_preview_only(self):
        self.assertEqual(acceptance.run_preview(TERMS, self.state, lambda _: True), 'preview-accepted')
        self.assertEqual(json.loads(self.state.read_text()), acceptance.preview_record(TERMS))
        self.assertTrue(acceptance.has_preview_acceptance(self.state, TERMS))

    def test_second_run_skips_prompt(self):
        acceptance.store_preview_acceptance(self.state, TERMS)
        def unexpected(_):
            self.fail('Prompt should not be called again')
        self.assertEqual(acceptance.run_preview(TERMS, self.state, unexpected), 'already-previewed')

    def test_changed_terms_require_new_acceptance(self):
        acceptance.store_preview_acceptance(self.state, TERMS)
        self.assertFalse(acceptance.has_preview_acceptance(self.state, TERMS + ' changed'))
        self.assertEqual(acceptance.run_preview(TERMS + ' changed', self.state, lambda _: False), 'declined')

    def test_corrupt_or_wrong_type_record_rejected(self):
        self.state.parent.mkdir()
        for raw in ('{', '[]', '{"schema": true}', json.dumps(dict(acceptance.preview_record(TERMS), preview_accepted=1))):
            with self.subTest(raw=raw):
                self.state.write_text(raw, encoding='utf-8')
                self.assertFalse(acceptance.has_preview_acceptance(self.state, TERMS))

    def test_write_failure_does_not_report_success_or_leave_temp(self):
        with patch.object(acceptance.os, 'replace', side_effect=OSError('denied')):
            with self.assertRaises(OSError):
                acceptance.run_preview(TERMS, self.state, lambda _: True)
        self.assertFalse(self.state.exists())
        self.assertEqual(list(self.state.parent.iterdir()), [])

    def test_non_boolean_acceptance_is_decline(self):
        self.assertEqual(acceptance.run_preview(TERMS, self.state, lambda _: 1), 'declined')
        self.assertFalse(self.state.exists())

    def test_reset_record_requires_prompt(self):
        acceptance.store_preview_acceptance(self.state, TERMS)
        self.state.unlink()
        self.assertEqual(acceptance.run_preview(TERMS, self.state, lambda _: True), 'preview-accepted')


class RuntimeStartupPreview(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / 'portable'
        self.root.mkdir()
        self.local = Path(temp.name) / 'local'
        self.draft = Path(temp.name) / 'draft.md'
        self.draft.write_text('REVIEW DRAFT\n' + acceptance.DRAFT_START + '\n' + TERMS + '\n' + acceptance.DRAFT_END + '\nprivate notes', encoding='utf-8')
        self.argv = [acceptance.PRIVATE_LAUNCH_FLAG, str(self.draft)]
        self.state = self.local / 'enCounter' / 'license-launch-preview' / 'acceptance.json'

    def run_gate(self, argv=None, prompt=lambda _: True, interactive=True, local=None):
        return acceptance.run_private_startup(self.argv if argv is None else argv, self.root,
                                             interactive=interactive, localappdata=str(self.local) if local is None else local,
                                             prompt=prompt)

    def test_normal_and_unknown_arguments_blocked_even_with_preview_record(self):
        self.assertEqual(self.run_gate(), 'preview-accepted')
        for args in ([], ['--accept'], self.argv + ['--unknown'], ['--reset']):
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.run_gate(args)

    def test_headless_blocked_even_with_preview_record(self):
        self.run_gate()
        with self.assertRaises(ValueError):
            self.run_gate(interactive=False)

    def test_standalone_record_never_grants_launch_preview(self):
        terms = acceptance.load_review_terms(self.draft)
        acceptance.store_preview_acceptance(self.state, terms)
        self.assertEqual(self.run_gate(prompt=lambda _: False), 'declined')
        self.assertFalse(acceptance.has_preview_acceptance(self.state, terms, purpose=acceptance.LAUNCH_PURPOSE))

    def test_launch_acceptance_is_separate_and_reused(self):
        self.assertEqual(self.run_gate(), 'preview-accepted')
        data = json.loads(self.state.read_text())
        self.assertEqual(data['purpose'], acceptance.LAUNCH_PURPOSE)
        self.assertFalse(acceptance.has_preview_acceptance(self.state, acceptance.load_review_terms(self.draft)))
        self.assertEqual(self.run_gate(prompt=lambda _: self.fail('Unexpected prompt')), 'already-previewed')

    def test_reset_decline_and_changed_terms(self):
        self.run_gate()
        self.assertEqual(self.run_gate(self.argv + ['--reset'], prompt=lambda _: False), 'declined')
        self.assertFalse(self.state.exists())
        self.run_gate()
        self.draft.write_text(self.draft.read_text().replace(TERMS, TERMS + 'Changed.'), encoding='utf-8')
        self.assertEqual(self.run_gate(prompt=lambda _: False), 'declined')

    def test_draft_and_state_must_be_outside_package(self):
        bundled = self.root / 'draft.md'
        bundled.write_bytes(self.draft.read_bytes())
        with self.assertRaises(ValueError):
            self.run_gate([acceptance.PRIVATE_LAUNCH_FLAG, str(bundled)])
        for local in ('', 'relative', str(self.root)):
            with self.subTest(local=local), self.assertRaises(ValueError):
                self.run_gate(local=local)

    def test_missing_draft_and_write_failure_do_not_allow_launch(self):
        with patch.object(acceptance.os, 'replace', side_effect=OSError('denied')):
            with self.assertRaises(OSError):
                self.run_gate()
        self.assertFalse(self.state.exists())
        self.draft.unlink()
        with self.assertRaises(OSError):
            self.run_gate()


class RuntimeProductionGate(unittest.TestCase):
    def setUp(self):
        candidate = patch.object(acceptance, 'PRIVATE_CANDIDATE_AGREEMENT', None)
        candidate.start()
        self.addCleanup(candidate.stop)
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / 'portable'
        self.local = Path(temp.name) / 'local'
        self.agreement = self.root / 'licenses' / acceptance.AGREEMENT_FILENAME
        self.agreement.parent.mkdir(parents=True)
        self.state = self.local / 'enCounter' / 'license-runtime' / 'acceptance.json'
        # Synthetic fixture only. Never legal terms or a committed approval.
        self.raw = b'Example synthetic production test terms. This is not a real agreement. ' * 4
        self.agreement.write_bytes(self.raw)
        self.digest = hashlib.sha256(self.raw).hexdigest()
        self.approval = patch.object(acceptance, 'APPROVED_AGREEMENT', ('test-1', self.digest))
        self.approval.start()
        self.addCleanup(self.approval.stop)

    def gate(self, *, prompt=lambda _: True, argv=None, interactive=True, local=None):
        return acceptance.run_production_startup(argv or [], self.root, interactive=interactive,
                    localappdata=str(self.local) if local is None else local, prompt=prompt)

    def test_unapproved_file_cannot_enable_launch(self):
        with patch.object(acceptance, 'APPROVED_AGREEMENT', None):
            with self.assertRaisesRegex(ValueError, 'publication is on hold'):
                self.gate(prompt=lambda _: self.fail('Unapproved terms displayed'))
        self.assertFalse(self.state.exists())

    def test_first_launch_and_reuse(self):
        seen = []
        self.assertEqual(self.gate(prompt=lambda text: seen.append(text) or True), 'accepted')
        self.assertEqual(seen, [self.raw.decode()])
        self.assertEqual(json.loads(self.state.read_text()), acceptance.production_record('test-1', self.digest))
        self.assertEqual(self.gate(prompt=lambda _: self.fail('Unexpected prompt')), 'already-accepted')

    def test_decline_and_non_boolean_response(self):
        for result in (False, None, 1):
            self.assertEqual(self.gate(prompt=lambda _: result), 'declined')
            self.assertFalse(self.state.exists())

    def test_preview_and_corrupt_records_never_grant_acceptance(self):
        self.state.parent.mkdir(parents=True)
        records = [acceptance.preview_record(TERMS), acceptance.preview_record(TERMS, purpose=acceptance.LAUNCH_PURPOSE),
                   dict(acceptance.production_record('test-1', self.digest), accepted=1),
                   dict(acceptance.production_record('test-1', self.digest), schema=True)]
        for raw in ['{', '[]'] + [json.dumps(item) for item in records]:
            self.state.write_text(raw, encoding='utf-8')
            self.assertEqual(self.gate(prompt=lambda _: False), 'declined')

    def test_version_and_terms_changes_require_new_assent(self):
        self.gate()
        with patch.object(acceptance, 'APPROVED_AGREEMENT', ('test-2', self.digest)):
            self.assertEqual(self.gate(prompt=lambda _: False), 'declined')
        new = self.raw + b'Changed terms.'
        self.agreement.write_bytes(new)
        with patch.object(acceptance, 'APPROVED_AGREEMENT', ('test-1', hashlib.sha256(new).hexdigest())):
            self.assertEqual(self.gate(prompt=lambda _: False), 'declined')

    def test_missing_or_tampered_terms_block_even_with_record(self):
        self.gate()
        self.agreement.write_bytes(self.raw + b'Changed.')
        with self.assertRaisesRegex(ValueError, 'differs'):
            self.gate()
        self.agreement.unlink()
        with self.assertRaisesRegex(ValueError, 'missing'):
            self.gate()

    def test_draft_cannot_be_used_as_production_text(self):
        for marker in (b' REVIEW DRAFT', b' REVIEW COPY ONLY', b' NOT IN FORCE OR APPROVED FOR DISTRIBUTION'):
            raw = self.raw + marker
            self.agreement.write_bytes(raw)
            with self.subTest(marker=marker), patch.object(acceptance, 'APPROVED_AGREEMENT', ('test-1', hashlib.sha256(raw).hexdigest())):
                with self.assertRaisesRegex(ValueError, 'not valid production text'):
                    self.gate()

    def test_production_normal_dispatch_uses_production_dialog(self):
        with patch.object(acceptance, 'show_production_dialog', return_value=True) as dialog:
            self.assertEqual(acceptance.run_windows_startup([], self.root, interactive=True, localappdata=str(self.local)), 'accepted')
            dialog.assert_called_once_with(self.raw.decode())
            self.assertEqual(acceptance.run_windows_startup([], self.root, interactive=True, localappdata=str(self.local)), 'already-accepted')
            dialog.assert_called_once()

    def test_no_cli_or_headless_bypass_even_with_record(self):
        self.gate()
        for args in (['--accept'], ['--reset'], [acceptance.PRIVATE_LAUNCH_FLAG, 'draft.md']):
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.gate(argv=args)
        with self.assertRaises(ValueError):
            self.gate(interactive=False)
        with self.assertRaises(ValueError):
            acceptance.run_windows_startup([acceptance.PRIVATE_LAUNCH_FLAG, 'draft.md'], self.root,
                                           interactive=True, localappdata=str(self.local))

    def test_state_outside_package(self):
        for local in ('', 'relative', str(self.root)):
            with self.subTest(local=local), self.assertRaises(ValueError):
                self.gate(local=local)

    def test_write_failure_never_grants_startup(self):
        with patch.object(acceptance.os, 'replace', side_effect=OSError('denied')):
            with self.assertRaises(OSError):
                self.gate()
        self.assertFalse(self.state.exists())
        self.assertEqual(list(self.state.parent.iterdir()), [])

    def test_changed_terms_during_prompt_block_startup(self):
        def changed(_):
            self.agreement.write_bytes(self.raw + b'Changed.')
            return True
        with self.assertRaisesRegex(ValueError, 'differs'):
            self.gate(prompt=changed)
        self.assertFalse(self.state.exists())


class RuntimePrivateCandidate(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / 'portable'
        self.local = Path(temp.name) / 'local'
        self.agreement = self.root / 'licenses' / acceptance.PRIVATE_CANDIDATE_FILENAME
        self.agreement.parent.mkdir(parents=True)
        raw = (acceptance.PRIVATE_CANDIDATE_HEADER + '\nSynthetic private candidate test terms. ' * 8).encode('utf-8')
        for name, value in [('APPROVED_AGREEMENT', None), ('PRIVATE_CANDIDATE_AGREEMENT', ('candidate-test', hashlib.sha256(raw).hexdigest()))]:
            mocked = patch.object(acceptance, name, value)
            mocked.start()
            self.addCleanup(mocked.stop)
        self.agreement.write_bytes(raw)
        self.raw = raw
        self.state = self.local / 'enCounter' / 'license-runtime-candidate' / 'acceptance.json'

    def gate(self, prompt=lambda _: True, interactive=True, argv=None):
        return acceptance.run_candidate_startup(argv or [], self.root, interactive=interactive,
                    localappdata=str(self.local), prompt=prompt)

    def test_candidate_never_approves_production(self):
        self.assertIsNone(acceptance.APPROVED_AGREEMENT)
        self.assertEqual(self.gate(), 'accepted')
        self.assertEqual(json.loads(self.state.read_text())['purpose'], acceptance.PRIVATE_CANDIDATE_PURPOSE)
        with self.assertRaisesRegex(ValueError, 'publication is on hold'):
            acceptance.run_production_startup([], self.root, interactive=True, localappdata=str(self.local))

    def test_normal_dispatch_and_reuse(self):
        with patch.object(acceptance, '_show_dialog', return_value=True) as dialog:
            self.assertEqual(acceptance.run_windows_startup([], self.root, interactive=True, localappdata=str(self.local)), 'accepted')
            self.assertEqual(dialog.call_args.kwargs['mode'], 'private-candidate')
        self.assertEqual(self.gate(prompt=lambda _: self.fail('Unexpected prompt')), 'already-accepted')

    def test_decline_and_changed_or_missing_terms(self):
        self.assertEqual(self.gate(prompt=lambda _: False), 'declined')
        self.assertFalse(self.state.exists())
        self.gate()
        self.agreement.write_bytes(self.raw + b'Changed.')
        with self.assertRaises(ValueError):
            self.gate()
        self.agreement.unlink()
        with self.assertRaises(ValueError):
            self.gate()

    def test_headless_and_unknown_arguments_blocked(self):
        self.gate()
        with self.assertRaises(ValueError):
            self.gate(interactive=False)
        with self.assertRaises(ValueError):
            self.gate(argv=['--accept'])

    def test_candidate_and_production_records_are_not_interchangeable(self):
        version, digest = acceptance.PRIVATE_CANDIDATE_AGREEMENT
        self.state.parent.mkdir(parents=True)
        acceptance.store_record(self.state, acceptance.production_record(version, digest))
        self.assertEqual(self.gate(prompt=lambda _: False), 'declined')
        self.gate()
        self.assertFalse(acceptance.has_production_acceptance(self.state, version, digest))

if __name__ == '__main__':
    unittest.main()
