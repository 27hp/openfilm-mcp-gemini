@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
set "NODE=%ProgramFiles%\OpenFilm\resources\runtime\node\node.exe"
if not exist "%NODE%" set "NODE=node"
"%NODE%" "src\gemini-assistant.mjs" %*
if errorlevel 1 pause
popd
endlocal
