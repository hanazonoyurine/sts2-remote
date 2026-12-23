param(
    [string]$DataDir = "",
    [string]$OutputRoot = "",
    [string]$GameDir = "",
    [switch]$Install
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($OutputRoot)) {
    $OutputRoot = Join-Path $repoRoot "build"
}
$stageDir = Join-Path $OutputRoot "stage"
$modOutDir = Join-Path $OutputRoot "mods\STS2Remote"

$project = Join-Path $repoRoot "mod\Sts2Remote.csproj"
$buildArgs = @("build", $project, "-c", "Release", "-o", $stageDir, "--nologo")
if (-not [string]::IsNullOrWhiteSpace($DataDir)) {
    $buildArgs += "-p:Sts2DataDir=$DataDir"
}

Write-Host "Building mod..."
& dotnet @buildArgs
if ($LASTEXITCODE -ne 0) {
    throw "dotnet build failed with exit code $LASTEXITCODE"
}

New-Item -ItemType Directory -Force -Path $modOutDir | Out-Null
Copy-Item -LiteralPath (Join-Path $stageDir "STS2Remote.dll") -Destination (Join-Path $modOutDir "STS2Remote.dll") -Force
Copy-Item -LiteralPath (Join-Path $repoRoot "mod\mod_id.json") -Destination (Join-Path $modOutDir "mod_id.json") -Force
& python (Join-Path $repoRoot "tools\build_pck.py") (Join-Path $repoRoot "mod\mod_manifest.json") (Join-Path $modOutDir "STS2Remote.pck")
if ($LASTEXITCODE -ne 0) {
    throw "PCK packing failed with exit code $LASTEXITCODE"
}

if ($Install) {
    if ([string]::IsNullOrWhiteSpace($GameDir)) {
        if (-not [string]::IsNullOrWhiteSpace($DataDir)) {
            $GameDir = Split-Path -Parent $DataDir
        } else {
            throw "Install requested: pass -GameDir or -DataDir"
        }
    }
    $target = Join-Path $GameDir "mods"
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    Copy-Item -Path (Join-Path $modOutDir "*") -Destination $target -Force
    Write-Host "Installed to $target"
}

Write-Host "Artifacts:"
Get-ChildItem -LiteralPath $modOutDir | Select-Object Name, Length