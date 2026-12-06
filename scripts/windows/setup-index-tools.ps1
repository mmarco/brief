param([string]$StateRoot=(Join-Path $env:USERPROFILE '.local/share/brief-dev'),[string]$CodexConfig=(Join-Path $env:USERPROFILE '.codex/config.toml'))
$ErrorActionPreference='Stop'
$taskLock=Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../resources/windows-dev-tools.lock.json') -Raw|ConvertFrom-Json
$taskNode=Join-Path $StateRoot ('tools/node/'+($taskLock.tools|Where-Object id -eq node).version+'/node.exe')
$taskNpm=Join-Path (Split-Path $taskNode) 'node_modules/npm/bin/npm-cli.js'
$taskUv=Join-Path $StateRoot ('tools/uv/'+($taskLock.tools|Where-Object id -eq uv).version+'/uv.exe')
$taskPython=Join-Path $StateRoot (($taskLock.tools|Where-Object id -eq python).fallback.relativeRoot+'/python.exe')
$env:UV_TOOL_DIR=Join-Path $StateRoot 'python-tools'
$env:UV_TOOL_BIN_DIR=Join-Path $StateRoot 'bin'
$env:UV_CACHE_DIR=Join-Path $StateRoot 'uv-cache'
$env:Path=(Split-Path $taskNode)+';'+$env:Path
foreach($taskPrivacy in @{REPOWISE_TELEMETRY='false';JCODEMUNCH_SHARE_SAVINGS='false';JCODEMUNCH_MAX_FOLDER_FILES='10000';OPENSPEC_TELEMETRY='0'}.GetEnumerator()){[Environment]::SetEnvironmentVariable($taskPrivacy.Key,$taskPrivacy.Value,'User')}
$taskOpenSpec=Join-Path $StateRoot ('tools/openspec/'+$taskLock.packages.openspec)
$taskPackage=Join-Path $taskOpenSpec 'node_modules/@fission-ai/openspec/package.json'
if(-not(Test-Path -LiteralPath $taskPackage) -or (Get-Content -LiteralPath $taskPackage -Raw|ConvertFrom-Json).version -ne $taskLock.packages.openspec){
 & $taskNode $taskNpm install --prefix $taskOpenSpec --no-audit --no-fund ('@fission-ai/openspec@'+$taskLock.packages.openspec)
 if($LASTEXITCODE -ne 0){throw 'openspec-install-failed'}
}
$env:OPENSPEC_TELEMETRY='0'
& $taskNode (Join-Path $taskOpenSpec 'node_modules/@fission-ai/openspec/bin/openspec.js') config set telemetry.enabled false
if($LASTEXITCODE -ne 0){throw 'openspec-telemetry-disable-failed'}
foreach($taskId in @('repowise','jcodemunch')){
 $taskPackageId=if($taskId -eq 'jcodemunch'){'jcodemunch-mcp'}else{$taskId}
 $taskReplace=@()
 if(-not(Test-Path -LiteralPath (Join-Path $env:UV_TOOL_BIN_DIR ($taskPackageId+'.exe')))){$taskReplace+= '--force'}
 & $taskUv tool install @taskReplace --python $taskPython ($taskPackageId+'=='+$taskLock.packages.$taskId)
 if($LASTEXITCODE -ne 0){throw ('index-tool-install-failed:'+ $taskId)}
}
& (Join-Path $env:UV_TOOL_BIN_DIR 'repowise.exe') telemetry disable
if($LASTEXITCODE -ne 0){throw 'telemetry-disable-failed'}
& (Join-Path $env:UV_TOOL_BIN_DIR 'jcodemunch-mcp.exe') init --client none --minimal --no-share-savings --yes
if($LASTEXITCODE -ne 0){throw 'minimal-index-config-failed'}
$taskConfigEnv=Join-Path $StateRoot 'config-env'
if(-not(Test-Path -LiteralPath (Join-Path $taskConfigEnv 'Scripts/python.exe'))){
 & $taskUv venv --python $taskPython $taskConfigEnv
 if($LASTEXITCODE -ne 0){throw 'config-env-failed'}
}
$taskConfigPython=Join-Path $taskConfigEnv 'Scripts/python.exe'
& $taskUv pip install --python $taskConfigPython ('tomlkit=='+$taskLock.packages.tomlkit)
if($LASTEXITCODE -ne 0){throw 'toml-parser-install-failed'}
$taskEntries=Join-Path $StateRoot 'mcp-entries.json'
& $taskNode -e "const fs=require('fs'); const m=require(process.argv[1]); const p=require('path');fs.writeFileSync(process.argv[2],JSON.stringify(m.mcpServers({repowise:p.join(process.env.UV_TOOL_BIN_DIR,'repowise.exe'),jcodemunch:p.join(process.env.UV_TOOL_BIN_DIR,'jcodemunch-mcp.exe')})));" (Join-Path $PSScriptRoot 'index-tools.cjs') $taskEntries
if($LASTEXITCODE -ne 0){throw 'mcp-entry-generation-failed'}
& $taskConfigPython (Join-Path $PSScriptRoot 'mcp_config.py') $CodexConfig $taskEntries
if($LASTEXITCODE -ne 0){throw 'mcp-config-merge-failed'}
$taskDirs=@($env:UV_TOOL_BIN_DIR,(Join-Path $taskOpenSpec 'node_modules/.bin'))
$taskUnique=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$taskUserPath=@($taskDirs+@([Environment]::GetEnvironmentVariable('Path','User') -split ';'))|Where-Object{$_ -and $taskUnique.Add($_)}
[Environment]::SetEnvironmentVariable('Path',($taskUserPath -join ';'),'User')
Write-Output '[setup] pinned index tools and MCP configuration ready; reconnect servers if needed'
