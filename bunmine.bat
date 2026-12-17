@echo off
cd /d "%~dp0"
start "Bunmine server" /b py server.py
powershell -NoProfile -Command "$port = $env:PORT; if (-not $port -and (Test-Path '.env')) { foreach ($raw in Get-Content '.env' -Encoding UTF8) { $line = $raw.Trim(); if (-not $line -or $line.StartsWith('#') -or -not $line.Contains('=')) { continue }; $parts = $line -split '=', 2; if ($parts[0].Trim() -eq 'PORT') { $port = $parts[1].Trim().Trim([char]34).Trim([char]39); break } } }; if (-not ($port -as [int]) -or [int]$port -le 0) { $port = '5000' }; $ready = $false; 1..300 | ForEach-Object { if (-not $ready) { try { $response = Invoke-WebRequest -UseBasicParsing ('http://127.0.0.1:' + $port + '/library/db/status') -TimeoutSec 1; $ready = $response.StatusCode -eq 200 } catch {}; if (-not $ready) { Start-Sleep -Milliseconds 200 } } }; if (-not $ready) { exit 1 }; Start-Process ('http://127.0.0.1:' + $port + '/library-page')"
if errorlevel 1 (
  echo Bunmine server did not start.
  pause
  exit /b 1
)
