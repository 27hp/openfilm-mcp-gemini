@echo off
chcp 65001 >nul
setlocal
set "ROOT=%~dp0"
set "NODE=%ProgramFiles%\OpenFilm\resources\runtime\node\node.exe"
if not exist "%NODE%" set "NODE=node"
"%NODE%" "%ROOT%src\launcher.mjs" desktop %*
echo.
pause >nul
endlocal
