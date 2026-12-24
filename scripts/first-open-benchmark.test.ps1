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
        Assert-Equal $root.FullName $a.Parent.FullName 'parent'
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
    }

    Test-Case 'regular mode still requires -Executable and stays the default' {
        $command=Get-Command $stress
        # Scripts expose no DefaultParameterSet property; read IsDefault instead.
        Assert-Equal 'Host' (@($command.ParameterSets | Where-Object IsDefault).Name -join ',') 'default set'
        $hostSet=$command.ParameterSets | Where-Object Name -eq 'Host'
        $exe=$hostSet.Parameters | Where-Object Name -eq 'Executable'
        Assert-Equal 'True' $exe.IsMandatory 'Executable mandatory'
        foreach ($name in 'FirstOpen','FirstOpenWorkspace') {
            if ($hostSet.Parameters.Name -contains $name) { throw "$name leaked into the host set" }
        }
        Assert-Throws { & $stress -Executable 'x.exe' -FirstOpenWorkspace } 'parameter set'
    }

    Test-Case 'workspace mode rejects bad options before creating scratch' {
        $out=Join-Path (Split-Path -Parent $PSScriptRoot) 'out'
        $count={ @(Get-ChildItem -LiteralPath $out -Filter 'first-open-scratch-*' -Directory -ErrorAction SilentlyContinue).Count }
        $before=& $count
        Assert-Throws { & $stress -FirstOpen -FirstOpenWorkspace -ProbeOpen } 'launches no host'
        Assert-Throws { & $stress -FirstOpen -FirstOpenWorkspace -FirstOpenAgesMs '0,0' } 'distinct'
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
