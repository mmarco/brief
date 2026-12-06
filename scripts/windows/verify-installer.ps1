param(
 [Parameter(Mandatory)][string]$Installer,
 [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$ExpectedSha256,
 [Parameter(Mandatory)][string]$NodeExe,
 [Parameter(Mandatory)][string]$EvidencePath,
 [string]$PreviousInstaller,
 [string]$PreviousSha256
)
$ErrorActionPreference='Stop'
if(-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'Arm64'){throw 'Native Windows ARM64 required'}
function Get-BriefInstallation {
 @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*') |
 ForEach-Object {Get-ItemProperty -Path $_ -ErrorAction SilentlyContinue} |
 Where-Object {$_.DisplayName -like 'Brief*'} | Select-Object PSChildName,DisplayVersion,InstallLocation,UninstallString
}
function Verified-Installer([string]$File,[string]$Hash) {
 $resolved=(Resolve-Path -LiteralPath $File).ProviderPath
 if($Hash -notmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $resolved -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Hash){throw 'Installer hash mismatch'}
 if((Get-AuthenticodeSignature -LiteralPath $resolved).Status -ne 'NotSigned'){throw 'Expected a local unsigned test candidate'}
 return $resolved
}
$installerPath=Verified-Installer $Installer $ExpectedSha256
$nodePath=(Resolve-Path -LiteralPath $NodeExe).ProviderPath
$previousInstallerPath=$null
if([bool]$PreviousInstaller -ne [bool]$PreviousSha256){throw 'Provide both previous fixture installer and hash'}
if($PreviousInstaller){$previousInstallerPath=Verified-Installer $PreviousInstaller $PreviousSha256}
if(@(Get-BriefInstallation).Count){throw 'Existing Brief installation: preserve it; use another Windows test user'}
if(Get-Process -Name Brief -ErrorAction SilentlyContinue){throw 'A Brief process is already active'}
$ownedToken=[Guid]::NewGuid().ToString('N')
$tempBase=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$ownedRoot=Join-Path $tempBase ('brief-installer-owned-'+$ownedToken+' Ω &')
$installTarget=Join-Path $ownedRoot 'Installed Brief Ω &'
$retainedProfile=Join-Path $ownedRoot 'owned-retained-profile'
New-Item -ItemType Directory -Path $ownedRoot,$retainedProfile | Out-Null
$ownerFile=Join-Path $ownedRoot '.brief-installer-owner'
[IO.File]::WriteAllText($ownerFile,$ownedToken)
$sentinel=Join-Path $retainedProfile 'preserved-private-state.bin'
[IO.File]::WriteAllBytes($sentinel,[Text.Encoding]::UTF8.GetBytes('owned profile Ω & '+$ownedToken))
$sentinelHash=(Get-FileHash -LiteralPath $sentinel -Algorithm SHA256).Hash
$evidence=[ordered]@{
 schema=1;target='win32-arm64';installerSha256=$ExpectedSha256;previousInstallerSha256=$PreviousSha256
 signed=$false;normalProfileTouched=$false;existingInstallation=$false;ownedRoot=$ownedRoot;steps=@();complete=$false
}
function Save-Evidence {
 [IO.File]::WriteAllText([IO.Path]::GetFullPath($EvidencePath),($evidence|ConvertTo-Json -Depth 10))
}
function Check-OwnedRoot {
 $absolute=(Resolve-Path -LiteralPath $ownedRoot).ProviderPath
 if(-not $absolute.StartsWith($tempBase+'\',[StringComparison]::OrdinalIgnoreCase) -or $absolute -eq $tempBase -or (Get-Item -LiteralPath $absolute).LinkType -or [IO.File]::ReadAllText($ownerFile) -ne $ownedToken){throw 'Owned installer root verification failed; preserve files'}
}
function Run-Installer {
 param([string]$Candidate=$installerPath,[string]$Hash=$ExpectedSha256)
 Check-OwnedRoot
 $null=Verified-Installer $Candidate $Hash
 $process=Start-Process -FilePath $Candidate -ArgumentList ('/S /D='+$installTarget) -WindowStyle Hidden -Wait -PassThru
 if($process.ExitCode -ne 0){throw ('Installer exited '+$process.ExitCode)}
 $rows=@(Get-BriefInstallation)
 if($rows.Count -ne 1 -or -not (Test-Path -LiteralPath (Join-Path $installTarget 'Brief.exe'))){throw 'Owned installer layout/registration missing'}
 if(-not $rows[0].UninstallString.Contains($installTarget)){throw 'Installation registered another directory; preserve evidence'}
 $integrity=& $nodePath -e 'const p=require("./scripts/windows/package-resources.cjs");const path=require("node:path");const root=process.argv[1];const verified=p.verifyWindowsResources(path.join(root,"resources"));p.requireArm64PE(path.join(root,"Brief.exe"));for(const file of ["brief-windows-file-facts/build/file-facts.node","brief-windows-process-host/build/owned-process.exe","brief-sqlite-vec-win32-arm64/build/vec0.dll"])p.requireArm64PE(path.join(root,"resources/app.asar.unpacked/node_modules",file));console.log(JSON.stringify({verified:verified.length}))' $installTarget
 if($LASTEXITCODE -ne 0){throw 'Installed resource integrity failed'}
 $count=($integrity|ConvertFrom-Json).verified
 if($count -lt 420){throw 'Installed integrity report incomplete'}
 $evidence.installedVerifiedResourceFiles=$count

}
function Check-RetainedProfile {
 if((Get-FileHash -LiteralPath $sentinel -Algorithm SHA256).Hash -ne $sentinelHash){throw 'Owned profile bytes changed'}
}
function Installed-Smoke {
 & $nodePath 'node_modules/@playwright/test/cli.js' test 'e2e/windows-packaged-smoke.spec.ts' 'e2e/windows-packaged-pdf.spec.ts' '--project=gate' '--workers=1'
 if($LASTEXITCODE -ne 0){throw 'Installed native/app smoke failed'}
}
$previousPackage=$env:BRIEF_PACKAGED_TEST_DIR
$settled=$false
try {
 if($previousInstallerPath){Run-Installer $previousInstallerPath $PreviousSha256}else{Run-Installer}
 $initialVersion=@(Get-BriefInstallation)[0].DisplayVersion
 $evidence.steps+=@{operation='install';version=$initialVersion;qaPreviousRegistrationFixture=[bool]$previousInstallerPath;exitCode=0;at=[DateTime]::UtcNow.ToString('o')}
 Save-Evidence
 $env:BRIEF_PACKAGED_TEST_DIR=$installTarget
 Installed-Smoke
 $evidence.steps+=@{operation='installed-native-and-reader-smoke';exitCode=0;at=[DateTime]::UtcNow.ToString('o')}
 Run-Installer
 $updatedVersion=@(Get-BriefInstallation)[0].DisplayVersion
 $expectedVersion=(Get-Content -LiteralPath 'package.json' -Raw|ConvertFrom-Json).version
 if($updatedVersion -ne $expectedVersion -or ($previousInstallerPath -and $initialVersion -eq $updatedVersion)){throw 'Upgrade registration did not advance to candidate version'}
 Check-RetainedProfile
 $operation=if($previousInstallerPath){'version-upgrade'}else{'install-over-same-version'}
 $evidence.steps+=@{operation=$operation;fromVersion=$initialVersion;toVersion=$updatedVersion;exitCode=0;profileBytesUnchanged=$true;at=[DateTime]::UtcNow.ToString('o')}
 Save-Evidence
 Installed-Smoke
 $evidence.steps+=@{operation='reinstalled-native-and-reader-smoke';exitCode=0;at=[DateTime]::UtcNow.ToString('o')}
 $uninstaller=Join-Path $installTarget 'Uninstall Brief.exe'
 if(-not (Test-Path -LiteralPath $uninstaller)){throw 'Owned uninstaller missing'}
 Check-OwnedRoot
 $process=Start-Process -FilePath $uninstaller -ArgumentList '/currentuser /S' -WindowStyle Hidden -Wait -PassThru
 if($process.ExitCode -ne 0){throw ('Uninstaller exited '+$process.ExitCode)}
 if((Test-Path -LiteralPath (Join-Path $installTarget 'Brief.exe')) -or @(Get-BriefInstallation).Count){throw 'Uninstall did not remove owned app/registration'}
 Check-RetainedProfile
 $evidence.steps+=@{operation='uninstall';exitCode=0;profileBytesUnchanged=$true;registrationRemoved=$true;at=[DateTime]::UtcNow.ToString('o')}
 $evidence.complete=$true
 $evidence.profileCoverage='Owned custom profile sentinel; normal profile untouched. Previous fixture changes installer registration using the current app payload; schema migration is not tested.'
 $settled=$true
} finally {
 $env:BRIEF_PACKAGED_TEST_DIR=$previousPackage
 Save-Evidence
 if($settled){Check-OwnedRoot;Remove-Item -LiteralPath $ownedRoot -Recurse -Force}
}
