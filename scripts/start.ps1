param([switch]$NoBrowser, [int]$Port = 4237, [int]$DebugPort = 9222, [string]$DataDirectory)
$ErrorActionPreference = 'Stop'
$projectDirectory = Split-Path -Parent $PSScriptRoot
if (-not $DataDirectory) { $DataDirectory = Join-Path $projectDirectory '.codex2web' }
$DataDirectory = [IO.Path]::GetFullPath($DataDirectory)
$startupMutex = $null
$ownsMutex = $false
try {
    $startupMutex = New-Object System.Threading.Mutex($false, "Local\Codex2Web-start-$Port")
    try { $ownsMutex = $startupMutex.WaitOne(30000) } catch [System.Threading.AbandonedMutexException] { $ownsMutex = $true }
    if (-not $ownsMutex) { throw '网关正在启动，请稍后重试。' }
    New-Item -ItemType Directory -Path $DataDirectory -Force | Out-Null
    $nodeExecutable = (Get-Command node.exe -ErrorAction Stop).Source
    $nodeVersionText = [string](& $nodeExecutable --version)
    if ($LASTEXITCODE -ne 0 -or $nodeVersionText -notmatch '^v(\d+)\.') { throw 'Node.js 版本检测失败，请重试。' }
    $nodeMajorVersion = [int]$Matches[1]
    if ($nodeMajorVersion -lt 22) { throw '需要 Node.js 22 或以上。' }
    $health = $null
    try { $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 2 } catch { }
    if ($health) {
        if ($health.application -ne 'codex2web') { throw "端口 $Port 被其他程序占用。" }
        if (-not $NoBrowser) { Start-Process "http://127.0.0.1:$Port" }
        exit 0
    }
    . (Join-Path $PSScriptRoot 'independent-process.ps1')
    $worker = Join-Path $PSScriptRoot 'run-gateway.ps1'
    $powerShellExecutable = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    foreach ($filePath in @($worker, $nodeExecutable, $DataDirectory, $powerShellExecutable)) {
        if ($filePath -match '["\r\n]') { throw '启动路径含有不支持的字符。' }
    }
    $quotedPaths = @($worker, $nodeExecutable, $DataDirectory, (Join-Path $DataDirectory 'bootstrap.log')) | ForEach-Object { "'" + $_.Replace("'", "''") + "'" }
    $invocation = '& {0} -NodeExecutable {1} -DataDirectory {2} -Port {3} -DebugPort {4}' -f $quotedPaths[0], $quotedPaths[1], $quotedPaths[2], $Port, $DebugPort
    $workerCommand = '$ErrorActionPreference = ''Stop''; try { ' + $invocation + ' } catch { [IO.File]::WriteAllText(' + $quotedPaths[3] + ', ($_ | Out-String)); exit 1 }'
    $commandLine = '"{0}" -NoProfile -NonInteractive -WindowStyle Hidden -Command "{1}"' -f $powerShellExecutable, $workerCommand
    [IO.File]::WriteAllText((Join-Path $DataDirectory 'stdout.log'), '', [Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText((Join-Path $DataDirectory 'stderr.log'), '', [Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText((Join-Path $DataDirectory 'bootstrap.log'), '', [Text.UTF8Encoding]::new($false))
    $workerPid = Start-Codex2WebIndependentProcess -CommandLine $commandLine -WorkingDirectory $projectDirectory
    $startupClock = [Diagnostics.Stopwatch]::StartNew()
    while ($startupClock.Elapsed.TotalSeconds -lt 30) {
        Start-Sleep -Milliseconds 250
        try { $health = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 1 } catch { $health = $null }
        if ($health -and $health.application -eq 'codex2web') {
            if (-not $NoBrowser) { Start-Process "http://127.0.0.1:$Port" }
            exit 0
        }
        if (-not (Get-Process -Id $workerPid -ErrorAction SilentlyContinue)) {
            $failureLog = [string](Get-Content -LiteralPath (Join-Path $DataDirectory 'stderr.log') -Raw)
            if ([string]::IsNullOrWhiteSpace($failureLog)) { $failureLog = [string](Get-Content -LiteralPath (Join-Path $DataDirectory 'bootstrap.log') -Raw) }
            if ([string]::IsNullOrWhiteSpace($failureLog)) { $failureLog = '网关进程在启动完成前退出。请查看 .codex2web 目录中的启动日志。' }
            throw ([string]$failureLog).Trim()
        }
    }
    throw "网关启动超时，请查看 $DataDirectory\stderr.log。"
} catch {
    if ($NoBrowser) { Write-Error $_.Exception.Message; exit 1 }
    Add-Type -AssemblyName System.Windows.Forms
    $errorSummary = [string](($_.Exception.Message -split '\r?\n' | Where-Object { $_.Trim() } | Select-Object -First 1))
    if ($errorSummary.Length -gt 180) { $errorSummary = $errorSummary.Substring(0, 180) + '…' }
    [System.Windows.Forms.MessageBox]::Show("启动失败`n$errorSummary`n`n日志：$DataDirectory\stderr.log", 'Codex2Web', 'OK', 'Error') | Out-Null
    exit 1
} finally {
    if ($ownsMutex) { $startupMutex.ReleaseMutex() }
    if ($startupMutex) { $startupMutex.Dispose() }
}
