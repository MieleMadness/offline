# Measure generated searches, model lifetimes, archive switches or cancellation.
# Archive cancellation only needs the test binary. Other modes use the verified local model.
[CmdletBinding()]
param(
    # Optional trusted local release test executable for before/after comparisons.
    [string]$TestBinary,
    # Exercise 20 uncached image calculations on a single model using the four-thread policy.
    [switch]$SwitchArchives,
    # Keep the same test process alive for four complete load and release cycles.
    [switch]$RepeatSessions,
    # Synthetic CPU contention outside the measured worker. Off by default.
    [ValidateRange(0, 12)]
    [int]$BackgroundWorkers = 0,
    # Exercise the normal CPU worker, including on hosts without graphics counters.
    [switch]$CpuOnly,
    # Load and release the desktop CPU model without running inference.
    [switch]$StartupOnly,
    # Test the experimental allocator on an eligible four-thread CPU search.
    [switch]$PerImageArena,
    # Use a dynamic block base of two for four-thread CPU vision only.
    [switch]$LargerVisionBlocks,
    # Compare the original worker priority on all eight final image calculations.
    [switch]$NormalImagePriority,
    # Interrupt a ZIP read, switch during inference, or restart seven times on the same ZIP.
    [ValidateSet('Archive', 'Inference', 'Restart')]
    [string]$Cancellation,
    # Wall clock limit for the test process, excluding build and background setup.
    [ValidateRange(1, 2147483647)]
    [int]$TimeoutSeconds = 360
)
$ErrorActionPreference = 'Stop'
if ($NormalImagePriority -and (!$CpuOnly -or $StartupOnly -or $PerImageArena -or $LargerVisionBlocks -or $SwitchArchives -or $RepeatSessions -or $Cancellation)) {
    throw 'Use -NormalImagePriority alone with -CpuOnly on a single full batch.'
}
if ($Cancellation -and (!$CpuOnly -or $StartupOnly -or $PerImageArena -or $LargerVisionBlocks -or $SwitchArchives -or $RepeatSessions)) {
    throw 'Use -Cancellation with -CpuOnly and no other test mode.'
}
if ($StartupOnly -and (!$CpuOnly -or $PerImageArena -or $LargerVisionBlocks -or $SwitchArchives -or $RepeatSessions)) {
    throw 'Use -StartupOnly with -CpuOnly and the normal desktop policy.'
}
if ($LargerVisionBlocks -and (!$CpuOnly -or $PerImageArena -or $SwitchArchives -or $RepeatSessions)) {
    throw 'Use -LargerVisionBlocks alone with -CpuOnly on a single full batch.'
}
if ($PerImageArena -and (!$CpuOnly -or $SwitchArchives -or $RepeatSessions)) {
    throw 'Use -PerImageArena with -CpuOnly and a single full batch.'
}
if ($SwitchArchives -and $RepeatSessions) {
    throw 'Choose one of -SwitchArchives or -RepeatSessions.'
}
# Allow four full passes with the existing per-pass native deadlines.
if (($SwitchArchives -or $RepeatSessions) -and !$PSBoundParameters.ContainsKey('TimeoutSeconds')) {
    $TimeoutSeconds = 1500
}
if ($Cancellation -ne 'Archive' -and ((!$StartupOnly -and !$env:OP_VARIETY_DIR) -or !$env:OFFLINE_TEST_GEMMA)) {
    throw 'Set OP_VARIETY_DIR and OFFLINE_TEST_GEMMA to the generated fixture and verified bundle.'
}
if ($env:OFFLINE_TEST_INTRA_THREADS -or $env:OFFLINE_TEST_PADDED -or
    $env:OFFLINE_TEST_UNIFORM -or $env:OFFLINE_TEST_USE_ARENA) {
    throw 'Clear the CPU policy overrides for this comparison.'
}
if (!$TestBinary) {
    $manifest = Join-Path $PSScriptRoot '../crates/offline-native-ai/Cargo.toml'
    $messages = cargo test --release --locked --manifest-path $manifest --lib --no-run --message-format=json-render-diagnostics
    if ($LASTEXITCODE) { throw 'Test build failed.' }
    $tests = @($messages | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object {
        $_.target.name -eq 'offline_native_ai' -and $_.profile.test -and $_.executable
    })
    if ($tests.Count -ne 1) { throw 'Expected one native test executable.' }
    $TestBinary = $tests[0].executable
}

$category = if (!$CpuOnly) { [Diagnostics.PerformanceCounterCategory]::new('GPU Process Memory') }
$worker = [Diagnostics.Process]::new()
$worker.StartInfo.FileName = (Resolve-Path -LiteralPath $TestBinary).Path
$worker.StartInfo.UseShellExecute = $false
$test = if ($StartupOnly) { 'desktop_model_startup' } elseif ($RepeatSessions) { 'repeated_model_release' } else { 'full_batch_archive_parity' }
if ($SwitchArchives) {
    $test = 'uncached_archive_switches'
    # This fixture otherwise forces one thread even on larger machines.
    $worker.StartInfo.EnvironmentVariables['OFFLINE_TEST_INTRA_THREADS'] = '4'
}
$test = "worker::batch_tests::$test"
if ($Cancellation -eq 'Archive') {
    $test = 'tests::desktop_tests::large_directory_scan_cancellation'
} elseif ($Cancellation) {
    $case = if ($Cancellation -eq 'Restart') { 'repeated_same_archive_restarts' } else { 'cancellation_under_load' }
    $test = "worker::batch_tests::cancellation_tests::$case"
    # Count only the external tasks requested with -BackgroundWorkers.
    $worker.StartInfo.EnvironmentVariables['OFFLINE_TEST_HASHERS'] = '0'
}
$worker.StartInfo.Arguments = "$test --exact --ignored --test-threads=1 --nocapture"
$worker.StartInfo.CreateNoWindow = $true
$worker.StartInfo.RedirectStandardOutput = $true
$worker.StartInfo.RedirectStandardError = $true
# Rust prints UTF-8 microsecond durations even on legacy Windows code pages.
$worker.StartInfo.StandardOutputEncoding = [Text.Encoding]::UTF8
$worker.StartInfo.StandardErrorEncoding = [Text.Encoding]::UTF8
if ($CpuOnly) {
    $worker.StartInfo.EnvironmentVariables.Remove('OFFLINE_TEST_DIRECTML')
} else {
    $worker.StartInfo.EnvironmentVariables['OFFLINE_TEST_DIRECTML'] = '1'
}
$worker.StartInfo.EnvironmentVariables.Remove('OFFLINE_TEST_NORMAL_IMAGE')
if ($NormalImagePriority) {
    $worker.StartInfo.EnvironmentVariables['OFFLINE_TEST_NORMAL_IMAGE'] = '1'
}
$worker.StartInfo.EnvironmentVariables.Remove('OFFLINE_TEST_PER_IMAGE_ARENA')
if ($PerImageArena) {
    $worker.StartInfo.EnvironmentVariables['OFFLINE_TEST_PER_IMAGE_ARENA'] = '1'
}
$worker.StartInfo.EnvironmentVariables.Remove('OFFLINE_TEST_LARGER_VISION_BLOCKS')
if ($LargerVisionBlocks) {
    $worker.StartInfo.EnvironmentVariables['OFFLINE_TEST_LARGER_VISION_BLOCKS'] = '1'
}
# Keep competing CPU time out of process counters. Start the timer only
# after every competing task has actually hashed its first 1 MiB block.
$stop = [Threading.ManualResetEventSlim]::new()
$ready = [Threading.CountdownEvent]::new($BackgroundWorkers)
$jobs = @()
$pending = @()
$measuring = [Threading.ManualResetEventSlim]::new()
$started = $false
try {
    for ($i = 0; $i -lt $BackgroundWorkers; $i++) {
        $shell = [PowerShell]::Create()
        $jobs += $shell
        [void]$shell.AddScript({
            param($stop, $ready, $measuring)
            $completed = 0L
            $bytes = [byte[]]::new(1MB)
            $hash = [Security.Cryptography.SHA256]::Create()
            try {
                [void]$hash.ComputeHash($bytes)
                [void]$ready.Signal()
                # Count full blocks only. Never contend on a shared counter.
                while (!$measuring.IsSet -and !$stop.IsSet) { [void]$hash.ComputeHash($bytes) }
                while (!$stop.IsSet) {
                    [void]$hash.ComputeHash($bytes)
                    if (!$stop.IsSet) { $completed++ }
                }
                $completed
            } finally {
                $hash.Dispose()
            }
        }).AddArgument($stop).AddArgument($ready).AddArgument($measuring)
        $pending += $shell.BeginInvoke()
    }
    if (!$ready.Wait(30000)) { throw 'Background load failed to start.' }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $measuring.Set()
    $started = $worker.Start()
    if (!$started) { throw 'Native test worker did not start.' }
    $stdout = $worker.StandardOutput.ReadToEndAsync()
    $stderr = $worker.StandardError.ReadToEndAsync()
    $instance = "pid_$($worker.Id)_*"
    $samples = 0
    [long]$peakPrivate = 0
    [long]$peakDedicated = 0
    [long]$peakShared = 0
    # Observe gaps on the sampler clock, independently of timestamps inside
    # the worker. Include the final wait if the worker exits during a pause.
    $previousSample = $timer.ElapsedMilliseconds
    $longestGap = 0L
    while ($true) {
        $now = $timer.ElapsedMilliseconds
        $longestGap = [Math]::Max($longestGap, ($now - $previousSample))
        $previousSample = $now
        if ($worker.HasExited) { break }
        if ($timer.Elapsed.TotalSeconds -ge $TimeoutSeconds) {
            throw "Native test worker exceeded $TimeoutSeconds seconds."
        }
        $worker.Refresh()
        try {
            $peakPrivate = [Math]::Max($peakPrivate, $worker.PrivateMemorySize64)
        } catch {
            if ($worker.HasExited) { break }
            throw
        }
        if (!$CpuOnly) {
            $counters = $category.ReadCategory()
            [long]$dedicated = 0
            [long]$shared = 0
            foreach ($key in $counters['Dedicated Usage'].Keys) {
                if ($key -like $instance) {
                    $dedicated += $counters['Dedicated Usage'][$key].Sample.RawValue
                    $shared += $counters['Shared Usage'][$key].Sample.RawValue
                }
            }
            if ($dedicated -or $shared) {
                $samples++
                $peakDedicated = [Math]::Max($peakDedicated, $dedicated)
                $peakShared = [Math]::Max($peakShared, $shared)
            }
        }
        [void]$worker.WaitForExit(100)
    }
    $worker.WaitForExit()
    $stop.Set()
    $timer.Stop()
    "Background workers $BackgroundWorkers"
    if ($BackgroundWorkers) {
        $blocks = 0L
        for ($i = 0; $i -lt $jobs.Count; $i++) {
            $counts = $jobs[$i].EndInvoke($pending[$i])
            if ($jobs[$i].HadErrors -or $counts.Count -ne 1 -or $counts[0] -lt 0) {
                throw 'Background hashing failed.'
            }
            $blocks += [long]$counts[0]
        }
        # The window includes setup, warm queries and release when present.
        "Background completed $blocks MiB in $($timer.ElapsedMilliseconds) ms"
    }
    "Longest sampler interval $longestGap ms"
    $log = $stdout.GetAwaiter().GetResult()
    $log
    $errors = $stderr.GetAwaiter().GetResult()
    if ($errors) { Write-Warning $errors }
    if ($worker.ExitCode -or $log -notmatch 'test result: ok\. 1 passed') {
        throw 'Expected one passing native search test.'
    }
    if ($Cancellation -eq 'Archive' -and ([regex]::Matches($log, 'member stop at ')).Count -ne 4) {
        throw 'Expected all four interrupted member reads and replacement scans.'
    }
    if ($Cancellation -eq 'Inference' -and ($log -notmatch 'stop to graph end ' -or $log -notmatch 'switch to ranked result ')) {
        throw 'Expected an interrupted graph and a ranked replacement result.'
    }
    if ($Cancellation -eq 'Restart') {
        $retries = [regex]::Matches($log, '(?m)^(retry \d+|image-text) interruption \S+ next vision \S+\r?$')
        $order = $retries | ForEach-Object { $_.Groups[1].Value }
        if (($order -join ',') -ne 'retry 1,retry 2,retry 3,retry 4,retry 5,retry 6,image-text') {
            throw 'Expected six vision interruptions and one image-text interruption on the same archive.'
        }
    }
    if ($StartupOnly -and $log -notmatch 'startup profile ') {
        throw 'Expected a native test executable reporting model startup.'
    }
    if ($NormalImagePriority -and ([regex]::Matches($log, '(?m)^testing normal image priority\r?$')).Count -ne 8) {
        throw 'Expected all eight final image calculations to use normal priority.'
    }
    if ($PerImageArena -and ($log -notmatch 'testing per-image CPU arena' -or
        $log -notmatch 'automatic inference threads 4 on ')) {
        throw 'Expected a test binary supporting per-image reuse and an eligible four-thread CPU.'
    }
    if ($LargerVisionBlocks -and ($log -notmatch 'testing LargerVisionBlocks' -or
        $log -notmatch 'automatic inference threads 4 on ')) {
        throw 'Expected an eligible four-thread CPU and a test binary with LargerVisionBlocks support.'
    }
    # Sum durations before dividing. A mean of per-photo percentages would
    # give a small thumbnail as much weight as the longest recognition call.
    $visionWall = $visionCpu = $imageWall = $imageCpu = 0L
    foreach ($sample in [regex]::Matches($log, 'graph (vision|image text) wall (\d+) cpu (\d+) us')) {
        $wall = [long]$sample.Groups[2].Value
        $cpu = [long]$sample.Groups[3].Value
        $imageWall += $wall
        $imageCpu += $cpu
        if ($sample.Groups[1].Value -eq 'vision') {
            $visionWall += $wall
            $visionCpu += $cpu
        }
    }
    if ($visionWall -gt 0) {
        'Vision CPU {0:F2}s over {1:F2}s, {2:F3} active logical processors' -f (
            $visionCpu / 1e6), ($visionWall / 1e6), ($visionCpu / $visionWall)
        'Recognition including final calculation CPU {0:F2}s over {1:F2}s, {2:F3} active logical processors' -f (
            $imageCpu / 1e6), ($imageWall / 1e6), ($imageCpu / $imageWall)
    }
    if ($CpuOnly) {
        "CPU-only peak private $peakPrivate bytes"
    } else {
        if (!$samples) { throw 'Expected nonzero GPU memory samples.' }
        "GPU samples $samples peak dedicated $peakDedicated shared $peakShared private $peakPrivate bytes"
    }
} finally {
    $stop.Set()
    try {
        # Disposing a Process only closes its handle. Stop our own test on sampler failure.
        if ($started -and !$worker.HasExited) {
            try { $worker.Kill() } catch {
                if (!$worker.HasExited) { throw }
            }
            if (!$worker.WaitForExit(5000)) { throw 'Native test worker failed to stop.' }
        }
    } finally {
        foreach ($shell in $jobs) { $shell.Dispose() }
        $measuring.Dispose()
        $ready.Dispose()
        $stop.Dispose()
        $worker.Dispose()
    }
}