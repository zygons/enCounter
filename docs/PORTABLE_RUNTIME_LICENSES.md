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

## Before publication

1. Review both actual CI artifact inventories and all collected license files. The collector is a mechanical evidence check, not a complete legal analysis; assess the precise license obligations of the bundled binaries (not unrelated tools listed in a source-package copyright file). If a bundled component requires source provision or additional terms, fulfill those obligations before publication.
2. For Windows, confirm rights to redistribute the identified Visual C++/UCRT binaries and the necessary downstream terms under the applicable Microsoft license/REDIST list. Retain the official Python binary license with its Microsoft conditions. Do not assume a hosted runner, a Python installation, or an MIT license alone provides redistribution rights. If rights cannot be established, do not distribute the Windows package until an alternative compliant packaging approach is verified.
3. Confirm rights to distribute included artwork and demonstration screenshots. Keep enCounter's MIT license separate from third-party terms.
4. Re-run the native builds, archive audits and executable smoke tests; download the actual CI artifacts and verify SHA-256 before publishing.

References:

- CPython: https://github.com/python/cpython and https://docs.python.org/3/license.html
- PyInstaller: https://pyinstaller.org/en/stable/license.html
- Microsoft: https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files
- Visual Studio 2022 REDIST list: https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution
- Debian package copyright format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
