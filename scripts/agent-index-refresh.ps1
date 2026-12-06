param([string]$Hook='manual')
$ErrorActionPreference='Stop'
try{
 $env:PWSH_EXE=(Get-Process -Id $PID).Path
 $taskRoot=Join-Path $env:USERPROFILE '.local/share/brief-dev'
 $taskRuntime=Join-Path $taskRoot 'index-runtime'
 $taskConfig=Get-Content -LiteralPath (Join-Path $taskRuntime 'runtime.json') -Raw|ConvertFrom-Json
 $env:BRIEF_INDEX_TOOL_BIN=$taskConfig.toolBin
 & $taskConfig.node (Join-Path $taskRuntime 'worktree-index.cjs') --hook $PWD.Path
 if($LASTEXITCODE -ne 0){Write-Warning 'brief-index-refresh-failed'}
}catch{Write-Warning 'brief-index-refresh-failed'}
exit 0
