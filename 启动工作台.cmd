@echo off
chcp 65001 >nul
setlocal
set "ROOT=%~dp0"
set "NODE=%ProgramFiles%\OpenFilm\resources\runtime\node\node.exe"
if not exist "%NODE%" set "NODE=node"
"%NODE%" "%ROOT%src\launcher.mjs" start %*
if errorlevel 1 (
  echo.
  echo 启动失败。请查看上面的提示；按任意键关闭窗口。
  pause >nul
)
endlocal
