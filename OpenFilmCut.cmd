@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
if defined OPENFILM_DIR set "NODE=%OPENFILM_DIR%\..\..\..\runtime\node\node.exe"
if not exist "%NODE%" for /f "usebackq delims=" %%I in (`powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "scripts\find-openfilm-node.ps1"`) do set "NODE=%%I"
if not exist "%NODE%" set "NODE=%ProgramW6432%\OpenFilm\resources\runtime\node\node.exe"
if not exist "%NODE%" set "NODE=%ProgramFiles%\OpenFilm\resources\runtime\node\node.exe"
if not exist "%NODE%" set "NODE=%ProgramFiles(x86)%\OpenFilm\resources\runtime\node\node.exe"
if not exist "%NODE%" set "NODE=%LOCALAPPDATA%\Programs\OpenFilm\resources\runtime\node\node.exe"
if not exist "%NODE%" set "NODE=node"
if not exist "runtime\oidc\node_modules\" (
  where npm.cmd >nul 2>&1
  if not errorlevel 1 (
    call npm.cmd ci --prefix runtime/oidc --ignore-scripts --no-audit --no-fund
    if errorlevel 1 (
      echo [OpenFilmCut] Failed to install OAuth runtime dependencies.
      pause
      popd
      exit /b 1
    )
  )
)
"%NODE%" "src\city-cut.mjs" %*
set "EXIT_CODE=%errorlevel%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo [OpenFilmCut] Exited with error code %EXIT_CODE%. Check the message above.
  pause
)
popd
endlocal & exit /b %EXIT_CODE%
