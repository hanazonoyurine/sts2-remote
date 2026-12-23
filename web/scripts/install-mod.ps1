# 下载并安装 / 更新 STS2 Remote Mod 到游戏 mods 目录
# 用法（可独立运行，也由 server.mjs 的 /api/mod/install 调用）：
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-mod.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-mod.ps1 -ZipPath "..\build\release\STS2Remote-0.1.0.zip"
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-mod.ps1 -Repo owner/sts2-remote
# 配置优先级：命令行参数 > 环境变量 > 本目录上一级的 config.json > 自动检测
#   STS2_MOD_ZIP_PATH / modZipPath：本地发布 ZIP 路径（优先，适合开发测试）
#   STS2_MOD_ZIP_URL  / modZipUrl ：直接下载 ZIP 的 URL
#   STS2_MOD_REPO     / modRepo   ：GitHub 仓库 owner/repo（取最新 Release 资产；没有 Release 时回退源码构建）
#   STS2_GAME_DIR     / gameDir   ：游戏目录；留空自动检测 Steam 库
# 未配置任何来源时：先找 monorepo 的 build/release/STS2Remote-*.zip，找不到再读仓库 git remote origin 的 GitHub 仓库。
param(
  [string]$ZipPath = '',
  [string]$Url = '',
  [string]$Repo = '',
  [string]$GameDir = '',
  [string]$ModsDir = '',
  [switch]$Json
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }

$repoRoot = Split-Path -Parent $PSScriptRoot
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
  $file = Join-Path $repoRoot 'config.json'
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
  if ($env:STS2_MOD_ZIP_PATH) { $ZipPath = $env:STS2_MOD_ZIP_PATH } else { $ZipPath = Cfg 'modZipPath' }
}
if (-not $Url) {
  if ($env:STS2_MOD_ZIP_URL) { $Url = $env:STS2_MOD_ZIP_URL } else { $Url = Cfg 'modZipUrl' }
}
if (-not $Repo) {
  if ($env:STS2_MOD_REPO) { $Repo = $env:STS2_MOD_REPO } else { $Repo = Cfg 'modRepo' }
}
if (-not $GameDir) {
  if ($env:STS2_GAME_DIR) { $GameDir = $env:STS2_GAME_DIR } else { $GameDir = Cfg 'gameDir' }
}
if (-not $ModsDir) {
  if ($env:STS2_MODS_DIR) { $ModsDir = $env:STS2_MODS_DIR }
}

function Find-GameDir {
  $candidates = New-Object System.Collections.Generic.List[string]
  if ($GameDir) { $candidates.Add($GameDir) }
  $steamRoots = New-Object System.Collections.Generic.List[string]
  foreach ($rp in @('HKCU:\Software\Valve\Steam', 'HKLM:\SOFTWARE\WOW6432Node\Valve\Steam', 'HKLM:\SOFTWARE\Valve\Steam')) {
    try {
      $item = Get-ItemProperty -Path $rp -ErrorAction Stop
      $steam = $item.SteamPath
      if (-not $steam) { $steam = $item.InstallPath }
      if ($steam) { $steamRoots.Add([string]$steam) }
    } catch { }
  }
  foreach ($steam in $steamRoots) {
    $candidates.Add((Join-Path $steam 'steamapps\common\Slay the Spire 2'))
    $vdf = Join-Path $steam 'steamapps\libraryfolders.vdf'
    if (Test-Path -LiteralPath $vdf) {
      try {
        $text = Get-Content -Raw -LiteralPath $vdf -Encoding UTF8
        foreach ($m in [regex]::Matches($text, '"path"\s+"([^"]+)"')) {
          $lib = $m.Groups[1].Value -replace '\\\\', '\'
          $candidates.Add((Join-Path $lib 'steamapps\common\Slay the Spire 2'))
        }
      } catch { }
    }
  }
  foreach ($common in @('D:\SteamLibrary', 'C:\Program Files (x86)\Steam', 'C:\Program Files\Steam')) {
    $candidates.Add((Join-Path $common 'steamapps\common\Slay the Spire 2'))
  }
  foreach ($c in $candidates) {
    if (-not $c) { continue }
    if ((Test-Path -LiteralPath (Join-Path $c 'SlayTheSpire2.exe')) -or (Test-Path -LiteralPath (Join-Path $c 'data_sts2_windows_x86_64'))) {
      return $c
    }
  }
  return ''
}

function Download-File([string]$Uri, [string]$OutFile) {
  $headers = @{ 'User-Agent' = 'sts2-web-installer' }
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

function Get-LatestReleaseZipUrl([string]$RepoName) {
  $headers = @{ 'User-Agent' = 'sts2-web-installer'; 'Accept' = 'application/vnd.github+json' }
  if ($env:GITHUB_TOKEN) { $headers['Authorization'] = "Bearer $($env:GITHUB_TOKEN)" }
  try {
    $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$RepoName/releases/latest" -Headers $headers -TimeoutSec 25
  } catch {
    return ''
  }
  $asset = $rel.assets | Where-Object { $_.name -match '^STS2Remote-.*\.zip$' } | Select-Object -First 1
  if (-not $asset) { $asset = $rel.assets | Where-Object { $_.name -like '*.zip' } | Select-Object -First 1 }
  if ($asset) { return [string]$asset.browser_download_url }
  return ''
}

function Find-ModFilesDir([string]$Root) {
  $dll = Get-ChildItem -LiteralPath $Root -Recurse -File -Filter 'STS2Remote.dll' -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $dll) { return '' }
  $dir = $dll.Directory.FullName
  foreach ($name in @('STS2Remote.pck', 'mod_id.json')) {
    if (-not (Test-Path -LiteralPath (Join-Path $dir $name))) { return '' }
  }
  return $dir
}

function Read-ModVersion([string]$Dir) {
  try {
    $meta = Get-Content -Raw -LiteralPath (Join-Path $Dir 'mod_id.json') -Encoding UTF8 | ConvertFrom-Json
    return [string]$meta.version
  } catch { return '' }
}

function Install-ModFromFolder([string]$SourceDir, [string]$Mode) {
  $game = Find-GameDir
  if (-not $game) { throw '找不到《杀戮尖塔 2》游戏目录，请设置 STS2_GAME_DIR 或 config.json 的 gameDir。' }
  if (-not (Test-Path -LiteralPath $game)) { throw "游戏目录不存在：$game" }
  $destMods = if ($ModsDir) { $ModsDir } else { Join-Path $game 'mods' }

  $running = Get-Process -Name 'SlayTheSpire2' -ErrorAction SilentlyContinue
  if ($running) { throw '游戏正在运行，请先关闭游戏再安装或更新 Mod。' }

  New-Item -ItemType Directory -Force -Path $destMods | Out-Null
  $names = @('mod_id.json', 'STS2Remote.dll', 'STS2Remote.pck')
  $backupDir = ''
  $hasExisting = $false
  foreach ($n in $names) { if (Test-Path -LiteralPath (Join-Path $destMods $n)) { $hasExisting = $true } }
  if ($hasExisting) {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $backupDir = Join-Path $repoRoot (Join-Path 'data\backups' "mod-$stamp")
    New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
    foreach ($n in $names) {
      $old = Join-Path $destMods $n
      if (Test-Path -LiteralPath $old) { Copy-Item -LiteralPath $old -Destination (Join-Path $backupDir $n) -Force }
    }
  }

  foreach ($n in $names) {
    $src = Join-Path $SourceDir $n
    if (-not (Test-Path -LiteralPath $src)) { throw "发布包缺少文件：$n" }
    Copy-Item -LiteralPath $src -Destination (Join-Path $destMods $n) -Force
  }

  $version = Read-ModVersion $destMods
  $verText = if ($version) { " v$version" } else { '' }
  $result = [ordered]@{
    ok = $true
    mode = $Mode
    version = $version
    game_dir = $game
    mods_dir = $destMods
    backup_dir = $backupDir
    files = $names
    message = "Mod$verText 已安装到游戏 mods 目录。可以启动游戏了。"
  }
  return $result
}

try {
  $tempZip = ''
  $sourceMode = 'local'
  $sourceDir = ''

  if (-not $ZipPath -and -not $Url -and -not $Repo) {
    $monoRoot = Split-Path -Parent $repoRoot
    $releaseDir = Join-Path $monoRoot 'build\release'
    if (Test-Path -LiteralPath $releaseDir) {
      $latest = Get-ChildItem -LiteralPath $releaseDir -File -Filter 'STS2Remote-*.zip' -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTime -Descending | Select-Object -First 1
      if ($latest) { $ZipPath = $latest.FullName }
    }
    if (-not $ZipPath) { $Repo = Get-GitHubRepoFromRemote $monoRoot }
  }

  if ($ZipPath) {
    if (-not [IO.Path]::IsPathRooted($ZipPath)) { $ZipPath = Join-Path $repoRoot $ZipPath }
    if (-not (Test-Path -LiteralPath $ZipPath)) { throw "本地 ZIP 不存在：$ZipPath" }
    $tempZip = $ZipPath
    $sourceMode = 'local'
  } elseif ($Url) {
    $tmp = New-TempDir 'sts2-mod'
    $tempZip = Join-Path $tmp 'mod-release.zip'
    Download-File $Url $tempZip
    $sourceMode = 'release'
  } elseif ($Repo) {
    if ($Repo -notmatch '^[^/\s]+/[^/\s]+$') { throw "GitHub 仓库格式应为 owner/repo：$Repo" }
    $releaseUrl = Get-LatestReleaseZipUrl $Repo
    if ($releaseUrl) {
      $tmp = New-TempDir 'sts2-mod'
      $tempZip = Join-Path $tmp 'mod-release.zip'
      Download-File $releaseUrl $tempZip
      $sourceMode = 'release'
    } else {
      # 没有现成 Release 资产时回退：下载仓库源码，用仓库内的 build-mod.ps1 编译并安装
      $tmp = New-TempDir 'sts2-mod-src'
      $tempZip = Join-Path $tmp 'mod-source.zip'
      $zipUrl = "https://api.github.com/repos/$Repo/zipball"
      Download-File $zipUrl $tempZip
      $extract = Join-Path $tmp 'src'
      Expand-Archive -LiteralPath $tempZip -DestinationPath $extract -Force
      $buildScript = Get-ChildItem -LiteralPath $extract -Recurse -File -Filter 'build-mod.ps1' -ErrorAction SilentlyContinue | Select-Object -First 1
      if (-not $buildScript) { throw '仓库里没有 scripts/build-mod.ps1，无法从源码构建。' }
      $sourceRoot = Split-Path -Parent $buildScript.Directory.FullName
      $game = Find-GameDir
      if (-not $game) { throw '找不到《杀戮尖塔 2》游戏目录，请设置 STS2_GAME_DIR 或 config.json 的 gameDir。' }
      $running = Get-Process -Name 'SlayTheSpire2' -ErrorAction SilentlyContinue
      if ($running) { throw '游戏正在运行，请先关闭游戏再安装或更新 Mod。' }
      $dataDir = Join-Path $game 'data_sts2_windows_x86_64'
      if (-not (Test-Path -LiteralPath $dataDir)) { throw "找不到游戏数据目录：$dataDir" }
      $buildOut = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $buildScript.FullName -DataDir $dataDir -Install -GameDir $game 2>&1
      if ($LASTEXITCODE -ne 0) {
        $tail = ($buildOut | Select-Object -Last 8 | Out-String).Trim()
        throw "从源码构建 Mod 失败（需要 .NET SDK 与 Python）：$tail"
      }
      $destMods = if ($ModsDir) { $ModsDir } else { Join-Path $game 'mods' }
      $version = Read-ModVersion $destMods
      $verText = if ($version) { " v$version" } else { '' }
      $result = [ordered]@{
        ok = $true
        mode = 'source-build'
        version = $version
        game_dir = $game
        mods_dir = $destMods
        backup_dir = ''
        files = @('mod_id.json', 'STS2Remote.dll', 'STS2Remote.pck')
        message = "已从源码构建并安装 Mod$verText。"
      }
      if ($Json) { $result | ConvertTo-Json -Compress -Depth 8 } else { Write-Host $result.message -ForegroundColor Green }
      Cleanup-Temp
      exit 0
    }
  } else {
    throw '还没有配置 Mod 来源：请在 config.json 填写 modRepo（owner/repo）或 modZipUrl / modZipPath，也可以设置对应环境变量。'
  }

  $extractDir = New-TempDir 'sts2-mod-extract'
  Expand-Archive -LiteralPath $tempZip -DestinationPath $extractDir -Force
  $filesDir = Find-ModFilesDir $extractDir
  if (-not $filesDir) { throw '压缩包里没有找到 STS2Remote.dll / STS2Remote.pck / mod_id.json，可能不是有效的 Mod 发布包。' }
  $sourceDir = $filesDir
  $result = Install-ModFromFolder $sourceDir $sourceMode

  if ($Json) { $result | ConvertTo-Json -Compress -Depth 8 }
  else {
    Write-Host $result.message -ForegroundColor Green
    Write-Host ("  游戏目录  " + $result.game_dir)
    Write-Host ("  Mods 目录 " + $result.mods_dir)
    if ($result.backup_dir) { Write-Host ("  旧版本备份 " + $result.backup_dir) }
  }
  Cleanup-Temp
  exit 0
} catch {
  $msg = $_.Exception.Message
  if ($Json) {
    @{ ok = $false; error = $msg } | ConvertTo-Json -Compress -Depth 6
  } else {
    Write-Host ("安装失败：" + $msg) -ForegroundColor Red
  }
  Cleanup-Temp
  exit 1
}