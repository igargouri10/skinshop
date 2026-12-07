param([int]$DatabasePort = 55432)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
$toolingRoot = Join-Path $projectRoot '.tooling'
$postgresRoot = Join-Path $toolingRoot 'postgresql/pgsql'
$postgresBin = Join-Path $postgresRoot 'bin'
$archivePath = Join-Path $toolingRoot 'postgresql-binaries.zip'
$archiveHash = 'E2246BA91D22345BC3D017586C09EDE52D9DF180B1EEB480F050445F1CAD84E2'
New-Item -ItemType Directory -Path $toolingRoot -Force | Out-Null
if (-not (Test-Path -LiteralPath (Join-Path $postgresBin 'postgres.exe'))) {
  if (-not (Test-Path -LiteralPath $archivePath)) {
    & curl.exe --fail --location --silent --show-error 'https://sbp.enterprisedb.com/getfile.jsp?fileid=1260609' --output $archivePath
    if ($LASTEXITCODE -ne 0) { throw 'Official PostgreSQL archive download failed.' }
  }
  if ((Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash -ne $archiveHash) { throw 'PostgreSQL archive does not match the pinned checksum.' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive = [System.IO.Compression.ZipFile]::OpenRead($archivePath)
  $destination = [System.IO.Path]::GetFullPath((Join-Path $toolingRoot 'postgresql'))
  try {
    foreach ($entry in $archive.Entries) {
      if ($entry.FullName -notmatch '^pgsql/(bin|lib|share)/' -or $entry.FullName.EndsWith('/')) { continue }
      $target = [System.IO.Path]::GetFullPath((Join-Path $destination $entry.FullName))
      if (-not $target.StartsWith($destination + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Archive path outside local tooling.' }
      [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($target)) | Out-Null
      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
    }
  } finally { $archive.Dispose() }
}
$settingsPath = Join-Path $toolingRoot 'local-development.json'
function New-LocalSecret {
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  return [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
}
if (-not (Test-Path -LiteralPath $settingsPath)) {
  $settings = [ordered]@{
    adminEmail = 'admin@skinshop.local'; adminPassword = ('Local!' + (New-LocalSecret));
    ownerPassword = (New-LocalSecret); databasePassword = (New-LocalSecret); databasePort = $DatabasePort;
    databaseName = 'skinshop'; databaseUser = 'skinshop_app'; postgresVersion = '18.6'
  }
  [System.IO.File]::WriteAllText($settingsPath, ($settings | ConvertTo-Json))
}
$settings = Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json
$databaseData = Join-Path $toolingRoot 'postgres-data'
$ownerPasswordPath = Join-Path $toolingRoot 'database-owner-password.txt'
[System.IO.File]::WriteAllText($ownerPasswordPath, $settings.ownerPassword)
if (-not (Test-Path -LiteralPath (Join-Path $databaseData 'PG_VERSION'))) {
  & (Join-Path $postgresBin 'initdb.exe') -D $databaseData -U skinshop_owner --auth=scram-sha-256 --pwfile=$ownerPasswordPath --encoding=UTF8 --locale=C
  if ($LASTEXITCODE -ne 0) { throw 'Local PostgreSQL initialization failed.' }
}
& (Join-Path $postgresBin 'pg_isready.exe') -h 127.0.0.1 -p $settings.databasePort -q
if ($LASTEXITCODE -ne 0) {
  # postgres.exe refuses to run with administrative permissions (the CI runner account is an administrator);
  # pg_ctl starts it with a restricted token, which is the supported way to launch the server on Windows.
  $postgresLog = Join-Path $toolingRoot 'postgres.stderr.log'
  $pgCtl = Start-Process -FilePath (Join-Path $postgresBin 'pg_ctl.exe') -ArgumentList @('start', '-w', '-t', '30', '-D', ('"' + $databaseData + '"'), '-l', ('"' + $postgresLog + '"'), '-o', ('"-h 127.0.0.1 -p ' + $settings.databasePort + '"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $toolingRoot 'pg_ctl.stdout.log') -RedirectStandardError (Join-Path $toolingRoot 'pg_ctl.stderr.log')
  # Wait on pg_ctl only; the detached server keeps running and must not hold this script open.
  if (-not $pgCtl.WaitForExit(60000) -or $pgCtl.ExitCode -ne 0) { throw 'Local PostgreSQL failed to start; inspect .tooling/postgres.stderr.log.' }
  & (Join-Path $postgresBin 'pg_isready.exe') -h 127.0.0.1 -p $settings.databasePort -q
  if ($LASTEXITCODE -ne 0) { throw 'Local PostgreSQL did not become ready.' }
}
$env:PGPASSWORD = $settings.ownerPassword
try {
  $roleExists = & (Join-Path $postgresBin 'psql.exe') -h 127.0.0.1 -p $settings.databasePort -U skinshop_owner -d postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname='skinshop_app'"
  if ($LASTEXITCODE -ne 0) { throw 'Local database authentication failed.' }
  if ($roleExists -ne '1') {
    "CREATE ROLE skinshop_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '$($settings.databasePassword)';" | & (Join-Path $postgresBin 'psql.exe') -h 127.0.0.1 -p $settings.databasePort -U skinshop_owner -d postgres -v ON_ERROR_STOP=1 -q
    if ($LASTEXITCODE -ne 0) { throw 'Local application database role creation failed.' }
  }
  $databaseExists = & (Join-Path $postgresBin 'psql.exe') -h 127.0.0.1 -p $settings.databasePort -U skinshop_owner -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='skinshop'"
  if ($databaseExists -ne '1') {
    & (Join-Path $postgresBin 'createdb.exe') -h 127.0.0.1 -p $settings.databasePort -U skinshop_owner -O skinshop_app skinshop
    if ($LASTEXITCODE -ne 0) { throw 'Local application database creation failed.' }
  }
} finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
Write-Output 'Local PostgreSQL is ready on loopback. Admin access details are in .tooling/local-development.json (ignored by source control).'
