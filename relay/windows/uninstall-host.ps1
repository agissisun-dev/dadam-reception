$ErrorActionPreference = 'Stop'
# USER HOST ONLY. Exit the tray before removing owned files.
# Use the package executable, not the installed (locked) executable.
$exe = Join-Path $PSScriptRoot 'bin/DadamSmsRelay.exe'
$p = New-Object System.Diagnostics.Process
$p.StartInfo.FileName = $exe
$p.StartInfo.UseShellExecute = $false
$p.StartInfo.Arguments = '--uninstall'
[void]$p.Start(); $p.WaitForExit()
if ($p.ExitCode -ne 0) { throw "Uninstall refused or incomplete: $($p.ExitCode)" }
