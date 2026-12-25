# Local, interactive credential setup. No command line or browser receives the token.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$copy = if ($env:OPENFILM_LOCALE -match '^zh([-_]|$)') {
  @{
    Title = 'OpenFilm · ngrok 凭据'
    Prompt = '请仅粘贴纯 Authtoken 字符串，凭据将加密保存到当前 Windows 账户。'
    Save = '加密保存'
    Cancel = '取消'
    Invalid = '请仅粘贴纯 Authtoken 字符串，去掉命令和引号。'
    Failed = '保存失败，请检查 Windows 权限后重试。'
  }
} else {
  @{
    Title = 'OpenFilm · ngrok credentials'
    Prompt = 'Paste the ngrok Authtoken. It will be encrypted for your Windows account.'
    Save = 'Save securely'
    Cancel = 'Cancel'
    Invalid = 'Paste only the Authtoken, without commands or quotes.'
    Failed = 'Could not save. Check your Windows permissions and try again.'
  }
}
$form = New-Object System.Windows.Forms.Form
$form.Text = $copy.Title
$form.StartPosition = 'CenterScreen'
$form.ClientSize = New-Object System.Drawing.Size(512,186)
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.Font = New-Object System.Drawing.Font('Segoe UI',10)
$label = New-Object System.Windows.Forms.Label
$label.SetBounds(20,14,472,50)
$label.Text = $copy.Prompt
$box = New-Object System.Windows.Forms.TextBox
$box.UseSystemPasswordChar = $true
$box.SetBounds(20,68,472,28)
$hint = New-Object System.Windows.Forms.Label
$hint.SetBounds(20,100,472,23)
$hint.ForeColor = [System.Drawing.Color]::Firebrick
$save = New-Object System.Windows.Forms.Button
$save.SetBounds(357,134,135,34)
$save.Text = $copy.Save
$cancel = New-Object System.Windows.Forms.Button
$cancel.SetBounds(246,134,100,34)
$cancel.Text = $copy.Cancel
$cancel.DialogResult = 'Cancel'
$form.AcceptButton = $save
$form.CancelButton = $cancel
$form.Controls.AddRange(@($label,$box,$hint,$save,$cancel))
$save.Add_Click({
  if ($box.Text.Trim() -notmatch '^[a-zA-Z0-9_-]{24,200}$') {
    $hint.Text = $copy.Invalid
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
    $hint.Text = $copy.Failed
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
