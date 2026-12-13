param(
    [Parameter(Mandatory)][string]$BaselineZip,
    [Parameter(Mandatory)][string]$TargetDirectory,
    [Parameter(Mandatory)][string]$OutputZip,
    [Parameter(Mandatory)][string]$FromVersion,
    [Parameter(Mandatory)][string]$ToVersion
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Get-StreamHash([System.IO.Stream]$Stream) {
    try { return [BitConverter]::ToString($sha.ComputeHash($Stream)).Replace('-', '').ToLowerInvariant() }
    finally { $Stream.Dispose() }
}

$targetRoot = [IO.Path]::GetFullPath($TargetDirectory).TrimEnd('\')
$assetRoot = Join-Path $targetRoot 'assets-optimized'
$folders = @('bin', 'ui', 'assets-ui')
if (Test-Path -LiteralPath $assetRoot -PathType Container) { $folders += 'assets-optimized' }
$rootFiles = @('HakimiPet.exe', 'UninstallHakimiPet.exe', '使用说明.txt')
$base = [IO.Compression.ZipFile]::OpenRead($BaselineZip)
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $baseHost = @($base.Entries | Where-Object { ($_.FullName -replace '\\', '/') -match '(^|/)bin/HakimiPet\.dll$' })
    if ($baseHost.Count -ne 1) { throw "Invalid baseline package: $BaselineZip" }
    $hostPath = $baseHost[0].FullName -replace '\\', '/'
    $prefix = $hostPath.Substring(0, $hostPath.Length - 'bin/HakimiPet.dll'.Length)
    $baselineFiles = @{}
    foreach ($entry in $base.Entries) {
        if (!$entry.Name) { continue }
        $name = $entry.FullName -replace '\\', '/'
        if ($name.EndsWith('/') -or !$name.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { continue }
        $relative = $name.Substring($prefix.Length)
        $parts = $relative.Split('/')
        if (($parts.Length -eq 1 -and $rootFiles -contains $relative) -or
            ($parts.Length -gt 1 -and $folders -contains $parts[0])) {
            $baselineFiles.Add($relative, $entry)
        }
    }
    $runtime = $baselineFiles['bin/HakimiPet.runtimeconfig.json']
    if (!$runtime) { throw "Baseline is missing bin/HakimiPet.runtimeconfig.json: $BaselineZip" }

    $targetFiles = @{}
    foreach ($folder in $folders) {
        $directory = Join-Path $targetRoot $folder
        foreach ($file in Get-ChildItem -LiteralPath $directory -Recurse -File) {
            $relative = $file.FullName.Substring($targetRoot.Length + 1) -replace '\\', '/'
            $targetFiles.Add($relative, $file)
        }
    }
    foreach ($name in $rootFiles) {
        $file = Get-Item -LiteralPath (Join-Path $targetRoot $name) -ErrorAction SilentlyContinue
        if ($file) { $targetFiles.Add($name, $file) }
    }
    $removed = @($baselineFiles.Keys | Where-Object { !$targetFiles.ContainsKey($_) } | Sort-Object)
    $patch = [IO.Compression.ZipFile]::Open($OutputZip, [IO.Compression.ZipArchiveMode]::Create)
    try {
        $count = 0
        foreach ($name in $targetFiles.Keys | Sort-Object) {
            $file = $targetFiles[$name]
            $old = $baselineFiles[$name]
            if ($old -and $old.Length -eq $file.Length -and
                (Get-StreamHash ($old.Open())) -eq (Get-StreamHash ($file.OpenRead()))) {
                continue
            }
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $patch, $file.FullName, $name, [IO.Compression.CompressionLevel]::Optimal) | Out-Null
            $count++
        }
        $manifest = $patch.CreateEntry('patch.json')
        $writer = [IO.StreamWriter]::new($manifest.Open(), [Text.UTF8Encoding]::new($false))
        try {
            $writer.Write((@{
                fromVersion = $FromVersion
                toVersion = $ToVersion
                baseRuntimeSha256 = Get-StreamHash ($runtime.Open())
                removed = $removed
            } | ConvertTo-Json -Depth 3 -Compress))
        } finally { $writer.Dispose() }
        Write-Output "$count changed/new file(s), $($removed.Count) removed file(s)"
    } finally { $patch.Dispose() }
} finally {
    $base.Dispose()
    $sha.Dispose()
}
