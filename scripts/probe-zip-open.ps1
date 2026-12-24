# Time read-only opens of one generated ZIP. No app, model or personal files.
[CmdletBinding()]
param(
    [ValidateRange(1, 250000)][int]$Entries = 200000,
    [ValidateRange(1, 1000000)][int]$BytesPerEntry = 100,
    # Use another extension to check whether the name matters.
    [ValidatePattern('^\.[a-z]{1,8}$')][string]$Extension = '.zip',
    [ValidateRange(1, 10)][int]$Opens = 3
)
$ErrorActionPreference = 'Stop'
# Refuse before writing anything. Headers add about 200 bytes per entry.
if ([long]$Entries * ($BytesPerEntry + 200) -gt 700MB) { throw 'Choose a generated file under 700 MB.' }
Add-Type -AssemblyName System.IO.Compression
$path = Join-Path ([IO.Path]::GetTempPath()) ('offline-open-' + [guid]::NewGuid().ToString('N') + $Extension)
$random = [Random]::new(3)
$data = [byte[]]::new($BytesPerEntry)
try {
    $file = [IO.File]::Open($path, 'CreateNew')
    try {
        $zip = [IO.Compression.ZipArchive]::new($file, 'Create', $true)
        for ($i = 0; $i -lt $Entries; $i++) {
            $random.NextBytes($data)
            $entry = $zip.CreateEntry("photos/f$($i % 200)/p$i.jpg", 'NoCompression').Open()
            $entry.Write($data, 0, $data.Length)
            $entry.Dispose()
        }
        $zip.Dispose()
    } finally { $file.Dispose() }
    $times = for ($i = 0; $i -lt $Opens; $i++) {
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $handle = [IO.File]::Open($path, 'Open', 'Read', 'Read')
        [Math]::Round($clock.Elapsed.TotalMilliseconds, 1)
        $handle.Dispose()
    }
    [pscustomobject]@{
        Entries = $Entries; MB = [Math]::Round((Get-Item -LiteralPath $path).Length / 1MB)
        Extension = $Extension; OpenMs = $times -join ', '
    }
} finally {
    if ([IO.File]::Exists($path)) { [IO.File]::Delete($path) }
}
