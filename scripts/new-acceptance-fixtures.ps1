param([switch] $Verify)
# Generate independent, synthetic ZIPs for Windows acceptance. Never reads user exports.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = Join-Path $PSScriptRoot "../out/fixtures"
New-Item -Path $root -ItemType Directory -Force | Out-Null

function New-PreviewFixture {
    param([string] $Name, [hashtable] $Members)
    $path = Join-Path $root "$Name.zip"
    $archive = [IO.Compression.ZipFile]::Open($path, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($member in $Members.GetEnumerator()) {
            $entry = $archive.CreateEntry($member.Key)
            $writer = [IO.StreamWriter]::new($entry.Open(), [Text.UTF8Encoding]::new($false))
            try { $writer.Write($member.Value) } finally { $writer.Dispose() }
        }
    } finally { $archive.Dispose() }
    Get-FileHash -LiteralPath $path -Algorithm SHA256
}

# Use a fresh directory on each run to keep prior acceptance evidence intact.
$root = (New-Item -ItemType Directory -Path (Join-Path $root ([guid]::NewGuid().ToString()))).FullName
New-PreviewFixture "Alex" @{
    "posts/your_posts_1.json" = '[{"text":"Apricot orchard","timestamp":1700000000}]'
    "messages/inbox/bookclub/message_1.json" = (@{
        title = "Book club"
        messages = @(0..500 | ForEach-Object {
            @{ sender_name = "Alex"; timestamp = 1700000000 + $_; content = "Apricot edition $_" }
        })
    } | ConvertTo-Json -Depth 5 -Compress)
    "search_history/your_searches.json" = '[{"query":"Apricot trees"}]'
}
New-PreviewFixture "Bailey" @{
    "posts/your_posts_1.html" = '<div class="_a6-g"><div class="_a6-p">Blueberry pie</div><time datetime="2023-01-01T10:00:00Z">Sunday</time></div>'
    "messages/archived_threads/bookclub/message_1.html" = '<h1>Book club</h1><div class="_a6-g"><div class="_a6-h">Bailey</div><div class="_a6-p">Blueberry recipes</div></div>'
    "search_history/your_searches.html" = '<div class="_a6-g"><div class="_a6-p">Blueberry picking</div></div>'
}
New-PreviewFixture "Casey" @{
    "posts/your_posts_1.json" = '[{"text":"Cherry blossoms"}]'
    "messages/inbox/bookclub/message_1.html" = '<h1>Book club</h1><div class="_a6-g"><div class="_a6-p">Cherry season</div></div>'
    "search_history/your_searches.json" = '[{"query":"Cherry varieties"}]'
    "posts/broken.json" = '{'
}
Write-Host "Synthetic ZIPs saved in $root"
if ($Verify) {
    $previous = $env:OFFLINE_FIXTURE_DIR
    try {
        $env:OFFLINE_FIXTURE_DIR = $root
        cargo test --locked --manifest-path "$PSScriptRoot/../src-tauri/Cargo.toml" --lib reads_generated_acceptance_archives_without_changing_them -- --ignored
        if ($LASTEXITCODE -ne 0) { throw "Synthetic ZIP verification failed." }
    } finally {
        $env:OFFLINE_FIXTURE_DIR = $previous
    }
}
