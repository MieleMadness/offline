param(
    [Parameter(Mandatory=$true)][string]$Executable,
    [string]$NodeExe='node',
    [switch]$WorkspaceLifecycle,
    [switch]$InProcess,
    [switch]$RecoveryOnly,
    [switch]$LargeOnly,
    [switch]$NearLimit,
    [switch]$LimitedHeap,
    [switch]$RestorePressure,
    [string]$ScreenshotDirectory
)
$ErrorActionPreference='Stop'
if ($RestorePressure -and (!$LargeOnly -or $NearLimit -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:GITHUB_ACTIONS -ne 'true' -or !$env:OFFLINE_TEST_VOLUME -or
    [IO.Path]::GetPathRoot([IO.Path]::GetTempPath()) -ne $env:OFFLINE_TEST_VOLUME)) {
    throw 'Use the hosted isolated restore volume.'
}
if ($NearLimit -or $LimitedHeap) { $LargeOnly=$true }
if ($LargeOnly -and ($RecoveryOnly -or !$InProcess)) { throw 'Use -LargeOnly with -InProcess alone.' }
if ($RecoveryOnly -and !$InProcess) { throw 'Recovery checks require the isolated test host.' }
$nativeExe=(Resolve-Path -LiteralPath $Executable).Path
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$expectedVersion=(Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$metadata=(Get-Item -LiteralPath $nativeExe).VersionInfo
if ($InProcess) {
    if ($nativeExe -notmatch '[\\/]debug[\\/]examples[\\/]workspace_qa\.exe$') {
        throw 'Use the debug workspace_qa example.'
    }
} elseif((Split-Path (Split-Path $nativeExe) -Leaf) -ne 'debug' -or $metadata.ProductName -ne 'Offline' -or $metadata.ProductVersion -ne $expectedVersion) {
    throw 'Use the current Offline debug executable built with scripts/native-history-qa.tauri.json.'
}
$qaRoot=Join-Path ([IO.Path]::GetTempPath()) ('offline-native-history-'+[guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $qaRoot | Out-Null
$fixture=Join-Path $qaRoot 'fictional.zip'
$file=[IO.File]::Open($fixture,[IO.FileMode]::CreateNew)
try {
    $zip=[IO.Compression.ZipArchive]::new($file,[IO.Compression.ZipArchiveMode]::Create,$true)
    try {
        $entry=$zip.CreateEntry('posts/your_posts_1.json',[IO.Compression.CompressionLevel]::NoCompression)
        $stream=$entry.Open()
        try {
            $posts=@(0..500 | ForEach-Object { @{text="Fictional native record $_"} })
            $bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $posts -Compress -Depth 4))
            $stream.Write($bytes,0,$bytes.Length)
        } finally { $stream.Dispose() }
        $image=$zip.CreateEntry('photos/test.png',[IO.Compression.CompressionLevel]::NoCompression).Open()
        try {
            $pixel=[Convert]::FromBase64String('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==')
            $image.Write($pixel,0,$pixel.Length)
        } finally { $image.Dispose() }
        if ($InProcess) {
            foreach ($number in 2..6) {
                $photo=$zip.CreateEntry("photos/test$number.png",[IO.Compression.CompressionLevel]::NoCompression).Open()
                try { $photo.Write($pixel,0,$pixel.Length) } finally { $photo.Dispose() }
            }
        }
        $padding=$zip.CreateEntry('media/fictional-padding.bin',[IO.Compression.CompressionLevel]::NoCompression).Open()
        try { $chunk=New-Object byte[] (1024*1024); for($i=0;$i -lt 64;$i++) { $padding.Write($chunk,0,$chunk.Length) } }
        finally { $padding.Dispose() }
    } finally { $zip.Dispose() }
} finally { $file.Dispose() }
if ($InProcess -and !$RecoveryOnly -and !$LargeOnly) {
    # Exercise the directory reuse boundary with tiny, synthetic PNGs.
    $gallery=[IO.Compression.ZipFile]::Open((Join-Path $qaRoot 'gallery-scale.zip'),[IO.Compression.ZipArchiveMode]::Create)
    try {
        for ($n=0; $n -lt 20016; $n++) {
            $albumFolder=if ($n%2) { 'Lakes' } else { 'Lake' }
            $picture=$gallery.CreateEntry("photos/$albumFolder/shot-$n.png",[IO.Compression.CompressionLevel]::NoCompression).Open()
            try { $picture.Write($pixel,0,$pixel.Length) } finally { $picture.Dispose() }
        }
    } finally { $gallery.Dispose() }
}
# Keep album metadata separate from the two-page post history fixture.
$mediaFile=[IO.File]::Open((Join-Path $qaRoot 'media.zip'),[IO.FileMode]::CreateNew)
try {
    $zip=[IO.Compression.ZipArchive]::new($mediaFile,[IO.Compression.ZipArchiveMode]::Create,$true)
    try {
        $image=$zip.CreateEntry('photos/test.png').Open()
        try { $image.Write($pixel,0,$pixel.Length) } finally { $image.Dispose() }
        # Generated 32x24 VP8 WebM of solid colors from a synthetic canvas.
        $clip=$zip.CreateEntry('videos/colors.webm').Open()
        try {
            $frames=[Convert]::FromBase64String('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAJFEU2bdLlNu4tTq4QVSalmU6yBbk27i1OrhBZUrmtTrIGTTbuLU6uEH0O2dVOsgdRNu4xTq4QcU7trU6yCAjPsrgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBEiYRDspmaTYCGQ2hyb21lV0GGQ2hyb21lFlSua7yuuteBAXPFh6DWGd8ptDGDgQFV7oEBhoVWX1ZQOOCdsIEguoEYU8CBAVWwkFWxgQFVuYECVbqBDVW7gQEfQ7Z1AQAAAAAAAVPngQCg4aG0gQAAAHACAJ0BKiAAGAAABwiFhYiZhIgBJBATp5YzD/AA/v7A5bff++BP/94E//3gT/bYAHWhqKam7oEBpaFQAgCdASogABgAAAcIhYWImYSIASQQADyHnk4A/v+6gwCgyaGogQB7ABECAAAQCSAAwGKKfIbco4G3KAD+/5fx6D4uX8szhXpsWil4AHWhmaaX7oEBpZLRAQAAEAkgAMAAwsF/oABDgAD7gQCg0KGvgQDxAPEBAAAQCSAAwAFSv6BgBKCAAP79bvNaRCD//1Gz//qNn//UbP/UPKGHw8B1oZmml+6BAaWS0QEAABAJIADAAMLBf6AAQ4AA+4F7oM6hrYEBZQARAgAAEAkgAMAA8i//oABuKqgA/v1u81pEIP//UbP/+o2f/9Rs/9QeAHWhmaaX7oEBpZLRAQAAEAkgAMAAwsF/oABDgAD7gfEcU7trjbuLs4EAt4b3gQHxgdQ=')
            $clip.Write($frames,0,$frames.Length)
        } finally { $clip.Dispose() }
        if (!$LargeOnly -and !$RecoveryOnly) {
            # Duplicate the VP8 cluster at 2.5 s, separated by a 65 MiB EBML Void.
            # Offsets are relative to the Segment payload. Update SeekHead, Duration,
            # Segment length and both cue points without allocating a large buffer.
            if ($frames.Length -ne 629 -or $frames[260] -ne 0x1f -or $frames[611] -ne 0x1c) { throw 'Unexpected VP8 fixture' }
            $prefix=[byte[]]$frames[0..610]
            ([byte[]](0x04,0x10,0x03,0xb6)).CopyTo($prefix,44)
            $prefix[52]=0xbb
            $prefix[97]=0x8e
            ([byte[]](0x84,0x04,0x10,0x03,0x93,0xec,0xac)).CopyTo($prefix,107)
            $duration=[BitConverter]::GetBytes([single]2857)
            [Array]::Reverse($duration)
            $duration.CopyTo($prefix,173)
            $last=[byte[]]($frames[260..272]+@(0x82,0x09,0xc4)+$frames[275..610])
            $last[11]=0x54
            $cues=[byte[]]($frames[611..628]+@(0xbb,0x8f,0xb3,0x82,0x09,0xc4,0xb7,0x89,0xf7,0x81,1,0xf1,0x84,4,0x10,2,0x33))
            $cues[4]=0x9e
            $zeros=New-Object byte[] (1024*1024)
            foreach ($mode in 'stored','deflated') {
                $compression=if ($mode -eq 'stored') {[IO.Compression.CompressionLevel]::NoCompression} else {[IO.Compression.CompressionLevel]::Fastest}
                $long=$zip.CreateEntry("videos/$mode.webm",$compression).Open()
                try {
                    $long.Write($prefix,0,$prefix.Length)
                    $long.Write([byte[]](0xec,0x14,0x0f,0xff,0xfb),0,5)
                    $long.Write($zeros,0,$zeros.Length-5)
                    for ($j=0;$j -lt 64;$j++) { $long.Write($zeros,0,$zeros.Length) }
                    $long.Write($last,0,$last.Length)
                    $long.Write($cues,0,$cues.Length)
                } finally { $long.Dispose() }
            }
        }
        # Complete container boundaries, but no decodable tracks.
        $badClip=$zip.CreateEntry('videos/broken.3GP').Open()
        try {
            $badBytes=[Convert]::FromBase64String('AAAAEGZ0eXAzZ3A2Li4uLgAAAAltb292eAAAAAltZGF0eA==')
            $badClip.Write($badBytes,0,$badBytes.Length)
        } finally { $badClip.Dispose() }
        # HEIC header with no valid frame. Exercise recovery even without a Windows codec.
        $broken=$zip.CreateEntry('photos/broken.HEIC').Open()
        try {
            $bad=[Convert]::FromBase64String('AAAAGGZ0eXBoZWljAAAAAG1pZjFoZWljAAAAAA==')
            $broken.Write($bad,0,$bad.Length)
        } finally { $broken.Dispose() }
        $album=$zip.CreateEntry('photos_and_videos/photo_albums_2.json').Open()
        try {
            $links=[Text.Encoding]::UTF8.GetBytes('{"albums_v2":{"data":[{"album_name":"Colors","photos":[{"uri":"photos/test.png"}],"videos":["videos/colors.webm","videos/stored.webm","videos/deflated.webm",{"video":{"uri":"videos/broken.3GP"}},"missing.mp4"]}]}}')
            $album.Write($links,0,$links.Length)
        } finally { $album.Dispose() }
    } finally { $zip.Dispose() }
} finally { $mediaFile.Dispose() }
if ($InProcess) {
    # Three record batches with stable ordinals. Only the temporary QA profile
    # receives the quota override. Never consume free space on the host drive.
    $recoveryPath=Join-Path $qaRoot 'recovery.zip'
    $recoveryZip=[IO.Compression.ZipFile]::Open($recoveryPath,[IO.Compression.ZipArchiveMode]::Create)
    try {
        $rows=@(0..1002 | ForEach-Object { @{text="Fictional recovery row $_"; timestamp=1609459200+$_} })
        $stream=$recoveryZip.CreateEntry('posts/your_posts_1.json').Open()
        try {
            $bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $rows -Compress))
            $stream.Write($bytes,0,$bytes.Length)
        } finally { $stream.Dispose() }
    } finally { $recoveryZip.Dispose() }
    $recoveryHash=(Get-FileHash -LiteralPath $recoveryPath -Algorithm SHA256).Hash
}
if ($InProcess -and !$RecoveryOnly) {
    # Full-size JSON members, plus one over the limit to exercise the skip receipt.
    $largePath=Join-Path $qaRoot 'large.zip'
    $largeZip=[IO.Compression.ZipFile]::Open($largePath,[IO.Compression.ZipArchiveMode]::Create)
    try {
        $body='x' * 3950
        $lastDocument=if ($NearLimit) { 91 } else { 26 }
        foreach ($doc in 1..$lastDocument) {
            $name='posts/your_posts_{0:D2}.json' -f $doc
            $stream=$largeZip.CreateEntry($name,[IO.Compression.CompressionLevel]::NoCompression).Open()
            try {
                $rows=@(0..999 | ForEach-Object { '{"text":"Fictional volume ' + $doc + '-' + $_ + ' ' + $body + '"}' })
                $json='[' + ($rows -join ',') + ']'
                $bytes=[Text.Encoding]::UTF8.GetBytes($json.PadRight(4MB + [int]($doc -eq $lastDocument)))
                $stream.Write($bytes,0,$bytes.Length)
            } finally { $stream.Dispose() }
        }
    } finally { $largeZip.Dispose() }
    $largeHash=(Get-FileHash -LiteralPath $largePath -Algorithm SHA256).Hash
}
if ($InProcess -and !$RecoveryOnly -and !$LargeOnly) {
    $historyFile=[IO.File]::Open((Join-Path $qaRoot 'history.zip'),[IO.FileMode]::CreateNew)
    try {
        $historyZip=[IO.Compression.ZipArchive]::new($historyFile,[IO.Compression.ZipArchiveMode]::Create,$true)
        try {
            $rows=@(0..10250 | ForEach-Object {
                $post=@{text="Fictional history row $_"}
                if ($_ -eq 0) { $post.view_count=1875; $post.like_count=0; $post.comment_count=8 }
                if ($_ -eq 10249) { $post.view_count=500; $post.like_count=47; $post.share_count=3 }
                if ($_ -lt 10250) { $post.timestamp = 1609459200 + $_ * 3600 }
                # 26 groups across two ZIP entries. The newest spans two comparison pages.
                if (($_ -ge 600 -and $_ -le 625) -or ($_ -ge 1600 -and $_ -le 1650)) {
                    $original = if ($_ -lt 1000) { $_ } else { [Math]::Min(625, $_ - 1000) }
                    $post.text="Fictional field journal, day $($original - 599). We took the riverside trail home."
                    $post.author="Avery Hart"
                    $post.timestamp=1609459200 + $original * 3600
                    $post.share_count = if ($_ -lt 1000) { 0 } else { 2 }
                }
                if ($_ -eq 499) { $post.timestamp = 1609459200 + 500 * 3600 }
                $post
            })
            # One folder spans reverse-ordered JSON and older HTML. The second shares its title.
            $messages=@(12000..0 | ForEach-Object {
                $message=@{sender_name="Morgan"; content="Fictional message $_"; timestamp=1640995200 + $_ * 3600}
                if ($_ -eq 101) { $message.files=@(@{uri="files/fictional.pdf"}) }
                $message
            })
            $thread=@{title="Weekend plans"; participants=@(@{name="Morgan"}); messages=$messages}
            $early='<h1>Weekend plans</h1><article class="_a6-g"><div class="_a6-h">Jules</div><div class="_a6-p">Earlier HTML message</div><time datetime="2021-01-01T00:00:00Z">January</time></article><article class="_a6-g"><div class="_a6-h">Jules</div><div class="_a6-p">Undated HTML message</div></article>'
            $other='{"title":"Weekend plans","messages":[{"sender_name":"Casey","content":"Separate chat","timestamp":1577836800}]}'
            $account=@(0..904 | ForEach-Object {
                @{title="Fictional profile note $_"; value="Private fixture value $_"; timestamp=1700000000 + $_}
            })
            $items=[ordered]@{
                'posts/your_posts_1.json'=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject ($rows[0..999]) -Compress -Depth 4))
                'posts/your_posts_4.json'=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject ($rows[1000..10250]) -Compress -Depth 4))
                'posts/your_posts_2.json'=[Text.Encoding]::UTF8.GetBytes('{malformed')
                'posts/your_posts_3.html'=[byte[]]@(255,254,253)
                'personal_information/profile.json'=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $account -Compress -Depth 4))
                'messages/inbox/morgan_group/message_1.json'=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $thread -Compress -Depth 5))
                'messages/inbox/morgan_group/message_2.html'=[Text.Encoding]::UTF8.GetBytes($early)
                'messages/inbox/casey_group/message_1.json'=[Text.Encoding]::UTF8.GetBytes($other)
            }
            foreach ($n in 1..24) {
                $chat=@{title="Book club $n"; messages=@(@{sender_name="Avery"; content="Club note $n"; timestamp=1500000000 - $n})}
                $items["messages/inbox/club_$n/message_1.json"]=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $chat -Compress -Depth 4))
            }
            foreach ($pair in $items.GetEnumerator()) {
                $stream=$historyZip.CreateEntry($pair.Key,[IO.Compression.CompressionLevel]::NoCompression).Open()
                try { $stream.Write($pair.Value,0,$pair.Value.Length) } finally { $stream.Dispose() }
            }
        } finally { $historyZip.Dispose() }
    } finally { $historyFile.Dispose() }
}
$saved=@{}
foreach($key in @('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS','WEBVIEW2_USER_DATA_FOLDER','OFFLINE_FACE_TEST_CACHE','OFFLINE_SYNTHETIC_ROOT')) {
    $saved[$key]=[Environment]::GetEnvironmentVariable($key,'Process')
}
try {
    $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $qaRoot 'isolated-webview'
    $env:OFFLINE_FACE_TEST_CACHE=Join-Path $qaRoot 'unused-model-cache'
    $stderr=Join-Path $qaRoot 'startup.log'
    if ($InProcess) {
        $env:OFFLINE_SYNTHETIC_ROOT=$qaRoot
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--disable-gpu'
        if ($LimitedHeap) {
            $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS+=' --js-flags=--max-old-space-size=128 --enable-precise-memory-info'
        }
        $phases=@('recovery-interrupt','recovery-resume','recovery-restore')
        if (!$RecoveryOnly) { $phases+=@('large-start','large-resume','large-interrupt','large-commit','large-restore','large-reopen') }
        if ($LargeOnly) { $phases=@('large-start','large-resume','large-interrupt','large-commit','large-restore','large-reopen') }
        elseif (!$RecoveryOnly) { $phases+=@('workspace','index-start','index-switch','index-resume','image-start','image-resume','history-start','history-resume') }
        if ($RestorePressure) {
            $phases=@('large-start','large-resume','large-interrupt','large-pressure','large-commit','large-restore','large-reopen')
        }
        foreach ($phase in $phases) {
            if ($phase -eq 'workspace') { $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $qaRoot 'isolated-webview' }
            elseif ($phase -in @('large-interrupt','large-pressure','large-commit','large-restore','large-reopen')) { $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $qaRoot 'isolated-large-restore' }
            elseif ($phase -like 'large-*') { $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $qaRoot 'isolated-large' }
            elseif ($phase -eq 'recovery-restore') { $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $qaRoot 'isolated-restore' }
            elseif ($phase -like 'recovery-*') { $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $qaRoot 'isolated-recovery' }
            elseif ($phase -like 'history-*') { $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $qaRoot 'isolated-import' }
            elseif ($phase -like 'image-*') { $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $qaRoot 'isolated-image' }
            elseif ($phase -ne 'workspace') { $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path $qaRoot 'isolated-index' }
            $stderr=Join-Path $qaRoot "$phase.log"
            $owned=Start-Process -FilePath $nativeExe -ArgumentList $phase -PassThru -WindowStyle Hidden -RedirectStandardError $stderr
            try {
                # The final process exercises the full import and all saved views.
                $timeoutMs = if ($phase -like 'large-*' -or $phase -eq 'history-resume') { 600000 } else { 150000 }
                if ($phase -like 'large-*') {
                    $timer=[Diagnostics.Stopwatch]::StartNew()
                    $peak=0L
                    while (!$owned.WaitForExit(250)) {
                        if ($timer.ElapsedMilliseconds -ge $timeoutMs) { throw "Workspace test timed out during $phase" }
                        $owned.Refresh()
                        try { $peak=[Math]::Max($peak,$owned.WorkingSet64) }
                        catch { if (!$owned.HasExited) { throw } }
                    }
                    Write-Output "$phase sampled native host working set peak in bytes $peak"
                } elseif (!$owned.WaitForExit($timeoutMs)) { throw "Workspace test timed out during $phase" }
                $owned.WaitForExit()
                $expectedExit = if ($phase -in @('recovery-interrupt','large-interrupt','large-commit')) { 73 } else { 0 }
                if ($owned.ExitCode -ne $expectedExit -or !(Select-String -LiteralPath $stderr -SimpleMatch '"fictionalDataOnly": true' -Quiet)) {
                    throw "Workspace test failed with exit code $($owned.ExitCode)"
                }
                if ($phase -like 'large-*' -and (Get-FileHash -LiteralPath $largePath -Algorithm SHA256).Hash -ne $largeHash) {
                    throw 'Large import changed the fictional ZIP.'
                }
                if ($phase -like 'recovery-*' -and (Get-FileHash -LiteralPath $recoveryPath -Algorithm SHA256).Hash -ne $recoveryHash) {
                    throw 'Recovery changed the fictional ZIP.'
                }
            } finally {
                if (!$owned.HasExited) { $owned.Kill(); $owned.WaitForExit() }
                Get-Content -LiteralPath $stderr -Tail 50
            }
            if ($ScreenshotDirectory -and $phase -ne 'workspace' -and $phase -notlike 'large-*' -and $phase -notlike 'recovery-*') {
                $folder=New-Item -ItemType Directory -Path $ScreenshotDirectory -Force
                Copy-Item -LiteralPath (Join-Path $qaRoot "$phase.png") -Destination $folder.FullName
                if ($phase -eq 'history-resume') {
                    foreach ($screen in 'messages-light','messages-dark','search-light','search-dark','dashboard-1320','dashboard-900','dashboard-375','engagement-1320','engagement-900','engagement-375','review-list','review-comparison','review-narrow') {
                        Copy-Item -LiteralPath (Join-Path $qaRoot "$screen.png") -Destination $folder.FullName
                    }
                }
                if ($phase -like 'history-*') {
                    Copy-Item -LiteralPath (Join-Path $qaRoot ($phase.Replace('history','timeline')+'.png')) -Destination $folder.FullName
                }
            }
        }
        return
    }
    $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
    $listener.Start(); $port=$listener.LocalEndpoint.Port; $listener.Stop()
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=$port --remote-debugging-address=127.0.0.1 --disable-gpu"
    $owned=Start-Process -FilePath $nativeExe -PassThru -WindowStyle Hidden -RedirectStandardError $stderr
    try {
        $mode=if($WorkspaceLifecycle) { 'workspace' } else { 'history' }
        & $NodeExe (Join-Path $PSScriptRoot 'check-native-history.mjs') $port $fixture $mode $ScreenshotDirectory
        if($LASTEXITCODE -ne 0) {
            $owned.Refresh()
            if ($owned.HasExited) { Write-Warning "Offline exited with code $($owned.ExitCode)" }
            else {
                $children=@(Get-Process msedgewebview2 -ErrorAction SilentlyContinue | Where-Object { $_.Parent.Id -eq $owned.Id })
                Write-Warning "Offline running with $($children.Count) WebView2 child processes."
            }
            if ($env:GITHUB_ACTIONS -eq 'true') { Get-Content -LiteralPath $stderr -Tail 16 }
            throw 'Native history acceptance failed.'
        }
    } finally {
        if(!$owned.HasExited) { $owned.Kill(); $owned.WaitForExit() }
    }
} finally {
    foreach($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key,$saved[$key],'Process') }
    # This directory was created above and contains only fictional data. Check its final location before cleanup.
    $resolved=[IO.Path]::GetFullPath($qaRoot)
    $temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    if([IO.Path]::GetDirectoryName($resolved) -ne $temp -or [IO.Path]::GetFileName($resolved) -notlike 'offline-native-history-*') {
        throw 'Refusing cleanup outside the owned native acceptance directory.'
    }
    Remove-Item -LiteralPath $fixture -Force -ErrorAction SilentlyContinue
    for ($attempt=0; $attempt -lt 10; $attempt++) {
        if (-not (Test-Path -LiteralPath $resolved)) { break }
        try { Remove-Item -LiteralPath $resolved -Recurse -Force -ErrorAction Stop; break }
        catch {
            if ($attempt -eq 9) { Write-Warning "Fictional WebView2 profile retained: $resolved" }
            else { Start-Sleep -Milliseconds 300 }
        }
    }
}
