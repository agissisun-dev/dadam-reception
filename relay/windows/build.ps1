$ErrorActionPreference = 'Stop'
$compiler = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $compiler)) { throw 'Built-in .NET compiler unavailable. No download attempted.' }
$out = Join-Path $PSScriptRoot 'bin'
New-Item -ItemType Directory -Force $out | Out-Null
& $compiler /nologo /langversion:5 /target:winexe /platform:x64 /optimize+ /warn:4 /out:"$out\DadamSmsRelay.exe" /reference:System.dll /reference:System.Core.dll /reference:System.Net.Http.dll /reference:System.Xml.dll /reference:System.Runtime.Serialization.dll /reference:System.Web.Extensions.dll /reference:System.Security.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll (Join-Path $PSScriptRoot 'DadamSmsRelay.cs') (Join-Path $PSScriptRoot 'SelfTests.cs')
if ($LASTEXITCODE -ne 0) { throw "Build failed: $LASTEXITCODE" }
Get-FileHash (Join-Path $out 'DadamSmsRelay.exe') -Algorithm SHA256
