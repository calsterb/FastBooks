# Creates a FastBooks shortcut on the desktop. Run again if you move the FastBooks folder.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$ico = Join-Path $root 'FastBooks.ico'

if (-not (Test-Path $ico)) {
  $edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($edge) {
    $tmp = Join-Path $env:TEMP ('fastbooks-icon-' + [guid]::NewGuid())
    New-Item -ItemType Directory $tmp | Out-Null
    $svg = (Get-Content (Join-Path $root 'public\icon.svg') -Raw) -replace '<svg ', '<svg width="256" height="256" '
    Set-Content (Join-Path $tmp 'icon.html') "<html><body style=`"margin:0;background:transparent`">$svg</body></html>" -Encoding utf8
    $png = Join-Path $tmp 'icon.png'
    & $edge --headless=new --disable-gpu --no-first-run "--user-data-dir=$tmp\prof" --hide-scrollbars --default-background-color=00000000 --window-size=256,256 "--screenshot=$png" ("file:///" + ($tmp -replace '\\', '/') + "/icon.html") | Out-Null
    for ($i = 0; $i -lt 50 -and -not (Test-Path $png); $i++) { Start-Sleep -Milliseconds 200 }
    if (Test-Path $png) {
      # An .ico file can hold a PNG image directly
      $bytes = [IO.File]::ReadAllBytes($png)
      $ms = New-Object IO.MemoryStream; $w = New-Object IO.BinaryWriter $ms
      $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)
      $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0)
      $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$bytes.Length); $w.Write([uint32]22)
      $w.Write($bytes); $w.Flush()
      [IO.File]::WriteAllBytes($ico, $ms.ToArray())
    }
    Start-Sleep -Milliseconds 500
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

$lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'FastBooks.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = Join-Path $root 'FastBooks.cmd'
$s.WorkingDirectory = $root
$s.WindowStyle = 7   # start the console window minimized
$s.Description = 'FastBooks invoicing and bookkeeping'
if (Test-Path $ico) { $s.IconLocation = "$ico,0" }
$s.Save()
Write-Host "Shortcut created: $lnk"
