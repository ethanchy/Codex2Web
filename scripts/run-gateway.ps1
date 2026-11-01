param([string]$NodeExecutable, [string]$DataDirectory, [int]$Port = 4237, [int]$DebugPort = 9222)
$ErrorActionPreference = 'Stop'
$projectDirectory = Split-Path -Parent $PSScriptRoot
$env:CODEX2WEB_DATA_DIR = $DataDirectory
$env:CODEX2WEB_LAUNCHER = 'windows-independent'
Set-Location -LiteralPath $projectDirectory
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'
# Native stderr is diagnostic output, not a PowerShell terminating error.
$ErrorActionPreference = 'Continue'
& $NodeExecutable (Join-Path $projectDirectory 'src\cli.mjs') start --port $Port --cdp-port $DebugPort 1>> (Join-Path $DataDirectory 'stdout.log') 2>> (Join-Path $DataDirectory 'stderr.log')
exit $LASTEXITCODE
