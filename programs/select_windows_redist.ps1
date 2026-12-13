# Copyright (C) 2026 Zygons. SPDX-License-Identifier: MIT.
# Return metadata for a stable desktop x64 REDIST DLL; never source System32.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere -PathType Leaf)) { throw 'Visual Studio Installer (vswhere) is required.' }
$instances = & $vswhere -products '*' -format json | Out-String | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'vswhere failed.' }
$candidates = @(
    foreach ($instance in $instances) {
        if (-not $instance.isComplete -or $instance.isPrerelease -or $instance.isRebootRequired) { continue }
        $major = ([version]$instance.installationVersion).Major
        if ($major -notin @(17,18)) { continue }
        $root = Join-Path $instance.installationPath 'VC\Redist\MSVC'
        if (-not (Test-Path -LiteralPath $root -PathType Container)) { continue }
        foreach ($toolset in Get-ChildItem -LiteralPath $root -Directory) {
            if ($toolset.Name -notmatch '^14\.\d+\.\d+$') { continue }
            $arch = Join-Path $toolset.FullName 'x64'
            if (-not (Test-Path -LiteralPath $arch -PathType Container)) { continue }
            foreach ($crt in Get-ChildItem -LiteralPath $arch -Directory) {
                if ($crt.Name -notmatch '^Microsoft\.VC14[0-9]\.CRT$') { continue }
                $file = Join-Path $crt.FullName 'vcruntime140.dll'
                if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { continue }
                $info = (Get-Item -LiteralPath $file).VersionInfo
                if ($info.IsDebug -or $info.IsPreRelease) { continue }
                $version = '{0}.{1}.{2}.{3}' -f $info.FileMajorPart,$info.FileMinorPart,$info.FileBuildPart,$info.FilePrivatePart
                [pscustomobject]@{ path=$file; version=$version; visual_studio_version=$instance.installationVersion; redist_relative="VC/Redist/MSVC/$($toolset.Name)/x64/$($crt.Name)/vcruntime140.dll" }
            }
        }
    }
)
$selected = $candidates | Sort-Object @{Expression={[version]$_.version};Descending=$true}, path | Select-Object -First 1
if (-not $selected) { throw 'No stable desktop x64 vcruntime140.dll found in a Visual Studio 2022/2026 REDIST directory. Install the C++ workload.' }
$sig = Get-AuthenticodeSignature -LiteralPath $selected.path
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch '(?:^|,\s*)O=Microsoft Corporation(?:,|$)') { throw 'REDIST DLL does not have a valid Microsoft signature.' }
$selected | Add-Member -NotePropertyName signer -NotePropertyValue $sig.SignerCertificate.Subject
$selected | Add-Member -NotePropertyName sha256 -NotePropertyValue (Get-FileHash -LiteralPath $selected.path -Algorithm SHA256).Hash.ToLowerInvariant()
$selected | ConvertTo-Json -Compress
