@echo off
cd /d "%~dp0"
powershell -NoProfile -Command "$appNode = if (Test-Path -LiteralPath '.\node.exe') { (Resolve-Path -LiteralPath '.\node.exe').Path } else { 'node.exe' }; Start-Process -FilePath $appNode -ArgumentList 'server.mjs','--open' -WorkingDirectory (Get-Location).Path -WindowStyle Hidden"

