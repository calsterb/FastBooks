# Copies the FastBooks code (never the data folder) to the Linux laptop and restarts it.
# Usage, in PowerShell:  F:\FastBooks\deploy\update-laptop.ps1 youruser@laptop.tail1234.ts.net
param(
  [Parameter(Mandatory)][string]$Target,   # user@address of the laptop
  [string]$Folder = '~/fastbooks'          # where FastBooks lives on the laptop
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$items = 'src', 'public', 'deploy', 'package.json', 'README.md' | ForEach-Object { Join-Path $root $_ }

Write-Host "Copying code to ${Target}:$Folder (your data there is not touched)..."
scp -r @items "${Target}:$Folder/"
if ($LASTEXITCODE) { throw 'Copy failed. Check the address and that the laptop is on.' }

Write-Host 'Restarting FastBooks on the laptop (it may ask for your Linux password)...'
ssh -t $Target "sudo systemctl restart fastbooks && sleep 2 && systemctl is-active fastbooks"
if ($LASTEXITCODE) { throw "FastBooks did not restart. On the laptop run: journalctl -u fastbooks -n 50" }
Write-Host 'Updated. Reload FastBooks in your browser.'
