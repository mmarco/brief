param([string]$StateRoot=(Join-Path $env:USERPROFILE '.local/share/brief-dev'),[string]$RepoRoot='C:/brief-assistant')
$ErrorActionPreference='Stop'
$taskEvidence=Join-Path $StateRoot 'native-shell-evidence.json'
try{
 Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class BriefPackageProbe{[DllImport("kernel32.dll",CharSet=CharSet.Unicode)]public static extern int GetCurrentPackageFullName(ref uint length,IntPtr name);}'
 [uint32]$taskLength=0
 $taskPackageCode=[BriefPackageProbe]::GetCurrentPackageFullName([ref]$taskLength,[IntPtr]::Zero)
 if($taskPackageCode -ne 15700){throw 'probe-process-still-has-package-identity'}
 $env:Path=[Environment]::GetEnvironmentVariable('Path','User')+';'+[Environment]::GetEnvironmentVariable('Path','Machine')
 $env:PWSH_EXE=(Get-Process -Id $PID).Path
 Set-Location -LiteralPath $RepoRoot
 $taskDoctor=& (Join-Path $PSScriptRoot '../doctor-windows.ps1') -Json -StateRoot $StateRoot|ConvertFrom-Json
 if($LASTEXITCODE -ne 0){throw 'native-machine-doctor-incomplete'}
 $taskCompile=& (Join-Path $PSScriptRoot 'compiler-smoke.ps1') -StateRoot $StateRoot|ConvertFrom-Json
 if($LASTEXITCODE -ne 0){throw 'native-arm64-compiler-probe-failed'}
 $taskRows=@{state='verified';packageIdentity='none';packageApiResult=$taskPackageCode;stages=$taskDoctor.stages;appReady=$taskDoctor.appReady;compiler=$taskCompile;node=(Get-Command node.exe).Source;git=(Get-Command git.exe).Source;repowise=(Get-Command repowise.exe).Source;at=[datetime]::UtcNow.ToString('o')}
}catch{$taskRows=@{state='failed';reason=$_.Exception.Message;at=[datetime]::UtcNow.ToString('o')}}
[IO.File]::WriteAllText($taskEvidence,($taskRows|ConvertTo-Json -Depth 12))
if($taskRows.state -ne 'verified'){exit 2}
