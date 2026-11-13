param(
    [Parameter(Mandatory=$true)][string]$Executable,
    [Parameter(Mandatory=$true)][string]$ModelCache,
    [Parameter(Mandatory=$true)][string]$PublicFixture,
    [string]$Assets=(Join-Path $PSScriptRoot '../dist/assets'),
    [string]$NodeExe='node'
)
# Opt-in QA only. Supply a fictional ZIP containing the public NASA test image.
# No model download. Never supply private exports or an existing WebView profile.
$ErrorActionPreference='Stop'
$nativeExe=(Resolve-Path -LiteralPath $Executable).Path
if((Split-Path (Split-Path $nativeExe) -Leaf) -ne 'debug') {
    throw 'Use a freshly built debug executable with scripts/native-face-qa.tauri.json.'
}
$cache=(Resolve-Path -LiteralPath $ModelCache).Path
$fixture=(Resolve-Path -LiteralPath $PublicFixture).Path
$assetRoot=(Resolve-Path -LiteralPath $Assets).Path
if([IO.Path]::GetExtension($fixture) -ne '.zip') { throw 'Supply the fictional/public ZIP fixture.' }
$saved=@{}
foreach($key in @('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS','WEBVIEW2_USER_DATA_FOLDER','OFFLINE_FACE_TEST_CACHE')) {
    $saved[$key]=[Environment]::GetEnvironmentVariable($key,'Process')
}
$owned=$null
try {
    $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
    $listener.Start(); $port=$listener.LocalEndpoint.Port; $listener.Stop()
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=$port --remote-debugging-address=127.0.0.1"
    $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path ([IO.Path]::GetTempPath()) ('offline-inference-webview-'+[guid]::NewGuid().ToString())
    $env:OFFLINE_FACE_TEST_CACHE=$cache
    $owned=Start-Process -FilePath $nativeExe -PassThru -WindowStyle Hidden
    & $NodeExe (Join-Path $PSScriptRoot 'check-native-face-inference.mjs') $port $fixture $assetRoot
    if($LASTEXITCODE -ne 0) { throw 'Native public-fixture inference acceptance failed.' }
} finally {
    if($owned -and !$owned.HasExited) { $owned.Kill(); $owned.WaitForExit() }
    foreach($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key,$saved[$key],'Process') }
}
