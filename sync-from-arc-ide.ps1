param(
  [string]$Source = "",
  [switch]$FromGit,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$argsList = @("scripts/sync-from-arc-ide.mjs")
if ($Source -ne "") { $argsList += @("--source", $Source) }
if ($FromGit) { $argsList += "--from-git" }
if ($DryRun) { $argsList += "--dry-run" }

Write-Host "Syncing latest 3D renderer, placement & routing engine from arc-ide..." -ForegroundColor Cyan
node @argsList
