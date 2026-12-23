# One-click local environment bootstrapper for OpenFilm AI Workbench (Windows 10/11).
# Installs gitignored runtime dependencies inside tests/.tmp and configures user-scoped DPAPI ngrok token.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$Root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $Root

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  OpenFilm AI 剪辑工作台 v0.3.2 · 首次运行环境检测与配置" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host ""

# 1. Check OpenFilm 0.5.7 / 0.5.8. OPENFILM_DIR points at the bundled openfilm package.
function Find-OpenFilmBase {
  if ($env:OPENFILM_DIR) {
    $package = [IO.Path]::GetFullPath($env:OPENFILM_DIR)
    return (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $package))))
  }
  $roots = @()
  foreach ($base in @($env:ProgramW6432, $env:ProgramFiles, ${env:ProgramFiles(x86)})) {
    if ($base) { $roots += Join-Path $base 'OpenFilm' }
  }
  if ($env:LOCALAPPDATA) { $roots += Join-Path $env:LOCALAPPDATA 'Programs\OpenFilm' }
  foreach ($key in @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )) {
    Get-ItemProperty $key -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'OpenFilm' -and $_.InstallLocation } | ForEach-Object { $roots += $_.InstallLocation }
  }
  foreach ($root in ($roots | Select-Object -Unique)) {
    if (Test-Path -LiteralPath (Join-Path $root 'resources\app.asar.unpacked\node_modules\openfilm\package.json')) { return $root }
  }
  return (Join-Path $env:ProgramFiles 'OpenFilm')
}
$OpenFilmBase = Find-OpenFilmBase
$BundledNode = Join-Path $OpenFilmBase 'resources\runtime\node\node.exe'
$NodeExe = if (Test-Path -LiteralPath $BundledNode) { $BundledNode } elseif (Get-Command node -ErrorAction SilentlyContinue) { (Get-Command node).Source } else { $null }

if (-not (Test-Path -LiteralPath $OpenFilmBase)) {
  Write-Host "[!] 未在默认位置检测到 OpenFilm ($OpenFilmBase)。" -ForegroundColor Yellow
  Write-Host "    请先安装 OpenFilm 0.5.7 或 0.5.8 桌面版后再运行工作台。" -ForegroundColor Yellow
} else {
  Write-Host "[1/4] 已检测到 OpenFilm 安装目录: $OpenFilmBase" -ForegroundColor Green
}

# 2. Install oidc-provider@9.16.2 into tests/.tmp/oidc-runtime
$OidcDir = Join-Path $Root 'tests\.tmp\oidc-runtime'
$OidcEntry = Join-Path $OidcDir 'node_modules\oidc-provider\lib\index.js'
$BundledOidcEntry = Join-Path $Root 'runtime\oidc\node_modules\oidc-provider\lib\index.js'
if ((Test-Path -LiteralPath $BundledOidcEntry) -or (Test-Path -LiteralPath $OidcEntry)) {
  Write-Host "[2/4] OAuth 运行时依赖 (oidc-provider@9.16.2) 已就绪。" -ForegroundColor Green
} else {
  $NpmCmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if (-not $NpmCmd) {
    throw "未找到 npm.cmd。请先安装 Node.js (https://nodejs.org) 以完成首次 oidc-provider@9.16.2 依赖安装。"
  }
  Write-Host "[2/4] 正在安装本机 OAuth 依赖 oidc-provider@9.16.2 ..." -ForegroundColor Cyan
  $null = New-Item -ItemType Directory -Force -Path $OidcDir
  & $NpmCmd.Source install --prefix $OidcDir --no-save --no-audit --no-fund oidc-provider@9.16.2
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $OidcEntry)) {
    throw "oidc-provider@9.16.2 安装失败，请检查网络连接后重试。"
  }
  Write-Host "      oidc-provider@9.16.2 安装完成。" -ForegroundColor Green
}

# 3. Verify or download signed Windows x64 ngrok (3.39.16 / 3.39.17+ with official Authenticode signature)
$NgrokDir = Join-Path $Root 'tests\.tmp\ngrok-runtime'
$NgrokExe = Join-Path $NgrokDir 'ngrok.exe'
$KnownSha256 = @(
  '34864cb39e1b7652f1047bcf812630617e2c90066df9fcd67659c6d9ec9bb4b4', # 3.39.16
  '4b1a4bdc018073281a6980de25fd0cd60b4fb203330ac7a5b5bb99d2310acedc'  # 3.39.17
)

function Test-VerifiedNgrok([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path)) { return $false }
  $Actual = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($Actual -in $KnownSha256) { return $true }
  try {
    $Sig = Get-AuthenticodeSignature -LiteralPath $Path
    $Subj = [string]$Sig.SignerCertificate.Subject
    return ($Sig.Status -eq 'Valid' -and $Subj -match 'CN="?ngrok,\s*Inc\."?')
  } catch {
    return $false
  }
}

if (Test-VerifiedNgrok $NgrokExe) {
  Write-Host "[3/4] 已校验官方签名版 ngrok (完整性与签名匹配)。" -ForegroundColor Green
} else {
  Write-Host "[3/4] 正在下载官方 Windows x64 ngrok 稳定版并核对数字签名与 SHA-256 ..." -ForegroundColor Cyan
  $null = New-Item -ItemType Directory -Force -Path $NgrokDir
  $TempZip = Join-Path $NgrokDir ("ngrok-download-" + [Guid]::NewGuid().ToString('N') + ".zip")
  $TempExtract = Join-Path $NgrokDir ("ngrok-extract-" + [Guid]::NewGuid().ToString('N'))
  $Urls = @(
    'https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-windows-amd64.zip',
    'https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-3.39.17-windows-amd64.zip'
  )
  $Installed = $false
  foreach ($Url in $Urls) {
    try {
      [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
      Invoke-WebRequest -Uri $Url -OutFile $TempZip -UseBasicParsing
      Expand-Archive -LiteralPath $TempZip -DestinationPath $TempExtract -Force
      $Candidate = Join-Path $TempExtract 'ngrok.exe'
      if (Test-VerifiedNgrok $Candidate) {
        Move-Item -LiteralPath $Candidate -Destination $NgrokExe -Force
        $Installed = $true
        break
      }
    } catch {
      # Try next candidate URL
    } finally {
      Remove-Item -LiteralPath $TempZip -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath $TempExtract -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
  if ($Installed) {
    $Ver = try { (& $NgrokExe version) -join ' ' } catch { 'ngrok v3' }
    Write-Host "      $Ver 下载并通过官方数字签名与完整性校验。" -ForegroundColor Green
  } else {
    Write-Host "[!] 自动下载未能通过官方签名校验。" -ForegroundColor Yellow
    Write-Host "    请手动下载官方 Windows x64 ngrok v3 稳定版 (https://ngrok.com/download)" -ForegroundColor Yellow
    Write-Host "    将含有效 ngrok, Inc. 数字签名的 ngrok.exe 放入: $NgrokExe" -ForegroundColor Yellow
  }
}

# 4. Configure user-scoped DPAPI ngrok Authtoken if missing
$DpapiFile = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'OpenFilmAIWorkbench\ngrok.dpapi'
if (Test-Path -LiteralPath $DpapiFile) {
  Write-Host "[4/4] 已检测到当前 Windows 账户加密保存的 ngrok Authtoken。" -ForegroundColor Green
} else {
  Write-Host "[4/4] 即将弹出本机 ngrok Authtoken 加密配置窗口（仅加密保存在当前 Windows 账户，不写入项目目录）..." -ForegroundColor Cyan
  & (Join-Path $PSScriptRoot 'configure-ngrok.ps1')
  $CredentialExit = $LASTEXITCODE
  if (Test-Path -LiteralPath $DpapiFile) {
    Write-Host "      ngrok Authtoken 已加密保存。" -ForegroundColor Green
  } else {
    Write-Host "[!] 尚未保存 ngrok Authtoken；需要联网连接 Gemini 前请再次运行本脚本或 scripts\configure-ngrok.ps1。" -ForegroundColor Yellow
    if ($CredentialExit -eq 2) { exit 2 }
    exit 1
  }
}

if ($NodeExe) {
  Write-Host ""
  Write-Host "正在运行工作台自检 (doctor) ..." -ForegroundColor Cyan
  & $NodeExe (Join-Path $Root 'src\launcher.mjs') doctor
}

Write-Host ""
Write-Host "==========================================================" -ForegroundColor Green
Write-Host "  配置完成！日常使用请直接双击：用 Gemini 剪辑工程.cmd" -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Green
