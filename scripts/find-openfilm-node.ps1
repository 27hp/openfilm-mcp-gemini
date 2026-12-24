[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$roots = @(
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
  'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
foreach ($entry in (Get-ItemProperty -Path $roots -ErrorAction SilentlyContinue)) {
  if ($entry.DisplayName -notmatch '^OpenFilm\b' -and $entry.PSChildName -notmatch 'OpenFilm') { continue }
  if (-not $entry.InstallLocation) { continue }
  $installDir = [Environment]::ExpandEnvironmentVariables($entry.InstallLocation.Trim('"'))
  foreach ($relative in @('resources\runtime\node\node.exe', 'resources\runtime\node\bin\node.exe')) {
    $nodePath = Join-Path $installDir $relative
    if (Test-Path -LiteralPath $nodePath -PathType Leaf) { Write-Output $nodePath; exit }
  }
}
