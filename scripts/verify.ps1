$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
& (Join-Path $PSScriptRoot 'setup-local.ps1')
$localSdk = Join-Path $projectRoot '.tooling/dotnet/dotnet.exe'
$sdkExe = if (Test-Path -LiteralPath $localSdk) { $localSdk } else { (Get-Command dotnet -ErrorAction Stop).Source }
$env:DOTNET_EXE = $sdkExe
$env:DOTNET_CLI_HOME = Join-Path $projectRoot '.tooling/cli-home'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:DOTNET_GENERATE_ASPNET_CERTIFICATE = 'false'
$env:DOTNET_ADD_GLOBAL_TOOLS_TO_PATH = 'false'
& npm.cmd ci --ignore-scripts --no-fund --no-audit
if ($LASTEXITCODE -ne 0) { throw 'Locked npm restore failed.' }
& npm.cmd run check:web
if ($LASTEXITCODE -ne 0) { throw 'TypeScript check failed.' }
& npm.cmd run build:web
if ($LASTEXITCODE -ne 0) { throw 'Web build failed.' }
& npm.cmd run test:i18n
if ($LASTEXITCODE -ne 0) { throw 'Localization checks failed.' }
& npm.cmd run test:motion
if ($LASTEXITCODE -ne 0) { throw 'Motion checks failed.' }
& $sdkExe restore 'tests/SkinShop.Domain.Tests' --configfile 'NuGet.Config'
if ($LASTEXITCODE -ne 0) { throw 'Test restore failed.' }
& $sdkExe run --project 'tests/SkinShop.Domain.Tests' --no-restore
if ($LASTEXITCODE -ne 0) { throw 'Domain checks failed.' }
& $sdkExe restore 'src/SkinShop.Api' --configfile 'NuGet.Config' --locked-mode
if ($LASTEXITCODE -ne 0) { throw 'API restore failed.' }
& $sdkExe build 'src/SkinShop.Api' --no-restore
if ($LASTEXITCODE -ne 0) { throw 'API build failed.' }
& npm.cmd run test:schema
if ($LASTEXITCODE -ne 0) { throw 'Schema checks failed.' }
& npm.cmd run test:api
if ($LASTEXITCODE -ne 0) { throw 'API checks failed.' }
& $sdkExe restore 'tests/SkinShop.Deployment.Tests' --configfile 'NuGet.Config'
if ($LASTEXITCODE -ne 0) { throw 'Deployment test restore failed.' }
& $sdkExe build 'tests/SkinShop.Deployment.Tests' --no-restore
if ($LASTEXITCODE -ne 0) { throw 'Deployment test build failed.' }
$verificationRelease = 'verification-' + (Get-Date -Format 'yyyyMMddHHmmss')
& (Join-Path $PSScriptRoot 'package-staging.ps1') -ReleaseId $verificationRelease
$env:SKINSHOP_RELEASE_DIRECTORY = Join-Path $projectRoot ('.tooling/releases/' + $verificationRelease)
try {
  & npm.cmd run test:deployment
  if ($LASTEXITCODE -ne 0) { throw 'Published production-mode checks failed.' }
} finally { Remove-Item Env:SKINSHOP_RELEASE_DIRECTORY -ErrorAction SilentlyContinue }
Write-Output 'Foundation, commerce and published production-mode verification completed. Docker build is a separate check.'
