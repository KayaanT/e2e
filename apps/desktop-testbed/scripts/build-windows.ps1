# Builds the Windows sign-in form into build/SignInForm.exe with the C#
# compiler of .NET Framework 4, which every Windows ships; no SDK and no
# project file.
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "no C# compiler at ${csc}: turn on .NET Framework 4 in Windows Features" }
New-Item -ItemType Directory -Force build | Out-Null
& $csc /nologo /optimize+ /target:winexe /out:build\SignInForm.exe /reference:System.Windows.Forms.dll /reference:System.Drawing.dll app\windows\SignInForm.cs
if ($LASTEXITCODE -ne 0) { throw "csc failed with exit code $LASTEXITCODE" }
Write-Output 'built build\SignInForm.exe'
