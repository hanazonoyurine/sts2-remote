# 停止后台服务：只结束命令行里带 server.mjs 的 node 进程，不动别的 node
$targets = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine -match 'server\.mjs' }

if (-not $targets) { Write-Host '没有找到正在运行的服务。' -ForegroundColor Yellow; exit 0 }

foreach ($t in $targets) {
  try {
    Stop-Process -Id $t.ProcessId -Force -ErrorAction Stop
    Write-Host "已停止 PID $($t.ProcessId)" -ForegroundColor Green
  } catch {
    Write-Host "停止 PID $($t.ProcessId) 失败：$($_.Exception.Message)" -ForegroundColor Red
  }
}
