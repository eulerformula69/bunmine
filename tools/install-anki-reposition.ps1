param(
    [string]$AnkiBase = (Join-Path $env:APPDATA 'Anki2')
)
$ErrorActionPreference = 'Stop'
$addons = Join-Path $AnkiBase 'addons21'
if (-not (Test-Path -LiteralPath (Join-Path $addons '2055492159/__init__.py'))) {
    throw 'Install AnkiConnect (2055492159) before installing Bunmine Reposition.'
}
$target = Join-Path $addons 'bunmine_reposition'
New-Item -ItemType Directory -Force -Path $target | Out-Null
foreach ($name in @('snapshot.py', 'schedule.py', '__init__.py')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot "anki-reposition-addon/$name") -Destination $target -Force
}
Write-Output "Installed Bunmine Reposition at $target. Restart Anki to load the add-on."
