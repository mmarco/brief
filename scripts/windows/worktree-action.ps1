param([ValidateSet('Doctor','Check','Test','Dev')][string]$Action='Doctor')
$ErrorActionPreference='Stop'
$taskLock=Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../resources/windows-dev-tools.lock.json') -Raw|ConvertFrom-Json
$taskRoot=Join-Path $env:USERPROFILE '.local/share/brief-dev'
$taskNode=Join-Path $taskRoot ('tools/node/'+($taskLock.tools|Where-Object id -eq node).version+'/node.exe')
$env:PWSH_EXE=(Get-Process -Id $PID).Path
& $taskNode (Join-Path $PSScriptRoot 'worktree-action.cjs') $Action
exit $LASTEXITCODE
