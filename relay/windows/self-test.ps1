$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'build.ps1')
$work = Join-Path $PSScriptRoot ('selftest-work-' + [Guid]::NewGuid().ToString('N'))
$p = New-Object System.Diagnostics.Process
$p.StartInfo.FileName = Join-Path $PSScriptRoot 'bin/DadamSmsRelay.exe'
$p.StartInfo.UseShellExecute = $false
$p.StartInfo.Arguments = '--self-test "' + $work + '"'
[void]$p.Start()
if (-not $p.WaitForExit(60000)) { $p.Kill(); throw 'Self-test exceeded bounded 60-second limit.' }
Get-Content (Join-Path $work 'selftest-results.txt')
if ($p.ExitCode -ne 0) { throw 'Self-test failed.' }
