param([switch]$PlanOnly,[switch]$Resume,[switch]$IncludeIndexTools,[switch]$IncludeCompiler,[string]$ManifestPath=(Join-Path $PSScriptRoot '../resources/windows-dev-tools.lock.json'),[string]$StateRoot=(Join-Path $env:USERPROFILE '.local/share/brief-dev'))
$ErrorActionPreference='Stop'
$taskLock=Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
if ($PlanOnly) { @{ actions=@($taskLock.tools | Where-Object { -not $_.providedBy }); stateRoot=$StateRoot } | ConvertTo-Json -Depth 12; exit 0 }
[IO.Directory]::CreateDirectory($StateRoot) | Out-Null
$taskNodeSpec=$taskLock.tools|Where-Object id -eq node
& (Join-Path $PSScriptRoot 'windows/install-artifact.ps1') -Id node -ManifestPath $ManifestPath -StateRoot $StateRoot
if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
$taskNode=Join-Path $StateRoot ('tools/node/'+$taskNodeSpec.version+'/node.exe')
& $taskNode (Join-Path $PSScriptRoot 'windows/install-tools.cjs') ([IO.Path]::GetFullPath($ManifestPath)) $StateRoot (Get-Process -Id $PID).Path
if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
$taskDirs=@()
foreach($taskTool in $taskLock.tools) {
 if($taskTool.providedBy) { continue }
 $taskBin=Join-Path (Join-Path (Join-Path $StateRoot 'tools') $taskTool.id) $taskTool.version
 if($taskTool.id -eq 'python' -and $taskTool.fallback){$taskBin=Join-Path $StateRoot $taskTool.fallback.relativeRoot}
 $taskDirs += Split-Path (Join-Path $taskBin $taskTool.bin) -Parent
 if($taskTool.id -eq 'git') { $taskDirs += Join-Path $taskBin 'bin' }
 if($taskTool.id -eq 'python') { $taskDirs += Join-Path $taskBin 'Scripts' }
}
$taskOld=[Environment]::GetEnvironmentVariable('Path','User')
$taskUnique=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
$taskPathParts=@($taskDirs + @($taskOld -split ';')) | Where-Object { $_ -and $taskUnique.Add($_) }
[Environment]::SetEnvironmentVariable('Path',($taskPathParts -join ';'),'User')
$env:Path=($taskDirs -join ';')+';'+$env:Path
if($IncludeIndexTools){& (Join-Path $PSScriptRoot 'windows/setup-index-tools.ps1') -StateRoot $StateRoot;if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}}
if($IncludeCompiler){& (Join-Path $PSScriptRoot 'windows/setup-compiler.ps1') -StateRoot $StateRoot;if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}}
& (Join-Path $PSScriptRoot 'doctor-windows.ps1') -Json -StateRoot $StateRoot
exit $LASTEXITCODE
