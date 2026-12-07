$ErrorActionPreference = 'Stop'

$utilDir = $PSScriptRoot
$root = Split-Path -Parent (Split-Path -Parent $utilDir)
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'

if (-not (Test-Path -LiteralPath $csc)) {
    throw "未找到 .NET Framework 4.x 编译器: $csc"
}

$icon = Join-Path $root 'assets-ui\app.ico'
$manifest = Join-Path $utilDir 'app.manifest'
$iconArg = if (Test-Path -LiteralPath $icon) { "/win32icon:$icon" } else { '' }
$manifestArg = if (Test-Path -LiteralPath $manifest) { "/win32manifest:$manifest" } else { '' }

function Compile-WinExe([string]$srcFile, [string]$outFile, [string[]]$extraRefs) {
    $args = @(
        '/nologo',
        '/target:winexe',
        '/platform:x64',
        '/optimize+',
        '/codepage:65001',
        '/utf8output',
        "/out:$outFile",
        '/r:System.dll',
        '/r:System.Core.dll',
        '/r:System.Drawing.dll',
        '/r:System.Windows.Forms.dll'
    )
    if ($extraRefs) {
        foreach ($r in $extraRefs) { $args += "/r:$r" }
    }
    if ($iconArg) { $args += $iconArg }
    if ($manifestArg) { $args += $manifestArg }
    $args += $srcFile

    Write-Output "Compiling $(Split-Path -Leaf $outFile)..."
    & $csc @args
    if ($LASTEXITCODE -ne 0) {
        throw "编译失败 ($LASTEXITCODE): $srcFile"
    }
    $fi = Get-Item -LiteralPath $outFile
    Write-Output ("  OK -> {0} ({1:N1} KB)" -f $fi.FullName, ($fi.Length / 1KB))
}

Compile-WinExe `
    -srcFile (Join-Path $utilDir 'UninstallHakimiPet.cs') `
    -outFile (Join-Path $root 'UninstallHakimiPet.exe') `
    -extraRefs @()

Compile-WinExe `
    -srcFile (Join-Path $utilDir 'HakimiPetAssetSetup.cs') `
    -outFile (Join-Path $root 'HakimiPetAssetSetup.exe') `
    -extraRefs @(
        'System.IO.Compression.dll',
        'System.IO.Compression.FileSystem.dll',
        'System.Web.Extensions.dll'
    )

Compile-WinExe `
    -srcFile (Join-Path $utilDir 'HakimiPetLauncher.cs') `
    -outFile (Join-Path $utilDir 'HakimiPetLauncher.exe') `
    -extraRefs @()

Write-Output 'All HakimiPet utility executables built successfully.'
