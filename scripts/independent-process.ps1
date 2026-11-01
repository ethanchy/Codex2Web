# Create the background worker through Windows WMI rather than as a child of
# Codex's tool process. Ordinary Start-Process inherits Windows Job membership;
# detached Node children can still be killed when the App's Job is closed.
function Start-Codex2WebIndependentProcess {
    param([string]$CommandLine, [string]$WorkingDirectory)
    $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
    $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
        CommandLine = $CommandLine
        CurrentDirectory = $WorkingDirectory
        ProcessStartupInformation = $startup
    } -ErrorAction Stop
    if ($result.ReturnValue -ne 0) { throw "Windows 无法创建独立网关进程，错误代码 $($result.ReturnValue)。" }
    return [int]$result.ProcessId
}
