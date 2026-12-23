@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
set "OPENFILM_WORKBENCH_DATA="
set "NODE=%ProgramFiles%\OpenFilm\resources\runtime\node\node.exe"
if not exist "%NODE%" set "NODE=node"
"%NODE%" "src\launcher.mjs" start --no-open >nul
if errorlevel 1 goto failed
"%NODE%" "src\gemini-assistant.mjs" --connect
if not errorlevel 1 goto done
:failed
echo 无法启动 Gemini 工作台，请查看上面的提示。
pause
:done
popd
endlocal
