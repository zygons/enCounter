from __future__ import annotations

# Copyright (C) 2026 Zygons
# SPDX-License-Identifier: MIT
# This file is part of enCounter. See LICENSE for the full license terms.

import argparse
import hashlib
import json
import re
import tarfile
import zipfile
import urllib.request
import os
import sys
from pathlib import Path, PurePosixPath

import runtime_licenses
import windows_runtime_acceptance as acceptance


SOURCE_ROOT = Path(__file__).resolve().parent.parent
THEME_ART = tuple(
    f"assets/branding/theme-art/{theme}-{part}"
    for theme in ("original", "scifi", "fantasy", "emerald")
    for part in ("banner.webp", "corner-tl.png", "corner-tr.png", "corner-bl.png", "corner-br.png")
)

PRIVATE_REVIEW_FILES = frozenset({
    'encounter-windows-runtime-agreement-review-draft.md',
    'windows-runtime-agreement-review-v1.txt',
    'windows-binary-distributor-terms-review.md',
    'encounter-alpha4-private-licensing-review.md',
})

BRANDING_FILES = frozenset(THEME_ART) | {
    "assets/branding/enCounter-logo.png", "assets/branding/enCounter-icon.png",
    "assets/branding/enCounter-icon.ico", "assets/branding/favicon.png",
}


def source_version(root: Path = SOURCE_ROOT) -> str:
    text = (root / "docs/VERSION.txt").read_text(encoding="utf-8")
    match = re.search(r"^Version: (\d+\.\d+\.\d+-alpha\.\d+)$", text, re.M)
    if not match:
        fail("Missing or invalid release version in docs/VERSION.txt.")
    return match.group(1)


def check_source(root: Path = SOURCE_ROOT) -> None:
    version = source_version(root)
    if os.environ.get("GITHUB_REF_TYPE") == "tag" and os.environ.get("GITHUB_REF_NAME") != f"v{version}":
        fail(f"Release tag must match source version v{version}.")
    if not (root / f"docs/RELEASE_NOTES_{version}.md").is_file():
        fail(f"Release notes are missing for {version}.")
    for relative in THEME_ART:
        path = root / relative
        if not path.is_file() or path.is_symlink():
            fail(f"Missing or linked theme artwork: {relative}")
        data = path.read_bytes()
        if relative.endswith(".png"):
            valid = len(data) > 8 and data.startswith(b"\x89PNG\r\n\x1a\n")
        else:
            valid = len(data) > 12 and data.startswith(b"RIFF") and data[8:12] == b"WEBP"
        if not valid:
            fail(f"Invalid theme artwork signature: {relative}")
    try:
        runtime_licenses.approved_source_notice(root)
        acceptance.private_candidate_notice(root)
    except (OSError, ValueError, TypeError) as exc:
        fail(f"Windows agreement source audit failed: {exc}")
    print(f"Source audit passed: {version}; {len(THEME_ART)} theme artwork files.")


def check_server(base_url: str) -> None:
    # CI calls only its isolated loopback smoke-test instance. Disable proxies.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    def get(relative: str) -> bytes:
        with opener.open(base_url.rstrip("/") + "/" + relative, timeout=5) as response:
            return response.read()
    identity = json.loads(get("api/server/status"))
    if identity.get("ok") is not True or identity.get("app") != "enCounter" or identity.get("appVersion") != source_version():
        fail("Running server identity/version does not match source.")
    for relative in THEME_ART:
        if get(relative) != (SOURCE_ROOT / relative).read_bytes():
            fail(f"Server artwork differs from source: {relative}")
    print(f"Server version and {len(THEME_ART)} theme artwork responses verified.")


def fail(message: str) -> None:
    print(f"ERROR: {message}", file=sys.stderr)
    raise SystemExit(1)


def audit_release(root: Path, platform: str) -> None:
    root = root.resolve()
    if not root.is_dir():
        fail(f"Release directory does not exist: {root}")

    check_source()
    version = source_version()
    required = [
        "programs/app/index.html",
        "programs/app/display.html",
        "programs/app/js/theme-bootstrap.js",
        "assets/branding/enCounter-logo.png",
        "assets/branding/enCounter-icon.png",
        "assets/branding/favicon.png",
        "assets/branding/enCounter-icon.ico",
        "docs/VERSION.txt",
        "docs/PORTABLE_RUNTIME_LICENSES.md",
        f"docs/RELEASE_NOTES_{version}.md",
        "docs/enCounter User Guide.pdf",
        "enCounter User Guide.pdf",
        "LICENSE",
        "README.md",
        "CHANGELOG.md",
        "AI_ASSISTANCE.md",
        "PRIVACY.md",
        "THIRD_PARTY_NOTICES.md",
    ]

    executable = "enCounter.exe" if platform == "windows" else "enCounter"
    required.extend(THEME_ART)
    required.append(executable)

    missing = [item for item in required if not (root / item).is_file()]
    if missing:
        fail("Release is missing required files: " + ", ".join(missing))

    for relative in (*THEME_ART, "docs/VERSION.txt", "docs/PORTABLE_RUNTIME_LICENSES.md", f"docs/RELEASE_NOTES_{version}.md", "docs/enCounter User Guide.pdf"):
        path = root / relative
        if path.is_symlink() or path.read_bytes() != (SOURCE_ROOT / relative).read_bytes():
            fail(f"Packaged file differs from source: {relative}")
    if (root / "enCounter User Guide.pdf").read_bytes() != (root / "docs/enCounter User Guide.pdf").read_bytes():
        fail("Top-level User Guide differs from docs copy.")

    if platform == "linux" and not os.access(root / executable, os.X_OK):
        fail("Linux executable is not marked executable.")

    if any(path.name.casefold() in PRIVATE_REVIEW_FILES
           for path in root.rglob("*")):
        fail("Release contains the unapproved Windows runtime agreement review draft.")

    for path in root.rglob("*"):
        if path.name.casefold() == acceptance.AGREEMENT_FILENAME.casefold():
            if (platform != "windows" or acceptance.APPROVED_AGREEMENT is None
                    or path.relative_to(root).as_posix() != "licenses/" + acceptance.AGREEMENT_FILENAME):
                fail("Unapproved or misplaced Windows runtime agreement.")
        if path.name.casefold() == acceptance.PRIVATE_CANDIDATE_FILENAME.casefold():
            if (platform != "windows" or acceptance.PRIVATE_CANDIDATE_AGREEMENT is None
                    or path.relative_to(root).as_posix() != "licenses/" + acceptance.PRIVATE_CANDIDATE_FILENAME):
                fail("Unexpected or misplaced private candidate agreement.")
        if path.name.casefold() == "acceptance.json":
            fail("Release contains a private acceptance record.")

    forbidden_roots = [".git", "tests", "build", "dist", "release"]
    present_forbidden = [name for name in forbidden_roots if (root / name).exists()]
    if present_forbidden:
        fail("Release contains development-only paths: " + ", ".join(present_forbidden))

    data_root = root / "data"
    if not data_root.is_dir():
        fail("Release data directory is missing.")
    leaked_data = [path for path in data_root.rglob("*") if path.is_file() or path.is_symlink()]
    if leaked_data:
        fail(
            "Release contains runtime/user data: "
            + ", ".join(str(path.relative_to(root)) for path in leaked_data[:20])
        )

    asset_root = root / "assets"
    if not asset_root.is_dir():
        fail("Release assets directory is missing.")
    leaked_assets = []
    for path in asset_root.rglob("*"):
        if path.is_symlink() or (path.is_file() and path.relative_to(root).as_posix() not in BRANDING_FILES):
            leaked_assets.append(path)
    if leaked_assets:
        fail(
            "Release contains unexpected assets or links: "
            + ", ".join(str(path.relative_to(root)) for path in leaked_assets[:20])
        )

    try:
        runtime_licenses.audit(root, platform)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        fail(f"Runtime license audit failed: {exc}")

    print(f"Release audit passed: {root}")
    print(f"Platform: {platform}")
    print(f"Required theme artwork files: {len(THEME_ART)}")
    print("Runtime data files: 0")
    print("Non-branding packaged assets: 0")


def audit_archive(root: Path, archive: Path, platform: str) -> None:
    """Verify the packaged artwork/docs and reject leaked runtime assets in the actual archive."""
    version = source_version()
    checked = set(BRANDING_FILES) | {"docs/VERSION.txt", "docs/PORTABLE_RUNTIME_LICENSES.md", f"docs/RELEASE_NOTES_{version}.md",
                               "docs/enCounter User Guide.pdf", "enCounter User Guide.pdf",
                               "programs/app/index.html", "programs/app/display.html",
                               "programs/app/js/theme-bootstrap.js", "LICENSE", "README.md", "CHANGELOG.md",
                               "AI_ASSISTANCE.md", "PRIVACY.md", "THIRD_PARTY_NOTICES.md",
                               "enCounter.exe" if platform == "windows" else "enCounter"}
    try:
        checked.update(runtime_licenses.audit(root, platform))
    except (OSError, ValueError, KeyError, TypeError) as exc:
        fail(f"Runtime license audit failed: {exc}")
    found = set()
    seen = set()

    def inspect(name, is_dir, is_regular, read):
        path = PurePosixPath(name)
        if path.is_absolute() or ".." in path.parts or "\\" in name or not path.parts or path.parts[0] != root.name:
            fail(f"Unexpected archive path: {name}")
        relative = PurePosixPath(*path.parts[1:]).as_posix()
        if is_dir:
            return
        if relative in seen:
            fail(f"Duplicate archive entry: {relative}")
        seen.add(relative)
        if relative == "data" or relative.startswith("data/") or (relative.startswith("assets/") and relative not in BRANDING_FILES):
            fail(f"Archive contains runtime/user content: {relative}")
        if path.name.casefold() in PRIVATE_REVIEW_FILES:
            fail(f"Archive contains the unapproved Windows runtime agreement review draft: {relative}")
        if path.name.casefold() == acceptance.AGREEMENT_FILENAME.casefold():
            if (platform != "windows" or acceptance.APPROVED_AGREEMENT is None
                    or relative != "licenses/" + acceptance.AGREEMENT_FILENAME):
                fail(f"Unapproved or misplaced archived Windows runtime agreement: {relative}")
        if path.name.casefold() == acceptance.PRIVATE_CANDIDATE_FILENAME.casefold():
            if (platform != "windows" or acceptance.PRIVATE_CANDIDATE_AGREEMENT is None
                    or relative != "licenses/" + acceptance.PRIVATE_CANDIDATE_FILENAME):
                fail(f"Unexpected or misplaced archived private candidate agreement: {relative}")
        if path.name.casefold() == "acceptance.json":
            fail(f"Archive contains a private acceptance record: {relative}")
        if relative.split("/", 1)[0] in {".git", "tests", "build", "dist", "release"}:
            fail(f"Archive contains development-only content: {relative}")
        if (relative.startswith(("licenses/", "_internal/")) and relative not in checked):
            fail(f"Unexpected archived runtime/notice file: {relative}")
        if relative in checked:
            if not is_regular or read() != (root / relative).read_bytes():
                fail(f"Archive file differs from audited folder: {relative}")
            found.add(relative)

    if platform == "windows":
        with zipfile.ZipFile(archive) as package:
            for member in package.infolist():
                # ZipInfo.filename normalizes separators on Windows. Audit the
                # original central-directory name before using normalized paths.
                if member.orig_filename != member.filename or "\x00" in member.orig_filename:
                    fail(f"Unexpected archive path: {member.orig_filename!r}")
                is_link = (member.external_attr >> 16) & 0o170000 == 0o120000
                is_dir = member.is_dir()
                inspect(member.orig_filename, is_dir, not is_dir and not is_link,
                        lambda: package.read(member))
    else:
        with tarfile.open(archive, "r:gz") as package:
            for member in package:
                inspect(member.name, member.isdir(), member.isfile(),
                        lambda: package.extractfile(member).read())
    if checked - found:
        fail("Archive missing required files: " + ", ".join(sorted(checked - found)))
    print(f"Archive audit passed: {archive.name}")


def create_zip(root: Path, archive: Path) -> None:
    """Create a portable ZIP with POSIX member names, including empty folders."""
    root = root.resolve()
    if not root.is_dir() or archive.resolve().is_relative_to(root):
        fail("Invalid ZIP source or destination.")
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as package:
        for path in [root, *sorted(root.rglob("*"))]:
            if path.is_symlink():
                fail(f"ZIP input contains a symbolic link: {path.name}")
            name = path.relative_to(root.parent).as_posix()
            if "\\" in name:
                fail(f"Invalid ZIP member name: {name}")
            package.write(path, name)
    print(f"Portable ZIP created: {archive.name}")


def checksum_bytes(archive: Path) -> bytes:
    digest = hashlib.sha256()
    with archive.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    # Write bytes, not platform-translated text: compatible with sha256sum -c.
    return f"{digest.hexdigest()}  {archive.name}\n".encode("ascii")


def write_checksum(archive: Path, destination: Path) -> None:
    destination.write_bytes(checksum_bytes(archive))
    print(f"SHA-256 written: {destination.name}")


def check_checksum(archive: Path, destination: Path) -> None:
    if destination.read_bytes() != checksum_bytes(archive):
        fail(f"Checksum mismatch or invalid checksum format: {destination.name}")
    print(f"Checksum verified: {archive.name}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Audit an enCounter portable release folder.")
    parser.add_argument("release_dir", type=Path, nargs="?")
    parser.add_argument("--platform", choices=("windows", "linux"))
    parser.add_argument("--archive", type=Path)
    parser.add_argument("--check-source", action="store_true")
    parser.add_argument("--check-server", metavar="URL")
    checksum_group = parser.add_mutually_exclusive_group()
    checksum_group.add_argument("--create-zip", nargs=2, type=Path, metavar=("FOLDER", "ZIP"))
    checksum_group.add_argument("--write-checksum", nargs=2, type=Path, metavar=("ARCHIVE", "CHECKSUM"))
    checksum_group.add_argument("--check-checksum", nargs=2, type=Path, metavar=("ARCHIVE", "CHECKSUM"))
    args = parser.parse_args()
    if args.create_zip:
        create_zip(*args.create_zip)
    elif args.write_checksum:
        write_checksum(*args.write_checksum)
    elif args.check_checksum:
        check_checksum(*args.check_checksum)
    elif args.check_source:
        check_source()
    elif args.check_server:
        check_server(args.check_server)
    else:
        if args.release_dir is None or args.platform is None:
            parser.error("release_dir and --platform are required for package audits")
        audit_release(args.release_dir, args.platform)
        if args.archive is not None:
            audit_archive(args.release_dir.resolve(), args.archive, args.platform)


if __name__ == "__main__":
    main()
