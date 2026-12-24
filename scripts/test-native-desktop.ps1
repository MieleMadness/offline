# Run only a trusted, already-built Rust test worker. Keep all raw logs in memory.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$TestBinary,
    [ValidateRange(0,12)][int]$BackgroundWorkers = 0,
    # Replace individual ceilings from native-desktop-limits.json.
    [hashtable]$Limits = @{}
)
$ErrorActionPreference = 'Stop'
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$reader = Join-Path $PSScriptRoot 'native-desktop-report.mjs'
$sampler = Join-Path $PSScriptRoot 'measure-native-vision-memory.ps1'
if (!$env:OP_VARIETY_DIR -or !$env:OFFLINE_TEST_GEMMA) {
    throw 'Set OP_VARIETY_DIR and OFFLINE_TEST_GEMMA to the generated desktop batch and verified model.'
}
$ceilings = @{}
$defaults = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'native-desktop-limits.json') | ConvertFrom-Json
foreach ($limit in $defaults.PSObject.Properties) { $ceilings[$limit.Name] = $limit.Value }
foreach ($name in $Limits.Keys) { $ceilings[$name] = $Limits[$name] }
# Validate the runtime and budget names before starting an expensive workload.
$ceilings | ConvertTo-Json -Compress | node $reader --check-limits
if ($LASTEXITCODE) { throw 'Check Node and the desktop resource limits.' }
$worker = (Resolve-Path -LiteralPath $TestBinary).Path
$reference = Join-Path $env:OP_VARIETY_DIR 'reference.json'
if ((Get-Item -LiteralPath $reference).Length -gt 1MB) { throw 'Unexpected reference size.' }
$fixture = Get-Content -Raw -Encoding UTF8 -LiteralPath $reference | ConvertFrom-Json
if ($fixture.syntheticOnly -isnot [bool] -or !$fixture.syntheticOnly -or
    $fixture.kind -cne 'desktop-batch-v1' -or $fixture.cases.Count -ne 8) {
    throw 'Expected the Open Photo synthetic eight-photo reference.'
}
function Get-InputHashes {
    foreach ($file in $worker, $reference) {
        (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
    }
}
$hashes = @(Get-InputHashes)
$logs = @{}
foreach ($mode in 'Archive','Inference','Restart','Search') {
    Write-Verbose "Checking $mode with $BackgroundWorkers background workers"
    $options = @{ TestBinary = $worker; CpuOnly = $true; BackgroundWorkers = $BackgroundWorkers }
    if ($mode -ne 'Search') { $options.Cancellation = $mode }
    $logs[$mode] = (& $sampler @options) -join [Environment]::NewLine
}
if (($hashes -join ',') -cne (@(Get-InputHashes) -join ',')) {
    throw 'Test worker or reference changed during the run.'
}
@{
    workerSha256 = $hashes[0]
    referenceSha256 = $hashes[1]
    backgroundWorkers = $BackgroundWorkers
    limits = $ceilings
    logs = $logs
} | ConvertTo-Json -Depth 4 -Compress | node $reader
if ($LASTEXITCODE) { throw 'Desktop verification failed. Check diagnostics and the resource limits.' }
