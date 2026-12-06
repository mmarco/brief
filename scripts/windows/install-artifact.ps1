param([Parameter(Mandatory)][string]$Id,[Parameter(Mandatory)][string]$ManifestPath,[Parameter(Mandatory)][string]$StateRoot)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'promote-directory.ps1')
$taskSpec=(Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json).tools | Where-Object id -eq $Id
if(-not $taskSpec -or $taskSpec.providedBy) { throw 'Unknown installable tool' }
$taskTarget=Join-Path (Join-Path (Join-Path $StateRoot 'tools') $Id) $taskSpec.version
$taskState=[IO.Path]::GetFullPath($StateRoot)
$taskTarget=[IO.Path]::GetFullPath($taskTarget)
if(-not $taskTarget.StartsWith($taskState+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'target-path-escape'}
$taskExe=Join-Path $taskTarget $taskSpec.bin
Repair-VerifiedDirectory -Target $taskTarget -StateRoot $StateRoot
function Test-ToolPayload([string]$Payload){
 foreach($taskPart in @($taskSpec)+@((Get-Content -LiteralPath $ManifestPath -Raw|ConvertFrom-Json).tools|Where-Object providedBy -eq $Id)){
  $taskFile=Join-Path $Payload $taskPart.bin
  if(-not(Test-Path -LiteralPath $taskFile)){return $false}
  try{
   if($taskFile.EndsWith('.js')){$taskOutput=& (Join-Path $Payload $taskSpec.bin) $taskFile --version 2>$null}else{$taskOutput=& $taskFile --version 2>$null}
   if($LASTEXITCODE -ne 0 -or (($taskOutput -join ' ') -replace '\.windows\.','.') -notmatch [regex]::Escape($taskPart.version)){return $false}
   if($taskPart.arch -in @('arm64','x64')){
    $taskBytes=[IO.File]::ReadAllBytes($taskFile);$taskPE=[BitConverter]::ToInt32($taskBytes,60);$taskMachine=[BitConverter]::ToUInt16($taskBytes,$taskPE+4)
    $taskExpected=if($taskPart.arch -eq 'arm64'){0xaa64}else{0x8664}
    if($taskMachine -ne $taskExpected){return $false}
   }
  }catch{return $false}
 }
 return $true
}
if(Test-ToolPayload $taskTarget){Write-Output "[setup] $Id already verified";exit 0}
$taskCache=Join-Path $StateRoot 'downloads'
[IO.Directory]::CreateDirectory($taskCache) | Out-Null
$taskArtifact=Join-Path $taskCache ([IO.Path]::GetFileName(([uri]$taskSpec.url).AbsolutePath))
if(-not (Test-Path -LiteralPath $taskArtifact)) {
 $taskPartial=$taskArtifact+'.partial'
 Invoke-WebRequest -Uri $taskSpec.url -OutFile $taskPartial
 Move-Item -LiteralPath $taskPartial -Destination $taskArtifact -Force
}
$taskHash=(Get-FileHash -LiteralPath $taskArtifact -Algorithm SHA256).Hash.ToLowerInvariant()
if(-not $taskSpec.sha256 -or $taskHash -ne $taskSpec.sha256.ToLowerInvariant()) { throw "hash-mismatch: $Id" }
if($taskSpec.publisher) {
 $taskSignature=Get-AuthenticodeSignature -LiteralPath $taskArtifact
 if($taskSignature.Status -ne 'Valid' -or $taskSignature.SignerCertificate.Subject -notlike "*$($taskSpec.publisher)*") {throw "signature-mismatch: $Id"}
}
if($taskSpec.format -in @('zip','sevenzip')) {
 $taskStage=$taskTarget+'.staging-'+[guid]::NewGuid().ToString('N')
 [IO.Directory]::CreateDirectory($taskStage) | Out-Null
 if($taskSpec.format -eq 'zip'){
 $taskZip=[IO.Compression.ZipFile]::OpenRead($taskArtifact)
 try { foreach($taskEntry in $taskZip.Entries) {
  $taskResolved=[IO.Path]::GetFullPath((Join-Path $taskStage $taskEntry.FullName))
  if(-not $taskResolved.StartsWith($taskStage+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) {throw 'archive-path-escape'}
 }} finally {$taskZip.Dispose()}
 Expand-Archive -LiteralPath $taskArtifact -DestinationPath $taskStage -Force
 }else{
 $taskExtract=Start-Process -FilePath $taskArtifact -ArgumentList @('-y',('-o'+[char]34+$taskStage+[char]34)) -Wait -PassThru -WindowStyle Hidden
 if($taskExtract.ExitCode -ne 0){throw 'archive-extraction-failed'}
 }
 $taskPayload=if($taskSpec.strip){Join-Path $taskStage $taskSpec.strip}else{$taskStage}
 if(-not(Test-Path -LiteralPath (Join-Path $taskPayload $taskSpec.bin))) {throw "missing-executable: $Id"}
 if(-not(Test-ToolPayload $taskPayload)){throw 'candidate-verification-failed'}
 [IO.Directory]::CreateDirectory((Split-Path $taskTarget -Parent)) | Out-Null
 Move-VerifiedDirectory -Candidate $taskPayload -Target $taskTarget -StateRoot $StateRoot
} else {
 [IO.Directory]::CreateDirectory((Split-Path $taskTarget -Parent)) | Out-Null
 $taskArgs=if($taskSpec.format -eq 'python') { @('/quiet','InstallAllUsers=0','Include_launcher=0','Include_test=0','PrependPath=0',('TargetDir="'+$taskTarget+'"')) }
 elseif($taskSpec.format -eq 'sevenzip') { @('-y',('-o'+[char]34+$taskTarget+[char]34)) }
 elseif($taskSpec.format -eq 'inno') { @('/VERYSILENT','/CURRENTUSER','/NORESTART','/NOCANCEL','/SP-',('/DIR="'+$taskTarget+'"')) }
 else {throw 'unsupported-installer'}
 $taskProcess=Start-Process -FilePath $taskArtifact -ArgumentList $taskArgs -PassThru -Wait -WindowStyle Hidden
 if($taskProcess.ExitCode -eq 3010) {Write-Output "[setup] $Id requires restart";exit 3}
 if($taskProcess.ExitCode -ne 0) {throw "installer-failed: $Id exit $($taskProcess.ExitCode)"}
}
$taskVersion= & $taskExe --version
if($LASTEXITCODE -ne 0 -or (($taskVersion -join ' ') -replace '\.windows\.','.') -notmatch [regex]::Escape($taskSpec.version)) {throw "postinstall-verification-failed: $Id"}
@{ id=$Id;version=$taskSpec.version;sha256=$taskHash;path=$taskExe;verifiedAt=[datetime]::UtcNow.ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $taskTarget 'brief-verified.json') -Encoding utf8
Write-Output "[setup] $Id installed and verified"
exit 0
