# 从网页网关安全启动《杀戮尖塔2》：
# 1) 若游戏已在运行，直接返回 already_running，绝不动 Steam；
# 2) 若现有 steam.exe 位于 Windows Job Object 中（例如之前通过豆包/GSS 的作业启动），
#    先优雅退出空闲 Steam，避免新游戏继承该 Job 后随宿主被清理；
# 3) 通过 WMI Win32_Process.Create 在系统服务侧拉起 steam.exe（Steam 未运行时加 -silent），
#    让 Steam 与游戏都不在调用方的 Job 中。
param(
    [Parameter(Mandatory = $true)]
    [string]$SteamExe,

    [string]$AppId = '2868840',

    [int]$SteamStopTimeoutSec = 20,

    [switch]$Json
)

$ErrorActionPreference = 'Stop'

function Write-Result($obj, [int]$exitCode = 0) {
    if ($Json) {
        ($obj | ConvertTo-Json -Compress -Depth 6)
    } else {
        [pscustomobject]$obj
    }
    exit $exitCode
}

function Get-InJob([int]$processId) {
    if (-not ('Sts2LaunchJobProbe' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Sts2LaunchJobProbe {
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr handle);
    public static bool? Check(int pid) {
        IntPtr h = OpenProcess(0x1000, false, pid);
        if (h == IntPtr.Zero) return null;
        try {
            bool result;
            if (!IsProcessInJob(h, IntPtr.Zero, out result)) return null;
            return result;
        } finally {
            CloseHandle(h);
        }
    }
}
'@
    }
    return [Sts2LaunchJobProbe]::Check($processId)
}

function Get-SteamProcesses {
    return @(Get-Process -Name 'steam' -ErrorAction SilentlyContinue)
}

try {
    $gameProcesses = @(Get-Process -Name 'SlayTheSpire2' -ErrorAction SilentlyContinue)
    if ($gameProcesses.Count -gt 0) {
        Write-Result ([ordered]@{
            ok      = $true
            status  = 'already_running'
            running = $true
            pid     = $gameProcesses[0].Id
            message = '游戏进程已在运行'
        })
    }

    if (-not (Test-Path -LiteralPath $SteamExe -PathType Leaf)) {
        throw "找不到 Steam：$SteamExe"
    }
    $SteamExe = (Resolve-Path -LiteralPath $SteamExe).Path

    $steamProcesses = Get-SteamProcesses
    $steamInJob = $false
    foreach ($sp in $steamProcesses) {
        if ((Get-InJob $sp.Id) -eq $true) { $steamInJob = $true }
    }

    $steamRestarted = $false
    if ($steamProcesses.Count -gt 0 -and $steamInJob) {
        # 游戏已确认没在运行，可以安全退出空闲的 Steam；让它在 Job 外重新启动
        try {
            Start-Process -FilePath $SteamExe -ArgumentList '-shutdown' -WindowStyle Hidden -Wait | Out-Null
        } catch {
            throw "Steam 位于作业对象中，且调用 steam -shutdown 失败：$($_.Exception.Message)"
        }
        $deadline = (Get-Date).AddSeconds($SteamStopTimeoutSec)
        while ((Get-Date) -lt $deadline) {
            Start-Sleep -Milliseconds 500
            if ((Get-SteamProcesses).Count -eq 0) { break }
        }
        $remaining = Get-SteamProcesses
        if ($remaining.Count -gt 0) {
            throw "检测到 Steam 位于作业对象中，但 ${SteamStopTimeoutSec} 秒内没有退出；请手动退出 Steam 后重试。"
        }
        $steamRestarted = $true
    }

    $steamRunningNow = (Get-SteamProcesses).Count -gt 0
    $steamArgs = if ($steamRunningNow) { "-applaunch $AppId" } else { "-silent -applaunch $AppId" }
    $commandLine = '"' + $SteamExe + '" ' + $steamArgs

    $wmiArgs = @{
        CommandLine      = $commandLine
        CurrentDirectory = Split-Path -Parent $SteamExe
    }
    try {
        $startup = New-CimInstance -ClassName Win32_ProcessStartup -Namespace root/cimv2 -ClientOnly -Property @{ ShowWindow = [uint16]0 }
        $wmiArgs.ProcessStartupInformation = $startup
    } catch { /* Win32_ProcessStartup 不可用时忽略 */ }

    try {
        $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments $wmiArgs
    } catch {
        throw "通过 WMI 启动 Steam 失败：$($_.Exception.Message)"
    }
    if ($null -eq $result -or [int]$result.ReturnValue -ne 0) {
        $code = if ($result) { [int]$result.ReturnValue } else { -1 }
        throw "通过 WMI 启动 Steam 失败（ReturnValue=$code）"
    }

    Write-Result ([ordered]@{
        ok                 = $true
        status             = 'launched'
        steam_was_in_job   = $steamInJob
        steam_restarted    = $steamRestarted
        steam_running      = $steamRunningNow
        launcher_pid       = [int]$result.ProcessId
        command_line       = $commandLine
    })
} catch {
    Write-Result ([ordered]@{
        ok    = $false
        error = $_.Exception.Message
    }) 1
}