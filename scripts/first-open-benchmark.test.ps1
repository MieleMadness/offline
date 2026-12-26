# Focused synthetic tests for the -FirstOpen benchmark helpers and guards.
# pwsh -NoProfile -File scripts/first-open-benchmark.test.ps1
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'first-open-benchmark.ps1')
$stress=Join-Path $PSScriptRoot 'verify-gallery-stress.ps1'
$script:failures=0

function Test-Case([string]$Name,[scriptblock]$Body) {
    try { & $Body; Write-Output "ok   $Name" }
    catch { $script:failures++; Write-Output "FAIL $Name :: $($_.Exception.Message)" }
}
function Assert-Equal($Expected,$Actual,[string]$What) {
    if ("$Expected" -cne "$Actual") { throw "$What expected '$Expected' got '$Actual'" }
}
function Assert-Throws([scriptblock]$Body,[string]$Pattern) {
    try { & $Body } catch {
        if ($_.Exception.Message -notmatch $Pattern) { throw "Wrong error: $($_.Exception.Message)" }
        return
    }
    throw "Expected an error matching '$Pattern'."
}

$temp=New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ('offline-first-open-test-'+[guid]::NewGuid()))
try {
    Test-Case 'schedule alternates age order and numbers every sample' {
        $plan=@(Get-FirstOpenSchedule @(0,60000) 3)
        Assert-Equal '0 60000 60000 0 0 60000' ($plan.TargetAgeMs -join ' ') 'ages'
        Assert-Equal '1 1 2 2 3 3' ($plan.Round -join ' ') 'rounds'
        Assert-Equal '1 2 3 4 5 6' ($plan.Sample -join ' ') 'samples'
        $three=@(Get-FirstOpenSchedule @(0,1000,5000) 2)
        Assert-Equal '0 1000 5000 5000 1000 0' ($three.TargetAgeMs -join ' ') 'three ages'
        Assert-Equal '250 250' (@(Get-FirstOpenSchedule @(250) 2).TargetAgeMs -join ' ') 'single age'
        Assert-Equal '0' (@(Get-FirstOpenSchedule @(0) 1).TargetAgeMs -join ' ') 'lone zero age'
    }

    Test-Case 'schedule rejects duplicate, empty and zero-repeat plans' {
        Assert-Throws { Get-FirstOpenSchedule @(0,0) 1 } 'distinct'
        Assert-Throws { Get-FirstOpenSchedule @() 1 } 'at least one'
        Assert-Throws { Get-FirstOpenSchedule @(0) 0 } 'at least 1'
    }

    Test-Case 'default variant list is just Zip and keeps the original schedule' {
        $plan=@(Get-FirstOpenSchedule @(0,60000) 2)
        Assert-Equal 'Zip Zip Zip Zip' ($plan.Variant -join ' ') 'default variants'
        Assert-Equal '0 60000 60000 0' ($plan.TargetAgeMs -join ' ') 'default ages'
        Assert-Equal 'first-open-3.zip' (Get-FirstOpenFixtureName $plan[2]) 'default name'
        $param=(Get-Command $stress).ScriptBlock.Ast.ParamBlock.Parameters | Where-Object { $_.Name.VariablePath.UserPath -eq 'FirstOpenVariants' }
        Assert-Equal "@('Zip')" $param.DefaultValue.Extent.Text 'script default'
    }

    Test-Case 'schedule interleaves variants within ages and reverses whole rounds' {
        $plan=@(Get-FirstOpenSchedule @(0,60000) 2 @('Zip','FillerAsDat'))
        Assert-Equal 'Zip FillerAsDat Zip FillerAsDat FillerAsDat Zip FillerAsDat Zip' ($plan.Variant -join ' ') 'variants'
        Assert-Equal '0 0 60000 60000 60000 60000 0 0' ($plan.TargetAgeMs -join ' ') 'ages'
        Assert-Equal '1 1 1 1 2 2 2 2' ($plan.Round -join ' ') 'rounds'
        Assert-Equal '1 2 3 4 5 6 7 8' ($plan.Sample -join ' ') 'samples'
        # Each (variant, age) appears once per round, and ABBA pairs balance positions.
        $four=@(Get-FirstOpenSchedule @(0) 4 @('Zip','ZipAsDat','FillerAsZip','FillerAsDat'))
        foreach ($v in 'Zip','ZipAsDat','FillerAsZip','FillerAsDat') {
            $positions=@($four | Where-Object Variant -eq $v | ForEach-Object { ($_.Sample-1)%4 })
            Assert-Equal '6' (($positions | Measure-Object -Sum).Sum) "$v position sum"
        }
        Assert-Equal 'first-open-2.dat first-open-3.zip first-open-4.dat' (($four[1..3] | ForEach-Object { Get-FirstOpenFixtureName $_ }) -join ' ') 'names'
    }

    Test-Case 'variant parsing canonicalizes and rejects unknown, duplicate and empty' {
        Assert-Equal 'Zip FillerAsDat' ((ConvertTo-FirstOpenVariants @('zip, filleRasdat')) -join ' ') 'canonical'
        Assert-Equal 'ZipAsDat FillerAsZip' ((ConvertTo-FirstOpenVariants @('ZipAsDat','FillerAsZip')) -join ' ') 'array form'
        Assert-Equal 'String[]' (ConvertTo-FirstOpenVariants 'Zip').GetType().Name 'single stays an array'
        Assert-Throws { ConvertTo-FirstOpenVariants 'Zip,Rar' } "Unknown first-open variant 'Rar'"
        Assert-Throws { ConvertTo-FirstOpenVariants 'Zip,zip' } 'distinct'
        Assert-Throws { ConvertTo-FirstOpenVariants 'Zip,' } "Unknown first-open variant ''"
        Assert-Throws { ConvertTo-FirstOpenVariants 'Zip*' } 'Unknown'
        Assert-Throws { Get-FirstOpenSchedule @(0) 1 @('Zip','Bogus') } 'Unknown'
        Assert-Throws { Get-FirstOpenSchedule @(0) 1 @('Zip','Zip') } 'distinct'
        Assert-Throws { Get-FirstOpenSchedule @(0) 1 @() } 'at least one first-open variant'
    }

    Test-Case 'schedule caps total fresh fixtures at 60 without rejecting any former default-variant plan' {
        Assert-Equal '60' @(Get-FirstOpenSchedule @(1,2,3,4,5,6) 10).Count 'largest Zip-only plan'
        Assert-Equal '60' @(Get-FirstOpenSchedule @(1,2,3) 5 @('Zip','ZipAsDat','FillerAsZip','FillerAsDat')).Count 'at the cap'
        Assert-Throws { Get-FirstOpenSchedule @(1,2,3,4,5,6) 3 @('Zip','ZipAsDat','FillerAsZip','FillerAsDat') } 'needs 72 fresh fixtures; the limit is 60'
    }

    Test-Case 'filler is deterministic, exact length, marked and free of ZIP signatures' {
        $a=Join-Path $temp 'filler-a.dat'; $b=Join-Path $temp 'filler-b.zip'; $c=Join-Path $temp 'filler-c.dat'
        $length=4MB+7
        New-FirstOpenFiller $a $length 7401
        New-FirstOpenFiller $b $length 7401
        New-FirstOpenFiller $c $length 7402
        $bytes=[IO.File]::ReadAllBytes($a)
        Assert-Equal $length $bytes.Length 'length across a partial block'
        Assert-Equal '-1' ([Array]::IndexOf($bytes,[byte]0x50)) 'no P byte, so no PK signature'
        Assert-Equal 'OFFLINE FILLER' ([Text.Encoding]::ASCII.GetString($bytes,0,14)) 'marker'
        if (@($bytes[16..4095] | Select-Object -Unique).Count -lt 200) { throw 'Filler is not high-entropy' }
        Assert-Equal (Get-FileHash $a).Hash (Get-FileHash $b).Hash 'same seed same bytes'
        if ((Get-FileHash $a).Hash -eq (Get-FileHash $c).Hash) { throw 'Different seeds gave the same bytes' }
        if ((Get-FirstOpenFillerSeed 1) -eq (Get-FirstOpenFillerSeed 2)) { throw 'Seeds not distinct per sample' }
        $tiny=Join-Path $temp 'filler-tiny.dat'
        New-FirstOpenFiller $tiny 5 1
        Assert-Equal 'OFFLI' ([Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($tiny))) 'tiny truncates marker'
        Assert-Throws { New-FirstOpenFiller $a 10 1 } 'exists'
        Assert-Equal $length (Get-Item -LiteralPath $a).Length 'existing file untouched'
        Assert-Throws { New-FirstOpenFiller (Join-Path $temp 'zero.dat') 0 1 } 'positive'
        $row=Measure-FirstOpenSample $c ([Diagnostics.Stopwatch]::StartNew()) ([pscustomobject]@{Sample=4;Round=1;TargetAgeMs=0;Variant='FillerAsDat'})
        Assert-Equal "FillerAsDat $length" "$($row.Variant) $($row.Bytes)" 'filler sample'
        if ((Format-FirstOpenSample $row) -notmatch 'fingerprints=matched variant=FillerAsDat$') { throw 'Variant not appended to sample line' }
        foreach ($f in $a,$b,$c,$tiny) { Remove-Item -LiteralPath $f }
    }

    Test-Case 'summary groups by variant and age in first-appearance order' {
        $rows=@(
            [pscustomobject]@{Sample=1;TargetAgeMs=0;Variant='Zip';OpenMs=11000;ReopenMs=11000}
            [pscustomobject]@{Sample=2;TargetAgeMs=0;Variant='FillerAsZip';OpenMs=1;ReopenMs=0.5}
            [pscustomobject]@{Sample=3;TargetAgeMs=60000;Variant='Zip';OpenMs=2;ReopenMs=0.5}
            [pscustomobject]@{Sample=4;TargetAgeMs=60000;Variant='FillerAsZip';OpenMs=3;ReopenMs=0.5}
            [pscustomobject]@{Sample=5;TargetAgeMs=60000;Variant='FillerAsZip';OpenMs=5;ReopenMs=0.5}
            [pscustomobject]@{Sample=6;TargetAgeMs=0;Variant='Zip';OpenMs=11002;ReopenMs=11000}
        )
        $summary=@(Get-FirstOpenSummary $rows 1000)
        Assert-Equal 'Zip/0 FillerAsZip/0 Zip/60000 FillerAsZip/60000' (($summary | ForEach-Object { "$($_.Variant)/$($_.TargetAgeMs)" }) -join ' ') 'keys'
        Assert-Equal '2 1 1 2' ($summary.Samples -join ' ') 'counts'
        Assert-Equal '1,6' ($summary[0].SlowSamples -join ',') 'slow Zip at 0'
        Assert-Equal '0' $summary[1].SlowOpens 'filler at 0 not slow'
        Assert-Equal '4' $summary[3].MedianOpenMs 'filler median at 60000'
        if ((Format-FirstOpenSummary $summary[1] 1000) -notmatch ' variant=FillerAsZip$') { throw 'Variant not appended to summary line' }
        # Rows without a variant (older callers) count as Zip.
        $legacy=@(Get-FirstOpenSummary @([pscustomobject]@{Sample=1;TargetAgeMs=0;OpenMs=1;ReopenMs=1},$rows[0]) 1000)
        Assert-Equal '1' $legacy.Count 'missing variant grouped with Zip'
    }

    Test-Case 'summary excludes rejected wrong-length samples' {
        $rows=@(
            [pscustomobject]@{Sample=1;TargetAgeMs=0;OpenMs=2;ReopenMs=1;Variant='Zip'}
            [pscustomobject]@{Sample=2;TargetAgeMs=0;OpenMs=99999;ReopenMs=99999;Variant='Zip';Rejected='length'}
            [pscustomobject]@{Sample=3;TargetAgeMs=0;OpenMs=4;ReopenMs=1;Variant='FillerAsZip';Rejected='length'}
        )
        $summary=@(Get-FirstOpenSummary $rows 1000)
        Assert-Equal '1' $summary.Count 'rejected-only group dropped'
        Assert-Equal '1' $summary[0].Samples 'count'
        Assert-Equal '2' $summary[0].MaxOpenMs 'rejected open ignored'
        Assert-Equal '0' $summary[0].SlowOpens 'rejected not slow'
    }
    Test-Case 'summary groups by age with medians and every slow sample' {
        $rows=@(
            [pscustomobject]@{Sample=1;TargetAgeMs=0;OpenMs=11005.2;ReopenMs=11001}
            [pscustomobject]@{Sample=2;TargetAgeMs=60000;OpenMs=2.5;ReopenMs=0.3}
            [pscustomobject]@{Sample=3;TargetAgeMs=60000;OpenMs=11015;ReopenMs=11012}
            [pscustomobject]@{Sample=4;TargetAgeMs=0;OpenMs=0.4;ReopenMs=0.2}
            [pscustomobject]@{Sample=5;TargetAgeMs=0;OpenMs=1.1;ReopenMs=0.2}
        )
        $summary=@(Get-FirstOpenSummary $rows 1000)
        Assert-Equal '0 60000' ($summary.TargetAgeMs -join ' ') 'age order'
        Assert-Equal '3' $summary[0].Samples 'count'
        Assert-Equal '0.4' $summary[0].MinOpenMs 'min'
        Assert-Equal '1.1' $summary[0].MedianOpenMs 'odd median'
        Assert-Equal '11005.2' $summary[0].MaxOpenMs 'max'
        Assert-Equal '1' $summary[0].SlowOpens 'slow count'
        Assert-Equal '1' ($summary[0].SlowSamples -join ',') 'slow ids'
        Assert-Equal '5508.8' $summary[1].MedianOpenMs 'even median'
        Assert-Equal '3' ($summary[1].SlowSamples -join ',') 'slow at second age'
        Assert-Equal '0.2' $summary[0].MedianReopenMs 'reopen median'
        Assert-Equal '0' @(Get-FirstOpenSummary @() 1000).Count 'empty summary'
        $line=Format-FirstOpenSummary $summary[0] 1000
        if ($line -notmatch 'slowSamples=1 ' -or $line -notmatch 'median=1.1') { throw "Unexpected line: $line" }
    }

    $data=[byte[]]::new(4MB*2+3)
    [Random]::new(6).NextBytes($data)
    $file=Join-Path $temp 'synthetic.bin'
    [IO.File]::WriteAllBytes($file,$data)

    Test-Case 'checked digest matches Get-FileHash across a partial final block' {
        $handle=Open-FirstOpenHandle $file
        try { $digest=Get-CheckedSha256 $handle $data.Length } finally { $handle.Dispose() }
        Assert-Equal (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash $digest 'digest'
    }

    Test-Case 'checked digest rejects short and oversized files' {
        Assert-Throws { $h=Open-FirstOpenHandle $file; try { Get-CheckedSha256 $h ($data.Length+1) } finally { $h.Dispose() } } 'incomplete'
        Assert-Throws { $h=Open-FirstOpenHandle $file; try { Get-CheckedSha256 $h ($data.Length-1) } finally { $h.Dispose() } } 'beyond'
    }

    Test-Case 'sample waits for the target age and verifies the fixture' {
        $clock=[Diagnostics.Stopwatch]::StartNew()
        $row=Measure-FirstOpenSample $file $clock ([pscustomobject]@{Sample=9;Round=2;TargetAgeMs=120})
        if ($row.AgeMs -lt 120) { throw "Opened early at $($row.AgeMs) ms" }
        Assert-Equal $data.Length $row.Bytes 'bytes'
        Assert-Equal 'True' $row.FingerprintsMatch 'fingerprints'
        Assert-Equal '9 2 120' "$($row.Sample) $($row.Round) $($row.TargetAgeMs)" 'identity'
        foreach ($field in 'OpenMs','HashMs','ReopenMs') { if ($row.$field -lt 0) { throw "$field negative" } }
    }

    Test-Case 'sample fails on a missing fixture and the original stays unchanged' {
        $before=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
        Assert-Throws { Measure-FirstOpenSample (Join-Path $temp 'missing.zip') ([Diagnostics.Stopwatch]::StartNew()) ([pscustomobject]@{Sample=1;Round=1;TargetAgeMs=0}) } 'missing\.zip|Could not find'
        Assert-Equal $before (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash 'unchanged'
    }

    Test-Case 'fixture removal deletes the file and reports time' {
        $doomed=Join-Path $temp 'doomed.zip'
        [IO.File]::WriteAllBytes($doomed,[byte[]](1,2,3))
        $ms=Remove-FirstOpenFixture $doomed
        if (Test-Path -LiteralPath $doomed) { throw 'Fixture still present' }
        if ($ms -lt 0) { throw 'Negative delete time' }
    }

    $root=New-Item -ItemType Directory -Path (Join-Path $temp 'root')

    Test-Case 'workspace is a fresh plain child of an existing root' {
        $a=New-FirstOpenWorkspace $root.FullName
        $b=New-FirstOpenWorkspace $root.FullName
        if ($a.FullName -eq $b.FullName) { throw 'Workspace reused' }
        if ($a.Name -notmatch '^first-open-scratch-[a-f0-9-]{36}$') { throw "Unexpected name $($a.Name)" }
        if ($root.FullName -ine $a.Parent.FullName) { throw 'Unexpected workspace parent' }
        Assert-Throws { New-FirstOpenWorkspace (Join-Path $temp 'absent') } 'existing folder'
        Assert-Throws { New-FirstOpenWorkspace $file } 'existing folder'
        foreach ($d in $a,$b) { Assert-Equal 'True' (Remove-FirstOpenWorkspace $d @()) 'empty removal' }
    }

    Test-Case 'workspace refuses a linked root' {
        $link=Join-Path $temp 'linked-root'
        $null=New-Item -ItemType Junction -Path $link -Target $root.FullName
        try { Assert-Throws { New-FirstOpenWorkspace $link } 'not be a link' }
        finally { [IO.Directory]::Delete($link,$false) }
        if (!(Test-Path -LiteralPath $root.FullName)) { throw 'Link target removed' }
    }

    Test-Case 'workspace cleanup removes only owned fixtures and keeps foreign files' {
        $ws=New-FirstOpenWorkspace $root.FullName
        foreach ($n in 'first-open-1.zip','first-open-2.zip','keep.txt','first-open-3.zip') {
            [IO.File]::WriteAllBytes((Join-Path $ws.FullName $n),[byte[]](7))
        }
        # first-open-3.zip is not in the owned list, so it stays.
        Assert-Equal 'False' (Remove-FirstOpenWorkspace $ws @('first-open-1.zip','first-open-2.zip','..\keep.txt','keep.txt')) 'kept'
        Assert-Equal 'first-open-3.zip keep.txt' ((Get-ChildItem -LiteralPath $ws.FullName).Name -join ' ') 'survivors'
        # Owned-pattern names only: keep.txt is never deleted even when listed.
        Remove-Item -LiteralPath (Join-Path $ws.FullName 'keep.txt'),(Join-Path $ws.FullName 'first-open-3.zip')
        Assert-Equal 'True' (Remove-FirstOpenWorkspace $ws @()) 'removed when empty'
        Assert-Equal 'True' (Remove-FirstOpenWorkspace $ws @()) 'idempotent'
    }

    Test-Case 'workspace cleanup removes variant names and the probe but refuses near misses' {
        $ws=New-FirstOpenWorkspace $root.FullName
        $owned='first-open-1.dat','first-open-2.zip','first-open-length-probe.zip'
        $foreign='first-open-3.exe','first-open-4.zip.lnk','first-open-x.dat','first-open-length-probe.dat','first-open-5.dat.txt','first-open-6.DAT'
        foreach ($n in $owned+$foreign) { [IO.File]::WriteAllBytes((Join-Path $ws.FullName $n),[byte[]](7)) }
        # Every foreign name is listed as owned too; the pattern must still refuse it.
        # first-open-6.DAT is listed only in upper case, which is not a name this benchmark writes.
        Assert-Equal 'False' (Remove-FirstOpenWorkspace $ws ($owned+$foreign+'FIRST-OPEN-6.DAT'+'..\first-open-7.dat')) 'kept'
        $left=@(Get-ChildItem -LiteralPath $ws.FullName | ForEach-Object Name | Sort-Object)
        Assert-Equal (($foreign | Sort-Object) -join ' ') ($left -join ' ') 'only foreign names survive'
        foreach ($n in $foreign) { Remove-Item -LiteralPath (Join-Path $ws.FullName $n) }
        Assert-Equal 'True' (Remove-FirstOpenWorkspace $ws @()) 'removed when empty'
    }

    Test-Case 'workspace cleanup does not recurse into or follow links' {
        $ws=New-FirstOpenWorkspace $root.FullName
        $outside=New-Item -ItemType Directory -Path (Join-Path $temp 'outside')
        [IO.File]::WriteAllBytes((Join-Path $outside.FullName 'first-open-1.zip'),[byte[]](7))
        $link=Join-Path $ws.FullName 'nested'
        $null=New-Item -ItemType Junction -Path $link -Target $outside.FullName
        try { Assert-Equal 'False' (Remove-FirstOpenWorkspace $ws @('first-open-1.zip')) 'kept with link' }
        finally { [IO.Directory]::Delete($link,$false) }
        if (!(Test-Path -LiteralPath (Join-Path $outside.FullName 'first-open-1.zip'))) { throw 'Followed a link' }
        Assert-Equal 'True' (Remove-FirstOpenWorkspace $ws @()) 'removed after link'
        $foreign=New-Item -ItemType Directory -Path (Join-Path $root.FullName 'not-ours')
        Assert-Throws { Remove-FirstOpenWorkspace $foreign @() } 'does not own'
        if (!(Test-Path -LiteralPath $foreign.FullName)) { throw 'Foreign folder removed' }
    }

    Test-Case 'drive report exposes drive letters only' {
        $report=Get-FirstOpenDriveReport $root.FullName ([IO.Path]::GetTempPath())
        foreach ($drive in $report.ScratchDrive,$report.DefaultTempDrive) { if ($drive -notmatch '^[A-Za-z]:$') { throw "Not a drive letter: $drive" } }
        Assert-Equal 'True' $report.SameDrive 'temp vs temp'
        if ($report.FreeBytes -le 0) { throw 'No free space reported' }
        if (!$report.FileSystem) { throw 'No filesystem reported' }
        if (!$report.DriveType) { throw 'No drive type reported' }
        Assert-Equal ($report.ScratchDrive -eq $env:SystemDrive.TrimEnd('\')) $report.IsSystemDrive 'system drive flag'
        Assert-Equal 'False' $report.ScratchIsLinked 'plain scratch'
    }

    Test-Case 'drive report flags a junction scratch folder' {
        $target=New-Item -ItemType Directory -Path (Join-Path $temp 'junction-target')
        $junction=Join-Path $temp 'junction-scratch'
        $null=New-Item -ItemType Junction -Path $junction -Target $target.FullName
        try { Assert-Equal 'True' (Get-FirstOpenDriveReport $junction ([IO.Path]::GetTempPath())).ScratchIsLinked 'linked' }
        finally { [IO.Directory]::Delete($junction,$false) }
    }

    Test-Case 'cleanup failure never replaces a measurement failure' {
        Assert-Throws {
            Invoke-FirstOpenStep { throw 'Sample 3 Zip: independent first-open fingerprints differ (Get-FileHash A, handle B).' } { throw 'Could not remove' } 3>$null
        } 'Sample 3 Zip: independent first-open fingerprints differ \(Get-FileHash A, handle B\)'
        Assert-Throws { Invoke-FirstOpenStep { 'row' } { throw 'Could not remove x' } } 'Could not remove x'
        $ok=Invoke-FirstOpenStep { 'row' } { 12.5 }
        Assert-Equal 'row' $ok.Row 'row'
        Assert-Equal '12.5' $ok.DeleteMs 'deleteMs'
    }

    $tempText=$temp.FullName.TrimEnd('\')
    $leaks={ param($Text) $Text.IndexOf($tempText,[StringComparison]::OrdinalIgnoreCase) -ge 0 }

    Test-Case 'primary error is preserved when cleanup also fails, with a redacted warning' {
        $ws=Join-Path $temp 'first-open-scratch-00000000-0000-0000-0000-000000000000'
        $captured=[Collections.Generic.List[object]]::new()
        $primary=$null
        try {
            Invoke-FirstOpenStep { throw 'Sample 2 Zip: first-open fixture is empty.' } { throw "Access to the path '$ws\first-open-2.zip' is denied." } @($ws) 3>&1 | ForEach-Object { $captured.Add($_) }
        } catch { $primary=$_ }
        if (!$primary) { throw 'Primary error was swallowed' }
        Assert-Equal 'Sample 2 Zip: first-open fixture is empty.' $primary.Exception.Message 'primary message'
        $warnings=@($captured | Where-Object { $_ -is [Management.Automation.WarningRecord] })
        Assert-Equal '1' $warnings.Count 'one cleanup warning'
        Assert-Equal "First-open cleanup also failed: Access to the path '<temp>\first-open-2.zip' is denied." $warnings[0].Message 'warning text'
    }

    Test-Case 'cleanup error surfaces when the measurement succeeds' {
        $held=Join-Path $temp 'first-open-12.zip'
        [IO.File]::WriteAllBytes($held,[byte[]](1..32))
        $state=@{ Lock=$null }
        $step=[pscustomobject]@{ Sample=12; Round=1; TargetAgeMs=0; Variant='Zip' }
        $captured=[Collections.Generic.List[object]]::new()
        $err=$null
        try {
            # Lock only after the measurement, so only cleanup fails.
            Invoke-FirstOpenStep {
                $row=Measure-FirstOpenSample $held ([Diagnostics.Stopwatch]::StartNew()) $step
                $state.Lock=[IO.File]::Open($held,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
                $row
            } { Remove-FirstOpenFixture $held 2 } @($temp.FullName) 3>&1 | ForEach-Object { $captured.Add($_) }
        } catch { $err=$_ }
        finally { if ($state.Lock) { $state.Lock.Dispose() } }
        if (!$state.Lock) { throw 'Measurement did not succeed' }
        if (!$err) { throw 'Cleanup error was swallowed' }
        if ($err.Exception.Message -notmatch "first-open-12\.zip' after 2 attempts: .+") { throw "Wrong error: $($err.Exception.Message)" }
        if (& $leaks $err.Exception.Message) { throw "Temp path leaked: $($err.Exception.Message)" }
        Assert-Equal '0' @($captured | Where-Object { $_ -is [Management.Automation.WarningRecord] }).Count 'no warning'
        $null=Remove-FirstOpenFixture $held
    }

    Test-Case 'warning text redacts temp and profile paths' {
        $userHome=[Environment]::GetFolderPath('UserProfile')
        $upper=$tempText.ToUpperInvariant()
        $text=Get-FirstOpenRedactedText "a '$upper\x.zip' b '$($tempText.Replace('\','/'))/y.dat' c '$userHome\Other\z'" @("$($temp.FullName)\")
        Assert-Equal "a '<temp>\x.zip' b '<temp>/y.dat' c '<profile>\Other\z'" $text 'redacted'
        if (& $leaks $text) { throw "Temp path leaked: $text" }
        Assert-Equal 'C:\x' (Get-FirstOpenRedactedText 'C:\x' @('C:\')) 'drive root untouched'
        Assert-Equal '' "$(Get-FirstOpenRedactedText '' @($temp.FullName))" 'empty text'
        # The step warning also redacts the system temp root without being asked.
        $sysTemp=[IO.Path]::GetTempPath().TrimEnd('\')
        $captured=[Collections.Generic.List[object]]::new()
        try { Invoke-FirstOpenStep { throw 'primary' } { throw "denied '$sysTemp\q.zip'" } 3>&1 | ForEach-Object { $captured.Add($_) } } catch { }
        Assert-Equal "First-open cleanup also failed: denied '<temp>\q.zip'" (@($captured | Where-Object { $_ -is [Management.Automation.WarningRecord] })[0].Message) 'default temp redaction'
    }

    Test-Case 'fixture removal reports the cause after its attempts' {
        $held=Join-Path $temp 'first-open-9.zip'
        [IO.File]::WriteAllBytes($held,[byte[]](1,2,3))
        $lock=[IO.File]::Open($held,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
        try { Assert-Throws { Remove-FirstOpenFixture $held 2 } "first-open-9\.zip' after 2 attempts: .+" }
        finally { $lock.Dispose() }
        $null=Remove-FirstOpenFixture $held
    }

    Test-Case 'fingerprint mismatch names the sample and both hashes' {
        $file=Join-Path $temp 'first-open-11.zip'
        [IO.File]::WriteAllBytes($file,[byte[]](1..64))
        function Get-FileHash { [pscustomobject]@{ Hash='00' } }
        try {
            $clock=[Diagnostics.Stopwatch]::StartNew()
            $step=[pscustomobject]@{ Sample=11; Round=1; TargetAgeMs=0; Variant='ZipAsDat' }
            Assert-Throws { Measure-FirstOpenSample $file $clock $step } 'Sample 11 ZipAsDat: independent first-open fingerprints differ \(Get-FileHash 00, handle [0-9A-F]{64}\)'
        } finally { Remove-Item Function:\Get-FileHash }
    }

    Test-Case 'regular mode still requires -Executable and stays the default' {
        $command=Get-Command $stress
        # Scripts expose no DefaultParameterSet property; read IsDefault instead.
        Assert-Equal 'Host' (@($command.ParameterSets | Where-Object IsDefault).Name -join ',') 'default set'
        $hostSet=$command.ParameterSets | Where-Object Name -eq 'Host'
        $exe=$hostSet.Parameters | Where-Object Name -eq 'Executable'
        Assert-Equal 'True' $exe.IsMandatory 'Executable mandatory'
        foreach ($name in 'FirstOpen','FirstOpenWorkspace','FirstOpenVariants') {
            if ($hostSet.Parameters.Name -contains $name) { throw "$name leaked into the host set" }
        }
        Assert-Throws { & $stress -Executable 'x.exe' -FirstOpenWorkspace } 'parameter set'
        Assert-Throws { & $stress -Executable 'x.exe' -FirstOpenVariants 'Zip' } 'parameter set'
    }

    Test-Case 'workspace mode rejects bad options before creating scratch' {
        $out=Join-Path (Split-Path -Parent $PSScriptRoot) 'out'
        $count={ @(Get-ChildItem -LiteralPath $out -Filter 'first-open-scratch-*' -Directory -ErrorAction SilentlyContinue).Count }
        $before=& $count
        Assert-Throws { & $stress -FirstOpen -FirstOpenWorkspace -ProbeOpen } 'launches no host'
        Assert-Throws { & $stress -FirstOpen -FirstOpenWorkspace -FirstOpenAgesMs '0,0' } 'distinct'
        Assert-Throws { & $stress -FirstOpen -FirstOpenWorkspace -FirstOpenVariants 'Zip,Bogus' } 'Unknown first-open variant'
        Assert-Throws { & $stress -FirstOpen -FirstOpenWorkspace -FirstOpenVariants 'FillerAsZip,fillerasZIP' } 'distinct'
        # 6 ages x 2 variants x 10 repeats = 120. Must exceed the cap, or this would run a real benchmark.
        Assert-Throws { & $stress -FirstOpen -FirstOpenWorkspace -FirstOpenRepeats 10 -FirstOpenAgesMs '1,2,3,4,5,6' -FirstOpenVariants 'Zip,ZipAsDat' } 'needs 120 fresh fixtures; the limit is 60'
        Assert-Equal $before (& $count) 'no workspace created'
    }

    Test-Case 'first-open mode rejects host options and existing results before generating' {
        $before=@(Get-ChildItem -LiteralPath ([IO.Path]::GetTempPath()) -Filter 'offline-native-history-*' -Directory -ErrorAction SilentlyContinue).Count
        Assert-Throws { & $stress -FirstOpen -ProbeOpen } 'launches no host. Remove -ProbeOpen'
        Assert-Throws { & $stress -FirstOpen -Frames Auto -StartupOnly } 'Remove -StartupOnly, -Frames|Remove -Frames, -StartupOnly'
        $existing=Join-Path $temp 'existing.json'
        Set-Content -LiteralPath $existing -Value '{}'
        Assert-Throws { & $stress -FirstOpen -FirstOpenResults $existing } 'already exists'
        Assert-Throws { & $stress -FirstOpen -FirstOpenResults (Join-Path $temp 'results.txt') } '\.json'
        Assert-Throws { & $stress -FirstOpen -FirstOpenResults (Join-Path $temp 'absent\r.json') } 'folder does not exist'
        Assert-Throws { & $stress -FirstOpen -Executable 'x.exe' } 'parameter set'
        Assert-Throws { & $stress -FirstOpen -FirstOpenAgesMs 0,0 } 'distinct'
        Assert-Throws { & $stress -FirstOpen -FirstOpenAgesMs -1 } 'minimum|range'
        # pwsh -File delivers comma lists as one string.
        Assert-Throws { & $stress -FirstOpen -FirstOpenAgesMs '0,0' } 'distinct'
        Assert-Throws { & $stress -FirstOpen -FirstOpenAgesMs '0,x' } 'range'
        Assert-Throws { & $stress -FirstOpen -FirstOpenAgesMs '0,600001' } 'range'
        Assert-Throws { & $stress -FirstOpen -FirstOpenAgesMs '1,2,3,4,5,6,7' } '1 to 6'
        Assert-Throws { & $stress -FirstOpen -FirstOpenVariants 'Zip,Tar' } "Unknown first-open variant 'Tar'"
        Assert-Throws { & $stress -FirstOpen -FirstOpenVariants 'Zip','ZipAsDat','FillerAsZip','FillerAsDat','Zip' } "parameter 'FirstOpenVariants'"
        Assert-Throws { & $stress -FirstOpen -FirstOpenRepeats 10 -FirstOpenAgesMs '0,1' -FirstOpenVariants 'Zip,ZipAsDat,FillerAsZip,FillerAsDat' } 'needs 80 fresh fixtures'
        $after=@(Get-ChildItem -LiteralPath ([IO.Path]::GetTempPath()) -Filter 'offline-native-history-*' -Directory -ErrorAction SilentlyContinue).Count
        Assert-Equal $before $after 'no fixture directory created'
        Assert-Equal '{}' (Get-Content -LiteralPath $existing -Raw).Trim() 'existing results untouched'
    }
} finally {
    if ((Split-Path -Leaf $temp.FullName) -match '^offline-first-open-test-[a-f0-9-]{36}$' -and !$temp.LinkType) {
        Remove-Item -LiteralPath $temp.FullName -Recurse -Force
    }
}
if ($script:failures) { Write-Output "$script:failures first-open test(s) failed"; exit 1 }
Write-Output 'First-open tests passed'
