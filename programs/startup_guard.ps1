# Copyright (C) 2026 Zygons
# SPDX-License-Identifier: MIT
# Use the Python launcher's single compatibility check for source startup.
param(
    [int]$Port = 5500,
    [switch]$Verify,
    # Accepted for older callers; not used to establish server identity.
    [string]$ExpectedProxy,
    [string]$StatusUrl,
    [string]$AppUrl,
    [string]$ShutdownUrl
)

$env:ENCOUNTER_PORT = [string]$Port
$launcher = Join-Path $PSScriptRoot 'launcher.py'
$mode = if ($Verify) { '--wait-for-server' } else { '--check-server' }

if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
    Write-Host 'enCounter launcher.py was not found.' -ForegroundColor Red
    exit 12
}

# No process termination, HTTP shutdown, or port ownership guesses here.
# Python returns 0 (free/ready), 10 (compatible running), or 11 (blocked).
$py = Get-Command py.exe -CommandType Application -ErrorAction SilentlyContinue
if ($py) {
    & $py.Source -3 $launcher $mode
    if ($LASTEXITCODE -in @(0, 10, 11)) { exit $LASTEXITCODE }
}
$python = Get-Command python.exe -CommandType Application -ErrorAction SilentlyContinue
if ($python) {
    & $python.Source $launcher $mode
    if ($LASTEXITCODE -in @(0, 10, 11)) { exit $LASTEXITCODE }
}
Write-Host 'A working Python 3 console runtime is required for this source launcher.' -ForegroundColor Red
exit 12
