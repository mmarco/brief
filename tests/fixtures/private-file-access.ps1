param([string]$Path)
$ErrorActionPreference='Stop'
$allowed=@([Security.Principal.WindowsIdentity]::GetCurrent().User.Value,'S-1-5-18','S-1-5-32-544')
$foreign=@((Get-Acl -LiteralPath $Path).Access | Where-Object {
  $_.AccessControlType -eq 'Allow' -and
  $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin $allowed
})
($foreign.Count -eq 0) | ConvertTo-Json -Compress
