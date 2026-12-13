param(
    [Parameter(Mandatory)]
    [ValidateSet('configure', 'install', 'frontend', 'backend', 'worker', 'test', 'e2e', 'build')]
    [string] $Action
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Frontend = Join-Path $RepoRoot 'frontend'
$Backend = Join-Path $RepoRoot 'backend'
$Npm = if ($IsWindows -or $env:OS -eq 'Windows_NT') { 'npm.cmd' } else { 'npm' }
$VenvPython = if ($IsWindows -or $env:OS -eq 'Windows_NT') {
    Join-Path $Backend '.venv/Scripts/python.exe'
} else {
    Join-Path $Backend '.venv/bin/python'
}

function Invoke-InDirectory {
    param([string] $Directory, [scriptblock] $Commands)
    Push-Location -LiteralPath $Directory
    try { & $Commands } finally { Pop-Location }
}

function Invoke-Checked {
    param([string] $Program, [string[]] $Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program exited with code $LASTEXITCODE." }
}

function Initialize-Environment {
    $Examples = @{
        '.env.example' = '.env'
        'backend/.env.example' = 'backend/.env'
        'frontend/.env.example' = 'frontend/.env.local'
    }
    foreach ($Example in $Examples.GetEnumerator()) {
        $Destination = Join-Path $RepoRoot $Example.Value
        if (-not (Test-Path -LiteralPath $Destination)) {
            Copy-Item -LiteralPath (Join-Path $RepoRoot $Example.Key) -Destination $Destination
            Write-Host "Created $($Example.Value)."
        }
    }
}

switch ($Action) {
    'configure' { Initialize-Environment }
    'install' {
        Initialize-Environment
        Invoke-InDirectory $Backend {
            if (-not (Test-Path -LiteralPath $VenvPython)) {
                Invoke-Checked 'uv' @('venv', '--python', '3.11', '.venv')
            }
            Invoke-Checked 'uv' @('pip', 'install', '--python', $VenvPython, '-r', 'requirements.txt', '-r', 'requirements.dev.txt')
        }
        Invoke-InDirectory $Frontend { Invoke-Checked $Npm @('ci') }
    }
    'frontend' { Invoke-InDirectory $Frontend { Invoke-Checked $Npm @('run', 'dev') } }
    'backend' { Invoke-InDirectory $Backend { Invoke-Checked $VenvPython @('-m', 'uvicorn', 'app.main:app', '--reload', '--port', '8000') } }
    'worker' { Invoke-InDirectory $Backend { Invoke-Checked $VenvPython @('-m', 'app.worker') } }
    'test' {
        Invoke-InDirectory $Backend { Invoke-Checked $VenvPython @('-m', 'pytest', '-q') }
        Invoke-InDirectory $Frontend {
            Invoke-Checked $Npm @('run', 'lint')
            Invoke-Checked $Npm @('run', 'typecheck')
            Invoke-Checked $Npm @('test')
        }
    }
    'e2e' {
        Invoke-InDirectory $Frontend {
            Invoke-Checked $Npm @('exec', '--', 'playwright', 'install', 'chromium')
            Invoke-Checked $Npm @('run', 'test:e2e')
        }
    }
    'build' { Invoke-InDirectory $Frontend { Invoke-Checked $Npm @('run', 'build') } }
}
