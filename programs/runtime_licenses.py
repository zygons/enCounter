"""Collect build-specific runtime notices and inventory portable binaries.

Copyright (C) 2026 Zygons. SPDX-License-Identifier: MIT.
"""
from __future__ import annotations

import argparse
import ast
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform as host_platform
import re
import ssl
import shutil
import subprocess
import sys
import urllib.request
import xml.etree.ElementTree as ET

import windows_runtime_acceptance as acceptance

MANIFEST = 'runtime-inventory.json'
PYTHON_NOTICE = 'Python-LICENSE.txt'
PYTHON_DOC = 'Python-library-notices.rst'
PYINSTALLER_NOTICE = 'PyInstaller-LICENSE.txt'
WINDOWS_NOTICE = 'Microsoft-runtime-notice.txt'
WINDOWS_DEP_NOTICES = {'libffi': 'libffi-LICENSE.txt', 'openssl': 'OpenSSL-LICENSE.txt'}


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def runtime_files(root, platform):
    internal = root / '_internal'
    require(internal.is_dir() and not internal.is_symlink(), 'Missing runtime directory _internal')
    paths = [root / ('enCounter.exe' if platform == 'windows' else 'enCounter')]
    paths.extend(p for p in internal.rglob('*') if p.is_file() or p.is_symlink())
    for p in paths:
        require(p.is_file() and not p.is_symlink(), f'Missing or linked runtime file: {p.name}')
    return sorted(paths)


def runtime_kind(relative, platform):
    name = Path(relative).name.lower()
    if relative in ('enCounter', 'enCounter.exe'):
        return 'bootloader'
    if platform == 'windows':
        if name.startswith(('vcruntime', 'msvcp', 'api-ms-win-crt-', 'api-ms-win-core-')) or name == 'ucrtbase.dll':
            return 'microsoft'
        if name.startswith(('libssl', 'libcrypto', 'libffi')):
            return 'python-windows-dependency'
        if re.fullmatch(r'python\d+\.dll', name) or name.endswith('.pyd') or name == 'base_library.zip':
            return 'python'
    else:
        if re.match(r'lib(?:ssl|crypto|ffi|z|bz2|lzma)\.so(?:\.|$)', name):
            return 'linux-system-library'
        if name.startswith('libpython') or '/lib-dynload/' in relative or name == 'base_library.zip':
            return 'python'
    raise ValueError(f'Unreviewed runtime file: {relative}. Review its provenance and licensing before packaging.')


def collect_toc(work):
    files = list(work.rglob('COLLECT-00.toc'))
    require(len(files) == 1, 'Expected exactly one PyInstaller COLLECT-00.toc in clean build directory')
    entries = {}

    def visit(value):
        if isinstance(value, (tuple, list)):
            if len(value) == 3 and all(isinstance(x, str) for x in value) and value[2] in {'BINARY', 'EXTENSION', 'DATA'}:
                key = value[0].replace('\\', '/').removeprefix('_internal/').lower()
                entries.setdefault(key, set()).add(value[1])
            else:
                for item in value:
                    visit(item)
    visit(ast.literal_eval(files[0].read_text(encoding='utf-8')))
    return entries


def toc_source(relative, entries):
    key = relative.removeprefix('_internal/').lower()
    matches = entries.get(key, set())
    require(len(matches) == 1, f'No unique PyInstaller source for {relative}')
    source = Path(next(iter(matches)))
    require(source.is_file(), f'PyInstaller source no longer exists for {relative}')
    return source


def upstream_python(filename):
    """Use exact release sources; offline builders may provide the same official files."""
    version = host_platform.python_version()
    override = os.environ.get('ENCOUNTER_PYTHON_NOTICE_SOURCE')
    if override:
        return (Path(override) / filename).read_bytes(), f'CPython v{version} {filename} (builder-supplied official source)'
    url = f'https://raw.githubusercontent.com/python/cpython/v{version}/{filename}'
    return download_notice(url)


def download_notice(url):
    with urllib.request.urlopen(url, timeout=30) as response:
        data = response.read(2_000_001)
    require(0 < len(data) <= 2_000_000, f'Empty or oversized upstream file: {url}')
    return data, url


def windows_dependency(path):
    return 'libffi' if path.name.lower().startswith('libffi') else 'openssl'


def dependency_version(props, dependency):
    # Read the exact CPython release build defaults, not the latest upstream version.
    element = {'libffi': 'libffiDir', 'openssl': 'opensslDir'}[dependency]
    values = set()
    for node in ET.fromstring(props).iter():
        if node.tag.rsplit('}', 1)[-1] == element:
            match = re.fullmatch(r'\$\(ExternalsDir\)[\\/]*' + dependency + r'-(\d+\.\d+\.\d+(?:\.\d+)?)[\\/]?', (node.text or '').strip())
            if match:
                values.add(match[1])
    require(len(values) == 1, f'Cannot establish exact CPython {dependency} build version')
    return next(iter(values))


def validate_dependency_notice(dependency, data):
    content = b' '.join(data.lower().split())
    markers = (b'libffi', b'copyright', b'permission is hereby granted', b'the above copyright notice', b'without warranty') if dependency == 'libffi' else (b'apache license', b'version 2.0', b'terms and conditions for use, reproduction, and distribution', b'end of terms and conditions')
    require(all(marker in content for marker in markers), f'Incomplete or invalid {dependency} license text')


def windows_dependency_notice(dependency, props):
    version = dependency_version(props, dependency)
    if dependency == 'openssl':
        reported = re.match(r'OpenSSL (\d+\.\d+\.\d+)\b', ssl.OPENSSL_VERSION)
        require(reported is not None and reported[1] == version,
                f'OpenSSL runtime {ssl.OPENSSL_VERSION} does not match CPython build version {version}')
    filename = 'LICENSE' if dependency == 'libffi' else 'LICENSE.txt'
    url = f'https://raw.githubusercontent.com/python/cpython-source-deps/{dependency}-{version}/{filename}'
    data, origin = download_notice(url)
    validate_dependency_notice(dependency, data)
    return version, data, origin


def python_license(platform):
    prefix = Path(sys.base_prefix)
    for p in (prefix / 'LICENSE.txt', prefix / 'LICENSE', Path(os.__file__).parent / 'LICENSE.txt'):
        if p.is_file():
            data = p.read_bytes()
            if platform != 'windows' or b'microsoft distributable code' in data.lower():
                return data, f'Installed CPython {host_platform.python_version()} {p.name}'
    require(platform != 'windows', 'Windows requires the full LICENSE.txt from the official Python binary installation (including Microsoft terms).')
    return upstream_python('LICENSE')


def pyinstaller_license():
    dist = importlib.metadata.distribution('pyinstaller')
    for item in dist.files or ():
        if item.name.lower() in ('copying.txt', 'copying', 'license.txt', 'license'):
            p = dist.locate_file(item)
            data = p.read_bytes()
            if b'bootloader' in data.lower() and b'exception' in data.lower():
                return data, f'Installed PyInstaller {dist.version} {item.name}'
    raise ValueError('Installed PyInstaller full license with bootloader exception not found; reinstall the official pinned wheel.')


def dpkg_notice(source):
    # Use the actual source selected by PyInstaller, not merely a guessed SONAME.
    candidates = {str(source), str(source.resolve())}
    for name in list(candidates):
        if name.startswith('/usr/lib/'):
            candidates.add(name.removeprefix('/usr'))
        elif name.startswith('/lib/'):
            candidates.add('/usr' + name)
    packages = set()
    for name in sorted(candidates):
        result = subprocess.run(['dpkg-query', '-S', name], capture_output=True, text=True)
        if result.returncode == 0:
            for line in result.stdout.splitlines():
                owner, sep, _ = line.partition(': ')
                if sep:
                    packages.update(owner.split(', '))
    require(len(packages) == 1, f'Cannot establish unique Debian/Ubuntu package owner for {source.name}: {sorted(packages)}')
    package = next(iter(packages))
    require(re.fullmatch(r'[a-z0-9][a-z0-9+.-]*(?::[a-z0-9-]+)?', package), 'Unexpected package name')
    version = subprocess.check_output(['dpkg-query', '-W', '-f=${Version}', package], text=True).strip()
    require(bool(version), f'Missing package version for {package}')
    short = package.split(':')[0]
    copyright_path = Path('/usr/share/doc') / short / 'copyright'
    data = copyright_path.read_bytes()
    notices = {f'{short}-copyright.txt': data}
    # Debian copyright files often refer to separate canonical license texts.
    for filename in set(re.findall(rb'/usr/share/common-licenses/([A-Za-z0-9.+-]+)', data)):
        name = filename.decode('ascii').rstrip('.')
        require(name not in ('.', '..'), 'Invalid common license reference')
        path = Path('/usr/share/common-licenses') / name
        if path.is_file():
            notices[f'common-{name}.txt'] = path.read_bytes()
        else:
            raise ValueError(f'Missing referenced common license {name} for {package}')
    return f'{package} {version}', notices


def windows_version(path):
    # pefile is an installed PyInstaller dependency on Windows.
    import pefile
    pe = pefile.PE(str(path), fast_load=True)
    try:
        pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY['IMAGE_DIRECTORY_ENTRY_RESOURCE']])
        info = getattr(pe, 'VS_FIXEDFILEINFO', [])
        if info:
            v = info[0]
            return '.'.join(str(n) for n in (v.FileVersionMS >> 16, v.FileVersionMS & 65535, v.FileVersionLS >> 16, v.FileVersionLS & 65535))
    finally:
        pe.close()
    return 'not embedded in PE version resource'



def windows_machine(path):
    import pefile
    pe = pefile.PE(str(path), fast_load=True)
    try:
        return pe.FILE_HEADER.Machine
    finally:
        pe.close()


REDIST_PATH = re.compile(r'VC/Redist/MSVC/14\.\d+\.\d+/x64/Microsoft\.VC14\d\.CRT/vcruntime140\.dll')


def version_tuple(value):
    require(bool(re.fullmatch(r'14\.\d+\.\d+\.\d+', value)), 'Invalid Visual C++ runtime version')
    return tuple(map(int, value.split('.')))


def select_windows_redist():
    script = Path(__file__).resolve().with_name('select_windows_redist.ps1')
    result = subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', str(script)],
                            capture_output=True, text=True, encoding='utf-8', errors='replace')
    require(result.returncode == 0, 'REDIST verification failed: ' + result.stderr.strip())
    return json.loads(result.stdout)


def validate_redist_record(record):
    require(bool(REDIST_PATH.fullmatch(record.get('redist_relative', ''))), 'Invalid desktop x64 REDIST provenance')
    require(bool(re.fullmatch(r'(17|18)\.\d+\.\d+\.\d+', record.get('visual_studio_version', ''))), 'Unreviewed Visual Studio version')
    require(bool(re.search(r'(?:^|,\s*)O=Microsoft Corporation(?:,|$)', record.get('signer', ''))), 'Missing Microsoft signature evidence')
    require(bool(re.fullmatch(r'[a-f0-9]{64}', record.get('source_sha256', ''))), 'Invalid REDIST source hash')
    version_tuple(record.get('version', ''))


def prepare_windows_redist(root, entries):
    """Replace the single collected VC runtime; rely on Win10+ for system CRT/API sets."""
    paths = [p for p in runtime_files(root, 'windows')
             if runtime_kind(p.relative_to(root).as_posix(), 'windows') == 'microsoft']
    vc = [p for p in paths if p.name.lower() == 'vcruntime140.dll']
    require(len(vc) == 1 and vc[0].parent == root / '_internal', 'Expected exactly one _internal/vcruntime140.dll')
    for p in paths:
        name = p.name.lower()
        require(p.parent == root / '_internal' and (p == vc[0] or name == 'ucrtbase.dll' or name.startswith(('api-ms-win-core-', 'api-ms-win-crt-'))),
                f'Unexpected Microsoft component: {p.name}; review before packaging')
    original = toc_source(vc[0].relative_to(root).as_posix(), entries)
    selected = select_windows_redist()
    source = Path(selected['path'])
    record = {key: selected[key] for key in ('redist_relative', 'visual_studio_version', 'signer', 'version')}
    record['source_sha256'] = selected['sha256']
    record['source_filename'] = source.name
    validate_redist_record(record)
    require(source.as_posix().lower().endswith('/' + record['redist_relative'].lower()), 'REDIST source path mismatch')
    require(source.is_file() and digest(source) == record['source_sha256'], 'REDIST source changed after signature verification')
    require(windows_version(source) == record['version'], 'REDIST PE version mismatch')
    require(windows_machine(source) == 0x8664, 'REDIST PE architecture is not x64')
    require(version_tuple(record['version']) >= version_tuple(windows_version(original)), 'REDIST runtime is older than the collected runtime')
    # Copy after PyInstaller so the signed binary is not compressed or altered.
    shutil.copyfile(source, vc[0])
    require(digest(vc[0]) == record['source_sha256'], 'Packaged REDIST binary differs from signed source')
    for p in paths:
        if p != vc[0]:
            p.unlink()
    print(f"Using desktop x64 REDIST runtime {record['version']}; removed {len(paths)-1} Windows system DLLs.")
    return record

def native_platform():
    return 'windows' if os.name == 'nt' else 'linux'


def approved_source_notice(source_root):
    path = source_root / 'programs' / acceptance.AGREEMENT_FILENAME
    if acceptance.APPROVED_AGREEMENT is None:
        require(not path.exists() and not path.is_symlink(), 'Unapproved Windows agreement must remain outside the source tree')
        return None
    version, digest_value, _, raw = acceptance.load_approved_agreement(path)
    return raw, f'enCounter reviewed Windows runtime agreement {version}; SHA-256 {digest_value}'


def require_local_windows_release(source_root):
    require(not os.environ.get('GITHUB_ACTIONS'), 'Hosted Windows packaging is disabled')
    require(acceptance.PRIVATE_CANDIDATE_AGREEMENT is None, 'Private candidate cannot be a release build')
    require(not (source_root / 'programs' / acceptance.PRIVATE_CANDIDATE_FILENAME).exists(),
            'Remove private candidate agreement before release build')
    require(approved_source_notice(source_root) is not None, 'Production agreement not activated')


def collect(root, platform, work):
    require(platform == native_platform(), 'Run license collection on the native build OS')
    if platform == 'windows':
        require_local_windows_release(Path(__file__).resolve().parent.parent)
    terms_notice = approved_source_notice(Path(__file__).resolve().parent.parent) if platform == 'windows' else None
    candidate_notice = acceptance.private_candidate_notice(Path(__file__).resolve().parent.parent) if platform == 'windows' else None
    entries = collect_toc(work)
    output = root / 'licenses'
    require(not output.exists(), 'License directory already exists; use a clean portable folder')
    redist = prepare_windows_redist(root, entries) if platform == 'windows' else None
    output.mkdir()
    notices = {}

    def add(name, data, origin):
        require(bool(data.strip()), f'Empty notice: {name}')
        if name in notices:
            require((output / name).read_bytes() == data, f'Conflicting notices: {name}')
            return
        path = output / name
        path.write_bytes(data)
        notices[name] = {'sha256': digest(path), 'source': origin}

    add(PYTHON_NOTICE, *python_license(platform))
    add(PYTHON_DOC, *upstream_python('Doc/license.rst'))
    add(PYINSTALLER_NOTICE, *pyinstaller_license())
    if platform == 'windows':
        add(WINDOWS_NOTICE, (
            'Microsoft runtime components remain subject to their own terms, not enCounter MIT.\n'
            'See the Microsoft conditions in Python-LICENSE.txt and the component inventory.\n'
            'Redistribution terms and applicable REDIST list:\n'
            'https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files\n'
            'https://learn.microsoft.com/en-us/visualstudio/releases/2022/redistribution\n'
            'https://learn.microsoft.com/en-us/visualstudio/releases/2026/redistribution\n'
            'Windows 10 or later supplies the Universal CRT and API-set DLLs.\n'
            'The distributor must establish redistribution rights and applicable downstream terms;\n'
            'this inventory is not a grant of rights or a legal compliance certification.\n'
        ).encode('utf-8'), 'enCounter distribution notice; Microsoft documentation links')
    if terms_notice is not None:
        add(acceptance.AGREEMENT_FILENAME, *terms_notice)
    if candidate_notice is not None:
        add(acceptance.PRIVATE_CANDIDATE_FILENAME, *candidate_notice)
    dependency_notices = {}
    props = None
    files = {}
    py_version = host_platform.python_version()
    pi_version = importlib.metadata.version('pyinstaller')
    for path in runtime_files(root, platform):
        relative = path.relative_to(root).as_posix()
        kind = runtime_kind(relative, platform)
        record = {'sha256': digest(path), 'kind': kind}
        if kind == 'bootloader':
            record.update(version=pi_version, notices=[PYINSTALLER_NOTICE])
        elif kind == 'linux-system-library':
            source = toc_source(relative, entries)
            version, docs = dpkg_notice(source)
            for name, data in docs.items():
                add(name, data, version + ' installed package notice')
            record.update(version=version, notices=sorted(docs), source_filename=source.name, source_sha256=digest(source))
        elif kind == 'microsoft':
            record.update(redist, notices=[PYTHON_NOTICE, WINDOWS_NOTICE] + ([acceptance.AGREEMENT_FILENAME] if terms_notice else []) + ([acceptance.PRIVATE_CANDIDATE_FILENAME] if candidate_notice else []))
        elif kind == 'python-windows-dependency':
            source = toc_source(relative, entries)
            require(source.resolve().is_relative_to(Path(sys.base_prefix).resolve()), f'{relative} is not from the selected Python installation')
            # The installed binary LICENSE.txt need not list each dependency.
            # Preserve it unchanged and collect the matching upstream dependency license.
            dependency = windows_dependency(path)
            if dependency not in dependency_notices:
                if props is None:
                    props, props_origin = upstream_python('PCbuild/python.props')
                version, data, origin = windows_dependency_notice(dependency, props)
                name = WINDOWS_DEP_NOTICES[dependency]
                add(name, data, origin)
                dependency_notices[dependency] = (version, name)
            version, name = dependency_notices[dependency]
            record.update(cpython_dependency_version=version, cpython_build_metadata=props_origin)
            refs = [PYTHON_NOTICE, PYTHON_DOC, name]
            record.update(version=windows_version(source), source_filename=source.name, source_sha256=digest(source), notices=refs)
        else:
            record.update(version=py_version, notices=[PYTHON_NOTICE, PYTHON_DOC])
            if path.name != 'base_library.zip':
                source = toc_source(relative, entries)
                require(source.resolve().is_relative_to(Path(sys.base_prefix).resolve()), f'{relative} is not from the selected Python installation')
                record.update(source_filename=source.name, source_sha256=digest(source))
        files[relative] = record
    manifest = {'schema': 1, 'platform': platform, 'python': py_version, 'pyinstaller': pi_version,
                'openssl_reported_by_python': ssl.OPENSSL_VERSION,
                'packaging': 'PyInstaller freezes selected standard-library modules and assembles native runtime files; no intentional CPython source modifications by enCounter.',
                'notices': notices, 'files': files}
    (output / MANIFEST).write_text(json.dumps(manifest, indent=2, sort_keys=True) + '\n', encoding='utf-8')
    audit(root, platform)
    print(f'Runtime notices collected: {len(notices)}; runtime files inventoried: {len(files)}')


def audit(root, platform):
    output = root / 'licenses'
    require(output.is_dir() and not output.is_symlink(), 'Missing runtime licenses directory')
    manifest_path = output / MANIFEST
    require(manifest_path.is_file() and not manifest_path.is_symlink(), 'Missing runtime inventory')
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    require(manifest['schema'] == 1 and manifest['platform'] == platform, 'Runtime inventory platform/schema mismatch')
    notices = manifest['notices']
    required = {PYTHON_NOTICE, PYTHON_DOC, PYINSTALLER_NOTICE}
    if platform == 'windows':
        required.add(WINDOWS_NOTICE)
    if platform == 'windows' and acceptance.APPROVED_AGREEMENT is not None:
        required.add(acceptance.AGREEMENT_FILENAME)
        acceptance.load_approved_agreement(output / acceptance.AGREEMENT_FILENAME)
    else:
        require(not any(name.casefold() == acceptance.AGREEMENT_FILENAME.casefold() for name in notices),
                'Unapproved or non-Windows agreement in runtime inventory')
    if platform == 'windows' and acceptance.PRIVATE_CANDIDATE_AGREEMENT is not None:
        required.add(acceptance.PRIVATE_CANDIDATE_FILENAME)
        acceptance.load_private_candidate(output / acceptance.PRIVATE_CANDIDATE_FILENAME)
    else:
        require(not any(name.casefold() == acceptance.PRIVATE_CANDIDATE_FILENAME.casefold() for name in notices),
                'Unexpected private candidate agreement in runtime inventory')
    require(required <= notices.keys(), 'Missing required runtime notices')
    require({p.name for p in output.iterdir()} == set(notices) | {MANIFEST}, 'Unexpected or missing runtime notice files')
    for name, entry in notices.items():
        require(re.fullmatch(r'[A-Za-z0-9_.+-]+', name) and name not in ('.', '..', MANIFEST), 'Invalid notice filename')
        path = output / name
        require(path.is_file() and not path.is_symlink() and path.stat().st_size > 0 and digest(path) == entry['sha256'], f'Runtime notice mismatch: {name}')
        require(bool(entry['source']), f'Missing notice provenance: {name}')
    if platform == 'windows':
        require(b'microsoft distributable code' in (output / PYTHON_NOTICE).read_bytes().lower(), 'Missing Microsoft conditions in Python binary license')
    require(b'python software foundation' in (output / PYTHON_NOTICE).read_bytes().lower(), 'Invalid Python notice')
    require(b'bootloader' in (output / PYINSTALLER_NOTICE).read_bytes().lower() and b'exception' in (output / PYINSTALLER_NOTICE).read_bytes().lower(), 'Missing PyInstaller exception')
    files = manifest['files']
    actual = {p.relative_to(root).as_posix(): p for p in runtime_files(root, platform)}
    require(set(actual) == set(files), 'Runtime inventory does not match packaged files')
    if platform == 'windows':
        microsoft = [r.lower() for r in actual if runtime_kind(r, platform) == 'microsoft']
        require(microsoft == ['_internal/vcruntime140.dll'], 'Expected only the verified desktop x64 VC runtime; no bundled Windows system DLLs')
    for relative, path in actual.items():
        item = files[relative]
        kind = runtime_kind(relative, platform)
        require(item['kind'] == kind and item['sha256'] == digest(path) and bool(item['version']), f'Runtime inventory mismatch: {relative}')
        refs = set(item['notices'])
        require(bool(refs) and refs <= notices.keys(), f'Missing applicable notice reference: {relative}')
        if kind == 'linux-system-library':
            require(any(n.endswith('-copyright.txt') for n in refs), f'Missing Linux library package notice: {relative}')
        elif kind == 'bootloader':
            require(PYINSTALLER_NOTICE in refs, 'Missing bootloader notice reference')
        elif kind == 'microsoft':
            require({PYTHON_NOTICE, WINDOWS_NOTICE} <= refs, f'Missing Microsoft notice: {relative}')
            if acceptance.APPROVED_AGREEMENT is not None:
                require(acceptance.AGREEMENT_FILENAME in refs, 'Missing reviewed Windows agreement reference')
            if acceptance.PRIVATE_CANDIDATE_AGREEMENT is not None:
                require(acceptance.PRIVATE_CANDIDATE_FILENAME in refs, 'Missing private candidate agreement reference')
            validate_redist_record(item)
            require(item['source_sha256'] == item['sha256'], 'Packaged REDIST runtime differs from source')
        elif kind == 'python-windows-dependency':
            dependency = windows_dependency(path)
            name = WINDOWS_DEP_NOTICES[dependency]
            require({PYTHON_NOTICE, PYTHON_DOC, name} <= refs, f'Missing {dependency} notice: {relative}')
            require(bool(re.fullmatch(r'\d+\.\d+\.\d+(?:\.\d+)?', item.get('cpython_dependency_version', ''))) and bool(item.get('cpython_build_metadata')), f'Missing {dependency} build provenance: {relative}')
            validate_dependency_notice(dependency, (output / name).read_bytes())
        else:
            require({PYTHON_NOTICE, PYTHON_DOC} <= refs, f'Missing Python notice: {relative}')
    return {p.relative_to(root).as_posix() for p in output.iterdir()} | set(actual)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('release_dir', type=Path)
    parser.add_argument('--platform', required=True, choices=('windows', 'linux'))
    parser.add_argument('--work', type=Path, default=Path('build'))
    args = parser.parse_args()
    try:
        collect(args.release_dir.resolve(), args.platform, args.work)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError, SyntaxError, ET.ParseError) as exc:
        parser.exit(1, f'ERROR: Runtime license collection failed: {exc}\n')


if __name__ == '__main__':
    main()
