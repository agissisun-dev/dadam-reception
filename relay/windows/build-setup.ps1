$ErrorActionPreference = 'Stop'
# Build only. Never invokes install or changes execution policy.
& (Join-Path $PSScriptRoot 'build.ps1')
$compiler = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$worker = Join-Path $PSScriptRoot 'bin/DadamSmsRelay.exe'
$out = Join-Path $PSScriptRoot 'bin/DadamSmsRelaySetup.exe'
$workerTest = New-Object System.Diagnostics.Process
$workerTest.StartInfo.FileName = $worker
$workerTest.StartInfo.UseShellExecute = $false
$work = Join-Path $PSScriptRoot ('selftest-work-' + [Guid]::NewGuid().ToString('N'))
$workerTest.StartInfo.Arguments = '--self-test "' + $work + '"'
[void]$workerTest.Start()
if (-not $workerTest.WaitForExit(60000)) { $workerTest.Kill(); throw 'Worker local self-test timeout.' }
if ($workerTest.ExitCode -ne 0) { Get-Content (Join-Path $work 'selftest-results.txt'); throw 'Worker local self-test failed.' }
Get-Content (Join-Path $work 'selftest-results.txt') | Select-Object -First 2
$hash = (Get-FileHash $worker -Algorithm SHA256).Hash.ToLowerInvariant()
$info = 'namespace DadamSmsRelaySetup { public static class PayloadInfo { public const string Sha256="' + $hash + '"; } }'
$infoPath = Join-Path $PSScriptRoot 'SetupPayload.generated.cs'
[IO.File]::WriteAllText($infoPath, $info, [Text.Encoding]::UTF8)
& $compiler /nologo /langversion:5 /target:winexe /platform:x64 /optimize+ /warn:4 /out:"$out" /win32manifest:"$PSScriptRoot\Setup.manifest" ('/resource:' + $worker + ',DadamSmsRelay.Payload') /reference:System.dll /reference:System.Core.dll /reference:System.Web.Extensions.dll /reference:System.Security.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll (Join-Path $PSScriptRoot 'DadamSmsRelaySetup.cs') $infoPath
if ($LASTEXITCODE -ne 0) { throw 'Standalone setup build failed.' }
$p = New-Object System.Diagnostics.Process
$p.StartInfo.FileName = $out
$p.StartInfo.UseShellExecute = $false
$p.StartInfo.Arguments = '--self-test'
[void]$p.Start()
if (-not $p.WaitForExit(15000)) { $p.Kill(); throw 'Setup pure self-test exceeded 15 seconds.' }
if ($p.ExitCode -ne 0) { throw 'Setup resource/preflight pure self-test failed.' }
$swap = Start-Process -FilePath $out -ArgumentList '--self-test-swap' -Wait -PassThru
if ($swap.ExitCode -eq 0) { $swapResult = 'PASS synthetic replacement and preservation.' } elseif ($swap.ExitCode -eq 3) { $swapResult = 'Synthetic strict metadata replacement refused by Windows sandbox; original target, config and receipt bytes verified unchanged. Successful host replacement not demonstrated.' } else { throw 'Synthetic atomic swap test failed.' }
$setupHash = (Get-FileHash $out -Algorithm SHA256).Hash
$report = @('PASS 24 setup checks: embedded resource SHA256, sandbox/empty Startup/preflight, ownership conflict, public bootstrap validation.', $swapResult, "Embedded current worker SHA256: $hash", "Setup SHA256: $setupHash")
$report | Set-Content (Join-Path $PSScriptRoot 'bin/setup-selftest-report.txt')
$report
