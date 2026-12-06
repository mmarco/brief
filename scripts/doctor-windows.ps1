param([switch]$Json,[string]$StateRoot=(Join-Path $env:USERPROFILE '.local/share/brief-dev'))
$ErrorActionPreference='Stop'
$taskLock=Get-Content -LiteralPath (Join-Path $PSScriptRoot '../resources/windows-dev-tools.lock.json') -Raw|ConvertFrom-Json
$taskManagedNode=Join-Path $StateRoot ('tools/node/'+($taskLock.tools|Where-Object id -eq node).version+'/node.exe')
$taskNode=Get-Command node.exe -ErrorAction SilentlyContinue
if(Test-Path -LiteralPath $taskManagedNode){$taskExe=$taskManagedNode}
elseif($taskNode){$taskExe=$taskNode.Source}
else{Write-Output '{"stages":{"tools":false},"appReady":false,"reason":"node-missing"}';exit 2}
$env:PWSH_EXE=(Get-Process -Id $PID).Path
& $taskExe (Join-Path $PSScriptRoot 'windows/readiness.cjs') $StateRoot
exit $LASTEXITCODE
