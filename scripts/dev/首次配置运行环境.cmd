@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0..\.."
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -STA -File "scripts\setup-env.ps1"
echo.
pause
popd
endlocal
