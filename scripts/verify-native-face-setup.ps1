param(
    [Parameter(Mandatory=$true)][string]$Executable,
    [string]$NodeExe='node'
)
# Downloads only fixed public model weights. No archive or profile is loaded.
# Use a debug build: OFFLINE_FACE_TEST_CACHE is deliberately absent in release.
$ErrorActionPreference='Stop'
$nativeExe=(Resolve-Path -LiteralPath $Executable).Path
if((Split-Path (Split-Path $nativeExe) -Leaf) -ne 'debug') {
    throw 'Use the freshly built target/debug executable; release builds do not honor the isolated cache.'
}
$cache=Join-Path ([IO.Path]::GetTempPath()) ('offline-face-setup-'+[guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $cache | Out-Null
$saved=@{}
foreach($key in @('WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS','WEBVIEW2_USER_DATA_FOLDER','OFFLINE_FACE_TEST_CACHE')) {
    $saved[$key]=[Environment]::GetEnvironmentVariable($key,'Process')
}
try {
    foreach($mode in @('fresh','restart')) {
        $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
        $listener.Start(); $port=$listener.LocalEndpoint.Port; $listener.Stop()
        $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=$port --remote-debugging-address=127.0.0.1"
        $env:WEBVIEW2_USER_DATA_FOLDER=Join-Path ([IO.Path]::GetTempPath()) ('offline-face-webview-'+[guid]::NewGuid().ToString())
        $env:OFFLINE_FACE_TEST_CACHE=$cache
        $owned=Start-Process -FilePath $nativeExe -PassThru -WindowStyle Hidden
        try {
            & $NodeExe (Join-Path $PSScriptRoot 'check-native-face-setup.mjs') $port $cache $mode
            if($LASTEXITCODE -ne 0) { throw "Native face setup acceptance failed: $mode" }
        } finally {
            if(!$owned.HasExited) { $owned.Kill(); $owned.WaitForExit() }
        }
    }
    Write-Output "Native setup and restart verified. Isolated public model cache retained at $cache"
} finally {
    foreach($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key,$saved[$key],'Process') }
}
