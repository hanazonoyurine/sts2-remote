param(
    [string]$DataDir = "",
    [string]$OutputRoot = "",
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($OutputRoot)) {
    $OutputRoot = Join-Path $repoRoot "build"
}

function Copy-CleanWebTree([string]$Src, [string]$Dst) {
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

if (-not $SkipBuild) {
    $buildParams = @{ OutputRoot = $OutputRoot }
    if (-not [string]::IsNullOrWhiteSpace($DataDir)) {
        $buildParams.DataDir = $DataDir
    }
    & (Join-Path $PSScriptRoot "build-mod.ps1") @buildParams
}

$modOutDir = Join-Path $OutputRoot "mods\STS2Remote"
$modId = Get-Content -Raw -LiteralPath (Join-Path $repoRoot "mod\mod_id.json") | ConvertFrom-Json
$version = [string]$modId.version
if ([string]::IsNullOrWhiteSpace($version)) {
    throw "mod_id.json does not declare a version"
}

$releaseRoot = Join-Path $OutputRoot "release"
$stageDir = Join-Path $releaseRoot "STS2Remote-$version"
if (Test-Path -LiteralPath $stageDir) {
    Remove-Item -LiteralPath $stageDir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $stageDir | Out-Null

foreach ($name in @("STS2Remote.dll", "STS2Remote.pck", "mod_id.json")) {
    $source = Join-Path $modOutDir $name
    if (-not (Test-Path -LiteralPath $source)) {
        throw "Missing build artifact: $source"
    }
    Copy-Item -LiteralPath $source -Destination (Join-Path $stageDir $name) -Force
}

$zipPath = Join-Path $releaseRoot "STS2Remote-$version.zip"
if (Test-Path -LiteralPath $zipPath) {
    Remove-Item -LiteralPath $zipPath -Force
}
Compress-Archive -Path (Join-Path $stageDir "*") -DestinationPath $zipPath -CompressionLevel Optimal

$hash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
$hashFile = "$zipPath.sha256"
Set-Content -LiteralPath $hashFile -Value "$hash *STS2Remote-$version.zip" -Encoding ascii

Write-Host "Release: $zipPath"
Write-Host "SHA256:  $hash"
Write-Host "Files:"
Get-ChildItem -LiteralPath $stageDir | Select-Object Name, Length

# 同时打包网页端源码（不含本地配置、令牌、游戏素材）
$webSrc = Join-Path $repoRoot "web"
if (Test-Path -LiteralPath (Join-Path $webSrc "server.mjs")) {
    $webStage = Join-Path $releaseRoot "sts2-web-$version"
    if (Test-Path -LiteralPath $webStage) {
        Remove-Item -LiteralPath $webStage -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $webStage | Out-Null
    Copy-CleanWebTree $webSrc $webStage

    $webZipPath = Join-Path $releaseRoot "sts2-web-$version.zip"
    if (Test-Path -LiteralPath $webZipPath) {
        Remove-Item -LiteralPath $webZipPath -Force
    }
    Compress-Archive -Path (Join-Path $webStage "*") -DestinationPath $webZipPath -CompressionLevel Optimal

    $webHash = (Get-FileHash -LiteralPath $webZipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $webHashFile = "$webZipPath.sha256"
    Set-Content -LiteralPath $webHashFile -Value "$webHash *sts2-web-$version.zip" -Encoding ascii

    Write-Host ""
    Write-Host "Web release: $webZipPath"
    Write-Host "SHA256:      $webHash"
}