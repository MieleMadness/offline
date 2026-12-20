# Run in a separate PowerShell process with the debug workspace_qa example.
param(
    [Parameter(Mandatory=$true)][string]$Executable,
    [ValidateSet(50000,100000)][int]$Count=100000,
    [ValidateRange(1,10)][int]$Passes=3,
    [ValidateRange(0,10)][int]$ReopenEvery=0,
    [switch]$LongPaths,
    [switch]$BeyondBudget,
    [switch]$UniquePaths,
    [switch]$DisjointPaths,
    [switch]$StartupOnly,
    [ValidateSet("Off","Auto","Software")][string]$Frames="Off"
)
$ErrorActionPreference='Stop'
$exe=(Resolve-Path -LiteralPath $Executable).Path
if ($exe -notmatch '[\\/]debug[\\/]examples[\\/]workspace_qa\.exe$') { throw 'Use the debug workspace_qa example.' }
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$temp=[IO.Path]::GetTempPath()
$qa=New-Item -ItemType Directory -Path (Join-Path $temp ('offline-native-history-'+[guid]::NewGuid()))
$log=Join-Path $qa 'run.log'
$env:OFFLINE_SYNTHETIC_ROOT=$qa.FullName
$env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $qa 'isolated-webview'
$env:OFFLINE_GALLERY_FRAMES=if ($Frames -eq "Auto") { "Auto" } elseif ($Frames -eq "Software") { "Software" } else { "Off" }
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=if ($Frames -eq 'Auto') { $null } else { '--disable-gpu' }
$env:OFFLINE_GALLERY_STRESS="$Count,$Passes,$ReopenEvery"
if ($DisjointPaths) {
    if (!$StartupOnly) { throw 'Use -StartupOnly for the repeated scan test.' }
    $UniquePaths=$true
}
$env:OFFLINE_GALLERY_DISJOINT=if ($DisjointPaths) { '1' } else { '0' }
$env:OFFLINE_GALLERY_UNIQUE=if ($UniquePaths) { '1' } else { '0' }
$prefix=if ($BeyondBudget -or $UniquePaths) { 'photos/' + ('Family reunion 2025/Camera originals/' * 12) } elseif ($LongPaths) { 'photos/' + ('Family reunion 2025/Camera originals/' * 8) } else { 'photos/' }
$env:OFFLINE_GALLERY_PREFIX=$prefix
$env:OFFLINE_GALLERY_STARTUP=if ($StartupOnly) { '1' } else { '0' }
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
    $path=Join-Path $qa 'fictional.zip'
    $archive=[IO.Compression.ZipFile]::Open($path,[IO.Compression.ZipArchiveMode]::Create)
    try {
        for($i=0;$i -lt $Count;$i++) {
            $folder=if ($i%2) { 'Lakes' } else { 'Lake' }
            if ($UniquePaths) { $folder="$folder/Folder-$i" }
            $root=if ($DisjointPaths) { "Root-$i/" } else { "" }
            $entry=$archive.CreateEntry("$root$prefix$folder/shot-$i.jpg",[IO.Compression.CompressionLevel]::Fastest).Open()
            try { $bytes=$images[$i%4]; $entry.Write($bytes,0,$bytes.Length) } finally { $entry.Dispose() }
        }
    } finally { $archive.Dispose() }
    Write-Output "Mixed gallery $Count entries, $((Get-Item $path).Length) ZIP bytes"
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
                $all=Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" -Property ProcessId,ParentProcessId
                $parents=@($owned.Id)
                foreach($depth in 1..4) {
                    $parents=@($all | Where-Object { $parents -contains $_.ParentProcessId } | Select-Object -ExpandProperty ProcessId)
                    if (!$parents.Count) {break}
                    if ($depth -eq 1) { $webIds=@() }
                    $webIds+=$parents
                }
                $nextRefresh=$timer.ElapsedMilliseconds+1500
            }
            $owned.Refresh()
            if ($owned.HasExited) { break }
            $native=$owned.PrivateMemorySize64
            $web=0L
            if ($webIds.Count) {
                foreach($p in Get-Process -Id $webIds -ErrorAction SilentlyContinue) { $web+=$p.PrivateMemorySize64 }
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
                Write-Output "$phase nativePrivate=$native webPrivate=$web"
            }
        }
        $owned.WaitForExit()
        Write-Output "Peak private bytes native=$peak WebView2=$webPeak"
        if ($owned.ExitCode -ne 0 -or !(Select-String -LiteralPath $log -SimpleMatch 'Gallery stress passed' -Quiet)) {
            throw "Gallery stress failed with host exit code $($owned.ExitCode)"
        }
    } finally {
        foreach ($counter in $engines) { $counter.Dispose() }
        if (!$owned.HasExited) { $owned.Kill(); $owned.WaitForExit() }
        Get-Content -LiteralPath $log -Tail 35 | ForEach-Object { $_.Substring(0,[Math]::Min(300,$_.Length)) }
    }
} finally {
    $dir=Get-Item -LiteralPath $qa.FullName
    if ($dir.Parent.FullName -eq $temp.TrimEnd('\') -and $dir.Name -match '^offline-native-history-[a-f0-9-]{36}$' -and !$dir.LinkType) {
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
}
