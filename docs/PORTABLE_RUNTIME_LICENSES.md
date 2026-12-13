# Portable runtime licenses and build provenance

The enCounter application remains under the MIT License. The executable distribution also includes the CPython runtime, selected standard-library extensions, the PyInstaller bootloader, and native dependencies. These have their own terms. This document is a build/release checklist, not legal advice or a redistribution grant.

## What the build collects

Both native build scripts invoke `programs/runtime_licenses.py` after copying the clean PyInstaller output. The resulting `licenses/` directory contains:

- The selected Python installation's full license (on Windows, the official binary license including Microsoft conditions); on Linux, the exact CPython release LICENSE if not installed locally.
- The corresponding upstream CPython `Doc/license.rst`, with library acknowledgements.
- The installed PyInstaller license, including the bootloader exception.
- On Linux, copyright files and referenced common license texts from the installed Debian/Ubuntu packages that own the exact libraries recorded in PyInstaller's COLLECT table, with package versions.
- On Windows, separate full libffi and OpenSSL license texts for the dependencies selected by the exact CPython release build defaults in `PCbuild/python.props`. The collector records that declared version alongside the actual DLL PE version and source hash, verifies the OpenSSL version reported by Python, and preserves the installed Python license unchanged. These are provenance checks for official CPython builds, not proof of the provenance of arbitrary custom builds.
- On Windows, a Microsoft runtime notice referring to the conditions in the installed Python license and Microsoft redistribution documentation. This does not grant or confirm redistribution permission.
- `runtime-inventory.json`, identifying packaged runtime files, SHA-256 hashes, component versions (or PE version-resource availability), notice references, and source file names/hashes where applicable. It intentionally omits absolute local build paths.

CPython is frozen and packaged with PyInstaller; enCounter does not intentionally modify CPython source code. The Python library notice document is obtained over HTTPS from the exact `v<python_version>` CPython tag. Offline builders can set `ENCOUNTER_PYTHON_NOTICE_SOURCE` to an extracted official source tree matching the build interpreter, containing `LICENSE`, `Doc/license.rst` and (for Windows) `PCbuild/python.props`. Windows dependency license texts are retrieved from the matching version in the official `python/cpython-source-deps` repository and require network access. Do not substitute generic license files or fabricated notices. Linux build support for this collector currently assumes Debian/Ubuntu package metadata. A missing or ambiguous dependency, notice, or runtime file blocks packaging rather than silently omitting it. Additional runtime dependencies require review and collection support before release.

## Windows standalone candidate (licensing review pending)

The Windows build now requires a stable Visual Studio 2022 or 2026 installation with desktop x64 C++ redistributables. The native collector invokes `programs/select_windows_redist.ps1` with a process-scoped RemoteSigned execution policy (no permanent policy changes). It selects a release `vcruntime140.dll` under the installation's desktop x64 `VC/Redist/MSVC` tree, validates its Microsoft Authenticode signature, PE architecture, file version and SHA-256, and rejects an older runtime than PyInstaller collected. The selected unmodified DLL replaces the collected copy after freezing; its source and packaged hashes must match. The inventory records the Visual Studio version, relative REDIST path, signer and binary hash, without an absolute path. Windows 10 and 11 provide the UCRT and API-set forwarders; these copies are removed from the package. Unknown or additional VC runtime DLLs require explicit review rather than automatic inclusion. The development machine and hosted CI runner may legitimately have different versions; each must pass its own checks. This evidence does not itself establish redistribution authorization.

The candidate is for local/internal verification only. The GitHub workflow temporarily skips Windows artifact upload and blocks public release creation until the Windows runtime-specific agreement and distributor process are reviewed, implemented and approved. Do not manually publish this candidate. Test on a clean x64 Windows environment without Visual Studio or a separately installed VC runtime, as well as the development PC; verify all features and shutdown. The user guide and release page must describe the actual final requirements.

## Before publication

1. Review both actual CI artifact inventories and all collected license files. The collector is a mechanical evidence check, not a complete legal analysis; assess the precise license obligations of the bundled binaries (not unrelated tools listed in a source-package copyright file). If a bundled component requires source provision or additional terms, fulfill those obligations before publication.
2. For Windows, confirm rights to redistribute the identified Visual C++/UCRT binaries and the necessary downstream terms under the applicable Microsoft license/REDIST list. Retain the official Python binary license with its Microsoft conditions. Do not assume a hosted runner, a Python installation, or an MIT license alone provides redistribution rights. If rights cannot be established, do not distribute the Windows package until an alternative compliant packaging approach is verified.
3. Confirm rights to distribute included artwork and demonstration screenshots. Keep enCounter's MIT license separate from third-party terms.
4. Re-run the native builds, archive audits and executable smoke tests; download the actual CI artifacts and verify SHA-256 before publishing.

References:

- CPython: https://github.com/python/cpython and https://docs.python.org/3/license.html
- PyInstaller: https://pyinstaller.org/en/stable/license.html
- Microsoft: https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files
- Visual Studio 2026 REDIST list: https://learn.microsoft.com/en-us/visualstudio/releases/2026/redistribution
- Visual Studio 2022 REDIST list: https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution
- Debian package copyright format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/


### Windows production acceptance (implementation candidate; publication hold)

The frozen Windows launcher has a production acceptance path, but no approved
agreement is currently pinned. Normal startup remains blocked; the existing
private preview command is for local testing only. Do not copy the review draft
into the repository or package. No Windows artifact publication is authorized.

After legal and distribution-process review, a separate reviewed release change
must include the exact approved UTF-8 text as
`programs/Windows-Runtime-Agreement.txt` and pin its version and byte SHA-256 in
`programs/windows_runtime_acceptance.py`. The Windows collector then includes the
text under `licenses/`, records it in the inventory, and validates its hash.
Linux packages must not include it. No command-line or environment switch grants
production acceptance. A pinned agreement alone does not authorize publication;
CI publication safeguards remain until a separate review. Use stable file bytes
(the reviewed hash must match the build checkout, including line endings).

The eventual first launch requires a positive interactive choice before server
startup. The record is stored under
`%LOCALAPPDATA%/enCounter/license-runtime/acceptance.json`, containing only the
agreement version, hash, schema, purpose and acceptance flag. Preview records
cannot satisfy this gate. Missing or changed terms, decline, and failed writes
prevent startup; changes in agreement version or hash require new acceptance.
No acceptance records belong in distributed archives. The MIT source and Linux
startup paths are unchanged. Headless production launch remains blocked until
an appropriate reviewed automation procedure is established.
