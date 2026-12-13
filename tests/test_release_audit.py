"""Release artwork, version and archive audit tests. SPDX-License-Identifier: MIT."""
import contextlib
import hashlib
import io
import json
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
import runtime_licenses as licenses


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
        (self.root / "_internal").mkdir()
        (self.root / "_internal/base_library.zip").write_bytes(b"synthetic runtime")
        self.output = contextlib.ExitStack()
        self.addCleanup(self.output.close)
        self.output.enter_context(contextlib.redirect_stdout(io.StringIO()))
        self.output.enter_context(contextlib.redirect_stderr(io.StringIO()))

    def make_notices(self, platform):
        output = self.root / "licenses"
        if output.exists():
            shutil.rmtree(output)
        output.mkdir()
        content = {licenses.PYTHON_NOTICE: b"Python Software Foundation; Microsoft Distributable Code; synthetic test notice",
                   licenses.PYTHON_DOC: b"Synthetic library notices",
                   licenses.PYINSTALLER_NOTICE: b"Synthetic bootloader exception"}
        if platform == "windows":
            content[licenses.WINDOWS_NOTICE] = b"Synthetic Microsoft notice"
        notices = {}
        for name, data in content.items():
            (output / name).write_bytes(data)
            notices[name] = {"sha256": licenses.digest(output / name), "source": "synthetic test fixture"}
        files = {}
        for path in licenses.runtime_files(self.root, platform):
            rel = path.relative_to(self.root).as_posix()
            kind = licenses.runtime_kind(rel, platform)
            refs = [licenses.PYINSTALLER_NOTICE] if kind == "bootloader" else [licenses.PYTHON_NOTICE, licenses.PYTHON_DOC]
            files[rel] = {"kind": kind, "sha256": licenses.digest(path), "version": "test", "notices": refs}
        (output / licenses.MANIFEST).write_text(json.dumps({"schema": 1, "platform": platform, "notices": notices, "files": files}), encoding="utf-8")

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
                self.make_notices(platform)
                audit.audit_release(self.root, platform)

    def test_each_missing_artwork_rejected(self):
        self.make_notices("windows")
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
        self.make_notices("windows")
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
        self.make_notices("windows")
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
                self.make_notices(platform)
                audit.audit_release(self.root, platform)
                audit.audit_archive(self.root, self.make_archive(platform), platform)

    def test_missing_artwork_in_archive_rejected(self):
        for platform in ("windows", "linux"):
            with self.subTest(platform=platform):
                self.make_notices(platform)
                archive = self.make_archive(platform, omit=audit.THEME_ART[0])
                with self.assertRaises(SystemExit):
                    audit.audit_archive(self.root, archive, platform)

    def test_archive_only_private_data_rejected(self):
        for platform in ("windows", "linux"):
            with self.subTest(platform=platform):
                self.make_notices(platform)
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

    def test_missing_notice_directory_rejected(self):
        with self.assertRaises(SystemExit):
            audit.audit_release(self.root, "windows")

    def test_modified_notice_rejected(self):
        self.make_notices("windows")
        (self.root / "licenses" / licenses.PYTHON_NOTICE).write_bytes(b"altered")
        with self.assertRaises(SystemExit):
            audit.audit_release(self.root, "windows")

    def test_modified_runtime_binary_rejected(self):
        self.make_notices("linux")
        (self.root / "_internal/base_library.zip").write_bytes(b"altered")
        with self.assertRaises(SystemExit):
            audit.audit_release(self.root, "linux")

    def test_unknown_runtime_component_rejected(self):
        (self.root / "_internal/unknown.dll").write_bytes(b"unknown component")
        with self.assertRaisesRegex(ValueError, "Unreviewed runtime"):
            self.make_notices("windows")

    def test_missing_notice_in_archive_rejected(self):
        for platform in ("windows", "linux"):
            self.make_notices(platform)
            archive = self.make_archive(platform, omit="licenses/" + licenses.PYTHON_NOTICE)
            with self.assertRaises(SystemExit):
                audit.audit_archive(self.root, archive, platform)

    def test_uninventoried_runtime_archive_member_rejected(self):
        self.make_notices("windows")
        archive = self.make_archive("windows", extra="_internal/unknown.dll")
        with self.assertRaises(SystemExit):
            audit.audit_archive(self.root, archive, "windows")

    def test_zip_writer_forward_slashes_and_empty_folders(self):
        self.make_notices("windows")
        archive = Path(self.temp.name) / "new.zip"
        audit.create_zip(self.root, archive)
        with zipfile.ZipFile(archive) as z:
            self.assertTrue(all("\\" not in entry.orig_filename for entry in z.infolist()))
            self.assertIn(self.root.name + "/data/backups/", z.namelist())
        audit.audit_archive(self.root, archive, "windows")

    def test_legacy_backslash_zip_rejected(self):
        self.make_notices("windows")
        archive = self.make_archive("windows")
        # Write a valid name first, then replace its bytes in both ZIP headers.
        # ZipInfo normalizes backslashes on Windows when writing AND reading.
        name = self.root.name + "/legacy.txt"
        bad_name = self.root.name + "\\legacy.txt"
        with zipfile.ZipFile(archive, "a") as z:
            z.writestr(name, b"legacy path")
        raw = archive.read_bytes()
        self.assertEqual(raw.count(name.encode("ascii")), 2)
        archive.write_bytes(raw.replace(name.encode("ascii"), bad_name.encode("ascii")))
        with zipfile.ZipFile(archive) as z:
            self.assertIn(bad_name, [entry.orig_filename for entry in z.infolist()])
        with self.assertRaises(SystemExit):
            audit.audit_archive(self.root, archive, "windows")

        # Exercise Windows-style read normalization even when running on Linux.
        original_init = zipfile.ZipInfo.__init__

        def normalize_on_read(entry, *args, **kwargs):
            original_init(entry, *args, **kwargs)
            entry.filename = entry.filename.replace("\\", "/")

        with patch.object(zipfile.ZipInfo, "__init__", normalize_on_read):
            with zipfile.ZipFile(archive) as z:
                self.assertIn(name, z.namelist())
            with self.assertRaises(SystemExit):
                audit.audit_archive(self.root, archive, "windows")

    def test_collect_toc_selects_exact_library(self):
        work = Path(self.temp.name) / "work"
        work.mkdir()
        source = work / "libssl.so.3"
        source.write_bytes(b"synthetic")
        (work / "COLLECT-00.toc").write_text(repr(([('_internal/libssl.so.3', str(source), 'BINARY')],)), encoding="utf-8")
        entries = licenses.collect_toc(work)
        self.assertEqual(licenses.toc_source("_internal/libssl.so.3", entries), source)
        with self.assertRaisesRegex(ValueError, "No unique"):
            licenses.toc_source("_internal/libcrypto.so.3", entries)

    def test_linux_collector_uses_package_notices(self):
        # Mock native provenance only; the manifest and file validation are real.
        (self.root / "_internal/libssl.so.3").write_bytes(b"synthetic openssl")
        source = Path(self.temp.name) / "libssl.so.3"
        source.write_bytes(b"source openssl")
        with patch.object(licenses, 'collect_toc', return_value={"libssl.so.3": {str(source)}}), \
             patch.object(licenses, 'python_license', return_value=(b"Python Software Foundation", "test")), \
             patch.object(licenses, 'upstream_python', return_value=(b"library notices", "test")), \
             patch.object(licenses, 'pyinstaller_license', return_value=(b"bootloader exception", "test")), \
             patch.object(licenses.importlib.metadata, 'version', return_value='test'), \
             patch.object(licenses, 'dpkg_notice', return_value=('libssl3 1.0', {'libssl3-copyright.txt': b'license text'})), \
             patch.object(licenses, 'native_platform', return_value='linux'):
            licenses.collect(self.root, "linux", Path(self.temp.name))
        audit.audit_release(self.root, "linux")
        self.assertTrue((self.root / 'licenses/libssl3-copyright.txt').is_file())

    # Deliberately omit both dependency names from the installed binary license.
    # These synthetic license fixtures exercise collection, not legal completeness.
    WINDOWS_PROPS = br"""<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
      <PropertyGroup><libffiDir>$(ExternalsDir)libffi-3.4.4\</libffiDir>
      <opensslDir>$(ExternalsDir)openssl-3.5.7\</opensslDir></PropertyGroup></Project>"""
    LIBFFI_TEXT = b"libffi copyright; Permission is hereby granted; the above copyright notice; without warranty"
    OPENSSL_TEXT = b"Apache License Version 2.0; Terms and Conditions for Use, Reproduction, and Distribution; End of Terms and Conditions"

    def collect_windows_fixture(self):
        entries = {}
        for name in ('libssl-3.dll', 'libcrypto-3.dll', 'libffi-8.dll', 'VCRUNTIME140.dll'):
            runtime = self.root / '_internal' / name
            runtime.write_bytes(b'synthetic runtime')
            source = Path(self.temp.name) / name
            source.write_bytes(b'synthetic source')
            entries[name.lower()] = {str(source)}
        original = b"Python Software Foundation; Microsoft Distributable Code; synthetic fixture"

        def upstream(filename):
            return (self.WINDOWS_PROPS if filename == 'PCbuild/python.props' else b'library notices', 'test/' + filename)

        def download(url):
            if url.endswith('/libffi-3.4.4/LICENSE'):
                return self.LIBFFI_TEXT, url
            if url.endswith('/openssl-3.5.7/LICENSE.txt'):
                return self.OPENSSL_TEXT, url
            self.fail('Unexpected dependency URL: ' + url)

        with patch.object(licenses, 'native_platform', return_value='windows'), \
             patch.object(licenses, 'collect_toc', return_value=entries), \
             patch.object(licenses.sys, 'base_prefix', self.temp.name), \
             patch.object(licenses, 'python_license', return_value=(original, "test")), \
             patch.object(licenses, 'upstream_python', side_effect=upstream), \
             patch.object(licenses, 'download_notice', side_effect=download) as downloads, \
             patch.object(licenses.ssl, 'OPENSSL_VERSION', 'OpenSSL 3.5.7 test'), \
             patch.object(licenses, 'pyinstaller_license', return_value=(b"bootloader exception", "test")), \
             patch.object(licenses.importlib.metadata, 'version', return_value='test'), \
             patch.object(licenses, 'windows_version', return_value='test-version'):
            licenses.collect(self.root, "windows", Path(self.temp.name))
            self.assertEqual(downloads.call_count, 2)
        return original

    def test_windows_collector_preserves_binary_license(self):
        original = self.collect_windows_fixture()
        audit.audit_release(self.root, "windows")
        output = self.root / 'licenses'
        self.assertEqual((output / licenses.PYTHON_NOTICE).read_bytes(), original)
        self.assertTrue((output / licenses.WINDOWS_NOTICE).is_file())
        self.assertEqual((output / 'libffi-LICENSE.txt').read_bytes(), self.LIBFFI_TEXT)
        self.assertEqual((output / 'OpenSSL-LICENSE.txt').read_bytes(), self.OPENSSL_TEXT)
        manifest = json.loads((output / licenses.MANIFEST).read_text(encoding='utf-8'))
        self.assertEqual(manifest['files']['_internal/libffi-8.dll']['cpython_dependency_version'], '3.4.4')
        for name in ('libssl-3.dll', 'libcrypto-3.dll'):
            self.assertIn('OpenSSL-LICENSE.txt', manifest['files']['_internal/' + name]['notices'])

    def test_windows_dependency_notice_reference_required(self):
        self.collect_windows_fixture()
        path = self.root / 'licenses' / licenses.MANIFEST
        manifest = json.loads(path.read_text(encoding='utf-8'))
        manifest['files']['_internal/libffi-8.dll']['notices'].remove('libffi-LICENSE.txt')
        path.write_text(json.dumps(manifest), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, 'Missing libffi notice'):
            licenses.audit(self.root, 'windows')

    def test_windows_dependency_invalid_text_and_version_rejected(self):
        with patch.object(licenses, 'download_notice', return_value=(b'libffi', 'test')):
            with self.assertRaisesRegex(ValueError, 'Incomplete or invalid libffi'):
                licenses.windows_dependency_notice('libffi', self.WINDOWS_PROPS)
        with patch.object(licenses.ssl, 'OPENSSL_VERSION', 'OpenSSL 3.0.16 test'):
            with self.assertRaisesRegex(ValueError, 'does not match CPython build version'):
                licenses.windows_dependency_notice('openssl', self.WINDOWS_PROPS)
        with self.assertRaisesRegex(ValueError, 'Cannot establish exact CPython'):
            licenses.dependency_version(b'<Project/>', 'libffi')
