# 后台启动：不占用窗口，关掉这个脚本后服务仍继续运行
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
  $fallback = Join-Path $env:LOCALAPPDATA 'Programs\Tuanjie Cowork\cli\bin\win32-x64\node.exe'
  if (Test-Path $fallback) { $node = $fallback }
}
if (-not $node) { Write-Host '未找到 node.exe，请先安装 Node.js。' -ForegroundColor Red; exit 1 }

$cmd = "cmd.exe /c cd /d `"$dir`" && `"$node`" server.mjs > server.log 2>&1"
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; CurrentDirectory = $dir }
if ($r.ReturnValue -ne 0) { Write-Host "启动失败，ReturnValue=$($r.ReturnValue)" -ForegroundColor Red; exit 1 }

Start-Sleep -Seconds 3
$listen = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $_.LocalPort -ge 8787 -and $_.LocalPort -le 8800 } | Select-Object -First 1

if ($listen) {
  Write-Host "已启动：http://127.0.0.1:$($listen.LocalPort)/" -ForegroundColor Green
} else {
  Write-Host '进程已创建但端口未监听，看看同目录下的 server.log' -ForegroundColor Yellow
}
