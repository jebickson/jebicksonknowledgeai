param([string] $Psql = 'psql')

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$MigrationRoot = Join-Path $RepoRoot 'database/migrations'

if (-not $env:PGHOST -or -not $env:PGUSER -or -not $env:PGDATABASE) {
    throw 'Set PGHOST, PGUSER, and PGDATABASE for the target project before applying migrations.'
}

$MigrationArguments = @('-X', '--set=ON_ERROR_STOP=1')
foreach ($Migration in (Get-ChildItem -LiteralPath $MigrationRoot -Filter '*.sql' | Sort-Object Name)) {
    $MigrationArguments += @('--file', $Migration.FullName)
}

& $Psql @MigrationArguments
if ($LASTEXITCODE -ne 0) { throw "PostgreSQL migration failed with code $LASTEXITCODE." }
