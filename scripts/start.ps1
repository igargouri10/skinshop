param([int]$Port = 5080)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
& (Join-Path $PSScriptRoot 'setup-local.ps1')
$localSettings = Get-Content -LiteralPath (Join-Path $projectRoot '.tooling/local-development.json') -Raw | ConvertFrom-Json
$env:ConnectionStrings__SkinShop = "Host=127.0.0.1;Port=$($localSettings.databasePort);Database=$($localSettings.databaseName);Username=$($localSettings.databaseUser);Password=$($localSettings.databasePassword)"
$env:SkinShop__AdminEmail = $localSettings.adminEmail
$env:SkinShop__AdminPassword = $localSettings.adminPassword
$env:SkinShop__DataProtectionPath = Join-Path $projectRoot '.tooling/data-protection-keys'
$env:SkinShop__AccountMailMode = 'local'
$env:SkinShop__AccountMailDirectory = Join-Path $projectRoot '.tooling/account-mail'
$env:SkinShop__PublicBaseUrl = "http://127.0.0.1:$Port"
$localSdk = Join-Path $projectRoot '.tooling/dotnet/dotnet.exe'
$sdkExe = if (Test-Path -LiteralPath $localSdk) { $localSdk } else { (Get-Command dotnet -ErrorAction Stop).Source }
$env:DOTNET_CLI_HOME = Join-Path $projectRoot '.tooling/cli-home'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_GENERATE_ASPNET_CERTIFICATE = 'false'
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
$env:ASPNETCORE_ENVIRONMENT = 'Development'
& npm.cmd run build:web
if ($LASTEXITCODE -ne 0) { throw 'Web build failed. Run npm.cmd ci --ignore-scripts first.' }
& $sdkExe restore 'src/SkinShop.Api' --configfile 'NuGet.Config' --locked-mode
if ($LASTEXITCODE -ne 0) { throw 'API restore failed.' }
& $sdkExe build 'src/SkinShop.Api' --no-restore
if ($LASTEXITCODE -ne 0) { throw 'API build failed.' }
Write-Output "Storefront: http://127.0.0.1:$Port/   Administration: http://127.0.0.1:$Port/admin/"
try {
  & $sdkExe run --project 'src/SkinShop.Api' --no-build --no-restore --urls "http://127.0.0.1:$Port"
  if ($LASTEXITCODE -ne 0) { throw 'API stopped with an error.' }
} finally {
  Remove-Item Env:ConnectionStrings__SkinShop, Env:SkinShop__AdminPassword -ErrorAction SilentlyContinue
}
