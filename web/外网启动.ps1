# 外网启动：双栈监听（HOST=::）+ 访问令牌，后台常驻
# 令牌存在同目录 token.txt，首次运行自动生成；手机/公司电脑用打印出来的带令牌地址打开一次即可
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
  $fallback = Join-Path $env:LOCALAPPDATA 'Programs\Tuanjie Cowork\cli\bin\win32-x64\node.exe'
  if (Test-Path $fallback) { $node = $fallback }
}
if (-not $node) { Write-Host '未找到 node.exe，请先安装 Node.js。' -ForegroundColor Red; exit 1 }

$tokenFile = Join-Path $dir 'token.txt'
if (Test-Path $tokenFile) {
  $token = (Get-Content $tokenFile -Raw).Trim()
} else {
  $bytes = New-Object byte[] 9
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $token = -join ($bytes | ForEach-Object { '{0:x2}' -f $_ })
  Set-Content -Path $tokenFile -Value $token -Encoding ascii -NoNewline
}
if (-not $token) { Write-Host 'token.txt 是空的，删掉它重跑本脚本即可重新生成。' -ForegroundColor Red; exit 1 }

# 先停掉旧实例，避免端口自增出一堆进程
& (Join-Path $dir '停止.ps1') | Out-Host

$cmd = "cmd.exe /c set `"HOST=::`" && set `"TOKEN=$token`" && cd /d `"$dir`" && `"$node`" server.mjs > server.log 2>&1"
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; CurrentDirectory = $dir }
if ($r.ReturnValue -ne 0) { Write-Host "启动失败，ReturnValue=$($r.ReturnValue)" -ForegroundColor Red; exit 1 }

Start-Sleep -Seconds 4
$listen = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $_.LocalPort -ge 8787 -and $_.LocalPort -le 8797 -and $_.LocalAddress -eq '::' } |
  Select-Object -First 1

if (-not $listen) {
  Write-Host '进程已创建但端口未监听，看看同目录下的 server.log' -ForegroundColor Yellow
  exit 1
}
$port = $listen.LocalPort

# 可选：优先问本机 5000 端口的地址上报服务 /api/findme，拿已上报的公网 IPv6
$ipv6 = ''
try {
  $j = Invoke-RestMethod 'http://127.0.0.1:5000/api/findme?format=json' -TimeoutSec 2
  $ipv6 = $j.ipv6
} catch { }

Write-Host ''
Write-Host "已启动（双栈 + 令牌）端口 $port" -ForegroundColor Green
Write-Host "  本机     http://127.0.0.1:$port/?t=$token"
if ($ipv6) { Write-Host "  公网IPv6 http://[$ipv6]:$port/?t=$token" -ForegroundColor Cyan }
Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
  ForEach-Object { Write-Host "  局域网   http://$($_.IPAddress):$port/?t=$token" }
Write-Host ''
Write-Host '提示：外网访问需要防火墙放行该端口（管理员执行下面这行，只需一次）：' -ForegroundColor DarkGray
Write-Host "  New-NetFirewallRule -DisplayName 'STS2 Remote $port' -Direction Inbound -LocalPort $port -Protocol TCP -Action Allow" -ForegroundColor DarkGray
