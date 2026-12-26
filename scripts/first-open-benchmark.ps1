# Helpers for the opt-in -FirstOpen mode of verify-gallery-stress.ps1.
# Dot-source only. Nothing here launches a process, and nothing queries file
# metadata or reads the ZIP before the timed first open.

# Content x extension factor. Zip is the original procedure and the only default.
# Content: Zip = the generator's ZIP bytes; Filler = same-length non-archive bytes.
# Extension: the measured file's name. Only these two extensions are ever owned.
$script:FirstOpenVariantSpecs=[ordered]@{
    Zip=        [pscustomobject]@{ Content='Zip';    Extension='.zip' }
    ZipAsDat=   [pscustomobject]@{ Content='Zip';    Extension='.dat' }
    FillerAsZip=[pscustomobject]@{ Content='Filler'; Extension='.zip' }
    FillerAsDat=[pscustomobject]@{ Content='Filler'; Extension='.dat' }
}
$script:FirstOpenMaxFixtures=60

function Get-FirstOpenVariantSpec([string]$Variant) {
    if (!$Variant -or !$script:FirstOpenVariantSpecs.Contains($Variant)) {
        throw "Unknown first-open variant '$Variant'. Use $($script:FirstOpenVariantSpecs.Keys -join ', ')."
    }
    $script:FirstOpenVariantSpecs[$Variant]
}

function ConvertTo-FirstOpenVariants([string[]]$Raw) {
    # pwsh -File delivers "Zip,ZipAsDat" as one string. Case-insensitive input,
    # canonical names out, duplicates rejected after canonicalization.
    $names=[Collections.Generic.List[string]]::new()
    foreach ($part in @($Raw | ForEach-Object { "$_".Split(',') })) {
        $token=$part.Trim()
        $match=@($script:FirstOpenVariantSpecs.Keys | Where-Object { $_ -eq $token })
        if (!$token -or $match.Count -ne 1) {
            throw "Unknown first-open variant '$token'. Use $($script:FirstOpenVariantSpecs.Keys -join ', ')."
        }
        if ($names.Contains($match[0])) { throw 'First-open variants must be distinct.' }
        $names.Add($match[0])
    }
    if ($names.Count -lt 1) { throw 'Specify at least one first-open variant.' }
    ,[string[]]$names.ToArray()
}

function Get-FirstOpenSchedule([int[]]$AgesMs,[int]$Repeats,[string[]]$Variants=@('Zip')) {
    # Count check only: a lone age of 0 makes @(0) falsy in PowerShell.
    if ($null -eq $AgesMs -or $AgesMs.Count -eq 0) { throw 'Specify at least one first-open age.' }
    if (@($AgesMs | Select-Object -Unique).Count -ne $AgesMs.Count) { throw 'First-open ages must be distinct.' }
    if ($Repeats -lt 1) { throw 'First-open repeats must be at least 1.' }
    if ($null -eq $Variants -or $Variants.Count -eq 0) { throw 'Specify at least one first-open variant.' }
    foreach ($v in $Variants) { $null=Get-FirstOpenVariantSpec $v }
    if (@($Variants | Select-Object -Unique).Count -ne $Variants.Count) { throw 'First-open variants must be distinct.' }
    $total=$AgesMs.Count*$Variants.Count*$Repeats
    if ($total -gt $script:FirstOpenMaxFixtures) {
        throw "First-open plan needs $total fresh fixtures; the limit is $($script:FirstOpenMaxFixtures). Reduce ages, variants or repeats."
    }
    # Conditions are age-major with variants alternating fastest, so every
    # variant neighbours the others. With only Zip this is the original age list.
    $conditions=@(foreach ($age in $AgesMs) { foreach ($v in $Variants) { [pscustomobject]@{ Age=$age; Variant=$v } } })
    $sample=0
    for ($round=1; $round -le $Repeats; $round++) {
        # Reverse every other round (ABBA) so drift and warm-up affect every condition.
        $order=if ($round % 2) { $conditions } else { $conditions[($conditions.Count-1)..0] }
        foreach ($c in $order) {
            $sample++
            [pscustomobject]@{ Sample=$sample; Round=$round; TargetAgeMs=$c.Age; Variant=$c.Variant }
        }
    }
}

function Get-FirstOpenFixtureName($Step) {
    $variant=if ($Step.Variant) { $Step.Variant } else { 'Zip' }
    "first-open-$([int]$Step.Sample)$((Get-FirstOpenVariantSpec $variant).Extension)"
}

function Get-FirstOpenFillerSeed([int]$Sample) {
    # Distinct per sample so no two filler files share content (a content-hash
    # cache could otherwise hit), yet reproducible for a given sample number.
    7400+$Sample
}

function New-FirstOpenFiller([string]$Path,[long]$Length,[int]$Seed) {
    # Seeded pseudo-random bytes: entropy comparable to the deflated JPEG data in
    # the ZIP, unlike zeros or a short pattern that storage or scanners could
    # treat specially. Every 0x50 ('P') becomes 0x51, so no ZIP signature
    # (all start with "PK") can occur anywhere. A fixed 16-byte ASCII marker
    # replaces any accidental leading magic of another format. CreateNew: the
    # measured file must be fresh. Returns after the writer is disposed.
    if ($Length -lt 1) { throw 'First-open filler length must be positive.' }
    $marker=[Text.Encoding]::ASCII.GetBytes("OFFLINE FILLER`r`n")
    $random=[Random]::new($Seed)
    $buffer=[byte[]]::new(4MB)
    $latin1=[Text.Encoding]::Latin1
    $stream=[IO.FileStream]::new($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None,1,[IO.FileOptions]::None)
    try {
        $written=0L
        while ($written -lt $Length) {
            $n=[int][Math]::Min($buffer.Length,$Length-$written)
            $random.NextBytes($buffer)
            # Latin1 maps bytes 0-255 one-to-one to chars, so this is a native byte replace.
            $chunk=$latin1.GetBytes($latin1.GetString($buffer,0,$n).Replace([char]0x50,[char]0x51))
            if ($written -eq 0) { [Array]::Copy($marker,$chunk,[Math]::Min($marker.Length,$n)) }
            $stream.Write($chunk,0,$n)
            $written+=$n
        }
    } finally { $stream.Dispose() }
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
            if ($read -le 0) { throw "First-open fixture incomplete at byte $offset of $ExpectedBytes." }
            $sha.AppendData($buffer,0,$read)
            $offset+=$read
        }
        $stream.Position=$offset
        if ($stream.Read($buffer,0,1) -ne 0) { throw 'First-open fixture has data beyond the expected length.' }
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
    $label="Sample $($Step.Sample) $(if ($Step.Variant) { $Step.Variant } else { 'Zip' })"
    if ($bytes -le 0) { throw "${label}: first-open fixture is empty." }

    $timer.Restart()
    $fileHash=(Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
    $hashMs=$timer.Elapsed.TotalMilliseconds

    $timer.Restart()
    $handle=Open-FirstOpenHandle $Path
    $reopenMs=$timer.Elapsed.TotalMilliseconds
    try {
        $reopenBytes=[IO.RandomAccess]::GetLength($handle)
        if ($reopenBytes -ne $bytes) { throw "${label}: first-open fixture size changed after hashing (expected $bytes, got $reopenBytes)." }
        $checked=Get-CheckedSha256 $handle $bytes
    } finally { $handle.Dispose() }
    $listed=(Get-Item -LiteralPath $Path).Length
    if ($listed -ne $bytes) { throw "${label}: first-open fixture listing disagrees with the handle size (handle $bytes, listing $listed)." }
    if ($checked -ne $fileHash) { throw "${label}: independent first-open fingerprints differ (Get-FileHash $fileHash, handle $checked)." }

    $variant=if ($Step.Variant) { $Step.Variant } else { 'Zip' }
    [pscustomobject]@{
        Sample=$Step.Sample; Round=$Step.Round; TargetAgeMs=$Step.TargetAgeMs
        AgeMs=[Math]::Round($ageMs,1); OpenMs=[Math]::Round($openMs,1); Bytes=$bytes
        HashMs=[Math]::Round($hashMs,1); ReopenMs=[Math]::Round($reopenMs,1)
        FingerprintsMatch=$true; Sha256=$fileHash; Variant=$variant
    }
}

function Get-FirstOpenRedactedText([string]$Text,[string[]]$Paths) {
    # Exception messages often carry full paths. Each given folder (temp root,
    # scratch workspace) becomes '<temp>' and the user profile '<profile>',
    # case-insensitively, longest first, with either slash style. Roots shorter
    # than 3 characters (e.g. 'C:') are never replaced.
    if (!$Text) { return $Text }
    $rules=[Collections.Generic.List[object]]::new()
    $add={ param($p,$mark) $p="$p".TrimEnd('\','/'); if ($p.Length -ge 3) { foreach ($form in $p,$p.Replace('\','/')) { $rules.Add([pscustomobject]@{ Path=$form; Mark=$mark }) } } }
    foreach ($p in @($Paths)) { if ($p) { & $add $p '<temp>' } }
    $userHome=[Environment]::GetFolderPath('UserProfile')
    if ($userHome) { & $add $userHome '<profile>' }
    foreach ($rule in @($rules | Sort-Object -Property { $_.Path.Length } -Descending)) {
        $Text=[regex]::Replace($Text,[regex]::Escape($rule.Path),$rule.Mark,[Text.RegularExpressions.RegexOptions]::IgnoreCase)
    }
    $Text
}

function Remove-FirstOpenFixture([string]$Path,[int]$Attempts=40) {
    # Returns elapsed milliseconds. Retries briefly if another process still holds the file.
    $timer=[Diagnostics.Stopwatch]::StartNew()
    $last=$null
    for ($retry=0; $retry -lt $Attempts; $retry++) {
        try { Remove-Item -LiteralPath $Path -Force -ErrorAction Stop } catch { $last=$_ }
        if (!(Test-Path -LiteralPath $Path)) { return [Math]::Round($timer.Elapsed.TotalMilliseconds,1) }
        Start-Sleep -Milliseconds 250
    }
    $cause=if ($last) { Get-FirstOpenRedactedText $last.Exception.Message @([IO.Path]::GetDirectoryName($Path),[IO.Path]::GetTempPath()) } else { 'file still present' }
    throw "Could not remove the first-open fixture '$([IO.Path]::GetFileName($Path))' after $Attempts attempts: $cause"
}

function Invoke-FirstOpenStep([scriptblock]$Measure,[scriptblock]$Cleanup,[string[]]$RedactPaths=@()) {
    # Runs the measurement, then cleanup. A cleanup failure never replaces a
    # measurement failure: the measurement error is rethrown and the cleanup
    # failure is a warning with $RedactPaths (and the temp root) redacted.
    # If only cleanup fails, its error is thrown. Returns @{ Row; DeleteMs }.
    $primary=$null; $row=$null; $deleteMs=$null
    try { $row=& $Measure } catch { $primary=$_ }
    try { $deleteMs=& $Cleanup }
    catch {
        if ($primary) { Write-Warning "First-open cleanup also failed: $(Get-FirstOpenRedactedText $_.Exception.Message (@($RedactPaths)+[IO.Path]::GetTempPath()))" }
        else { throw }
    }
    if ($primary) { throw $primary }
    [pscustomobject]@{ Row=$row; DeleteMs=$deleteMs }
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
        # Exactly the names this benchmark writes: numbered .zip/.dat fixtures and the length probe.
        if ($name -cnotmatch '^first-open-(?:\d+\.(?:zip|dat)|length-probe\.zip)$') { continue }
        $file=[IO.FileInfo]::new((Join-Path $Dir.FullName $name))
        if ($file.Exists -and !(Test-FirstOpenLink $file)) { $null=Remove-FirstOpenFixture $file.FullName }
    }
    if (@($Dir.EnumerateFileSystemInfos()).Count) { return $false }
    [IO.Directory]::Delete($Dir.FullName,$false)
    $true
}

function Get-FirstOpenDriveReport([string]$ScratchPath,[string]$DefaultTemp) {
    # Drive letters, filesystem, drive type and free space only. No folder names
    # leave this function. A linked scratch folder (junction or symlink) may live
    # on a different volume than its letter suggests, so it is flagged.
    $scratch=[IO.Path]::GetPathRoot([IO.Path]::GetFullPath($ScratchPath))
    $temp=[IO.Path]::GetPathRoot([IO.Path]::GetFullPath($DefaultTemp))
    $info=[IO.DriveInfo]::new($scratch)
    $system=if ($env:SystemDrive) { $env:SystemDrive.TrimEnd('\') } else { $null }
    $item=Get-Item -LiteralPath $ScratchPath -Force -ErrorAction SilentlyContinue
    [pscustomobject]@{
        ScratchDrive=$scratch.TrimEnd('\'); DefaultTempDrive=$temp.TrimEnd('\')
        SameDrive=($scratch -eq $temp)
        FreeBytes=$info.AvailableFreeSpace
        FileSystem=$info.DriveFormat; DriveType=[string]$info.DriveType
        IsSystemDrive=($null -ne $system -and $scratch.TrimEnd('\') -eq $system)
        ScratchIsLinked=($null -ne $item -and (Test-FirstOpenLink $item))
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
    # One row per (variant, age) in order of first appearance. Rows without a
    # variant count as Zip, so Zip-only runs give exactly one row per age.
    # Rows flagged Rejected (e.g. wrong length) stay in the raw samples as
    # evidence but never enter any summary statistic.
    $rows=@($Samples | Where-Object { !($_.PSObject.Properties['Rejected'] -and $_.Rejected) })
    $variantOf={ param($r) if ($r.Variant) { $r.Variant } else { 'Zip' } }
    $keys=[Collections.Generic.List[object]]::new()
    foreach ($r in $rows) {
        $v=& $variantOf $r
        if (!@($keys | Where-Object { $_.Variant -eq $v -and $_.Age -eq $r.TargetAgeMs }).Count) {
            $keys.Add([pscustomobject]@{ Variant=$v; Age=$r.TargetAgeMs })
        }
    }
    foreach ($key in $keys) {
        $group=@($rows | Where-Object { $_.TargetAgeMs -eq $key.Age -and (& $variantOf $_) -eq $key.Variant })
        $opens=[double[]]@($group | ForEach-Object { $_.OpenMs })
        $reopens=[double[]]@($group | ForEach-Object { $_.ReopenMs })
        $slow=@($group | Where-Object { $_.OpenMs -ge $SlowMs } | ForEach-Object { $_.Sample })
        [pscustomobject]@{
            TargetAgeMs=$key.Age; Samples=$group.Count
            MinOpenMs=($opens | Measure-Object -Minimum).Minimum
            MedianOpenMs=Get-Median $opens
            MaxOpenMs=($opens | Measure-Object -Maximum).Maximum
            SlowOpens=$slow.Count; SlowSamples=$slow
            MedianReopenMs=Get-Median $reopens
            MaxReopenMs=($reopens | Measure-Object -Maximum).Maximum
            Variant=$key.Variant
        }
    }
}

# New fields are appended at the end so existing positional readers still work.
function Format-FirstOpenSample($Row) {
    "First-open sample=$($Row.Sample) round=$($Row.Round) targetAgeMs=$($Row.TargetAgeMs) ageMs=$($Row.AgeMs) openMs=$($Row.OpenMs) bytes=$($Row.Bytes) hashMs=$($Row.HashMs) reopenMs=$($Row.ReopenMs) writeMs=$($Row.WriteMs) deleteMs=$($Row.DeleteMs) fingerprints=matched variant=$($Row.Variant)"
}

function Format-FirstOpenSummary($Row,[double]$SlowMs) {
    $slow=if ($Row.SlowSamples.Count) { $Row.SlowSamples -join ',' } else { 'none' }
    "First-open summary targetAgeMs=$($Row.TargetAgeMs) samples=$($Row.Samples) openMs min=$($Row.MinOpenMs) median=$($Row.MedianOpenMs) max=$($Row.MaxOpenMs) slow(>=$SlowMs)=$($Row.SlowOpens) slowSamples=$slow reopenMs median=$($Row.MedianReopenMs) max=$($Row.MaxReopenMs) variant=$($Row.Variant)"
}
