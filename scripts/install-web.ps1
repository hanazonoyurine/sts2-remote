# 将配套网页端（monorepo 的 web/ 子目录）安装 / 更新到本地目录
# 用法（可独立运行，也可由根目录「安装网页端.cmd」一键调用）：
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-web.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-web.ps1 -Dest D:\Workspace\sts2-web
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-web.ps1 -Repo owner/sts2-remote -Dest D:\Workspace\sts2-web
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-web.ps1 -ZipPath .\sts2-web.zip -Dest C:\Temp\sts2-web
# 配置优先级：命令行参数 > 环境变量 > 仓库根目录 install-web.config.json > 自动检测
#   STS2_WEB_REPO     / webRepo    ：GitHub 仓库 owner/repo（默认分支源码包，支持 monorepo 的 web/ 子目录）
#   STS2_WEB_URL      / webUrl     ：直接下载源码 ZIP 的 URL
#   STS2_WEB_ZIP_PATH / webZipPath ：本地源码 ZIP 路径
#   STS2_WEB_DEST     / dest       ：目标目录，默认是仓库旁边的 ..\sts2-web
# 未配置来源时：优先复制本仓库 web/ 子目录的源码；若在别处运行，则读取 git remote origin 的 GitHub 仓库。
param(
  [string]$Repo = '',
  [string]$Url = '',
  [string]$ZipPath = '',
  [string]$Dest = '',
  [switch]$Json,
  [switch]$NoOpen
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

$repoRoot = Split-Path -Parent $PSScriptRoot
$localWeb = Join-Path $repoRoot 'web'
$script:TempDirs = New-Object System.Collections.Generic.List[string]

function Cleanup-Temp {
  foreach ($d in $script:TempDirs) {
    try { if ($d -and (Test-Path -LiteralPath $d)) { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue } } catch { }
  }
}

function New-TempDir([string]$Prefix) {
  $p = Join-Path ([IO.Path]::GetTempPath()) ($Prefix + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
  New-Item -ItemType Directory -Force -Path $p | Out-Null
  $script:TempDirs.Add($p)
  return $p
}

function Read-Config {
  $file = Join-Path $repoRoot 'install-web.config.json'
  if (Test-Path -LiteralPath $file) {
    try { return (Get-Content -Raw -LiteralPath $file -Encoding UTF8 | ConvertFrom-Json) } catch { }
  }
  return $null
}

$config = Read-Config
function Cfg([string]$Name) {
  if ($config -and ($config.PSObject.Properties.Name -contains $Name)) { return [string]$config.$Name }
  return ''
}

if (-not $ZipPath) {
  if ($env:STS2_WEB_ZIP_PATH) { $ZipPath = $env:STS2_WEB_ZIP_PATH } else { $ZipPath = Cfg 'webZipPath' }
}
if (-not $Url) {
  if ($env:STS2_WEB_URL) { $Url = $env:STS2_WEB_URL } else { $Url = Cfg 'webUrl' }
}
if (-not $Repo) {
  if ($env:STS2_WEB_REPO) { $Repo = $env:STS2_WEB_REPO } else { $Repo = Cfg 'webRepo' }
}
if (-not $Dest) {
  if ($env:STS2_WEB_DEST) { $Dest = $env:STS2_WEB_DEST } else { $Dest = Cfg 'dest' }
}
if (-not $Dest) { $Dest = [IO.Path]::GetFullPath((Join-Path $repoRoot '..\sts2-web')) }
elseif (-not [IO.Path]::IsPathRooted($Dest)) { $Dest = [IO.Path]::GetFullPath((Join-Path $repoRoot $Dest)) }

function Download-File([string]$Uri, [string]$OutFile) {
  $headers = @{ 'User-Agent' = 'sts2-mod-web-installer' }
  if ($env:GITHUB_TOKEN) { $headers['Authorization'] = "Bearer $($env:GITHUB_TOKEN)" }
  Invoke-WebRequest -Uri $Uri -OutFile $OutFile -Headers $headers -UseBasicParsing -TimeoutSec 180
}

function Get-GitHubRepoFromRemote([string]$Path) {
  try {
    $url = & git -C $Path remote get-url origin 2>$null
    if ($LASTEXITCODE -eq 0 -and $url) {
      $s = ([string]$url).Trim()
      if ($s -match 'github\.com[:/]([^/\s]+/[^/\s]+?)(?:\.git)?$') { return $Matches[1] }
    }
  } catch { }
  return ''
}

function Find-WebRoot([string]$Root) {
  $servers = Get-ChildItem -LiteralPath $Root -Recurse -File -Filter 'server.mjs' -ErrorAction SilentlyContinue
  foreach ($s in $servers) {
    $dir = $s.Directory.FullName
    if (Test-Path -LiteralPath (Join-Path $dir 'public\app.js')) { return $dir }
  }
  return ''
}

function Copy-WebTree([string]$Src, [string]$Dst) {
  $rootPath = $Src.TrimEnd('\', '/')
  $rootLen = $rootPath.Length + 1
  $skip = @(
    'config.json', 'token.txt', 'server.log',
    'public/ancients_dialogue_zhs.json', 'public/model-hover-tips.js',
    'public/potion-values.js', 'public/relic-values.js'
  )
  $stack = New-Object System.Collections.Generic.Stack[string]
  $stack.Push($rootPath)
  while ($stack.Count -gt 0) {
    $dir = $stack.Pop()
    foreach ($item in Get-ChildItem -LiteralPath $dir -Force) {
      $rel = $item.FullName.Substring($rootLen).Replace('\', '/')
      if ($rel -match '^(\.git|data|public/assets|public/icons|public/locales)(/|$)' -or ($skip -contains $rel)) { continue }
      $target = Join-Path $Dst ($rel.Replace('/', '\'))
      if ($item.PSIsContainer) {
        if (-not (Test-Path -LiteralPath $target)) { New-Item -ItemType Directory -Force -Path $target | Out-Null }
        $stack.Push($item.FullName)
      } else {
        $parent = Split-Path -Parent $target
        if ($parent -and -not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
        Copy-Item -LiteralPath $item.FullName -Destination $target -Force
      }
    }
  }
}

try {
  $mode = 'local'
  $srcRoot = ''
  $useLocalRepo = $false

  if (-not $ZipPath -and -not $Url -and -not $Repo) {
    if (Test-Path -LiteralPath (Join-Path $localWeb 'server.mjs')) {
      $useLocalRepo = $true
    } else {
      $Repo = Get-GitHubRepoFromRemote $repoRoot
    }
  }

  if ($useLocalRepo) {
    $srcRoot = $localWeb
    $mode = 'local-repo'
  } else {
    if (-not $ZipPath -and -not $Url -and -not $Repo) {
      throw '还没有配置网页来源：请填写 install-web.config.json 的 webRepo / webZipPath / webUrl，或设置 STS2_WEB_REPO 等环境变量；使用 -Repo 也可直接指定 owner/repo。'
    }
    $tempZip = ''
    if ($ZipPath) {
      if (-not [IO.Path]::IsPathRooted($ZipPath)) { $ZipPath = Join-Path $repoRoot $ZipPath }
      if (-not (Test-Path -LiteralPath $ZipPath)) { throw "本地 ZIP 不存在：$ZipPath" }
      $tempZip = $ZipPath
      $mode = 'local'
    } elseif ($Url) {
      $tmp = New-TempDir 'sts2-web'
      $tempZip = Join-Path $tmp 'web.zip'
      Download-File $Url $tempZip
      $mode = 'url'
    } elseif ($Repo) {
      if ($Repo -notmatch '^[^/\s]+/[^/\s]+$') { throw "GitHub 仓库格式应为 owner/repo：$Repo" }
      $tmp = New-TempDir 'sts2-web'
      $tempZip = Join-Path $tmp 'web.zip'
      $zipUrl = "https://api.github.com/repos/$Repo/zipball"
      Download-File $zipUrl $tempZip
      $mode = 'repo'
    }

    $extractDir = New-TempDir 'sts2-web-extract'
    Expand-Archive -LiteralPath $tempZip -DestinationPath $extractDir -Force
    $srcRoot = Find-WebRoot $extractDir
    if (-not $srcRoot) { throw '压缩包里没有找到 server.mjs 和 public/app.js，可能不是有效的网页端源码包。' }
  }

  New-Item -ItemType Directory -Force -Path $Dest | Out-Null
  # 只覆盖源码文件；本地 config.json、token.txt、data/、游戏素材目录会原样保留
  Copy-WebTree $srcRoot $Dest
  if (-not (Test-Path -LiteralPath (Join-Path $Dest 'server.mjs')) -or -not (Test-Path -LiteralPath (Join-Path $Dest 'public\app.js'))) {
    throw "复制后校验失败：$Dest 里缺少 server.mjs 或 public/app.js"
  }

  $message = if ($mode -eq 'local-repo') { "网页端源码已复制到：$Dest" } else { "网页端已下载到：$Dest" }
  $result = [ordered]@{
    ok = $true
    mode = $mode
    dest = $Dest
    message = $message
  }
  if ($Json) { $result | ConvertTo-Json -Compress -Depth 6 }
  else {
    Write-Host $message -ForegroundColor Green
    Write-Host '下一步：打开该目录运行 启动.cmd，然后浏览器访问 http://127.0.0.1:8787/'
    if (-not $NoOpen) { try { Start-Process explorer.exe -ArgumentList $Dest } catch { } }
  }
  Cleanup-Temp
  exit 0
} catch {
  $msg = $_.Exception.Message
  if ($Json) { @{ ok = $false; error = $msg } | ConvertTo-Json -Compress -Depth 5 }
  else { Write-Host ("下载失败：" + $msg) -ForegroundColor Red }
  Cleanup-Temp
  exit 1
}