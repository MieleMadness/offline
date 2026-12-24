# Helpers for the opt-in -FirstOpen mode of verify-gallery-stress.ps1.
# Dot-source only. Nothing here launches a process, and nothing queries file
# metadata or reads the ZIP before the timed first open.

function Get-FirstOpenSchedule([int[]]$AgesMs,[int]$Repeats) {
    # Count check only: a lone age of 0 makes @(0) falsy in PowerShell.
    if ($null -eq $AgesMs -or $AgesMs.Count -eq 0) { throw 'Specify at least one first-open age.' }
    if (@($AgesMs | Select-Object -Unique).Count -ne $AgesMs.Count) { throw 'First-open ages must be distinct.' }
    if ($Repeats -lt 1) { throw 'First-open repeats must be at least 1.' }
    $sample=0
    for ($round=1; $round -le $Repeats; $round++) {
        # Reverse every other round (ABBA) so drift and warm-up affect every age.
        $order=if ($round % 2) { $AgesMs } else { $AgesMs[($AgesMs.Count-1)..0] }
        foreach ($age in $order) {
            $sample++
            [pscustomobject]@{ Sample=$sample; Round=$round; TargetAgeMs=$age }
        }
    }
}

function Wait-FirstOpenAge([Diagnostics.Stopwatch]$Clock,[int]$TargetMs) {
    # Sleep only. No file system calls while the fixture ages.
    while ($Clock.ElapsedMilliseconds -lt $TargetMs) {
        Start-Sleep -Milliseconds ([Math]::Max(1,[Math]::Min(50,$TargetMs-$Clock.ElapsedMilliseconds)))
    }
}

function Get-CheckedSha256([Microsoft.Win32.SafeHandles.SafeFileHandle]$Handle,[long]$ExpectedBytes) {
    # Positional reads on the supplied handle. Rejects short files and trailing bytes.
    $stream=[IO.FileStream]::new($Handle,[IO.FileAccess]::Read,1)
    $sha=[Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
    $buffer=[byte[]]::new(4MB)
    $offset=0L
    try {
        while ($offset -lt $ExpectedBytes) {
            $stream.Position=$offset
            $read=$stream.Read($buffer,0,[int][Math]::Min($buffer.Length,$ExpectedBytes-$offset))
            if ($read -le 0) { throw "First-open ZIP incomplete at byte $offset of $ExpectedBytes." }
            $sha.AppendData($buffer,0,$read)
            $offset+=$read
        }
        $stream.Position=$offset
        if ($stream.Read($buffer,0,1) -ne 0) { throw 'First-open ZIP has data beyond the expected length.' }
        [Convert]::ToHexString($sha.GetHashAndReset())
    } finally { $sha.Dispose(); $stream.Dispose() }
}

function Open-FirstOpenHandle([string]$Path) {
    # Same access and sharing as the native read-only source lock, no access hint.
    [IO.File]::OpenHandle($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read,[IO.FileOptions]::None)
}

function Measure-FirstOpenSample([string]$Path,[Diagnostics.Stopwatch]$Clock,$Step) {
    # $Clock must start immediately after the ZIP writer is disposed.
    Wait-FirstOpenAge $Clock $Step.TargetAgeMs
    $ageMs=$Clock.Elapsed.TotalMilliseconds
    $timer=[Diagnostics.Stopwatch]::StartNew()
    $handle=Open-FirstOpenHandle $Path
    $openMs=$timer.Elapsed.TotalMilliseconds
    try { $bytes=[IO.RandomAccess]::GetLength($handle) } finally { $handle.Dispose() }
    if ($bytes -le 0) { throw 'First-open ZIP is empty.' }

    $timer.Restart()
    $fileHash=(Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
    $hashMs=$timer.Elapsed.TotalMilliseconds

    $timer.Restart()
    $handle=Open-FirstOpenHandle $Path
    $reopenMs=$timer.Elapsed.TotalMilliseconds
    try {
        if ([IO.RandomAccess]::GetLength($handle) -ne $bytes) { throw 'First-open ZIP size changed after hashing.' }
        $checked=Get-CheckedSha256 $handle $bytes
    } finally { $handle.Dispose() }
    if ((Get-Item -LiteralPath $Path).Length -ne $bytes) { throw 'First-open ZIP listing disagrees with the handle size.' }
    if ($checked -ne $fileHash) { throw 'Independent first-open fingerprints differ.' }

    [pscustomobject]@{
        Sample=$Step.Sample; Round=$Step.Round; TargetAgeMs=$Step.TargetAgeMs
        AgeMs=[Math]::Round($ageMs,1); OpenMs=[Math]::Round($openMs,1); Bytes=$bytes
        HashMs=[Math]::Round($hashMs,1); ReopenMs=[Math]::Round($reopenMs,1)
        FingerprintsMatch=$true; Sha256=$fileHash
    }
}

function Remove-FirstOpenFixture([string]$Path) {
    # Returns elapsed milliseconds. Retries briefly if another process still holds the file.
    $timer=[Diagnostics.Stopwatch]::StartNew()
    for ($retry=0; $retry -lt 40; $retry++) {
        try { Remove-Item -LiteralPath $Path -Force -ErrorAction Stop } catch { }
        if (!(Test-Path -LiteralPath $Path)) { return [Math]::Round($timer.Elapsed.TotalMilliseconds,1) }
        Start-Sleep -Milliseconds 250
    }
    throw 'Could not remove the first-open fixture.'
}

function Test-FirstOpenLink([IO.FileSystemInfo]$Item) {
    [bool]($Item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}

function New-FirstOpenWorkspace([string]$Root) {
    # Fresh private scratch folder under an existing ignored root. Never reuses
    # a folder, and refuses links for both the root and the new folder.
    $rootItem=Get-Item -LiteralPath $Root -Force -ErrorAction SilentlyContinue
    if ($null -eq $rootItem -or $rootItem -isnot [IO.DirectoryInfo]) { throw 'First-open workspace root must be an existing folder.' }
    if (Test-FirstOpenLink $rootItem) { throw 'First-open workspace root must not be a link.' }
    $name='first-open-scratch-'+[guid]::NewGuid()
    $dir=[IO.DirectoryInfo]::new((Join-Path $rootItem.FullName $name))
    if ($dir.Exists) { throw 'First-open workspace folder already exists.' }
    $dir.Create()
    $dir.Refresh()
    if ((Test-FirstOpenLink $dir) -or $dir.Parent.FullName -ne $rootItem.FullName.TrimEnd('\')) { throw 'First-open workspace folder is not a plain child of the root.' }
    if (@($dir.EnumerateFileSystemInfos()).Count) { throw 'First-open workspace folder is not empty.' }
    $dir
}

function Remove-FirstOpenWorkspace([IO.DirectoryInfo]$Dir,[string[]]$OwnedNames) {
    # Deletes only the named regular files, then the folder only if it is empty.
    # Never recurses and never follows links. Returns $true when the folder is gone.
    $Dir.Refresh()
    if (!$Dir.Exists) { return $true }
    if ($Dir.Name -notmatch '^first-open-scratch-[a-f0-9-]{36}$' -or (Test-FirstOpenLink $Dir)) { throw 'Refusing to clean a folder this benchmark does not own.' }
    foreach ($name in $OwnedNames) {
        if ($name -notmatch '^first-open-\d+\.zip$') { continue }
        $file=[IO.FileInfo]::new((Join-Path $Dir.FullName $name))
        if ($file.Exists -and !(Test-FirstOpenLink $file)) { $null=Remove-FirstOpenFixture $file.FullName }
    }
    if (@($Dir.EnumerateFileSystemInfos()).Count) { return $false }
    [IO.Directory]::Delete($Dir.FullName,$false)
    $true
}

function Get-FirstOpenDriveReport([string]$ScratchPath,[string]$DefaultTemp) {
    # Drive letters and free space only. No folder names leave this function.
    $scratch=[IO.Path]::GetPathRoot([IO.Path]::GetFullPath($ScratchPath))
    $temp=[IO.Path]::GetPathRoot([IO.Path]::GetFullPath($DefaultTemp))
    [pscustomobject]@{
        ScratchDrive=$scratch.TrimEnd('\'); DefaultTempDrive=$temp.TrimEnd('\')
        SameDrive=($scratch -eq $temp)
        FreeBytes=[IO.DriveInfo]::new($scratch).AvailableFreeSpace
    }
}

function Get-Median([double[]]$Values) {
    if (!$Values.Count) { return $null }
    $sorted=[double[]]($Values | Sort-Object)
    $mid=[int][Math]::Floor($sorted.Count/2)
    if ($sorted.Count % 2) { return $sorted[$mid] }
    [Math]::Round(($sorted[$mid-1]+$sorted[$mid])/2,1)
}

function Get-FirstOpenSummary($Samples,[double]$SlowMs) {
    $rows=@($Samples)
    $ages=@($rows | ForEach-Object { $_.TargetAgeMs } | Select-Object -Unique)
    foreach ($age in $ages) {
        $group=@($rows | Where-Object { $_.TargetAgeMs -eq $age })
        $opens=[double[]]@($group | ForEach-Object { $_.OpenMs })
        $reopens=[double[]]@($group | ForEach-Object { $_.ReopenMs })
        $slow=@($group | Where-Object { $_.OpenMs -ge $SlowMs } | ForEach-Object { $_.Sample })
        [pscustomobject]@{
            TargetAgeMs=$age; Samples=$group.Count
            MinOpenMs=($opens | Measure-Object -Minimum).Minimum
            MedianOpenMs=Get-Median $opens
            MaxOpenMs=($opens | Measure-Object -Maximum).Maximum
            SlowOpens=$slow.Count; SlowSamples=$slow
            MedianReopenMs=Get-Median $reopens
            MaxReopenMs=($reopens | Measure-Object -Maximum).Maximum
        }
    }
}

function Format-FirstOpenSample($Row) {
    "First-open sample=$($Row.Sample) round=$($Row.Round) targetAgeMs=$($Row.TargetAgeMs) ageMs=$($Row.AgeMs) openMs=$($Row.OpenMs) bytes=$($Row.Bytes) hashMs=$($Row.HashMs) reopenMs=$($Row.ReopenMs) writeMs=$($Row.WriteMs) deleteMs=$($Row.DeleteMs) fingerprints=matched"
}

function Format-FirstOpenSummary($Row,[double]$SlowMs) {
    $slow=if ($Row.SlowSamples.Count) { $Row.SlowSamples -join ',' } else { 'none' }
    "First-open summary targetAgeMs=$($Row.TargetAgeMs) samples=$($Row.Samples) openMs min=$($Row.MinOpenMs) median=$($Row.MedianOpenMs) max=$($Row.MaxOpenMs) slow(>=$SlowMs)=$($Row.SlowOpens) slowSamples=$slow reopenMs median=$($Row.MedianReopenMs) max=$($Row.MaxReopenMs)"
}
