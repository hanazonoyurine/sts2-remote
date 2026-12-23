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