# Unsigned x64 packaging rehearsal. Store submissions need the assigned Partner Center identity.
param(
    [string] $IdentityName = 'MieleMadness.OfflinePreview',
    [string] $Publisher = 'CN=MieleMadness',
    [string] $SdkBin = "${env:ProgramFiles(x86)}\Windows Kits\10\bin"
)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$release = Join-Path $root 'src-tauri/target/release'
$exe = Get-Item "$release/offline.exe"
$config = Get-Content "$root/src-tauri/tauri.conf.json" -Raw | ConvertFrom-Json
$version = [version]$config.version
if ($exe.VersionInfo.ProductVersion -ne $config.version -or $config.bundle.publisher -cne 'MieleMadness') {
    throw 'Build the current MieleMadness desktop executable before packaging'
}
# The Store reserves the fourth field and requires a positive first field.
$packageVersion = "$([Math]::Max(1, $version.Major)).$($version.Minor).$($version.Build).0"
$work = Join-Path $root ("out/msix-" + [guid]::NewGuid())
$stage = Join-Path $work 'app'
$assets = New-Item -ItemType Directory -Path "$stage/Assets" -Force
Copy-Item $exe.FullName -Destination $stage
Copy-Item "$root/LICENSE" -Destination "$stage/LICENSE.txt"
if (Test-Path "$release/WebView2Loader.dll") { Copy-Item "$release/WebView2Loader.dll" -Destination $stage }

Add-Type -AssemblyName System.Drawing
foreach ($size in 44, 50, 150) {
    $icon = [Drawing.Icon]::new("$root/src-tauri/icons/icon.ico", $size, $size)
    $bitmap = [Drawing.Bitmap]::new($size, $size)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.DrawIcon($icon, [Drawing.Rectangle]::new(0, 0, $size, $size))
        $bitmap.Save("$($assets.FullName)/Logo$size.png", [Drawing.Imaging.ImageFormat]::Png)
    } finally { $graphics.Dispose(); $bitmap.Dispose(); $icon.Dispose() }
}

[xml]$manifest = @'
<Package xmlns="http://schemas.microsoft.com/appx/manifest/foundation/windows10"
         xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"
         xmlns:rescap="http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities"
         IgnorableNamespaces="uap rescap">
  <Identity Name="" Publisher="" Version="" ProcessorArchitecture="x64"/>
  <Properties>
    <DisplayName>Offline</DisplayName>
    <PublisherDisplayName>MieleMadness</PublisherDisplayName>
    <Logo>Assets\Logo50.png</Logo>
  </Properties>
  <Dependencies>
    <TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.17763.0" MaxVersionTested="10.0.22621.0"/>
  </Dependencies>
  <Resources><Resource Language="en-US"/></Resources>
  <Applications>
    <Application Id="Offline" Executable="offline.exe" EntryPoint="Windows.FullTrustApplication">
      <uap:VisualElements DisplayName="Offline" Description="Explore personal archives locally"
        Square150x150Logo="Assets\Logo150.png" Square44x44Logo="Assets\Logo44.png" BackgroundColor="transparent"/>
    </Application>
  </Applications>
  <Capabilities><rescap:Capability Name="runFullTrust"/></Capabilities>
</Package>
'@
$manifest.Package.Identity.SetAttribute('Name', $IdentityName)
$manifest.Package.Identity.SetAttribute('Publisher', $Publisher)
$manifest.Package.Identity.SetAttribute('Version', $packageVersion)
$manifest.Save("$stage/AppxManifest.xml")

$makeAppx = Get-ChildItem "$SdkBin\*\x64\makeappx.exe" |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
if (!$makeAppx) { throw 'The x64 Windows SDK MakeAppx tool is required' }
$package = "$work/Offline-$version-x64-unsigned.msix"
& $makeAppx.FullName pack /d $stage /p $package
if ($LASTEXITCODE) { throw 'MSIX packaging or validation failed' }
& $makeAppx.FullName unpack /p $package /d "$work/verified"
if ($LASTEXITCODE) { throw 'Unable to verify MSIX payload' }
foreach ($file in Get-ChildItem $stage -File -Recurse) {
    $relative = $file.FullName.Substring($stage.Length + 1)
    if ((Get-FileHash "$work/verified/$relative").Hash -ne (Get-FileHash $file.FullName).Hash) {
        throw "MSIX payload mismatch for $relative"
    }
}
Write-Host "Unsigned MSIX $packageVersion SHA-256 $((Get-FileHash $package).Hash)  $package"
