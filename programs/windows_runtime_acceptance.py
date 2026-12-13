"""Windows runtime agreement preview and production gate. SPDX-License-Identifier: MIT.

Preview assent is never production assent. An explicit, reviewed source change
must pin the approved agreement version and hash before production can start.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

PREVIEW_SCHEMA = 1
STANDALONE_PURPOSE = "private-preview-only"
LAUNCH_PURPOSE = "private-launch-preview-only"
PRIVATE_LAUNCH_FLAG = "--private-runtime-preview"
MAX_TERMS_BYTES = 128 * 1024
MAX_RECORD_BYTES = 4096
DRAFT_START = '## Proposed user-facing text'
DRAFT_END = '## Maintainer / attorney review notes'
AGREEMENT_FILENAME = 'Windows-Runtime-Agreement.txt'
PRODUCTION_PURPOSE = 'windows-runtime-agreement'
# Publication hold: no approved terms yet. Only change this in a separately
# reviewed release commit, together with the exact approved agreement bytes.
# Format: (agreement version, lowercase SHA-256 of UTF-8 source file).
APPROVED_AGREEMENT: tuple[str, str] | None = ('1', 'eb4a5f6d0e0465d58326b742cacbe6926346226235a49df294ddf3985e0e44f2')
# Local private rehearsal only; never a legal approval. Remove before release.
PRIVATE_CANDIDATE_AGREEMENT: tuple[str, str] | None = None
PRIVATE_CANDIDATE_FILENAME = 'Windows-Runtime-Agreement-PRIVATE-CANDIDATE.txt'
PRIVATE_CANDIDATE_PURPOSE = 'windows-runtime-private-candidate'
PRIVATE_CANDIDATE_HEADER = 'PRIVATE CANDIDATE - NOT APPROVED FOR DISTRIBUTION'


PUBLICATION_HOLD = ('Windows publication is on hold pending runtime agreement review. '
                    'Normal startup is disabled in this private candidate.')



def load_review_terms(path: Path) -> str:
    with path.open('rb') as handle:
        raw = handle.read(MAX_TERMS_BYTES + 1)
    if len(raw) > MAX_TERMS_BYTES:
        raise ValueError('Review draft is too large.')
    text = raw.decode('utf-8-sig')
    if 'REVIEW DRAFT' not in text or text.count(DRAFT_START) != 1 or text.count(DRAFT_END) != 1:
        raise ValueError('Expected the marked runtime agreement review draft.')
    start = text.index(DRAFT_START) + len(DRAFT_START)
    end = text.index(DRAFT_END)
    terms = text[start:end].strip()
    if end <= start or not terms or len(terms) < 100:
        raise ValueError('Missing user-facing draft terms.')
    return terms


def preview_record(terms: str, *, purpose: str = STANDALONE_PURPOSE) -> dict:
    return {'schema': PREVIEW_SCHEMA, 'purpose': purpose,
            'draft_sha256': hashlib.sha256(terms.encode('utf-8')).hexdigest(),
            'preview_accepted': True}


def has_preview_acceptance(path: Path, terms: str, *, purpose: str = STANDALONE_PURPOSE) -> bool:
    try:
        with path.open('rb') as handle:
            raw = handle.read(MAX_RECORD_BYTES + 1)
        if len(raw) > MAX_RECORD_BYTES:
            return False
        data = json.loads(raw)
        expected = preview_record(terms, purpose=purpose)
        return (isinstance(data, dict) and type(data.get('schema')) is int
                and data.get('preview_accepted') is True and data == expected)
    except (OSError, ValueError, UnicodeError):
        return False


def store_record(path: Path, record: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.acceptance-', suffix='.tmp', delete=False) as handle:
            temp = Path(handle.name)
            handle.write(json.dumps(record, sort_keys=True).encode('utf-8'))
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, path)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


def store_preview_acceptance(path: Path, terms: str, *, purpose: str = STANDALONE_PURPOSE) -> None:
    store_record(path, preview_record(terms, purpose=purpose))


def run_preview(terms: str, state: Path, prompt, *, purpose: str = STANDALONE_PURPOSE) -> str:
    if has_preview_acceptance(state, terms, purpose=purpose):
        return 'already-previewed'
    if prompt(terms) is not True:
        return 'declined'
    store_preview_acceptance(state, terms, purpose=purpose)
    return 'preview-accepted'


# Fixed PowerShell code: the agreement text is passed as data over stdin, never
# interpolated into commands. WinForms avoids adding Tk/Tcl to the runtime.
DIALOG_SCRIPT = r'''
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  [System.Windows.Forms.Application]::EnableVisualStyles()
  $terms = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'enCounter - Windows Runtime Agreement (PRIVATE PREVIEW)'
  $form.StartPosition = 'CenterScreen'
  $form.ClientSize = New-Object System.Drawing.Size(760, 560)
  $form.MinimumSize = New-Object System.Drawing.Size(580, 440)
  $form.AutoScaleMode = 'Dpi'
  $layout = New-Object System.Windows.Forms.TableLayoutPanel
  $layout.Dock = 'Fill'
  $layout.Padding = New-Object System.Windows.Forms.Padding(16)
  $layout.ColumnCount = 1
  $layout.RowCount = 4
  [void]$layout.RowStyles.Add((New-Object System.Windows.Forms.RowStyle('AutoSize')))
  [void]$layout.RowStyles.Add((New-Object System.Windows.Forms.RowStyle('Percent', 100)))
  [void]$layout.RowStyles.Add((New-Object System.Windows.Forms.RowStyle('AutoSize')))
  [void]$layout.RowStyles.Add((New-Object System.Windows.Forms.RowStyle('AutoSize')))
  $title = New-Object System.Windows.Forms.Label
  $title.Text = 'REVIEW DRAFT - TEST ONLY. No legal acceptance or application launch occurs.'
  $title.AutoSize = $true
  $title.Dock = 'Top'
  $layout.Controls.Add($title, 0, 0)
  $body = New-Object System.Windows.Forms.TextBox
  $body.Multiline = $true
  $body.ReadOnly = $true
  $body.ScrollBars = 'Vertical'
  $body.WordWrap = $true
  $body.Dock = 'Fill'
  $body.Font = New-Object System.Drawing.Font('Segoe UI', 10)
  $body.Text = $terms -replace "`r?`n", "`r`n"
  $layout.Controls.Add($body, 0, 1)
  $check = New-Object System.Windows.Forms.CheckBox
  $check.Text = 'I understand this is a private test of the acceptance mechanism.'
  $check.AutoSize = $true
  $check.Checked = $false
  $layout.Controls.Add($check, 0, 2)
  $buttons = New-Object System.Windows.Forms.FlowLayoutPanel
  $buttons.AutoSize = $true
  $buttons.Dock = 'Fill'
  $buttons.FlowDirection = 'RightToLeft'
  $accept = New-Object System.Windows.Forms.Button
  $accept.Text = 'Accept (test only)'
  $accept.AutoSize = $true
  $accept.Enabled = $false
  $accept.DialogResult = [System.Windows.Forms.DialogResult]::OK
  $decline = New-Object System.Windows.Forms.Button
  $decline.Text = 'Decline and Exit'
  $decline.AutoSize = $true
  $decline.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
  $check.Add_CheckedChanged({ $accept.Enabled = $check.Checked })
  $buttons.Controls.Add($accept)
  $buttons.Controls.Add($decline)
  $layout.Controls.Add($buttons, 0, 3)
  $form.Controls.Add($layout)
  $form.CancelButton = $decline
  $form.ActiveControl = $decline
  $result = $form.ShowDialog()
  if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $check.Checked) { exit 0 }
  exit 2
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 3
}
'''


def _show_dialog(terms: str, *, mode: str) -> bool:
    if os.name != 'nt':
        raise RuntimeError('The interactive agreement dialog requires Windows.')
    powershell = Path(os.environ['SystemRoot']) / 'System32/WindowsPowerShell/v1.0/powershell.exe'
    script = DIALOG_SCRIPT
    if mode == 'integrated-preview':
        script = script.replace('No legal acceptance or application launch occurs.',
                                'Accepting starts a private application test, not legal acceptance.')
        script = script.replace('Accept (test only)', 'Accept and Launch (test only)')
    elif mode == 'private-candidate':
        script = script.replace(' (PRIVATE PREVIEW)', ' (PRIVATE CANDIDATE)')
        script = script.replace('REVIEW DRAFT - TEST ONLY. No legal acceptance or application launch occurs.',
                                'PRIVATE CANDIDATE - TEST ONLY. No legal acceptance. Do not distribute.')
        script = script.replace('Accept (test only)', 'Accept and Launch (test only)')
    elif mode == 'production':
        script = script.replace(' (PRIVATE PREVIEW)', '')
        script = script.replace('REVIEW DRAFT - TEST ONLY. No legal acceptance or application launch occurs.',
                                'Read the Windows runtime terms below. enCounter source remains MIT-licensed.')
        script = script.replace('I understand this is a private test of the acceptance mechanism.',
                                'I have read and agree to the Windows Runtime Agreement.')
        script = script.replace('Accept (test only)', 'Accept and Launch')
    elif mode != 'standalone-preview':
        raise ValueError('Unknown agreement dialog mode.')
    encoded = base64.b64encode(script.encode('utf-16-le')).decode('ascii')
    data = base64.b64encode(terms.encode('utf-8')).decode('ascii') + '\n'
    result = subprocess.run([str(powershell), '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded],
                            input=data, encoding='ascii', errors='replace', capture_output=True, check=False)
    if result.returncode == 0:
        return True
    if result.returncode == 2:
        return False
    raise RuntimeError(f'Windows agreement dialog failed ({result.returncode}): {result.stderr.strip()}')


def show_preview_dialog(terms: str, *, integrated: bool = False) -> bool:
    return _show_dialog(terms, mode='integrated-preview' if integrated else 'standalone-preview')


def show_production_dialog(terms: str) -> bool:
    return _show_dialog(terms, mode='production')


def run_private_startup(argv: list[str], root: Path, *, interactive: bool, localappdata: str,
                        prompt=None) -> str:
    """Allow ONLY explicit private launch rehearsal; never approve production.

    Draft and preview state must stay outside the distributable directory.
    A standalone preview record is not valid for this separate startup test.
    No command line or environment flag bypasses the interactive gate.
    """
    if (len(argv) not in (2, 3) or argv[0] != PRIVATE_LAUNCH_FLAG
            or (len(argv) == 3 and argv[2] != '--reset')):
        raise ValueError(PUBLICATION_HOLD)
    if not interactive:
        raise ValueError('Private runtime startup preview requires an interactive session.')
    root = root.resolve()
    draft = Path(argv[1]).resolve(strict=True)
    if draft.is_relative_to(root):
        raise ValueError('Keep the review draft outside the portable application folder.')
    if not localappdata or not Path(localappdata).is_absolute():
        raise ValueError('A valid LOCALAPPDATA directory is required for preview acceptance.')
    state = (Path(localappdata) / 'enCounter' / 'license-launch-preview' / 'acceptance.json').resolve()
    if state.is_relative_to(root):
        raise ValueError('Preview acceptance must be stored outside the portable application folder.')
    terms = load_review_terms(draft)
    if len(argv) == 3:
        state.unlink(missing_ok=True)
    if prompt is None:
        prompt = lambda text: show_preview_dialog(text, integrated=True)
    return run_preview(terms, state, prompt, purpose=LAUNCH_PURPOSE)


def _load_pinned_agreement(path: Path, metadata, *, candidate: bool = False) -> tuple[str, str, str, bytes]:
    """Require the exact reviewed bytes; an arbitrary file never enables startup."""
    if metadata is None:
        raise ValueError(PUBLICATION_HOLD)
    version, expected_hash = metadata
    if (not isinstance(version, str) or not version.strip() or len(version) > 80
            or not isinstance(expected_hash, str) or len(expected_hash) != 64
            or any(c not in '0123456789abcdef' for c in expected_hash)):
        raise ValueError('Invalid reviewed agreement metadata.')
    if path.is_symlink() or not path.is_file():
        raise ValueError('The approved Windows runtime agreement is missing or linked.')
    with path.open('rb') as handle:
        raw = handle.read(MAX_TERMS_BYTES + 1)
    if not 100 <= len(raw) <= MAX_TERMS_BYTES:
        raise ValueError('Invalid approved agreement size.')
    digest = hashlib.sha256(raw).hexdigest()
    if digest != expected_hash:
        raise ValueError('Windows runtime agreement differs from the reviewed version.')
    text = raw.decode('utf-8-sig')
    if (len(text.strip()) < 100 or 'REVIEW DRAFT' in text.upper()
            or 'REVIEW COPY ONLY' in text.upper()
            or 'NOT IN FORCE OR APPROVED FOR DISTRIBUTION' in text.upper()
            or DRAFT_START in text or DRAFT_END in text or '\x00' in text):
        raise ValueError('The Windows runtime agreement is not valid production text.')
    if candidate != text.startswith(PRIVATE_CANDIDATE_HEADER + '\n'):
        raise ValueError('Agreement candidate marker does not match startup mode.')
    return version, digest, text, raw


def load_approved_agreement(path: Path) -> tuple[str, str, str, bytes]:
    return _load_pinned_agreement(path, APPROVED_AGREEMENT)


def private_candidate_notice(source_root: Path):
    path = source_root / 'programs' / PRIVATE_CANDIDATE_FILENAME
    if PRIVATE_CANDIDATE_AGREEMENT is None:
        if path.exists() or path.is_symlink():
            raise ValueError('Unpinned private candidate agreement must not remain in source.')
        return None
    version, digest, _, raw = load_private_candidate(path)
    return raw, f'PRIVATE TEST ONLY; agreement candidate {version}; SHA-256 {digest}'


def load_private_candidate(path: Path):
    if APPROVED_AGREEMENT is not None:
        raise ValueError('Remove the private candidate before activating approved terms.')
    return _load_pinned_agreement(path, PRIVATE_CANDIDATE_AGREEMENT, candidate=True)


def production_record(version: str, digest: str, *, purpose: str = PRODUCTION_PURPOSE) -> dict:
    return {'schema': 1, 'purpose': purpose, 'agreement_version': version,
            'agreement_sha256': digest, 'accepted': True}


def has_production_acceptance(path: Path, version: str, digest: str, *, purpose: str = PRODUCTION_PURPOSE) -> bool:
    try:
        with path.open('rb') as handle:
            raw = handle.read(MAX_RECORD_BYTES + 1)
        if len(raw) > MAX_RECORD_BYTES:
            return False
        data = json.loads(raw)
        return (isinstance(data, dict) and type(data.get('schema')) is int
                and data.get('accepted') is True and data == production_record(version, digest, purpose=purpose))
    except (OSError, ValueError, UnicodeError):
        return False


def _run_pinned_startup(argv: list[str], root: Path, *, interactive: bool,
                           localappdata: str, prompt=None, candidate: bool = False) -> str:
    # No CLI assent, environment override, or preview record can authorize this.
    if (PRIVATE_CANDIDATE_AGREEMENT if candidate else APPROVED_AGREEMENT) is None:
        raise ValueError(PUBLICATION_HOLD)
    if argv:
        raise ValueError('Unsupported Windows startup arguments.')
    if not interactive:
        raise ValueError('Windows runtime acceptance requires an interactive session.')
    root = root.resolve()
    loader = load_private_candidate if candidate else load_approved_agreement
    purpose = PRIVATE_CANDIDATE_PURPOSE if candidate else PRODUCTION_PURPOSE
    agreement = root / 'licenses' / (PRIVATE_CANDIDATE_FILENAME if candidate else AGREEMENT_FILENAME)
    if not agreement.resolve().is_relative_to(root):
        raise ValueError('The runtime agreement must be inside the application folder.')
    version, digest, terms, _ = loader(agreement)
    if not localappdata or not Path(localappdata).is_absolute():
        raise ValueError('A valid LOCALAPPDATA directory is required for runtime acceptance.')
    state = (Path(localappdata) / 'enCounter' / ('license-runtime-candidate' if candidate else 'license-runtime') / 'acceptance.json').resolve()
    if state.is_relative_to(root):
        raise ValueError('Runtime acceptance must be stored outside the application folder.')
    if has_production_acceptance(state, version, digest, purpose=purpose):
        return 'already-accepted'
    if prompt is None:
        prompt = (lambda text: _show_dialog(text, mode='private-candidate')) if candidate else show_production_dialog
    if prompt(terms) is not True:
        return 'declined'
    # Recheck after the dialog closes; do not accept changed terms silently.
    if loader(agreement)[:2] != (version, digest):
        raise ValueError('The agreement changed during acceptance; restart enCounter.')
    store_record(state, production_record(version, digest, purpose=purpose))
    return 'accepted'


def run_production_startup(argv: list[str], root: Path, *, interactive: bool,
                           localappdata: str, prompt=None) -> str:
    return _run_pinned_startup(argv, root, interactive=interactive,
                               localappdata=localappdata, prompt=prompt)


def run_candidate_startup(argv: list[str], root: Path, *, interactive: bool,
                          localappdata: str, prompt=None) -> str:
    return _run_pinned_startup(argv, root, interactive=interactive,
                               localappdata=localappdata, prompt=prompt, candidate=True)


def run_windows_startup(argv: list[str], root: Path, *, interactive: bool,
                        localappdata: str) -> str:
    # The rehearsal route is intentionally unavailable once a production
    # agreement is pinned. Private records can never authorize production.
    if APPROVED_AGREEMENT is None and argv and argv[0] == PRIVATE_LAUNCH_FLAG:
        return run_private_startup(argv, root, interactive=interactive, localappdata=localappdata)
    if APPROVED_AGREEMENT is None and PRIVATE_CANDIDATE_AGREEMENT is not None:
        return run_candidate_startup(argv, root, interactive=interactive, localappdata=localappdata)
    return run_production_startup(argv, root, interactive=interactive, localappdata=localappdata)


def main() -> int:
    parser = argparse.ArgumentParser(description='Private acceptance preview only; never starts enCounter.')
    parser.add_argument('--draft', required=True, type=Path)
    parser.add_argument('--reset', action='store_true', help='Remove the preview-only record before testing.')
    args = parser.parse_args()
    try:
        if os.name != 'nt':
            raise RuntimeError('Run the interactive preview on Windows.')
        state = Path(os.environ['LOCALAPPDATA']) / 'enCounter' / 'license-preview' / 'acceptance.json'
        if args.reset:
            state.unlink(missing_ok=True)
        result = run_preview(load_review_terms(args.draft), state, show_preview_dialog)
        print(f'Private preview result: {result}')
        print(f'Preview record location: {state}')
        return 0 if result != 'declined' else 2
    except (OSError, ValueError, RuntimeError, KeyError) as exc:
        print(f'Preview error: {exc}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
