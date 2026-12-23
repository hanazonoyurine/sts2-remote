param(
    [string]$BaseUrl = "http://127.0.0.1:8080"
)

$ErrorActionPreference = "Stop"
$BaseUrl = $BaseUrl.TrimEnd("/")

function Get-ModData {
    param([string]$Path, [int]$TimeoutSec = 20)
    $uri = "$BaseUrl$Path"
    try {
        $response = Invoke-RestMethod -Uri $uri -Method Get -TimeoutSec $TimeoutSec
    } catch {
        throw "GET $Path failed: $($_.Exception.Message)"
    }
    if ($null -eq $response -or $response.ok -ne $true) {
        $err = if ($null -ne $response -and $null -ne $response.error) {
            $response.error | ConvertTo-Json -Depth 4 -Compress
        } else {
            "unexpected response"
        }
        throw "GET $Path returned an error: $err"
    }
    return $response.data
}

$health = Get-ModData "/health" -TimeoutSec 10
if ($health.status -ne "ready") {
    throw "Mod is not ready: status=$($health.status)"
}
Write-Host "[ok] /health $($health.service) mod=$($health.mod_version) game=$($health.game_version) api=$($health.api_version)"

$state = Get-ModData "/state?view=compact" -TimeoutSec 20
if ([string]::IsNullOrWhiteSpace([string]$state.screen)) {
    throw "/state?view=compact did not return a screen"
}
Write-Host "[ok] /state?view=compact screen=$($state.screen)"

$actions = Get-ModData "/actions" -TimeoutSec 20
if ($null -eq $actions.actions) {
    throw "/actions did not return an actions list"
}
Write-Host "[ok] /actions count=$(@($actions.actions).Count)"

$collections = Get-ModData "/data" -TimeoutSec 20
$names = @($collections.collections)
foreach ($required in @("cards", "relics", "hover-tips", "assets")) {
    if ($names -notcontains $required) {
        throw "/data is missing collection: $required"
    }
}
Write-Host "[ok] /data collections=$($names.Count)"

$relics = Get-ModData "/data/relics" -TimeoutSec 40
if ($null -eq $relics) {
    throw "/data/relics returned no data"
}
Write-Host "[ok] /data/relics"

$manifest = Get-ModData "/resources/manifest" -TimeoutSec 60
if ($null -eq $manifest.count -or [int]$manifest.count -le 0) {
    throw "/resources/manifest returned no entries"
}
Write-Host "[ok] /resources/manifest count=$($manifest.count) format=$($manifest.format)"

Write-Host "Smoke test passed."