param([ValidateSet('IndexesOnly','Full')][string]$Mode='IndexesOnly',[string]$Root=$PWD.Path,[string]$StateRoot=(Join-Path $env:USERPROFILE '.local/share/brief-dev'))
$ErrorActionPreference='Stop'
$taskLock=Get-Content -LiteralPath (Join-Path $PSScriptRoot '../resources/windows-dev-tools.lock.json') -Raw|ConvertFrom-Json
$taskNode=Join-Path $StateRoot ('tools/node/'+($taskLock.tools|Where-Object id -eq node).version+'/node.exe')
$taskGit=Join-Path $StateRoot ('tools/git/'+($taskLock.tools|Where-Object id -eq git).version+'/cmd')
$env:BRIEF_INDEX_TOOL_BIN=Join-Path $StateRoot 'bin'
$env:Path=$taskGit+';'+$env:BRIEF_INDEX_TOOL_BIN+';'+$env:Path
$env:PWSH_EXE=(Get-Process -Id $PID).Path
if($Mode -eq 'Full'){
 & $taskNode (Join-Path $PSScriptRoot 'windows/worktree-install.cjs') $Root $StateRoot
 exit $LASTEXITCODE
}
$taskRuntime=Join-Path (Join-Path $env:USERPROFILE '.local/share/brief-dev') 'index-runtime'
[IO.Directory]::CreateDirectory($taskRuntime)|Out-Null
$taskRefresh=Join-Path $env:USERPROFILE '.local/bin/agent-index-refresh.ps1'
$taskConfig=Join-Path $taskRuntime ('runtime-'+[guid]::NewGuid().ToString('N')+'.json')
[IO.File]::WriteAllText($taskConfig,(@{node=$taskNode;toolBin=(Join-Path $StateRoot 'bin')}|ConvertTo-Json))
try{
 & $taskNode (Join-Path $PSScriptRoot 'windows/publish-runtime.cjs') (Join-Path $PSScriptRoot 'windows/worktree-index.cjs') (Join-Path $taskRuntime 'worktree-index.cjs') (Join-Path $PSScriptRoot 'agent-index-refresh.ps1') $taskRefresh $taskConfig (Join-Path $taskRuntime 'runtime.json')
 if($LASTEXITCODE -ne 0){throw 'runtime-publication-failed'}
}finally{[IO.File]::Delete($taskConfig)}
$taskPwsh=(Get-Process -Id $PID).Path
& $taskNode -e "const m=require(process.argv[1]);m.installHooks(m.resolveWorktree(process.argv[2]),process.argv[3],process.argv[4]);" (Join-Path $taskRuntime 'worktree-index.cjs') $Root $taskRefresh $taskPwsh
if($LASTEXITCODE -ne 0){throw 'worktree-hooks-failed'}
$taskIndexMode=if(Test-Path -LiteralPath (Join-Path $Root '.repowise/state.json')){'--refresh'}else{'--init'}
& $taskNode (Join-Path $taskRuntime 'worktree-index.cjs') $taskIndexMode $Root --wait
if($LASTEXITCODE -ne 0){throw 'worktree-index-failed'}
& $taskNode -e "const fs=require('fs');const p=require('path');const s=require(process.argv[1]);const w=require(process.argv[2]);const m=require(process.argv[3]);const c=w.resolveWorktree(process.argv[4]);const audit=s.auditSkills(s.defaultRoots(c.root));const r={...m.setupReport('IndexesOnly',{index:true,skills:audit.missing.length===0}),root:c.root,head:c.head,at:new Date().toISOString(),skillAudit:audit};fs.writeFileSync(p.join(c.gitDir,'brief-readiness.json'),JSON.stringify(r,null,2));console.log(JSON.stringify(r,null,2));if(audit.missing.length)process.exitCode=2;" (Join-Path $PSScriptRoot 'windows/skills.cjs') (Join-Path $taskRuntime 'worktree-index.cjs') (Join-Path $PSScriptRoot 'windows/worktree-setup.cjs') $Root
exit $LASTEXITCODE
