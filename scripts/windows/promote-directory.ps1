function Move-DirectoryWithRetry {
 param([string]$From,[string]$To,[scriptblock]$Move={param($A,$B) [IO.Directory]::Move($A,$B)},[scriptblock]$Wait={param($Milliseconds) Start-Sleep -Milliseconds $Milliseconds})
 for($taskAttempt=0;;$taskAttempt++){
  try{& $Move $From $To;return}catch{
   $taskCause=$_.Exception
   if($taskCause.InnerException){$taskCause=$taskCause.InnerException}
   if($taskAttempt -ge 6 -or ($taskCause -isnot [IO.IOException] -and $taskCause -isnot [UnauthorizedAccessException])){throw}
   & $Wait ([int](100*[math]::Pow(2,$taskAttempt)))
  }
 }
}
function Assert-OwnedDirectoryPath {
 param([string]$Path,[string]$StateRoot)
 $taskFull=[IO.Path]::GetFullPath($Path)
 $taskBase=[IO.Path]::GetFullPath($StateRoot).TrimEnd([IO.Path]::DirectorySeparatorChar)
 if(-not $taskFull.StartsWith($taskBase+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'promotion-path-escape'}
 return $taskFull
}
function Repair-VerifiedDirectory {
 param([string]$Target,[string]$StateRoot)
 $taskTarget=Assert-OwnedDirectoryPath $Target $StateRoot
 $taskJournal=$taskTarget+'.promotion.json'
 if(-not(Test-Path -LiteralPath $taskJournal)){return}
 $taskHeld=Get-Content -LiteralPath $taskJournal -Raw|ConvertFrom-Json
 if([IO.Path]::GetFullPath($taskHeld.target) -ne $taskTarget){throw 'promotion-journal-target-mismatch'}
 $taskBackup=Assert-OwnedDirectoryPath $taskHeld.backup $StateRoot
 if(-not $taskBackup.StartsWith($taskTarget+'.previous-',[StringComparison]::OrdinalIgnoreCase)){throw 'promotion-journal-backup-mismatch'}
 if(-not(Test-Path -LiteralPath $taskTarget)){
  if(-not(Test-Path -LiteralPath $taskBackup)){throw 'promotion-recovery-unavailable'}
  Move-DirectoryWithRetry $taskBackup $taskTarget
 }
 [IO.File]::Delete($taskJournal)
}
function Move-VerifiedDirectory {
 param([string]$Candidate,[string]$Target,[string]$StateRoot,[scriptblock]$Move={param($From,$To) Move-DirectoryWithRetry $From $To})
 $taskTarget=Assert-OwnedDirectoryPath $Target $StateRoot
 $taskCandidate=Assert-OwnedDirectoryPath $Candidate $StateRoot
 Repair-VerifiedDirectory $taskTarget $StateRoot
 if(-not(Test-Path -LiteralPath $taskTarget)){& $Move $taskCandidate $taskTarget;return}
 $taskBackup=$taskTarget+'.previous-'+[guid]::NewGuid().ToString('N')
 $taskJournal=$taskTarget+'.promotion.json'
 $taskTemporary=$taskJournal+'.tmp'
 @{target=$taskTarget;backup=$taskBackup;candidate=$taskCandidate}|ConvertTo-Json|Set-Content -LiteralPath $taskTemporary
 [IO.File]::Move($taskTemporary,$taskJournal,$true)
 try{
  & $Move $taskTarget $taskBackup
  & $Move $taskCandidate $taskTarget
  [IO.File]::Delete($taskJournal)
 }catch{
  if(-not(Test-Path -LiteralPath $taskTarget) -and (Test-Path -LiteralPath $taskBackup)){& $Move $taskBackup $taskTarget}
  if(Test-Path -LiteralPath $taskTarget){[IO.File]::Delete($taskJournal)}
  throw
 }
}
