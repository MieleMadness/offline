# Run after a successful local Tauri --no-bundle build. Never publishes.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $root 'src-tauri/target' }
$release = Join-Path $target 'release'
$exe = Get-Item -LiteralPath (Join-Path $release 'offline.exe')
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
if ($exe.VersionInfo.ProductVersion -ne $version) { throw 'Executable version mismatch' }
$reader = [IO.BinaryReader]::new($exe.OpenRead())
try {
    $reader.BaseStream.Position = 0x3c
    $reader.BaseStream.Position = $reader.ReadUInt32()
    if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664) {
        throw 'This preview package requires an x64 Windows executable.'
    }
} finally { $reader.Dispose() }
$files = @($exe.FullName, (Join-Path $root 'scripts/licenses/LICENSE.txt'), (Join-Path $root 'README.md'), (Join-Path $root 'docs/RELEASE.md'))
$files += "$root/out/distribution/Offline-source.zip", "$root/out/distribution/THIRD-PARTY-NOTICES.txt", "$root/docs/PRIVACY.md"
$loader = Join-Path $release 'WebView2Loader.dll'
if (Test-Path -LiteralPath $loader) { $files += $loader }

$output = Join-Path $root 'out'
New-Item -ItemType Directory -Path $output -Force | Out-Null
$name = "Offline-$version-windows-x64-preview.zip"
$zip = Join-Path $output $name
$stage = Join-Path $output ("preview-" + [guid]::NewGuid().ToString() + ".zip")
Compress-Archive -LiteralPath $files -DestinationPath $stage
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($stage)
try {
    if ($archive.Entries.Count -ne $files.Count) { throw 'Unexpected ZIP contents' }
    foreach ($file in $files) {
        $entry = $archive.GetEntry([IO.Path]::GetFileName($file))
        $stream = $entry.Open()
        try {
            if ((Get-FileHash -InputStream $stream).Hash -ne (Get-FileHash -LiteralPath $file).Hash) {
                throw "ZIP verification failed for $file"
            }
        } finally { $stream.Dispose() }
    }
} finally { $archive.Dispose() }
Move-Item -LiteralPath $stage -Destination $zip -Force
$hash = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
Set-Content -LiteralPath "$zip.sha256" -Encoding ascii -Value "$hash  $name"
Write-Host "$hash  $zip"
