param([Parameter(Mandatory)][string]$ManifestPath,[Parameter(Mandatory)][string]$StateRoot)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'promote-directory.ps1')
$taskSpec=(Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json).tools | Where-Object id -eq 'python'
$taskFallback=$taskSpec.fallback
if(-not $taskFallback.sha256 -or $taskFallback.architecture -ne 'x64'){throw 'unapproved-tooling-fallback'}
$taskRoot=[IO.Path]::GetFullPath($StateRoot)
$taskTarget=[IO.Path]::GetFullPath((Join-Path $taskRoot $taskFallback.relativeRoot))
if(-not $taskTarget.StartsWith($taskRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'target-path-escape'}
Repair-VerifiedDirectory -Target $taskTarget -StateRoot $StateRoot
$taskExe=Join-Path $taskTarget 'python.exe'
if(Test-Path -LiteralPath $taskExe){
 $taskOutput=& $taskExe -c "import platform,struct,sys; f=open(sys.executable,'rb'); f.seek(60); p=struct.unpack('<I',f.read(4))[0]; f.seek(p+4); print(platform.python_version(), hex(struct.unpack('<H',f.read(2))[0]))"
 if($LASTEXITCODE -eq 0 -and $taskOutput -eq ($taskSpec.version+' 0x8664')){Write-Output '[setup] python isolated x64 tooling fallback verified';exit 0}
}
$taskCache=Join-Path $taskRoot 'downloads'
[IO.Directory]::CreateDirectory($taskCache) | Out-Null
$taskArtifact=Join-Path $taskCache 'python-3.12.10-x64-standalone.tar.gz'
if(-not(Test-Path -LiteralPath $taskArtifact)){Invoke-WebRequest -Uri $taskFallback.provenance -OutFile ($taskArtifact+'.partial');Move-Item -LiteralPath ($taskArtifact+'.partial') -Destination $taskArtifact}
if((Get-FileHash -LiteralPath $taskArtifact).Hash.ToLowerInvariant() -ne $taskFallback.sha256){throw 'python-fallback-hash-mismatch'}
$taskStage=$taskTarget+'.staging-'+[guid]::NewGuid().ToString('N')
[IO.Directory]::CreateDirectory($taskStage)|Out-Null
$taskEntries=& tar.exe -tzf $taskArtifact
if($LASTEXITCODE -ne 0){throw 'python-fallback-archive-invalid'}
foreach($taskEntry in $taskEntries){
 $taskPath=[IO.Path]::GetFullPath((Join-Path $taskStage $taskEntry))
 if(-not $taskPath.StartsWith($taskStage+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'archive-path-escape'}
}
& tar.exe -xzf $taskArtifact -C $taskStage
if($LASTEXITCODE -ne 0){throw 'python-fallback-extraction-failed'}
$taskPayload=Join-Path $taskStage $taskFallback.strip
$taskOutput=& (Join-Path $taskPayload 'python.exe') -c "import platform,struct,sys; f=open(sys.executable,'rb'); f.seek(60); p=struct.unpack('<I',f.read(4))[0]; f.seek(p+4); print(platform.python_version(), hex(struct.unpack('<H',f.read(2))[0]))"
if($LASTEXITCODE -ne 0 -or $taskOutput -ne ($taskSpec.version+' 0x8664')){throw 'python-fallback-verification-failed'}
Move-VerifiedDirectory -Candidate $taskPayload -Target $taskTarget -StateRoot $StateRoot
Write-Output '[setup] python isolated x64 tooling fallback installed; application target remains ARM64'
