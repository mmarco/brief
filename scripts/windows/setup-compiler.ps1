param([switch]$ProbeOnly,[string]$StateRoot=(Join-Path $env:USERPROFILE '.local/share/brief-dev'))
$ErrorActionPreference='Stop'
$taskLock=(Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../resources/windows-dev-tools.lock.json') -Raw|ConvertFrom-Json).compiler
$taskRequired=@('Microsoft.VisualStudio.Workload.VCTools','Microsoft.VisualStudio.Component.VC.Tools.ARM64','Microsoft.VisualStudio.Component.VC.ATL.ARM64',$taskLock.sdkComponent)
$taskVswhere=Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$taskInstances=if(Test-Path -LiteralPath $taskVswhere){& $taskVswhere -products '*' -requires $taskRequired -format json|ConvertFrom-Json}else{@()}
$taskInstance=@($taskInstances|Where-Object isComplete|Select-Object -First 1)
if($taskInstance.Count -eq 0){
 if($ProbeOnly){@{state='missing';components=$taskRequired}|ConvertTo-Json;exit 2}
 $taskInstaller=Join-Path $StateRoot 'downloads/vs_BuildTools.exe'
 [IO.Directory]::CreateDirectory((Split-Path $taskInstaller -Parent))|Out-Null
 if(-not(Test-Path -LiteralPath $taskInstaller)){Invoke-WebRequest -Uri $taskLock.url -OutFile $taskInstaller}
 if((Get-FileHash -LiteralPath $taskInstaller).Hash.ToLowerInvariant() -ne $taskLock.sha256){throw 'compiler-installer-hash-mismatch'}
 $taskArgs=@('--quiet','--wait','--norestart','--nocache','--installPath',('"'+(Join-Path $StateRoot 'BuildTools')+'"'))
 foreach($taskComponent in $taskRequired){$taskArgs+=@('--add',$taskComponent)}
 $taskArgs+='--includeRecommended'
 $taskProcess=Start-Process -FilePath $taskInstaller -ArgumentList $taskArgs -Wait -PassThru -WindowStyle Hidden
 if($taskProcess.ExitCode -ne 0){@{state='blocked';reason='installer-restart-or-failure';exitCode=$taskProcess.ExitCode}|ConvertTo-Json;exit 3}
 $taskInstances=& $taskVswhere -products '*' -requires $taskRequired -format json|ConvertFrom-Json
 $taskInstance=@($taskInstances|Where-Object isComplete|Select-Object -First 1)
 if($taskInstance.Count -eq 0){throw 'compiler-components-not-ready'}
}
$taskInstall=$taskInstance[0].resolvedInstallationPath
if(-not $taskInstall){$taskInstall=$taskInstance[0].installationPath}
$taskLocator=Join-Path $StateRoot 'compiler-location.json'
if(Test-Path -LiteralPath $taskLocator){
 $taskSaved=Get-Content -LiteralPath $taskLocator -Raw|ConvertFrom-Json
 if($taskSaved.instanceId -eq $taskInstance[0].instanceId -and (Test-Path -LiteralPath $taskSaved.installationPath)){$taskInstall=$taskSaved.installationPath}
}
$taskVersion=$taskInstance[0].catalog.productDisplayVersion
if($taskInstance[0].isRebootRequired){@{state='blocked';reason='restart-required';targetArch='arm64'}|ConvertTo-Json;exit 3}
if($taskVersion -ne $taskLock.version){@{state='incompatible';reason='compiler-version-mismatch';version=$taskVersion;expected=$taskLock.version}|ConvertTo-Json;exit 2}
$taskSdkRoot=Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10'
$taskHeader=Join-Path $taskSdkRoot ('Include/'+$taskLock.sdkVersion+'/um/Windows.h')
$taskLibrary=Join-Path $taskSdkRoot ('Lib/'+$taskLock.sdkVersion+'/um/arm64/kernel32.lib')
if(-not(Test-Path -LiteralPath $taskHeader) -or -not(Test-Path -LiteralPath $taskLibrary)){@{state='incompatible';reason='sdk-files-missing'}|ConvertTo-Json;exit 2}
$taskCl=Get-ChildItem -LiteralPath (Join-Path $taskInstall 'VC/Tools/MSVC') -Directory|Sort-Object Name -Descending|ForEach-Object{Join-Path $_.FullName 'bin/Hostarm64/arm64/cl.exe'}|Where-Object{Test-Path -LiteralPath $_}|Select-Object -First 1
if(-not $taskCl){throw 'native-arm64-compiler-missing'}
if(-not $ProbeOnly){
 [IO.Directory]::CreateDirectory($StateRoot)|Out-Null
 [IO.File]::WriteAllText($taskLocator,(@{instanceId=$taskInstance[0].instanceId;installationPath=$taskInstall}|ConvertTo-Json))
}
@{state='installed';installationPath=$taskInstall;version=$taskVersion;installationVersion=$taskInstance[0].installationVersion;components=$taskRequired;targetArch='arm64';compiler=$taskCl;sdk=@{state='installed';version=$taskLock.sdkVersion;component=$taskLock.sdkComponent;header=$taskHeader;arm64Library=$taskLibrary}}|ConvertTo-Json -Depth 5
exit 0
