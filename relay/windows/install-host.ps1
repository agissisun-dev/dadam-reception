$ErrorActionPreference = 'Stop'
# USER HOST ONLY. Never invoke this in an agent sandbox.
$exe = Join-Path $PSScriptRoot 'bin/DadamSmsRelay.exe'
if (-not (Test-Path $exe)) { throw 'Build first with build.ps1; no download is needed.' }
$p = New-Object System.Diagnostics.Process
$p.StartInfo.FileName = $exe
$p.StartInfo.UseShellExecute = $false
$p.StartInfo.Arguments = '--install'
[void]$p.Start(); $p.WaitForExit()
if ($p.ExitCode -ne 0) { throw "Host installation refused or failed: $($p.ExitCode)" }
