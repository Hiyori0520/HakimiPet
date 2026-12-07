param(
    [switch]$AlsoDesktop,
    [switch]$AlsoStartMenu
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

$exeCandidates = @(
    (Join-Path $root 'src-host\bin\Release\net11.0-windows10.0.19041.0\HakimiPet.exe'),
    (Join-Path $root 'HakimiPet.exe')
)

$exePath = $exeCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $exePath) {
    Write-Error "HakimiPet.exe not found. Please build Release first: dotnet build src-host\HakimiPet.Host.csproj -c Release"
    exit 1
}

$iconPath = Join-Path $root 'assets-ui\app.ico'
$ws = New-Object -ComObject WScript.Shell

function New-HakimiLink([string]$lnkPath) {
    $parent = Split-Path -Parent $lnkPath
    if (-not (Test-Path $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    $sc = $ws.CreateShortcut($lnkPath)
    $sc.TargetPath = $exePath
    $sc.WorkingDirectory = $root
    $sc.WindowStyle = 1
    $sc.Description = "HakimiPet Desktop Pet"
    if (Test-Path $iconPath) {
        $sc.IconLocation = "$iconPath,0"
    } else {
        $sc.IconLocation = "$exePath,0"
    }
    $sc.Save()
    Write-Output "Created shortcut: $lnkPath -> $exePath"
}

$projectLink = Join-Path $root 'HakimiPet.lnk'
New-HakimiLink $projectLink

if ($AlsoDesktop) {
    $desktopLink = Join-Path ([Environment]::GetFolderPath('Desktop')) 'HakimiPet.lnk'
    New-HakimiLink $desktopLink
}

if ($AlsoStartMenu) {
    $startLink = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\HakimiPet.lnk'
    New-HakimiLink $startLink
}
