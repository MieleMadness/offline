# Run only on a disposable hosted Windows runner. Never install onto a developer machine.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:RUNNER_OS -ne 'Windows' -or !$env:RUNNER_TEMP) {
    throw 'Installer acceptance requires a disposable GitHub-hosted Windows runner.'
}

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$baseline = Join-Path $root 'out/baseline'
$version = (Get-Content "$root/package.json" -Raw | ConvertFrom-Json).version
$install = Join-Path $env:RUNNER_TEMP ("Offline QA " + [guid]::NewGuid())
$installedExe = Join-Path $install 'offline.exe'
$uninstaller = Join-Path $install 'uninstall.exe'
$appData = Join-Path $env:LOCALAPPDATA 'com.mielemadness.offline'
$registry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Offline'
if ((Test-Path $registry) -or (Test-Path $appData) -or (Test-Path $install)) {
    throw 'Expected a fresh Windows user and installation directory.'
}

function Invoke-Setup([string] $File, [string] $Arguments) {
    $process = Start-Process -FilePath $File -WindowStyle Hidden -Wait -PassThru -ArgumentList $Arguments
    if ($process.ExitCode -ne 0) { throw "Installer operation failed with code $($process.ExitCode)" }
}

function Assert-Installed([string] $Project, [string] $Expected) {
    $original = Join-Path $Project 'src-tauri/target/release/offline.exe'
    if ((Get-FileHash $installedExe).Hash -ne (Get-FileHash $original).Hash -or
        (Get-Item $installedExe).VersionInfo.ProductVersion -ne $Expected -or
        !(Test-Path $uninstaller) -or (Get-ItemProperty $registry).DisplayVersion -ne $Expected) {
        throw "Installed files or registration do not match $Expected"
    }
    Write-Host "Verified installed executable and registration for $Expected"
}

function Test-Launch {
    $app = Start-Process -FilePath $installedExe -WindowStyle Hidden -PassThru
    try {
        for ($attempt = 0; $attempt -lt 30; $attempt++) {
            Start-Sleep -Seconds 1
            $app.Refresh()
            if ($app.HasExited) { throw 'Installed Offline exited during startup' }
            $webview = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' AND ParentProcessId=$($app.Id)"
            if ($webview -and $app.Responding) {
                Write-Host 'Installed application started its WebView2 runtime'
                return
            }
        }
        throw 'WebView2 startup timed out'
    } finally {
        if (!$app.HasExited) {
            [void]$app.CloseMainWindow()
            if (!$app.WaitForExit(5000)) { $app.Kill(); $app.WaitForExit() }
        }
    }
}

# The pinned preview predates the license and installer configuration.
Push-Location $baseline
try {
    $config = Get-Content "$root/src-tauri/installer-preview.json" -Raw | ConvertFrom-Json
    $config.bundle.PSObject.Properties.Remove('licenseFile')
    $config.bundle.PSObject.Properties.Remove('resources')
    $config | ConvertTo-Json -Depth 10 | Set-Content src-tauri/baseline.json -Encoding utf8
    npm ci --no-audit --no-fund
    if ($LASTEXITCODE) { throw 'Baseline dependencies failed' }
    npm run tauri -- build --no-bundle
    if ($LASTEXITCODE) { throw 'Baseline build failed' }
    npm run tauri -- bundle --bundles nsis --config "$baseline/src-tauri/baseline.json" --ci --no-sign --no-binary-patching
    if ($LASTEXITCODE) { throw 'Baseline installer failed' }
} finally { Pop-Location }

$setup = "$root/src-tauri/target/release/bundle/nsis/Offline_${version}_x64-setup.exe"
if ((Get-AuthenticodeSignature $setup).Status -ne 'NotSigned') { throw 'Expected an unsigned test build' }
Write-Host "Unsigned NSIS SHA-256 $((Get-FileHash $setup).Hash)"
Invoke-Setup "$baseline/src-tauri/target/release/bundle/nsis/Offline_0.3.1_x64-setup.exe" "/S /NS /D=$install"
Assert-Installed $baseline '0.3.1'
Test-Launch
$marker = Join-Path $appData 'synthetic-preference.txt'
New-Item -ItemType Directory -Path $appData -Force | Out-Null
Set-Content -LiteralPath $marker -Value 'Apricot'
Invoke-Setup $setup "/S /NS /UPDATE /D=$install"
Assert-Installed $root $version
foreach ($file in 'Offline-source.zip', 'THIRD-PARTY-NOTICES.txt') {
    if ((Get-FileHash "$install/$file").Hash -ne (Get-FileHash "$root/out/distribution/$file").Hash) {
        throw "Installed $file does not match its input"
    }
}
if ((Get-ItemProperty $registry).Publisher -cne 'MieleMadness' -or
    (Get-FileHash "$install/PRIVACY.md").Hash -ne (Get-FileHash "$root/docs/PRIVACY.md").Hash -or
    (Get-FileHash "$install/LICENSE.txt").Hash -ne (Get-FileHash "$root/scripts/licenses/LICENSE.txt").Hash -or
    (Get-Content $marker) -ne 'Apricot') { throw 'Upgrade metadata, license or app data mismatch' }
Test-Launch
Invoke-Setup $uninstaller '/S'
if ((Test-Path $installedExe) -or (Test-Path $uninstaller) -or (Test-Path $registry) -or
    (Test-Path "$install/Offline-source.zip") -or (Test-Path "$install/THIRD-PARTY-NOTICES.txt") -or
    (Test-Path "$install/PRIVACY.md") -or
    (Test-Path "$install/LICENSE.txt") -or (Get-Content $marker) -ne 'Apricot') {
    throw 'Uninstall did not remove the application and retain local data as expected'
}
Write-Host 'Clean install, upgrade, launch and default uninstall checks passed'
