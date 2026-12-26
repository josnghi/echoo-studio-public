param(
  [string]$InitialDirectory
)

Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
$owner.ShowInTaskbar = $false
$owner.Opacity = 0
$dialog.Description = 'Select Echoo media export folder'
$dialog.ShowNewFolderButton = $true

try {
  if ($InitialDirectory -and (Test-Path -LiteralPath $InitialDirectory -PathType Container)) {
    $dialog.SelectedPath = $InitialDirectory
  }
  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK -and
      -not [string]::IsNullOrWhiteSpace($dialog.SelectedPath)) {
    [Console]::Out.Write($dialog.SelectedPath)
  }
}
finally {
  $dialog.Dispose()
  $owner.Dispose()
}
