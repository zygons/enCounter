"""Release artwork, version and archive audit tests. SPDX-License-Identifier: MIT."""
import contextlib
import hashlib
import io
import os
from pathlib import Path
import shutil
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "programs"))
import release_audit as audit


class ReleaseAudit(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "enCounter-test"
        self.root.mkdir()
        for directory in ("assets/branding", "docs", "programs/app"):
            shutil.copytree(audit.SOURCE_ROOT / directory, self.root / directory)
        for filename in ("LICENSE", "README.md", "CHANGELOG.md", "AI_ASSISTANCE.md", "PRIVACY.md", "THIRD_PARTY_NOTICES.md"):
            shutil.copy2(audit.SOURCE_ROOT / filename, self.root / filename)
        shutil.copy2(self.root / "docs/enCounter User Guide.pdf", self.root / "enCounter User Guide.pdf")
        for name in ("enCounter", "enCounter.exe"):
            exe = self.root / name
            exe.write_bytes(b"synthetic executable for package-content test")
            exe.chmod(0o755)
        (self.root / "data/backups").mkdir(parents=True)
        (self.root / "assets/sounds/sfx").mkdir(parents=True)
        self.output = contextlib.ExitStack()
        self.addCleanup(self.output.close)
        self.output.enter_context(contextlib.redirect_stdout(io.StringIO()))
        self.output.enter_context(contextlib.redirect_stderr(io.StringIO()))

    def make_archive(self, platform, omit=None, extra=None):
        if platform == "windows":
            path = Path(self.temp.name) / "package.zip"
            with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as z:
                for file in self.root.rglob("*"):
                    if file.is_file() and file.relative_to(self.root).as_posix() != omit:
                        z.write(file, file.relative_to(self.root.parent).as_posix())
                if extra:
                    z.writestr(f"{self.root.name}/{extra}", b"unexpected")
        else:
            path = Path(self.temp.name) / "package.tar.gz"
            with tarfile.open(path, "w:gz") as t:
                for file in self.root.rglob("*"):
                    if file.is_file() and file.relative_to(self.root).as_posix() != omit:
                        t.add(file, arcname=file.relative_to(self.root.parent).as_posix())
                if extra:
                    data = b"unexpected"
                    info = tarfile.TarInfo(f"{self.root.name}/{extra}")
                    info.size = len(data)
                    t.addfile(info, io.BytesIO(data))
        return path

    def test_valid_source_and_matching_tag(self):
        with patch.dict(os.environ, {"GITHUB_REF_TYPE": "tag", "GITHUB_REF_NAME": "v" + audit.source_version()}):
            audit.check_source()
        self.assertEqual(len(audit.THEME_ART), 20)

    def test_mismatched_tag_rejected(self):
        with patch.dict(os.environ, {"GITHUB_REF_TYPE": "tag", "GITHUB_REF_NAME": "v0.0.0-alpha.1"}):
            with self.assertRaises(SystemExit):
                audit.check_source()

    def test_source_missing_or_invalid_artwork_rejected(self):
        image = self.root / audit.THEME_ART[0]
        image.write_bytes(b"not an image")
        with self.assertRaises(SystemExit):
            audit.check_source(self.root)
        image.unlink()
        with self.assertRaises(SystemExit):
            audit.check_source(self.root)

    def test_complete_windows_and_linux_folders_pass(self):
        for platform in ("windows", "linux"):
            with self.subTest(platform=platform):
                audit.audit_release(self.root, platform)

    def test_each_missing_artwork_rejected(self):
        for relative in audit.THEME_ART:
            with self.subTest(relative=relative):
                file = self.root / relative
                data = file.read_bytes()
                file.unlink()
                try:
                    with self.assertRaises(SystemExit):
                        audit.audit_release(self.root, "windows")
                finally:
                    file.write_bytes(data)

    def test_changed_artwork_and_version_rejected(self):
        for relative in (audit.THEME_ART[0], "docs/VERSION.txt", "enCounter User Guide.pdf"):
            with self.subTest(relative=relative):
                file = self.root / relative
                original = file.read_bytes()
                file.write_bytes(b"changed")
                try:
                    with self.assertRaises(SystemExit):
                        audit.audit_release(self.root, "windows")
                finally:
                    file.write_bytes(original)

    def test_private_runtime_and_unexpected_branding_files_rejected(self):
        for relative in ("data/backups/private.json", "assets/sounds/sfx/private.wav", "assets/branding/private.png"):
            with self.subTest(relative=relative):
                file = self.root / relative
                file.write_bytes(b"synthetic private data")
                try:
                    with self.assertRaises(SystemExit):
                        audit.audit_release(self.root, "windows")
                finally:
                    file.unlink()

    def test_complete_archives_pass(self):
        for platform in ("windows", "linux"):
            with self.subTest(platform=platform):
                audit.audit_release(self.root, platform)
                audit.audit_archive(self.root, self.make_archive(platform), platform)

    def test_missing_artwork_in_archive_rejected(self):
        for platform in ("windows", "linux"):
            with self.subTest(platform=platform):
                archive = self.make_archive(platform, omit=audit.THEME_ART[0])
                with self.assertRaises(SystemExit):
                    audit.audit_archive(self.root, archive, platform)

    def test_archive_only_private_data_rejected(self):
        for platform in ("windows", "linux"):
            with self.subTest(platform=platform):
                archive = self.make_archive(platform, extra="data/backups/private.json")
                with self.assertRaises(SystemExit):
                    audit.audit_archive(self.root, archive, platform)

    def test_checksum_uses_ascii_lf_and_rejects_crlf_or_changed_archive(self):
        archive = Path(self.temp.name) / "portable test.zip"
        checksum = Path(self.temp.name) / "portable test.sha256.txt"
        payload = b"test package contents"
        archive.write_bytes(payload)
        expected = (hashlib.sha256(payload).hexdigest() + "  " + archive.name + "\n").encode("ascii")
        checksum.write_bytes(expected.replace(b"\n", b"\r\n"))
        with self.assertRaises(SystemExit):
            audit.check_checksum(archive, checksum)
        audit.write_checksum(archive, checksum)
        self.assertEqual(checksum.read_bytes(), expected)
        audit.check_checksum(archive, checksum)
        archive.write_bytes(b"changed")
        with self.assertRaises(SystemExit):
            audit.check_checksum(archive, checksum)
