# Run in a separate PowerShell process with an isolated workspace_qa example.
# -FirstOpen instead runs the opt-in first-open benchmark. It launches no host
# and times the first read-only open of fresh fixtures at chosen ages.
[CmdletBinding(DefaultParameterSetName='Host')]
param(
    [Parameter(Mandatory=$true,ParameterSetName='Host')][string]$Executable,
    [Parameter(Mandatory=$true,ParameterSetName='FirstOpen')][switch]$FirstOpen,
    # Strings because pwsh -File passes "0,60000" as one argument; split below.
    [Parameter(ParameterSetName='FirstOpen')][ValidateCount(1,6)][string[]]$FirstOpenAgesMs=@('0','60000'),
    [Parameter(ParameterSetName='FirstOpen')][ValidateRange(1,10)][int]$FirstOpenRepeats=3,
    [Parameter(ParameterSetName='FirstOpen')][ValidateRange(1,600000)][int]$FirstOpenSlowMs=1000,
    [Parameter(ParameterSetName='FirstOpen')][string]$FirstOpenResults,
    # Scratch in a fresh folder under the checkout's ignored out folder instead of system temp.
    [Parameter(ParameterSetName='FirstOpen')][switch]$FirstOpenWorkspace,
    # Content x extension factor: Zip (default, original procedure), ZipAsDat,
    # FillerAsZip, FillerAsDat. Comma list like the ages; parsed below.
    [Parameter(ParameterSetName='FirstOpen')][ValidateCount(1,4)][string[]]$FirstOpenVariants=@('Zip'),
    [ValidateSet(50000,100000,200000,250000)][int]$Count=100000,
    [ValidateRange(1,100)][int]$PathRepeats=12,
    [ValidateRange(1,30)][int]$Passes=3,
    [ValidateRange(0,30)][int]$ReopenEvery=0,
    [switch]$LongPaths,
    [switch]$BeyondBudget,
    [switch]$UniquePaths,
    [switch]$DisjointPaths,
    [switch]$LegacyNames,
    [switch]$LivePhotos,
    [switch]$AssetPhotos,
    [switch]$DuplicateAsset,
    [switch]$TrackPadding,
    [ValidateRange(0,16383)][int]$ExtraMovies=0,
    [switch]$ImportFirst,
    [switch]$ProbeOpen,
    [switch]$VariedPhotos,
    [switch]$ExtendedScroll,
    [ValidateRange(0,100)][int]$ReadDelayMs=0,
    [switch]$HighDpi,
    [switch]$RequireReady,
    [switch]$MeasureClose,
    [switch]$CheckViewer,
    [switch]$StartupOnly,
    [switch]$TimeReopen,
    [ValidateRange(1,5)][int]$VerifyPasses=1,
    [ValidateSet(0,1,2)][int]$PayloadGiB=0,
    [ValidateSet("Off","Auto","Software")][string]$Frames="Off"
)
$ErrorActionPreference='Stop'
if ($FirstOpen) {
    $hostOnly='Passes','ReopenEvery','ImportFirst','ProbeOpen','ExtendedScroll','ReadDelayMs','HighDpi','RequireReady','MeasureClose','CheckViewer','StartupOnly','TimeReopen','VerifyPasses','Frames'
    $extra=@($hostOnly | Where-Object { $PSBoundParameters.ContainsKey($_) })
    if ($extra.Count) { throw "-FirstOpen launches no host. Remove -$($extra -join ', -')." }
    $firstOpenAges=[Collections.Generic.List[int]]::new()
    foreach ($part in @($FirstOpenAgesMs | ForEach-Object { "$_".Split(',') })) {
        $value=0
        if (![int]::TryParse($part.Trim(),[Globalization.NumberStyles]::None,[Globalization.CultureInfo]::InvariantCulture,[ref]$value) -or $value -gt 600000) {
            throw "First-open ages must be whole milliseconds in the range 0 to 600000. Got '$part'."
        }
        $firstOpenAges.Add($value)
    }
    if ($firstOpenAges.Count -lt 1 -or $firstOpenAges.Count -gt 6) { throw 'Specify 1 to 6 first-open ages.' }
    $firstOpenAges=[int[]]$firstOpenAges.ToArray()
    if (@($firstOpenAges | Select-Object -Unique).Count -ne $firstOpenAges.Count) { throw 'First-open ages must be distinct.' }
    if ($FirstOpenResults) {
        $FirstOpenResults=$ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($FirstOpenResults)
        if ($FirstOpenResults -notmatch '\.json$') { throw 'First-open results must be a .json file.' }
        if (Test-Path -LiteralPath $FirstOpenResults) { throw 'First-open results file already exists.' }
        if (!(Test-Path -LiteralPath (Split-Path -Parent $FirstOpenResults) -PathType Container)) { throw 'First-open results folder does not exist.' }
    }
    . (Join-Path $PSScriptRoot 'first-open-benchmark.ps1')
    $firstOpenVariants=ConvertTo-FirstOpenVariants $FirstOpenVariants
    # Built now so an oversized or invalid plan fails before any scratch exists.
    $plan=@(Get-FirstOpenSchedule $firstOpenAges $FirstOpenRepeats $firstOpenVariants)
    $firstOpenOwned=@()
}
if (($ExtendedScroll -or $ReadDelayMs -or $HighDpi -or $RequireReady) -and ($Frames -eq 'Off' -or $StartupOnly)) { throw 'Frame checks require -Frames Auto or Software and a full run.' }
if ($Count -eq 250000 -and ($PayloadGiB -or $LivePhotos -or $AssetPhotos -or $ExtraMovies)) {
    throw 'The 250,000-entry fixture has no room for extra ZIP members.'
}
if ($PathRepeats -ne 12 -and !($BeyondBudget -or $UniquePaths -or $DisjointPaths)) {
    throw 'Choose -UniquePaths, -DisjointPaths or -BeyondBudget to vary folder depth.'
}
if ($VerifyPasses -gt 1 -and !$StartupOnly) { throw 'Repeated verification requires -StartupOnly.' }
if ($TimeReopen -and !$StartupOnly) { throw 'Use -TimeReopen with -StartupOnly.' }
if (!$FirstOpen) {
    $exe=(Resolve-Path -LiteralPath $Executable).Path
    if ($exe -notmatch '[\\/](?:debug|release)[\\/]examples[\\/]workspace_qa\.exe$') { throw 'Use the debug or release workspace_qa example.' }
}
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
# Regular mode also needs Get-FirstOpenRedactedText for cleanup warnings.
if (!$FirstOpen) { . (Join-Path $PSScriptRoot 'first-open-benchmark.ps1') }
$temp=[IO.Path]::GetTempPath()
if ($FirstOpenWorkspace) {
    # Ignored by git. System temp settings are left alone.
    $qa=New-FirstOpenWorkspace (Join-Path (Split-Path -Parent $PSScriptRoot) 'out')
} else {
    $qa=New-Item -ItemType Directory -Path (Join-Path $temp ('offline-native-history-'+[guid]::NewGuid()))
}
$log=Join-Path $qa 'run.log'
$env:OFFLINE_SYNTHETIC_ROOT=$qa.FullName
$env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $qa 'isolated-webview'
$env:OFFLINE_GALLERY_FRAMES=if ($Frames -eq "Auto") { "Auto" } elseif ($Frames -eq "Software") { "Software" } else { "Off" }
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=if ($Frames -eq 'Auto') { $null } else { '--disable-gpu' }
if ($HighDpi) { $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=("$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS --force-device-scale-factor=1.5").Trim() }
$env:OFFLINE_REQUIRE_READY=if ($RequireReady) { '1' } else { '0' }
$env:OFFLINE_READ_DELAY_MS=[string]$ReadDelayMs
$env:OFFLINE_EXTENDED_SCROLL=if ($ExtendedScroll) { '1' } else { '0' }
$env:OFFLINE_GALLERY_STRESS="$Count,$Passes,$ReopenEvery"
if ($DisjointPaths) {
    $UniquePaths=$true
}
$env:OFFLINE_GALLERY_DISJOINT=if ($DisjointPaths) { '1' } else { '0' }
if (($DuplicateAsset -or $TrackPadding) -and !$ExtraMovies) { throw 'Specify -ExtraMovies for this fixture.' }
$env:OFFLINE_GALLERY_DUPLICATE=if ($DuplicateAsset) { '1' } else { '0' }
if ($ExtraMovies) { $AssetPhotos=$true }
$env:OFFLINE_GALLERY_EXTRA_MOVIES=[string]$ExtraMovies
if ($AssetPhotos) { $LivePhotos=$true }
$env:OFFLINE_GALLERY_ASSETS=if ($AssetPhotos) { '1' } else { '0' }
$env:OFFLINE_GALLERY_LIVE=if ($LivePhotos) { '1' } else { '0' }
$env:OFFLINE_GALLERY_UNIQUE=if ($UniquePaths) { '1' } else { '0' }
$prefix=if ($BeyondBudget -or $UniquePaths) { 'photos/' + ('Family reunion 2025/Camera originals/' * $PathRepeats) } elseif ($LongPaths) { 'photos/' + ('Family reunion 2025/Camera originals/' * 8) } else { 'photos/' }
if ($LegacyNames) { $prefix='Caf'+[char]0xe9+'/'+$prefix }
$env:OFFLINE_GALLERY_PREFIX=$prefix
$env:OFFLINE_GALLERY_IMPORT=if ($ImportFirst) { '1' } else { '0' }
$env:OFFLINE_GALLERY_VIEWER=if ($CheckViewer) { '1' } else { '0' }
$env:OFFLINE_GALLERY_CLOSE=if ($MeasureClose) { '1' } else { '0' }
$env:OFFLINE_GALLERY_REOPEN=if ($TimeReopen) { '1' } else { '0' }
$env:OFFLINE_PAYLOAD_GIB=[string]$PayloadGiB
$env:OFFLINE_GALLERY_STARTUP=if ($StartupOnly) { '1' } else { '0' }
# The run's own failure. Cleanup in the final block never replaces it.
$runFailure=$null
try {
    # Repeated, procedurally generated JPEGs keep the on-disk fixture small.
    $images=foreach($size in @(@(320,240),@(720,1280),@(1920,1080),@(4032,3024))) {
        $bitmap=[Drawing.Bitmap]::new($size[0],$size[1])
        $graphics=[Drawing.Graphics]::FromImage($bitmap)
        $stream=[IO.MemoryStream]::new()
        try {
            $graphics.Clear([Drawing.Color]::SeaGreen)
            $graphics.FillEllipse([Drawing.Brushes]::Gold,0,0,48,48)
            $bitmap.Save($stream,[Drawing.Imaging.ImageFormat]::Jpeg)
            ,$stream.ToArray()
        } finally { $stream.Dispose(); $graphics.Dispose(); $bitmap.Dispose() }
    }
    if ($AssetPhotos) {
        # JPEG APP1 with the synthetic Apple maker note used by live_photo.rs.
        $assetId=[Text.Encoding]::ASCII.GetBytes('ab123456-7890-4123-8567-1234567890ab')
        $header=[Convert]::FromHexString('ffd8ffe100794578696600004d4d002a00000008000187690004000000010000001a000000000001927c0007000000450000002c000000004170706c6520694f530000014d4d000100110002000000250000002000000000')
        $assetJpeg=[byte[]]($header+$assetId+0+$images[2][2..($images[2].Length-1)])
    }
    # Only the three pages exercised by the benchmark need distinct JPEGs.
    # Keep the same dimensions, names and source counts as the small fixture.
    $random=[Random]::new(74)
    function New-VariedGalleryJpeg([int]$index) {
        $size=@(@(320,240),@(720,1280),@(1920,1080),@(4032,3024))[$index%4]
        $bitmap=[Drawing.Bitmap]::new($size[0],$size[1])
        $graphics=[Drawing.Graphics]::FromImage($bitmap)
        $brush=[Drawing.SolidBrush]::new([Drawing.Color]::Black)
        $stream=[IO.MemoryStream]::new()
        try {
            $graphics.Clear([Drawing.Color]::SteelBlue)
            foreach($shape in 1..512) {
                $brush.Color=[Drawing.Color]::FromArgb($random.Next(256),$random.Next(256),$random.Next(256))
                $graphics.FillEllipse($brush,$random.Next($size[0]),$random.Next($size[1]),$random.Next(8,260),$random.Next(8,260))
            }
            $bitmap.Save($stream,[Drawing.Imaging.ImageFormat]::Jpeg)
            return ,$stream.ToArray()
        } finally { $stream.Dispose(); $brush.Dispose(); $graphics.Dispose(); $bitmap.Dispose() }
    }
    # One generator for both modes. Body indentation kept for a reviewable diff.
    function New-GalleryZip([string]$path) {
    # Encode the accent as a single CP437 byte in both ZIP headers.
    $encoding=if ($LegacyNames) { [Text.Encoding]::GetEncoding(437) } else { $null }
    $archive=[IO.Compression.ZipFile]::Open($path,[IO.Compression.ZipArchiveMode]::Create,$encoding)
    try {
        for($i=0;$i -lt $Count;$i++) {
            $folder=if ($i%2) { 'Lakes' } else { 'Lake' }
            if ($UniquePaths) { $folder="$folder/Folder-$i" }
            $root=if ($DisjointPaths) { "Root-$i/" } else { "" }
            if ($LivePhotos -and $i -eq 1) { $motion="$root$prefix$folder/shot-1.MoV" }
            $entry=$archive.CreateEntry("$root$prefix$folder/shot-$i.jpg",[IO.Compression.CompressionLevel]::Fastest).Open()
            try {
                $bytes=$images[$i%4]
                if ($VariedPhotos -and ($i -lt 24 -or ($i -ge $Count/2 -and $i -lt $Count/2+24) -or $i -ge $Count-24)) {
                    $bytes=New-VariedGalleryJpeg $i
                }
                if ($AssetPhotos -and $i -eq 2) { $bytes=$assetJpeg }
                $entry.Write($bytes,0,$bytes.Length)
            } finally { $entry.Dispose() }
        }
        if ($LivePhotos) {
            # Structural QuickTime sample for directory and byte access only.
            $clip=[Text.Encoding]::ASCII.GetBytes("`0`0`0`u{10}ftypqt  ....`0`0`0`tmoovx`0`0`0`tmdatx")
            $entry=$archive.CreateEntry($motion,[IO.Compression.CompressionLevel]::Fastest).Open()
            try { $entry.Write($clip,0,$clip.Length) } finally { $entry.Dispose() }
        }
        if ($AssetPhotos) {
            # QuickTime moov/meta with a content identifier in keys and ilst.
            $meta=[Convert]::FromHexString('000000926d6f6f760000008a6d6574610000003e6b65797300000000000000010000002e6d647461636f6d2e6170706c652e717569636b74696d652e636f6e74656e742e6964656e74696669657200000044696c73740000003c0000000100000034646174610000000100000000')
            $renamed=[byte[]]($clip[0..15]+$meta+$assetId+$clip[25..33])
            # Place the target last. A duplicate in the first filler must suppress it.
            $filler=$clip
            $compression=[IO.Compression.CompressionLevel]::Fastest
            if ($TrackPadding) {
                # Stored moov containing a 16 KiB trak payload before a final mdat.
                $filler=[byte[]]($clip[0..15]+[Convert]::FromHexString('000040106d6f6f76000040087472616b')+[byte[]]::new(16384)+$clip[25..33])
                $compression=[IO.Compression.CompressionLevel]::NoCompression
            }
            for ($i=0; $i -lt $ExtraMovies; $i++) {
                $entry=$archive.CreateEntry("other/movie-$i.mov",$compression).Open()
                $bytes=$filler
                if ($DuplicateAsset -and $i -eq 0) { $bytes=$renamed }
                try { $entry.Write($bytes,0,$bytes.Length) } finally { $entry.Dispose() }
            }
            $entry=$archive.CreateEntry("elsewhere/renamed.MOV",[IO.Compression.CompressionLevel]::Fastest).Open()
            try { $entry.Write($renamed,0,$renamed.Length) } finally { $entry.Dispose() }
        }
        # Add stored bytes after the image entries so the known image indices
        # and compression stay identical across verification throughput runs.
        for ($part=0; $part -lt $PayloadGiB; $part++) {
            $entry=$archive.CreateEntry("synthetic/payload-$part.bin",[IO.Compression.CompressionLevel]::NoCompression).Open()
            try {
                $block=[byte[]]::new(1MB)
                $random.NextBytes($block)
                for ($chunk=0; $chunk -lt 1024; $chunk++) { $entry.Write($block,0,$block.Length) }
            } finally { $entry.Dispose() }
        }
    } finally { $archive.Dispose() }
    }
    if ($FirstOpen) {
        # Fresh fixture per sample. The age clock starts when the writer closes.
        # No metadata query, hash or other open precedes the timed open.
        # Variants change only the measured file's content and extension.
        $hasFiller=@($plan | Where-Object { (Get-FirstOpenVariantSpec $_.Variant).Content -eq 'Filler' }).Count -gt 0
        $probeName='first-open-length-probe.zip'
        $firstOpenOwned=@($plan | ForEach-Object { Get-FirstOpenFixtureName $_ })
        if ($hasFiller) { $firstOpenOwned+=$probeName }
        $drives=Get-FirstOpenDriveReport $qa.FullName $temp
        Write-Output "First-open scratch drive=$($drives.ScratchDrive) defaultTempDrive=$($drives.DefaultTempDrive) sameDrive=$($drives.SameDrive) systemDrive=$($drives.IsSystemDrive) fs=$($drives.FileSystem) type=$($drives.DriveType) linked=$($drives.ScratchIsLinked) workspace=$([bool]$FirstOpenWorkspace) freeGiB=$([Math]::Round($drives.FreeBytes/1GB,1))"
        # One fixture exists at a time (the length probe is deleted before the
        # first sample); keep a wide margin for the largest options.
        $needBytes=4GB+[long]$PayloadGiB*1GB
        if ($drives.FreeBytes -lt $needBytes) { throw "First-open scratch drive needs at least $([Math]::Round($needBytes/1GB)) GiB free." }
        $samples=[Collections.Generic.List[object]]::new()
        $failure=$null
        $lengthProbe=$null
        $step=$null
        Write-Output "First-open benchmark $Count entries, $($plan.Count) fresh fixtures, agesMs=$($firstOpenAges -join ','), repeats=$FirstOpenRepeats, variants=$($firstOpenVariants -join ',')"
        try {
            if ($hasFiller) {
                # Filler must match the ZIP length without touching a measured file
                # early. Write one ZIP with the same generator before any sample,
                # read its length on a handle (the open is timed for reference
                # only), then delete it. ZIP-content samples must match this length.
                $probe=Join-Path $qa $probeName
                $random=[Random]::new(74)
                $writer=[Diagnostics.Stopwatch]::StartNew()
                New-GalleryZip $probe
                $probeWriteMs=[Math]::Round($writer.Elapsed.TotalMilliseconds,1)
                # A probe-delete failure never replaces a probe-open failure.
                $probeResult=Invoke-FirstOpenStep {
                    $writer.Restart()
                    $handle=Open-FirstOpenHandle $probe
                    $openMs=[Math]::Round($writer.Elapsed.TotalMilliseconds,1)
                    try { [pscustomobject]@{ OpenMs=$openMs; Bytes=[IO.RandomAccess]::GetLength($handle) } } finally { $handle.Dispose() }
                } { Remove-FirstOpenFixture $probe } @($qa.FullName,$temp)
                $probeOpenMs=$probeResult.Row.OpenMs; $probeBytes=$probeResult.Row.Bytes; $probeDeleteMs=$probeResult.DeleteMs
                if ($probeBytes -le 0) { throw 'First-open length probe is empty.' }
                $lengthProbe=[ordered]@{ bytes=$probeBytes; writeMs=$probeWriteMs; openMs=$probeOpenMs; deleteMs=$probeDeleteMs }
                Write-Output "First-open length probe bytes=$probeBytes writeMs=$probeWriteMs openMs=$probeOpenMs deleteMs=$probeDeleteMs (reference only, not a sample)"
            }
            foreach ($step in $plan) {
                $spec=Get-FirstOpenVariantSpec $step.Variant
                $fixture=Join-Path $qa (Get-FirstOpenFixtureName $step)
                $random=[Random]::new(74)
                $writer=[Diagnostics.Stopwatch]::StartNew()
                if ($spec.Content -eq 'Zip') { New-GalleryZip $fixture }
                else { New-FirstOpenFiller $fixture $probeBytes (Get-FirstOpenFillerSeed $step.Sample) }
                $age=[Diagnostics.Stopwatch]::StartNew()
                $writeMs=[Math]::Round($writer.Elapsed.TotalMilliseconds,1)
                $result=Invoke-FirstOpenStep { Measure-FirstOpenSample $fixture $age $step } { Remove-FirstOpenFixture $fixture } @($qa.FullName,$temp)
                $row=$result.Row
                $row | Add-Member -NotePropertyName WriteMs -NotePropertyValue $writeMs
                $row | Add-Member -NotePropertyName DeleteMs -NotePropertyValue $result.DeleteMs
                # Checked after the timed open and full verification, never before.
                # A wrong-length row is kept as evidence but rejected from the summary.
                $wrongLength=[bool]($lengthProbe -and $row.Bytes -ne $probeBytes)
                if ($wrongLength) { $row | Add-Member -NotePropertyName Rejected -NotePropertyValue 'length' }
                $samples.Add($row)
                Write-Output (Format-FirstOpenSample $row)
                if ($wrongLength) {
                    throw "First-open $($step.Variant) fixture is $($row.Bytes) bytes but the length probe was $probeBytes."
                }
            }
        } catch {
            $failure=$_
            $which=if ($step) { "sample $($step.Sample)" } else { 'length probe' }
            Write-Output "First-open $which failed. Stopping."
        }
        $summary=@(Get-FirstOpenSummary $samples $FirstOpenSlowMs)
        foreach ($row in $summary) { Write-Output (Format-FirstOpenSummary $row $FirstOpenSlowMs) }
        if ($FirstOpenResults) {
            # Synthetic measurements only. Temporary paths are redacted.
            $message=if ($failure) { Get-FirstOpenRedactedText $failure.Exception.Message @($qa.FullName,$temp) } else { $null }
            # Format 1 keys the summary by age alone. Any non-default variant list
            # keys it by (variant, age), which a format-1 reader would conflate,
            # so those files are format 2. Zip-only runs stay format 1 with
            # additive variant fields.
            $format=if ($firstOpenVariants.Count -eq 1 -and $firstOpenVariants[0] -eq 'Zip') { 1 } else { 2 }
            [ordered]@{
                benchmark='first-open'; format=$format; status=if ($failure) { 'failed' } else { 'passed' }; failure=$message
                failedSample=if ($failure -and $step) { $step.Sample } else { $null }
                failedVariant=if ($failure -and $step) { $step.Variant } else { $null }
                failedPhase=if (!$failure) { $null } elseif ($step) { 'sample' } else { 'length probe' }
                volume=[IO.Path]::GetPathRoot($qa.FullName); defaultTempVolume=[IO.Path]::GetPathRoot($temp)
                # Same report object as the console line, so the two never disagree.
                drive=$drives
                workspace=[bool]$FirstOpenWorkspace
                parameters=[ordered]@{
                    count=$Count; pathRepeats=$PathRepeats; uniquePaths=[bool]$UniquePaths; disjointPaths=[bool]$DisjointPaths
                    legacyNames=[bool]$LegacyNames; variedPhotos=[bool]$VariedPhotos; livePhotos=[bool]$LivePhotos
                    assetPhotos=[bool]$AssetPhotos; extraMovies=$ExtraMovies; payloadGiB=$PayloadGiB
                    agesMs=$firstOpenAges; repeats=$FirstOpenRepeats; slowMs=$FirstOpenSlowMs
                    variants=$firstOpenVariants
                }
                lengthProbe=$lengthProbe
                samples=$samples; summary=$summary
            } | ConvertTo-Json -Depth 5 | Out-File -LiteralPath $FirstOpenResults -NoClobber -Encoding utf8
            Write-Output 'First-open results written'
        }
        if ($failure) { throw $failure }
        return
    }
    $path=Join-Path $qa 'fictional.zip'
    New-GalleryZip $path
    Write-Output "Mixed gallery $Count entries, $((Get-Item $path).Length) ZIP bytes"
    # Independently cross-check the driver's before/after fingerprint. Keep
    # this outside the timed phases and open no handles during the test.
    $before=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
    if ($ProbeOpen) {
        # Independent Windows control. Every handle is read-only and closed
        # before starting the host. Alternate order to expose warm-cache effects.
        foreach ($hint in 'None','SequentialScan','SequentialScan','None') {
            $clock=[Diagnostics.Stopwatch]::StartNew()
            $handle=[IO.File]::OpenHandle($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read,[IO.FileOptions]$hint)
            try {
                $elapsed=$clock.ElapsedMilliseconds
                if ([IO.RandomAccess]::GetLength($handle) -ne (Get-Item -LiteralPath $path).Length) { throw 'Unexpected probe size.' }
                Write-Output "Windows read-only open hint=$hint ms=$elapsed"
            } finally { $handle.Dispose() }
        }
    }
    $env:OFFLINE_GALLERY_VERIFY_PASSES=[string]$VerifyPasses
    $env:OFFLINE_GALLERY_BYTES=[string](Get-Item -LiteralPath $path).Length
    $env:OFFLINE_GALLERY_SHA=$before
    $hostFailure=$null
    $owned=Start-Process -FilePath $exe -ArgumentList workspace -WindowStyle Hidden -PassThru -RedirectStandardError $log
    try {
        $null=$owned.Handle
        $timer=[Diagnostics.Stopwatch]::StartNew()
        $peak=0L
        $last=''
        $webIds=@()
        $nextRefresh=0
        $webPeak=0L
        $engines=@()
        $gpuStart=0L
        $gpuAt=0L
        while (!$owned.WaitForExit(200)) {
            if ($timer.Elapsed.TotalSeconds -gt 600) { throw 'Gallery benchmark timeout' }
            if ($timer.ElapsedMilliseconds -ge $nextRefresh) {
                $all=Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" -Property ProcessId,ParentProcessId,CommandLine
                $parents=@($owned.Id)
                foreach($depth in 1..4) {
                    $parents=@($all | Where-Object { $parents -contains $_.ParentProcessId } | Select-Object -ExpandProperty ProcessId)
                    if (!$parents.Count) {break}
                    if ($depth -eq 1) { $webIds=@() }
                    $webIds+=$parents
                }
                $roles=@{}
                foreach ($child in $all) {
                    if ($child.ProcessId -in $webIds -and $child.CommandLine -match '--type=(renderer|gpu-process)\b') {
                        $roles[[int]$child.ProcessId]=$Matches[1]
                    }
                }
                $nextRefresh=$timer.ElapsedMilliseconds+1500
            }
            $owned.Refresh()
            if ($owned.HasExited) { break }
            $native=$owned.PrivateMemorySize64
            $web=0L
            $renderer=0L
            $gpu=0L
            if ($webIds.Count) {
                foreach($p in Get-Process -Id $webIds -ErrorAction SilentlyContinue) {
                    $web+=$p.PrivateMemorySize64
                    if ($roles[$p.Id] -eq 'renderer') { $renderer+=$p.PrivateMemorySize64 }
                    if ($roles[$p.Id] -eq 'gpu-process') { $gpu+=$p.PrivateMemorySize64 }
                }
            }
            $peak=[Math]::Max($peak,$native)
            $webPeak=[Math]::Max($webPeak,$web)
            $phase=Get-Content -LiteralPath $log -Tail 1
            if ($phase -match "^Node\.js v") { throw "Gallery test driver exited unexpectedly." }
            if ($phase -and $phase -ne $last) {
                if ($Frames -ne 'Off' -and $phase -like 'Before open *') {
                    # Only monitor engines belonging to this QA WebView tree.
                    try {
                        $group=[Diagnostics.PerformanceCounterCategory]::new('GPU Engine')
                        $engines=@(foreach ($name in $group.GetInstanceNames()) {
                            if ($name -match '^pid_(\d+)_.*_engtype_3D$' -and $webIds -contains [int]$Matches[1]) {
                                [Diagnostics.PerformanceCounter]::new('GPU Engine','Running Time',$name,$true)
                            }
                        })
                        foreach ($counter in $engines) { $null=$counter.RawValue }
                    } catch { Write-Warning '3D engine counters unavailable' }
                }
                if ($phase -eq 'Frames begin') {
                    try {
                        foreach ($counter in $engines) { $gpuStart+=$counter.RawValue }
                        $gpuAt=$timer.ElapsedMilliseconds
                    } catch { Write-Warning '3D engine readings unavailable' }
                }
                if ($phase -eq 'Frames end') {
                    if ($engines.Count -and $gpuAt) {
                        try {
                            $gpuEnd=0L
                            foreach ($counter in $engines) { $gpuEnd+=$counter.RawValue }
                            $busy=[math]::Round(($gpuEnd-$gpuStart)/10000,1)
                            Write-Output "WebView 3D engine ms=$busy observedMs=$($timer.ElapsedMilliseconds-$gpuAt)"
                        } catch { Write-Warning '3D engine readings unavailable' }
                    } else { Write-Output 'No WebView 3D engine counters found' }
                }
                $last=$phase
                Write-Output "$phase nativePrivate=$native webPrivate=$web rendererPrivate=$renderer gpuPrivate=$gpu"
            }
        }
        $owned.WaitForExit()
        Write-Output "Peak private bytes native=$peak WebView2=$webPeak"
        if ($owned.ExitCode -ne 0 -or !(Select-String -LiteralPath $log -SimpleMatch 'Gallery stress passed' -Quiet)) {
            throw "Gallery stress failed with host exit code $($owned.ExitCode)"
        }
    } catch {
        $hostFailure=$_
        throw
    } finally {
        # Host shutdown and the cross-check never replace an earlier host/app
        # failure: with one they are warnings, without one they are the error.
        $shutdownError=$null
        try {
            foreach ($counter in $engines) { $counter.Dispose() }
            if (!$owned.HasExited) { $owned.Kill(); $owned.WaitForExit() }
        } catch { $shutdownError="Host shutdown failed: $(Get-FirstOpenRedactedText $_.Exception.Message @($qa.FullName,$temp))" }
        if ($shutdownError -and $hostFailure) { Write-Warning $shutdownError; $shutdownError=$null }
        Get-Content -LiteralPath $log -Tail 60 -ErrorAction SilentlyContinue | ForEach-Object { $_.Substring(0,[Math]::Min(300,$_.Length)) }
        # Cross-check even if the driver exited before reporting success.
        try {
            $after=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
            $fingerprintError=if ($after -ne $before) { 'Independent ZIP fingerprints differ before and after the test.' } else { $null }
        } catch { $fingerprintError="Independent ZIP fingerprint check failed: $(Get-FirstOpenRedactedText $_.Exception.Message @($qa.FullName,$temp))" }
        if ($fingerprintError) {
            if ($hostFailure -or $shutdownError) { Write-Warning $fingerprintError }
            else { throw $fingerprintError }
        } else { Write-Output 'Independent ZIP fingerprint unchanged' }
        if ($shutdownError) { throw $shutdownError }
    }
} catch {
    $runFailure=$_
    throw
} finally {
    # Cleanup never replaces the run's own failure: with one, a cleanup error is
    # a redacted warning and the run's failure propagates; without one, the
    # redacted cleanup error is the failure.
    $cleanupError=$null
    try {
        if ($FirstOpenWorkspace) {
            # Owned fixtures only, then the folder only if nothing else is inside.
            if (!(Remove-FirstOpenWorkspace $qa $firstOpenOwned)) { Write-Warning 'First-open workspace kept because it holds files this run did not create.' }
        } elseif (($dir=Get-Item -LiteralPath $qa.FullName -ErrorAction SilentlyContinue) -and $dir.Parent.FullName -eq $temp.TrimEnd('\') -and $dir.Name -match '^offline-native-history-[a-f0-9-]{36}$' -and !$dir.LinkType) {
            # WebView2 children may still be flushing their isolated profile.
            for ($retry=0; $retry -lt 20; $retry++) {
                Start-Sleep -Milliseconds 500
                try { Remove-Item -LiteralPath $dir.FullName -Force -Recurse -ErrorAction Stop; break }
                catch {
                    if (!(Test-Path -LiteralPath $dir.FullName)) { break }
                    if ($retry -eq 19) { throw }
                }
            }
        }
    } catch { $cleanupError=$_ }
    if ($cleanupError) {
        $what=if ($FirstOpenWorkspace) { 'First-open workspace' } else { 'Temporary folder' }
        $text="$what cleanup failed: $(Get-FirstOpenRedactedText $cleanupError.Exception.Message @($qa.FullName,$temp))"
        if ($runFailure) { Write-Warning $text } else { throw $text }
    }
}
