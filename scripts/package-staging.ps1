param([string]$ReleaseId = (Get-Date -Format 'yyyyMMdd-HHmmss'))
$ErrorActionPreference = 'Stop'
$packageRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $packageRoot
if ($ReleaseId -notmatch '^[a-zA-Z0-9_-]{1,64}$') { throw 'Use a short release ID with letters, digits, hyphens or underscores.' }
$releaseDirectory = Join-Path $packageRoot ".tooling/releases/$ReleaseId"
if (Test-Path -LiteralPath $releaseDirectory) { throw 'Release already exists. Choose a new release ID; artifacts are not overwritten.' }
$sdk = Join-Path $packageRoot '.tooling/dotnet/dotnet.exe'
if (-not (Test-Path -LiteralPath $sdk)) { $sdk = (Get-Command dotnet -ErrorAction Stop).Source }
$env:DOTNET_CLI_HOME = Join-Path $packageRoot '.tooling/cli-home'
& npm.cmd ci --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'Locked frontend restore failed.' }
& npm.cmd run build:web
if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed.' }
& $sdk restore src/SkinShop.Api --configfile NuGet.Config --locked-mode
if ($LASTEXITCODE -ne 0) { throw 'Locked API restore failed.' }
& $sdk publish src/SkinShop.Api -c Release --no-restore --no-self-contained -o $releaseDirectory /p:UseAppHost=false --disable-build-servers -m:1
if ($LASTEXITCODE -ne 0) { throw 'Release publish failed.' }
$files = Get-ChildItem -LiteralPath $releaseDirectory -File -Recurse | ForEach-Object {
    $relative = [IO.Path]::GetRelativePath($releaseDirectory, $_.FullName).Replace('\','/')
    if ($relative -match '(?i)(\.pfx$|\.pem$|\.key$|(^|/)\.env|local-development|account-mail|App_Data)') { throw 'Private file found in release. Review the package before use.' }
    [ordered]@{path=$relative;sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()}
}
foreach ($required in @('SkinShop.Api.dll','wwwroot/app.js','wwwroot/order-tracking.js','database/002_admin_runtime.sql','database/003_account_mail_leases.sql')) {
    if ($required -notin $files.path) { throw "Release is missing required asset: $required" }
}
[ordered]@{releaseId=$ReleaseId;createdAt=[DateTimeOffset]::UtcNow.ToString('O');files=@($files)} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $releaseDirectory 'release-manifest.json') -Encoding utf8
Write-Output "Staging release prepared at $releaseDirectory. No hosting resources or external messages were created."
