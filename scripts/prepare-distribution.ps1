# Prepare the legal notices and matching source before bundling the Windows build.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location $root
try {
    $status = git status --porcelain --untracked-files=normal
    if ($LASTEXITCODE -or $status) { throw 'Package from a clean checkout so the source matches the build.' }
    $revision = git rev-parse --verify HEAD
    if ($LASTEXITCODE) { throw 'Cannot identify the source revision' }
    $version = (Get-Content package.json -Raw | ConvertFrom-Json).version
    $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $root 'src-tauri/target' }
    $exe = Get-Item -LiteralPath (Join-Path $target 'release/offline.exe')
    if ($exe.VersionInfo.ProductVersion -ne $version) { throw 'Build this version first' }
    node scripts/distribution-notices.mjs
    if ($LASTEXITCODE) { throw 'Dependency notice generation failed' }
    $source = 'out/distribution/Offline-source.zip'
    git archive --format=zip --prefix="Offline-$version/" --output=$source $revision
    if ($LASTEXITCODE) { throw 'Source export failed' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead((Resolve-Path $source).Path)
    try {
        $expected = git -c core.quotePath=false ls-tree -r --name-only $revision
        if ($LASTEXITCODE) { throw 'Cannot list committed source' }
        $actual = $archive.Entries | Where-Object Name | ForEach-Object FullName
        if (Compare-Object ($expected | ForEach-Object { "Offline-$version/$_" }) $actual) {
            throw 'Source ZIP does not match the committed file list'
        }
    } finally { $archive.Dispose() }
    Write-Host "Offline $version source $revision SHA-256 $((Get-FileHash $source).Hash)"
} finally { Pop-Location }
