@echo off
chcp 65001 >nul
setlocal
for %%I in ("%~dp0..\..") do set "ROOT=%%~fI"
if defined OPENFILM_DIR set "NODE=%OPENFILM_DIR%\..\..\..\runtime\node\node.exe"
if not exist "%NODE%" set "NODE=%ProgramW6432%\OpenFilm\resources\runtime\node\node.exe"
if not exist "%NODE%" set "NODE=%ProgramFiles%\OpenFilm\resources\runtime\node\node.exe"
if not exist "%NODE%" set "NODE=%ProgramFiles(x86)%\OpenFilm\resources\runtime\node\node.exe"
if not exist "%NODE%" set "NODE=%LOCALAPPDATA%\Programs\OpenFilm\resources\runtime\node\node.exe"
if not exist "%NODE%" set "NODE=node"
"%NODE%" "%ROOT%\src\launcher.mjs" stop %*
if errorlevel 1 (
  echo.
  echo 关闭失败。请查看上面的提示；按任意键关闭窗口。
  pause >nul
)
endlocal
