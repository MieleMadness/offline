# Fixed-size virtual disk, solely for hosted synthetic backup or restore checks.
param([string]$RestoreHost)
$sizeMiB = if ($RestoreHost) { 1536 } else { 64 }
$originalTemp = $env:TEMP
$originalTmp = $env:TMP
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:RUNNER_OS -ne 'Windows' -or !$env:RUNNER_TEMP) {
    throw 'Full-volume acceptance requires a disposable GitHub-hosted Windows runner.'
}
$id = [guid]::NewGuid().ToString('N')
$image = Join-Path $env:RUNNER_TEMP "offline-$id.vhd"
$commands = Join-Path $env:RUNNER_TEMP "offline-$id.txt"
$label = "Offline-$($id.Substring(0,12))"
if ((Test-Path -LiteralPath $image) -or (Test-Path -LiteralPath $commands)) { throw 'Expected unused test paths.' }
try {
    # DiskPart starts without a selected disk. Abort on any error. Never select
    # a disk by number, use an existing partition or fall back to a host path.
    @"
create vdisk file="$image" maximum=$sizeMiB type=fixed
select vdisk file="$image"
attach vdisk
create partition primary
format fs=ntfs quick label="$label"
assign
"@ | Set-Content -LiteralPath $commands -Encoding ascii
    diskpart.exe /s $commands
    if ($LASTEXITCODE) { throw 'Could not create isolated NTFS test volume.' }
    $volume = @(Get-DiskImage -ImagePath $image | Get-Disk | Get-Partition | Get-Volume |
        Where-Object FileSystemLabel -eq $label)
    if ($volume.Count -ne 1 -or $volume[0].FileSystem -ne 'NTFS' -or
        $volume[0].Size -gt ($sizeMiB * 1MB) -or $volume[0].DriveLetter -notmatch '^[A-Z]$') {
        throw 'Could not confirm the mounted test volume.'
    }
    $env:OFFLINE_TEST_VOLUME = "$($volume[0].DriveLetter):\"
    if ($RestoreHost) {
        $tempFolder = New-Item -ItemType Directory -Path (Join-Path $env:OFFLINE_TEST_VOLUME "Offline-$id")
        $env:TEMP = $tempFolder.FullName
        $env:TMP = $tempFolder.FullName
        & (Join-Path $PSScriptRoot 'verify-native-history.ps1') -Executable $RestoreHost -InProcess -LimitedHeap -RestorePressure
        return
    }
    cargo test --locked --manifest-path src-tauri/Cargo.toml --lib backup::tests::full_test_volume_rejects_stream_then_accepts_retry -- --exact --ignored --nocapture
    if ($LASTEXITCODE) { throw 'Disk-full recovery failed.' }
} finally {
    $env:TEMP = $originalTemp
    $env:TMP = $originalTmp
    $env:OFFLINE_TEST_VOLUME = $null
    if (Test-Path -LiteralPath $image) {
        if ((Get-DiskImage -ImagePath $image).Attached) { Dismount-DiskImage -ImagePath $image }
        Remove-Item -LiteralPath $image -Force
    }
    Remove-Item -LiteralPath $commands -ErrorAction SilentlyContinue
}
