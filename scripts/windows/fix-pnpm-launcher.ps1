<#
.SYNOPSIS
  Makes `pnpm` start the standalone install in %APPDATA%\npm instead of stale Corepack shims.

.DESCRIPTION
  Node.js 25 and later no longer include Corepack, but pnpm/pnpx shims created earlier by
  `corepack enable` can remain in the Node.js install folder (e.g. C:\Program Files\nodejs).
  That folder is on the SYSTEM PATH, which Windows searches before the USER PATH, so the
  stale shim runs instead of %APPDATA%\npm\pnpm.cmd.

  Default: dry run, reports only.
  -Apply   (PowerShell as Administrator) RENAMES only shim files whose content mentions
           corepack, adding ".corepack-disabled". Nothing is deleted. Also makes sure
           %APPDATA%\npm is on your user PATH.
  -Restore Renames the disabled shims back.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\fix-pnpm-launcher.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\fix-pnpm-launcher.ps1 -Apply
#>
param([switch]$Apply, [switch]$Restore)
$ErrorActionPreference = 'Stop'

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { throw 'node was not found on PATH. Install Node.js first.' }
$nodeDir = Split-Path -Parent $node.Source
$shimNames = @('pnpm', 'pnpm.cmd', 'pnpm.ps1', 'pnpx', 'pnpx.cmd', 'pnpx.ps1')

function Test-IsAdmin {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  return ([Security.Principal.WindowsPrincipal]$identity).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
}

Write-Host "Node.js folder: $nodeDir"
Write-Host 'pnpm candidates on PATH (the first one runs):'
Get-Command pnpm -All -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  $($_.Source)" }

if ($Restore) {
  if (-not (Test-IsAdmin)) { throw 'Run PowerShell as Administrator to rename files in the Node.js folder.' }
  Get-ChildItem -LiteralPath $nodeDir -Filter '*.corepack-disabled' | ForEach-Object {
    $originalName = $_.Name -replace '\.corepack-disabled$', ''
    Rename-Item -LiteralPath $_.FullName -NewName $originalName
    Write-Host "  restored $(Join-Path $nodeDir $originalName)"
  }
  return
}

$stale = @()
foreach ($name in $shimNames) {
  $path = Join-Path $nodeDir $name
  if (Test-Path -LiteralPath $path -PathType Leaf) {
    $content = Get-Content -LiteralPath $path -Raw -ErrorAction SilentlyContinue
    if ($content -and $content -match 'corepack') { $stale += $path }
  }
}

if ($stale.Count -eq 0) {
  Write-Host "No Corepack pnpm shims in $nodeDir."
} else {
  Write-Host 'Stale Corepack shims:'
  $stale | ForEach-Object { Write-Host "  $_" }
  if ($Apply) {
    if (-not (Test-IsAdmin)) { throw 'Run PowerShell as Administrator to rename files in the Node.js folder.' }
    foreach ($path in $stale) {
      Rename-Item -LiteralPath $path -NewName ((Split-Path -Leaf $path) + '.corepack-disabled')
      Write-Host "  renamed $path -> $path.corepack-disabled"
    }
  }
}

$npmDir = Join-Path $env:APPDATA 'npm'
$userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (-not $userPath) { $userPath = '' }
if (-not (($userPath -split ';') -contains $npmDir)) {
  if ($Apply) {
    $newPath = if ($userPath) { $userPath.TrimEnd(';') + ';' + $npmDir } else { $npmDir }
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
    Write-Host "  added $npmDir to your user PATH"
  } else {
    Write-Host "$npmDir is not on your user PATH (-Apply adds it)."
  }
}

if ($Apply) {
  Write-Host ''
  Write-Host 'Done. Open a NEW terminal, then check:  pnpm --version   (expect 10.28.0)'
} elseif ($stale.Count -gt 0) {
  Write-Host ''
  Write-Host 'Dry run only. To fix, open PowerShell as Administrator in the repository and run:'
  Write-Host '  powershell -ExecutionPolicy Bypass -File scripts\windows\fix-pnpm-launcher.ps1 -Apply'
}
