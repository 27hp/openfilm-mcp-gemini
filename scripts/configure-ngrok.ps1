# Local, interactive credential setup. No command line or browser receives the token.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object System.Windows.Forms.Form
$form.Text = 'OpenFilm - ngrok'
$form.StartPosition = 'CenterScreen'
$form.ClientSize = New-Object System.Drawing.Size(512,186)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.Font = New-Object System.Drawing.Font('Segoe UI',10)
$label = New-Object System.Windows.Forms.Label
$label.SetBounds(20,14,472,50)
$label.Text = "Your turn: paste your ngrok Authtoken here. Save it locally for this Windows account."
$box = New-Object System.Windows.Forms.TextBox
$box.UseSystemPasswordChar = $true
$box.SetBounds(20,68,472,28)
$hint = New-Object System.Windows.Forms.Label
$hint.SetBounds(20,100,472,23)
$hint.ForeColor = [System.Drawing.Color]::Firebrick
$save = New-Object System.Windows.Forms.Button
$save.SetBounds(357,134,135,34)
$save.Text = 'Save locally'
$cancel = New-Object System.Windows.Forms.Button
$cancel.SetBounds(246,134,100,34)
$cancel.Text = 'Cancel'
$cancel.DialogResult = 'Cancel'
$form.AcceptButton = $save
$form.CancelButton = $cancel
$form.Controls.AddRange(@($label,$box,$hint,$save,$cancel))
$save.Add_Click({
  if ($box.Text.Trim() -notmatch '^[a-zA-Z0-9_-]{24,200}$') {
    $hint.Text = 'Paste only the token, without the command or quotes.'
    return
  }
  try {
    $dir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'OpenFilmAIWorkbench'
    $null = [IO.Directory]::CreateDirectory($dir)
    $secret = ConvertTo-SecureString $box.Text.Trim() -AsPlainText -Force
    $sealed = ConvertFrom-SecureString -SecureString $secret
    $target = Join-Path $dir 'ngrok.dpapi'
    $temp = Join-Path $dir ([Guid]::NewGuid().ToString('N') + '.dpapi')
    [IO.File]::WriteAllText($temp, $sealed, [Text.Encoding]::ASCII)
    if ([IO.File]::Exists($target)) {
      [IO.File]::Replace($temp, $target, [NullString]::Value)
    } else {
      [IO.File]::Move($temp, $target)
    }
    $form.DialogResult = 'OK'
  } catch {
    $hint.Text = 'Could not save this credential. Check Windows permissions.'
  } finally {
    $box.Clear()
    if ($secret) { $secret.Dispose() }
    if ($temp -and [IO.File]::Exists($temp)) {
      Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
    }
  }
})
$form.Add_Shown({$form.Activate(); $box.Focus()})
try { $result = $form.ShowDialog() } finally { $box.Clear(); $form.Dispose() }
if ($result -eq [System.Windows.Forms.DialogResult]::OK) { exit 0 }
exit 2
