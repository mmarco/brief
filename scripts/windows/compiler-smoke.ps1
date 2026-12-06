param([string]$StateRoot=(Join-Path $env:USERPROFILE '.local/share/brief-dev'))
$ErrorActionPreference='Stop'
$taskReport=& (Join-Path $PSScriptRoot 'setup-compiler.ps1') -ProbeOnly -StateRoot $StateRoot|ConvertFrom-Json
if($LASTEXITCODE -ne 0 -or $taskReport.state -ne 'installed'){throw 'compiler-not-ready'}
[IO.Directory]::CreateDirectory($StateRoot)|Out-Null
$taskConfig=Join-Path $StateRoot ('compiler-probe-'+[guid]::NewGuid().ToString('N')+'.json')
[IO.File]::WriteAllText($taskConfig,($taskReport|ConvertTo-Json -Depth 8))
$taskLock=Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../resources/windows-dev-tools.lock.json') -Raw|ConvertFrom-Json
$taskRelative='tools/node/'+($taskLock.tools|Where-Object id -eq node).version+'/node.exe'
$taskNode=Join-Path $StateRoot $taskRelative
if(-not(Test-Path -LiteralPath $taskNode)){$taskNode=Join-Path (Join-Path $env:USERPROFILE '.local/share/brief-dev') $taskRelative}
& $taskNode (Join-Path $PSScriptRoot 'compiler-smoke.cjs') $taskConfig $StateRoot
exit $LASTEXITCODE
