using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace HakimiPet.Host.Services;

public sealed class UpdateStateSnapshot
{
    [JsonPropertyName("currentVersion")]
    public string CurrentVersion { get; set; } = "1.0.0";

    [JsonPropertyName("latestVersion")]
    public string? LatestVersion { get; set; }

    [JsonPropertyName("hasUpdate")]
    public bool HasUpdate { get; set; }

    [JsonPropertyName("canInAppUpdate")]
    public bool CanInAppUpdate { get; set; }

    [JsonPropertyName("status")]
    public string Status { get; set; } = "idle"; // idle | checking | up_to_date | available | downloading | verifying | ready | applying | error

    [JsonPropertyName("releaseName")]
    public string? ReleaseName { get; set; }

    [JsonPropertyName("releaseNotes")]
    public string? ReleaseNotes { get; set; }

    [JsonPropertyName("releaseUrl")]
    public string ReleaseUrl { get; set; } = UpdateService.DefaultReleasesUrl;

    [JsonPropertyName("publishedAt")]
    public string? PublishedAt { get; set; }

    [JsonPropertyName("assetName")]
    public string? AssetName { get; set; }

    [JsonPropertyName("assetSizeBytes")]
    public long AssetSizeBytes { get; set; }

    [JsonPropertyName("isIncrementalPackage")]
    public bool IsIncrementalPackage { get; set; }

    [JsonPropertyName("isFilePatch")]
    public bool IsFilePatch { get; set; }

    [JsonPropertyName("expectedSha256")]
    public string? ExpectedSha256 { get; set; }

    [JsonPropertyName("downloadedBytes")]
    public long DownloadedBytes { get; set; }

    [JsonPropertyName("totalBytes")]
    public long TotalBytes { get; set; }

    [JsonPropertyName("percent")]
    public int Percent { get; set; }

    [JsonPropertyName("speedBytesPerSec")]
    public long SpeedBytesPerSec { get; set; }

    [JsonPropertyName("errorMessage")]
    public string? ErrorMessage { get; set; }

    [JsonPropertyName("lastCheckedAtMs")]
    public long LastCheckedAtMs { get; set; }

    [JsonIgnore]
    public string? AssetDownloadUrl { get; set; }

    public UpdateStateSnapshot Clone() => new()
    {
        CurrentVersion = CurrentVersion,
        LatestVersion = LatestVersion,
        HasUpdate = HasUpdate,
        CanInAppUpdate = CanInAppUpdate,
        Status = Status,
        ReleaseName = ReleaseName,
        ReleaseNotes = ReleaseNotes,
        ReleaseUrl = ReleaseUrl,
        PublishedAt = PublishedAt,
        AssetName = AssetName,
        AssetSizeBytes = AssetSizeBytes,
        IsIncrementalPackage = IsIncrementalPackage,
        IsFilePatch = IsFilePatch,
        ExpectedSha256 = ExpectedSha256,
        DownloadedBytes = DownloadedBytes,
        TotalBytes = TotalBytes,
        Percent = Percent,
        SpeedBytesPerSec = SpeedBytesPerSec,
        ErrorMessage = ErrorMessage,
        LastCheckedAtMs = LastCheckedAtMs,
        AssetDownloadUrl = AssetDownloadUrl,
    };
}

public sealed class UpdateService : IDisposable
{
    private sealed record PreparedUpdate(string ContentRoot, string StagingRoot, string ZipPath, string? PatchPlanPath);

    public const string RepoOwner = "Hiyori0520";
    public const string RepoName = "HakimiPet";
    public const string DefaultReleasesUrl = $"https://github.com/{RepoOwner}/{RepoName}/releases";
    private const string LatestReleaseApiUrl = $"https://api.github.com/repos/{RepoOwner}/{RepoName}/releases/latest";

    private static readonly Regex Hex64Regex = new(@"\b[0-9a-fA-F]{64}\b", RegexOptions.Compiled);
    private static readonly Regex ZipMentionRegex = new(@"[A-Za-z0-9._-]+\.zip\b", RegexOptions.Compiled | RegexOptions.IgnoreCase);

    private readonly AppPaths _paths;
    private readonly HttpClient _http;
    private readonly object _sync = new();

    private UpdateStateSnapshot _state;
    private CancellationTokenSource? _downloadCts;
    private PreparedUpdate? _preparedUpdate;
    private Task<UpdateStateSnapshot>? _activeCheckTask;
    private bool _activeCheckSilent;
    private bool _checking;
    private bool _downloading;
    private bool _disposed;

    public event Action<UpdateStateSnapshot>? StateChanged;

    public UpdateStateSnapshot Latest
    {
        get
        {
            lock (_sync)
            {
                return _state.Clone();
            }
        }
    }

    public UpdateService(AppPaths paths)
    {
        _paths = paths;
        var currentVer = GetCurrentVersion();
        _state = new UpdateStateSnapshot
        {
            CurrentVersion = currentVer,
            ReleaseUrl = DefaultReleasesUrl,
            Status = "idle",
        };

        var handler = new HttpClientHandler
        {
            AllowAutoRedirect = true,
            UseProxy = true,
        };
        _http = new HttpClient(handler)
        {
            Timeout = Timeout.InfiniteTimeSpan,
        };
        _http.DefaultRequestHeaders.UserAgent.ParseAdd($"HakimiPet/{currentVer}");
        _http.DefaultRequestHeaders.Accept.ParseAdd("application/vnd.github+json");
        _http.DefaultRequestHeaders.Add("X-GitHub-Api-Version", "2022-11-28");
    }

    public static string GetCurrentVersion()
    {
        var asm = typeof(UpdateService).Assembly;
        var infoVer = asm.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
        if (!string.IsNullOrWhiteSpace(infoVer))
        {
            var plusIdx = infoVer.IndexOf('+');
            var clean = (plusIdx >= 0 ? infoVer[..plusIdx] : infoVer).Trim().TrimStart('v', 'V');
            if (!string.IsNullOrWhiteSpace(clean)) return clean;
        }
        var v = asm.GetName().Version;
        return v != null ? $"{v.Major}.{v.Minor}.{Math.Max(0, v.Build)}" : "1.0.0";
    }

    public static int CompareSemVer(string? a, string? b)
    {
        var pa = ParseSemVer(a);
        var pb = ParseSemVer(b);

        if (pa.Major != pb.Major) return pa.Major.CompareTo(pb.Major);
        if (pa.Minor != pb.Minor) return pa.Minor.CompareTo(pb.Minor);
        if (pa.Patch != pb.Patch) return pa.Patch.CompareTo(pb.Patch);

        var aHasPre = !string.IsNullOrEmpty(pa.PreRelease);
        var bHasPre = !string.IsNullOrEmpty(pb.PreRelease);
        if (!aHasPre && !bHasPre) return 0;
        if (!aHasPre) return 1;  // stable > prerelease
        if (!bHasPre) return -1;

        var aParts = pa.PreRelease.Split('.');
        var bParts = pb.PreRelease.Split('.');
        var len = Math.Max(aParts.Length, bParts.Length);
        for (var i = 0; i < len; i++)
        {
            if (i >= aParts.Length) return -1;
            if (i >= bParts.Length) return 1;
            var aNum = int.TryParse(aParts[i], out var ai);
            var bNum = int.TryParse(bParts[i], out var bi);
            if (aNum && bNum)
            {
                if (ai != bi) return ai.CompareTo(bi);
            }
            else if (aNum != bNum)
            {
                return aNum ? -1 : 1;
            }
            else
            {
                var cmp = StringComparer.OrdinalIgnoreCase.Compare(aParts[i], bParts[i]);
                if (cmp != 0) return cmp;
            }
        }
        return 0;
    }

    private static (int Major, int Minor, int Patch, string PreRelease) ParseSemVer(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return (0, 0, 0, "");
        var s = raw.Trim();
        if (s.StartsWith('v') || s.StartsWith('V')) s = s[1..];
        var plus = s.IndexOf('+');
        if (plus >= 0) s = s[..plus];

        var pre = "";
        var dash = s.IndexOf('-');
        if (dash >= 0)
        {
            pre = s[(dash + 1)..];
            s = s[..dash];
        }

        var parts = s.Split('.');
        int major = parts.Length > 0 && int.TryParse(parts[0], out var m0) ? m0 : 0;
        int minor = parts.Length > 1 && int.TryParse(parts[1], out var m1) ? m1 : 0;
        int patch = parts.Length > 2 && int.TryParse(parts[2], out var m2) ? m2 : 0;
        return (major, minor, patch, pre);
    }

    public static string? ExtractExpectedSha256(string? releaseBody, string assetName)
    {
        if (string.IsNullOrWhiteSpace(releaseBody)) return null;
        var lines = releaseBody.Replace("\r\n", "\n").Split('\n');

        // 1. Same-line exact filename match (handles multi-zip rows accurately)
        if (!string.IsNullOrWhiteSpace(assetName))
        {
            for (var i = 0; i < lines.Length; i++)
            {
                var line = lines[i];
                var idx = line.IndexOf(assetName, StringComparison.OrdinalIgnoreCase);
                if (idx < 0) continue;

                var zipsOnLine = ZipMentionRegex.Matches(line)
                    .Select(m => m.Value)
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList();

                if (zipsOnLine.Count <= 1)
                {
                    var sameLine = Hex64Regex.Match(line);
                    if (sameLine.Success) return sameLine.Value.ToLowerInvariant();
                }
                else
                {
                    // Multiple .zip names on one line: inspect slice after assetName up to next .zip mention
                    var afterStart = idx + assetName.Length;
                    var afterSlice = line[afterStart..];
                    var nextZip = ZipMentionRegex.Match(afterSlice);
                    var scoped = nextZip.Success ? afterSlice[..nextZip.Index] : afterSlice;
                    var scopedMatch = Hex64Regex.Match(scoped);
                    if (scopedMatch.Success) return scopedMatch.Value.ToLowerInvariant();
                }
            }

            // 2. Safe multi-line lookahead ONLY from lines referencing assetName exclusively
            for (var i = 0; i < lines.Length; i++)
            {
                var line = lines[i];
                if (!line.Contains(assetName, StringComparison.OrdinalIgnoreCase)) continue;
                var zipsOnLine = ZipMentionRegex.Matches(line)
                    .Select(m => m.Value)
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList();
                if (zipsOnLine.Count > 1) continue;

                for (var j = i + 1; j < Math.Min(lines.Length, i + 5); j++)
                {
                    var next = lines[j].Trim();
                    if (next.StartsWith('#') || next.StartsWith("---")) break;
                    if (ZipMentionRegex.IsMatch(next) &&
                        !next.Contains(assetName, StringComparison.OrdinalIgnoreCase))
                    {
                        break;
                    }
                    var nearMatch = Hex64Regex.Match(next);
                    if (nearMatch.Success) return nearMatch.Value.ToLowerInvariant();
                }
            }
        }

        var mentionedZips = ZipMentionRegex.Matches(releaseBody)
            .Select(m => m.Value)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
        var hasUnrelatedZip = mentionedZips.Count > 0 &&
                              !mentionedZips.All(z => string.Equals(z, assetName, StringComparison.OrdinalIgnoreCase));

        // 3. Explicit structured sha256 marker line (only when body doesn't reference other zips)
        if (!hasUnrelatedZip)
        {
            foreach (var line in lines)
            {
                if (line.Contains("sha256", StringComparison.OrdinalIgnoreCase) &&
                    !ZipMentionRegex.IsMatch(line))
                {
                    var m = Hex64Regex.Match(line);
                    if (m.Success) return m.Value.ToLowerInvariant();
                }
            }
        }

        // 4. Fallback ONLY when there is a single 64-hex hash and no unrelated .zip filenames
        var allHashes = Hex64Regex.Matches(releaseBody)
            .Select(m => m.Value.ToLowerInvariant())
            .Distinct()
            .ToList();
        if (allHashes.Count == 1 && !hasUnrelatedZip)
        {
            return allHashes[0];
        }

        return null;
    }

    private static string? ExtractAssetDigestSha256(JsonElement assetItem)
    {
        if (!assetItem.TryGetProperty("digest", out var dig) || dig.ValueKind != JsonValueKind.String)
            return null;
        var raw = dig.GetString()?.Trim();
        if (string.IsNullOrWhiteSpace(raw)) return null;
        if (raw.StartsWith("sha256:", StringComparison.OrdinalIgnoreCase))
        {
            raw = raw[7..].Trim();
        }
        return raw.Length == 64 && Hex64Regex.IsMatch(raw) ? raw.ToLowerInvariant() : null;
    }

    public static UpdateStateSnapshot ParseReleaseJson(
        string json,
        string currentVersion,
        bool preferIncremental = true,
        bool allowFilePatch = true)
    {
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;

        var tagName = root.TryGetProperty("tag_name", out var t) ? t.GetString() ?? "" : "";
        var cleanLatest = tagName.Trim().TrimStart('v', 'V');
        var releaseName = root.TryGetProperty("name", out var n) ? n.GetString() : null;
        var releaseBody = root.TryGetProperty("body", out var b) ? b.GetString() : null;
        var rawUrl = root.TryGetProperty("html_url", out var u) ? u.GetString() : null;
        var releaseUrl = IsSafeHttpsUrl(rawUrl) ? rawUrl! : DefaultReleasesUrl;
        var publishedAt = root.TryGetProperty("published_at", out var p) ? p.GetString() : null;
        var hasUpdate = !string.IsNullOrWhiteSpace(cleanLatest) && CompareSemVer(cleanLatest, currentVersion) > 0;
        var patchName = $"HakimiPet-v{cleanLatest}-patch-from-v{currentVersion}.zip";
        var updateName = $"HakimiPet-v{cleanLatest}-update.zip";

        string? selectedAssetName = null;
        string? selectedDownloadUrl = null;
        string? selectedDigestSha = null;
        long selectedSize = 0;
        int bestPriority = 0;

        if (hasUpdate && preferIncremental &&
            root.TryGetProperty("assets", out var assets) && assets.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in assets.EnumerateArray())
            {
                var name = item.TryGetProperty("name", out var an) ? an.GetString() ?? "" : "";
                var dl = item.TryGetProperty("browser_download_url", out var ad) ? ad.GetString() ?? "" : "";
                var sz = item.TryGetProperty("size", out var asz) && asz.TryGetInt64(out var szVal) ? szVal : 0L;

                if (!IsSafeHttpsUrl(dl))
                    continue;

                var isPatch = allowFilePatch && name.Equals(patchName, StringComparison.OrdinalIgnoreCase);
                var isUpdateZip = name.Equals(updateName, StringComparison.OrdinalIgnoreCase);
                var priority = isPatch ? 2 : isUpdateZip ? 1 : 0;

                if (priority > bestPriority)
                {
                    bestPriority = priority;
                    selectedAssetName = name;
                    selectedDownloadUrl = dl;
                    selectedSize = sz;
                    selectedDigestSha = ExtractAssetDigestSha256(item);
                }
            }
        }

        var canInAppUpdate = selectedDownloadUrl != null;
        var expectedSha = selectedDigestSha ??
                          (selectedAssetName != null ? ExtractExpectedSha256(releaseBody, selectedAssetName) : null);

        return new UpdateStateSnapshot
        {
            CurrentVersion = currentVersion,
            LatestVersion = string.IsNullOrWhiteSpace(cleanLatest) ? null : cleanLatest,
            HasUpdate = hasUpdate,
            CanInAppUpdate = canInAppUpdate,
            Status = hasUpdate ? "available" : "up_to_date",
            ReleaseName = string.IsNullOrWhiteSpace(releaseName) ? tagName : releaseName,
            ReleaseNotes = releaseBody,
            ReleaseUrl = releaseUrl,
            PublishedAt = publishedAt,
            AssetName = selectedAssetName,
            AssetSizeBytes = selectedSize,
            IsIncrementalPackage = bestPriority > 0,
            IsFilePatch = bestPriority == 2,
            AssetDownloadUrl = selectedDownloadUrl,
            ExpectedSha256 = expectedSha,
            LastCheckedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
        };
    }

    public static string ExtractAndValidateZip(
        string zipPath,
        string stagingRoot,
        string? expectedSha256,
        CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        if (!File.Exists(zipPath))
        {
            throw new FileNotFoundException("找不到已下载的更新包文件。", zipPath);
        }

        VerifySha256(zipPath, expectedSha256, ct);

        if (Directory.Exists(stagingRoot))
        {
            Directory.Delete(stagingRoot, recursive: true);
        }
        Directory.CreateDirectory(stagingRoot);

        var fullStagingDir = Path.GetFullPath(stagingRoot).TrimEnd(Path.DirectorySeparatorChar);
        var fullStagingPrefix = fullStagingDir + Path.DirectorySeparatorChar;

        using (var archive = ZipFile.OpenRead(zipPath))
        {
            foreach (var entry in archive.Entries)
            {
                ct.ThrowIfCancellationRequested();
                var relPath = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                if (string.IsNullOrWhiteSpace(relPath) || relPath == "." || relPath == $".{Path.DirectorySeparatorChar}")
                {
                    continue;
                }
                if (Path.IsPathRooted(relPath) || relPath.Contains(':'))
                {
                    throw new InvalidDataException($"更新包包含非法路径条目：{entry.FullName}");
                }
                var destPath = Path.GetFullPath(Path.Combine(stagingRoot, relPath));
                var normalizedDest = destPath.TrimEnd(Path.DirectorySeparatorChar);
                if (!normalizedDest.Equals(fullStagingDir, StringComparison.OrdinalIgnoreCase) &&
                    !destPath.StartsWith(fullStagingPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    throw new InvalidDataException($"更新包包含非法路径条目：{entry.FullName}");
                }

                if (string.IsNullOrEmpty(entry.Name))
                {
                    Directory.CreateDirectory(destPath);
                }
                else
                {
                    var dir = Path.GetDirectoryName(destPath);
                    if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                    entry.ExtractToFile(destPath, overwrite: true);
                }
            }
        }

        ct.ThrowIfCancellationRequested();

        // Normalize optional single top-level folder (e.g. HakimiPet/)
        var contentRoot = stagingRoot;
        if (!File.Exists(Path.Combine(contentRoot, "bin", "HakimiPet.dll")))
        {
            var topDirs = Directory.GetDirectories(stagingRoot);
            if (topDirs.Length == 1 && File.Exists(Path.Combine(topDirs[0], "bin", "HakimiPet.dll")))
            {
                contentRoot = topDirs[0];
            }
        }

        if (!File.Exists(Path.Combine(contentRoot, "bin", "HakimiPet.dll")) ||
            !File.Exists(Path.Combine(contentRoot, "ui", "index.html")))
        {
            throw new InvalidDataException("更新包结构不完整（缺少 bin\\HakimiPet.dll 或 ui\\index.html），已中止安装。");
        }

        return contentRoot;
    }

    private static void VerifySha256(string zipPath, string? expectedSha256, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(expectedSha256)) return;

        using var stream = File.OpenRead(zipPath);
        var actual = Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant();
        ct.ThrowIfCancellationRequested();
        var expected = expectedSha256.Trim();
        if (!string.Equals(actual, expected, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidDataException($"更新包 SHA-256 校验失败（期望 {expected[..Math.Min(12, expected.Length)]}…，实际 {actual[..12]}…）。");
        }
    }

    public Task<UpdateStateSnapshot> CheckForUpdatesAsync(bool silent = false)
    {
        if (_disposed) return Task.FromResult(Latest);

        Task<UpdateStateSnapshot>? existingTask = null;
        bool shouldEmitChecking = false;

        lock (_sync)
        {
            if (_downloading || _preparedUpdate != null || _state.Status == "applying")
            {
                return Task.FromResult(_state.Clone());
            }
            if (_checking && _activeCheckTask != null)
            {
                if (!silent && _activeCheckSilent)
                {
                    _activeCheckSilent = false;
                    _state.Status = "checking";
                    _state.ErrorMessage = null;
                    shouldEmitChecking = true;
                }
                existingTask = _activeCheckTask;
            }
            else
            {
                _checking = true;
                _activeCheckSilent = silent;
                if (!silent)
                {
                    _state.Status = "checking";
                    _state.ErrorMessage = null;
                    shouldEmitChecking = true;
                }
                _activeCheckTask = RunCheckCoreAsync();
                existingTask = _activeCheckTask;
            }
        }

        if (shouldEmitChecking) EmitState();
        return existingTask;
    }

    private async Task<UpdateStateSnapshot> RunCheckCoreAsync()
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            using var resp = await _http.GetAsync(LatestReleaseApiUrl, cts.Token).ConfigureAwait(false);
            if (!resp.IsSuccessStatusCode)
            {
                throw new HttpRequestException($"GitHub API 返回状态码 {(int)resp.StatusCode}");
            }

            var json = await resp.Content.ReadAsStringAsync(cts.Token).ConfigureAwait(false);
            var hasLocalAssets = File.Exists(Path.Combine(_paths.AssetsOptimizedDir, "manifest.json"));
            var currentVersion = GetCurrentVersion();
            var allowFilePatch = !_paths.IsDevWorkspace || _paths.FindWorkspacePatchBase(currentVersion) != null;
            var parsed = ParseReleaseJson(json, currentVersion, preferIncremental: hasLocalAssets, allowFilePatch: allowFilePatch);

            // Optional: if Release didn't inline SHA-256, check sibling checksums.txt asset
            if (parsed.CanInAppUpdate && string.IsNullOrWhiteSpace(parsed.ExpectedSha256) && parsed.AssetName != null)
            {
                var checksumsUrl = FindAssetUrl(json, "checksums.txt");
                if (IsSafeHttpsUrl(checksumsUrl))
                {
                    try
                    {
                        using var csCts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
                        var csText = await _http.GetStringAsync(checksumsUrl!, csCts.Token).ConfigureAwait(false);
                        parsed.ExpectedSha256 = ExtractExpectedSha256(csText, parsed.AssetName);
                    }
                    catch { /* checksums.txt optional */ }
                }
            }

            lock (_sync)
            {
                _checking = false;
                _activeCheckTask = null;
                if (!_downloading)
                {
                    _state = parsed;
                }
            }
            EmitState();
            return Latest;
        }
        catch (Exception ex)
        {
            bool emitErr;
            lock (_sync)
            {
                _checking = false;
                _activeCheckTask = null;
                emitErr = !_activeCheckSilent && !_downloading;
                if (emitErr)
                {
                    _state.Status = "error";
                    _state.ErrorMessage = $"检查更新失败：{ex.Message}";
                    _state.LastCheckedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                }
            }
            if (emitErr) EmitState();
            return Latest;
        }
    }

    public async Task DownloadUpdateAsync()
    {
        UpdateStateSnapshot snap;
        CancellationTokenSource cts;
        CancellationToken token;
        lock (_sync)
        {
            if (_disposed || _checking || _downloading || _preparedUpdate != null || _state.Status == "applying")
                return;

            if (!_state.CanInAppUpdate || !IsSafeHttpsUrl(_state.AssetDownloadUrl))
            {
                return;
            }

            _downloading = true;
            cts = new CancellationTokenSource();
            _downloadCts = cts;
            token = cts.Token;
            _state.Status = "downloading";
            _state.ErrorMessage = null;
            _state.DownloadedBytes = 0;
            _state.TotalBytes = _state.AssetSizeBytes;
            _state.Percent = 0;
            _state.SpeedBytesPerSec = 0;
            snap = _state.Clone();
        }
        EmitState();

        var zipPath = Path.Combine(_paths.UpdatesDir, "pending-update.zip");
        var partPath = $"{zipPath}.part";
        var installDir = _paths.UpdateInstallDir;
        var stagingRoot = Path.Combine(installDir, ".update-staging");
        bool canCleanStaging = false;

        try
        {
            Directory.CreateDirectory(installDir);
            if (_paths.IsDevWorkspace && File.GetAttributes(installDir).HasFlag(FileAttributes.ReparsePoint))
                throw new IOException("工作区运行目录必须位于当前项目内。");
            if (Directory.Exists(stagingRoot) && File.GetAttributes(stagingRoot).HasFlag(FileAttributes.ReparsePoint))
                throw new IOException("更新暂存目录不能是重解析点。");
            canCleanStaging = true;
            EnsureInstallDirWritable(installDir);
            Directory.CreateDirectory(_paths.UpdatesDir);
            EnsureEnoughDiskSpace(_paths.UpdatesDir, installDir, snap.AssetSizeBytes, snap.IsIncrementalPackage);
            TryDeleteFile(partPath);

            using (var req = new HttpRequestMessage(HttpMethod.Get, snap.AssetDownloadUrl))
            using (var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false))
            {
                resp.EnsureSuccessStatusCode();
                var totalBytes = resp.Content.Headers.ContentLength ?? snap.AssetSizeBytes;
                await using var netStream = await resp.Content.ReadAsStreamAsync(token).ConfigureAwait(false);
                await using var fileStream = new FileStream(partPath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 131072, useAsync: true);

                var buffer = new byte[131072];
                long downloaded = 0;
                var sw = Stopwatch.StartNew();
                long lastEmitMs = 0;
                int read;
                while ((read = await netStream.ReadAsync(buffer, token).ConfigureAwait(false)) > 0)
                {
                    await fileStream.WriteAsync(buffer.AsMemory(0, read), token).ConfigureAwait(false);
                    downloaded += read;

                    var nowMs = sw.ElapsedMilliseconds;
                    if (nowMs - lastEmitMs >= 150 || (totalBytes > 0 && downloaded >= totalBytes))
                    {
                        lastEmitMs = nowMs;
                        var pct = totalBytes > 0 ? (int)Math.Clamp(downloaded * 100 / totalBytes, 0, 100) : 0;
                        var speed = nowMs > 0 ? downloaded * 1000 / nowMs : 0;
                        lock (_sync)
                        {
                            _state.DownloadedBytes = downloaded;
                            _state.TotalBytes = totalBytes;
                            _state.Percent = pct;
                            _state.SpeedBytesPerSec = speed;
                        }
                        EmitState();
                    }
                }

                if (downloaded == 0 || (totalBytes > 0 && downloaded != totalBytes) ||
                    (snap.AssetSizeBytes > 0 && downloaded != snap.AssetSizeBytes))
                {
                    throw new InvalidDataException("下载的文件大小与发布包不符，请重新下载。");
                }

                lock (_sync)
                {
                    _state.DownloadedBytes = downloaded;
                    _state.TotalBytes = totalBytes > 0 ? totalBytes : downloaded;
                }
            }

            token.ThrowIfCancellationRequested();
            lock (_sync)
            {
                _state.Status = "verifying";
                _state.Percent = 100;
                _state.SpeedBytesPerSec = 0;
            }
            EmitState();

            var (contentRoot, patchPlanPath) = PrepareInstallation(partPath, stagingRoot, snap, token);

            lock (_sync)
            {
                token.ThrowIfCancellationRequested();
                File.Move(partPath, zipPath, overwrite: true);
                _preparedUpdate = new PreparedUpdate(contentRoot, stagingRoot, zipPath, patchPlanPath);
                _state.Status = "ready";
            }
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested)
        {
            if (canCleanStaging) TryDeleteDir(stagingRoot);
            lock (_sync)
            {
                _state.Status = _state.HasUpdate ? "available" : "up_to_date";
                _state.DownloadedBytes = 0;
                _state.Percent = 0;
                _state.SpeedBytesPerSec = 0;
            }
        }
        catch (Exception ex)
        {
            if (canCleanStaging) TryDeleteDir(stagingRoot);
            lock (_sync)
            {
                _state.Status = "error";
                _state.ErrorMessage = $"下载更新失败：{ex.Message}";
            }
        }
        finally
        {
            TryDeleteFile(partPath);
            lock (_sync)
            {
                _downloading = false;
                _downloadCts = null;
            }
            cts.Dispose();
            if (!_disposed) EmitState();
        }
    }

    private (string ContentRoot, string? PatchPlanPath) PrepareInstallation(
        string zipPath, string stagingRoot, UpdateStateSnapshot state, CancellationToken token)
    {
        if (!state.IsFilePatch)
        {
            var content = ExtractAndValidateZip(zipPath, stagingRoot, state.ExpectedSha256, token);
            if (_paths.IsDevWorkspace)
            {
                var assets = Path.Combine(content, "assets-optimized");
                if (!File.Exists(Path.Combine(assets, "manifest.json")))
                    CopyRuntimeFiles(_paths.AssetsOptimizedDir, assets, token);
                ValidateWorkspaceRuntime(content, state.LatestVersion);
            }
            return (content, null);
        }

        if (string.IsNullOrWhiteSpace(state.ExpectedSha256))
            throw new InvalidDataException("该差异更新包缺少 SHA-256 校验值。");
        VerifySha256(zipPath, state.ExpectedSha256, token);

        if (!_paths.IsDevWorkspace)
        {
            var patch = FileUpdatePatch.Prepare(zipPath, stagingRoot, _paths.UpdateInstallDir,
                state.CurrentVersion, state.LatestVersion, token);
            return (patch.ContentRoot, patch.PlanPath);
        }

        var baseline = _paths.FindWorkspacePatchBase(state.CurrentVersion) ??
                       throw new InvalidDataException("本地便携版基准已不可用，请重新检查更新。");
        if (Directory.Exists(stagingRoot)) Directory.Delete(stagingRoot, recursive: true);
        var runtime = Path.Combine(stagingRoot, "runtime");
        foreach (var folder in new[] { "bin", "ui", "assets-ui", "assets-optimized" })
            CopyRuntimeFiles(Path.Combine(baseline, folder), Path.Combine(runtime, folder), token);
        foreach (var name in new[] { "HakimiPet.exe", "UninstallHakimiPet.exe", "使用说明.txt" })
        {
            var file = Path.Combine(baseline, name);
            if (File.Exists(file)) File.Copy(file, Path.Combine(runtime, name));
        }

        var patchRoot = Path.Combine(stagingRoot, "patch");
        var prepared = FileUpdatePatch.Prepare(zipPath, patchRoot, runtime, state.CurrentVersion, state.LatestVersion, token);
        prepared.ApplyToCopy(runtime, token);
        ValidateWorkspaceRuntime(runtime, state.LatestVersion);
        return (runtime, null);
    }

    private static void CopyRuntimeFiles(string source, string destination, CancellationToken token)
    {
        var options = new EnumerationOptions
        {
            RecurseSubdirectories = true,
            IgnoreInaccessible = false,
            AttributesToSkip = FileAttributes.ReparsePoint,
        };
        Directory.CreateDirectory(destination);
        foreach (var file in Directory.EnumerateFiles(source, "*", options))
        {
            token.ThrowIfCancellationRequested();
            var target = Path.Combine(destination, Path.GetRelativePath(source, file));
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.Copy(file, target, overwrite: true);
        }
    }

    private static void ValidateWorkspaceRuntime(string directory, string? targetVersion)
    {
        var version = AppPaths.ReadRuntimeVersion(directory);
        if (version == null || CompareSemVer(version, targetVersion) != 0)
            throw new InvalidDataException("准备好的程序文件不完整，或版本与发布信息不一致。");
    }

    public bool ApplyPreparedUpdate()
    {
        PreparedUpdate prepared;
        lock (_sync)
        {
            if (_disposed || _downloading || _state.Status != "ready" || _preparedUpdate == null)
                return false;

            prepared = _preparedUpdate;
            _state.Status = "applying";
            _state.ErrorMessage = null;
        }
        EmitState();

        try
        {
            var scriptPath = Path.Combine(_paths.UpdatesDir, "apply-update.ps1");
            File.WriteAllText(scriptPath, BuildApplyScriptContent(), new UTF8Encoding(encoderShouldEmitUTF8Identifier: true));

            var installDir = _paths.UpdateInstallDir;
            var relaunchExe = Path.Combine(installDir, "HakimiPet.exe");
            if (_paths.IsDevWorkspace)
            {
                relaunchExe = Path.Combine(installDir, "bin", "HakimiPet.exe");
            }
            else if (!File.Exists(relaunchExe))
            {
                relaunchExe = Environment.ProcessPath ?? Path.Combine(installDir, "bin", "HakimiPet.exe");
            }

            var psi = new ProcessStartInfo("powershell.exe")
            {
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
            };
            psi.ArgumentList.Add("-NoProfile");
            psi.ArgumentList.Add("-ExecutionPolicy");
            psi.ArgumentList.Add("Bypass");
            psi.ArgumentList.Add("-File");
            psi.ArgumentList.Add(scriptPath);
            psi.ArgumentList.Add("-TargetPid");
            psi.ArgumentList.Add(Environment.ProcessId.ToString());
            psi.ArgumentList.Add("-InstallDir");
            psi.ArgumentList.Add(installDir);
            psi.ArgumentList.Add("-StagingDir");
            psi.ArgumentList.Add(prepared.ContentRoot);
            psi.ArgumentList.Add("-RelaunchExe");
            psi.ArgumentList.Add(relaunchExe);
            if (_paths.IsDevWorkspace)
            {
                psi.ArgumentList.Add("-FallbackExe");
                psi.ArgumentList.Add(Path.Combine(AppContext.BaseDirectory, "HakimiPet.exe"));
            }
            psi.ArgumentList.Add("-ErrorLog");
            psi.ArgumentList.Add(_paths.UpdateErrorLogPath);
            psi.ArgumentList.Add("-CleanupZip");
            psi.ArgumentList.Add(prepared.ZipPath);
            if (prepared.PatchPlanPath != null)
            {
                psi.ArgumentList.Add("-PatchPlanPath");
                psi.ArgumentList.Add(prepared.PatchPlanPath);
            }

            // Release the bundled DLLs before the updater replaces bin/.
            AgyLifecycleService.StopGuardProcess();
            using var updater = Process.Start(psi) ?? throw new InvalidOperationException("无法启动更新程序。");
            return true;
        }
        catch (Exception ex)
        {
            lock (_sync)
            {
                _state.Status = "ready";
                _state.ErrorMessage = $"启动更新失败：{ex.Message}";
            }
            if (!_disposed) EmitState();
            return false;
        }
    }

    public void CancelDownload()
    {
        lock (_sync)
        {
            try { _downloadCts?.Cancel(); } catch { }
        }
    }

    public string? ConsumeLastUpdateError()
    {
        try
        {
            if (!File.Exists(_paths.UpdateErrorLogPath)) return null;
            var msg = File.ReadAllText(_paths.UpdateErrorLogPath, Encoding.UTF8).Trim();
            File.Delete(_paths.UpdateErrorLogPath);
            if (!string.IsNullOrWhiteSpace(msg))
            {
                lock (_sync)
                {
                    _state.Status = "error";
                    _state.ErrorMessage = $"上次安装更新失败：{msg}";
                }
                EmitState();
                return msg;
            }
        }
        catch { }
        return null;
    }

    private static string? FindAssetUrl(string json, string targetName)
    {
        using var doc = JsonDocument.Parse(json);
        if (!doc.RootElement.TryGetProperty("assets", out var assets) || assets.ValueKind != JsonValueKind.Array)
            return null;
        foreach (var a in assets.EnumerateArray())
        {
            var n = a.TryGetProperty("name", out var np) ? np.GetString() : null;
            if (string.Equals(n, targetName, StringComparison.OrdinalIgnoreCase))
            {
                return a.TryGetProperty("browser_download_url", out var up) ? up.GetString() : null;
            }
        }
        return null;
    }

    private static void EnsureInstallDirWritable(string installDir)
    {
        var probe = Path.Combine(installDir, $".update-write-test-{Guid.NewGuid():N}.tmp");
        try
        {
            File.WriteAllText(probe, "ok");
            File.Delete(probe);
        }
        catch (Exception ex)
        {
            throw new UnauthorizedAccessException($"安装目录无写入权限（{installDir}），请以管理员身份运行或移至普通目录后再更新。", ex);
        }
    }

    private static string FormatSpaceBytes(long bytes)
    {
        const double gb = 1024d * 1024d * 1024d;
        const double mb = 1024d * 1024d;
        return bytes >= gb ? $"{bytes / gb:F1} GB" : $"{Math.Max(1, Math.Ceiling(bytes / mb)):F0} MB";
    }

    private static void EnsureEnoughDiskSpace(string updatesDir, string installDir, long archiveBytes, bool isIncremental)
    {
        if (archiveBytes <= 0) return;
        try
        {
            var updRoot = Path.GetPathRoot(Path.GetFullPath(updatesDir));
            var insRoot = Path.GetPathRoot(Path.GetFullPath(installDir));
            if (string.IsNullOrEmpty(updRoot) || string.IsNullOrEmpty(insRoot)) return;

            // Optimal-compressed code-only *-update.zip expands ~2.6x; Fastest-compressed WebP full zip expands ~1.1x
            var downloadNeed = (long)(archiveBytes * 1.05);
            var extractNeed = (long)(archiveBytes * (isIncremental ? 2.8 : 1.25));

            if (string.Equals(updRoot, insRoot, StringComparison.OrdinalIgnoreCase))
            {
                var drive = new DriveInfo(insRoot);
                var totalNeed = downloadNeed + extractNeed;
                if (drive.IsReady && drive.AvailableFreeSpace < totalNeed)
                {
                    throw new IOException($"磁盘 {insRoot} 可用空间不足（至少需要约 {FormatSpaceBytes(totalNeed)}，当前仅剩 {FormatSpaceBytes(drive.AvailableFreeSpace)}）。");
                }
            }
            else
            {
                var updDrive = new DriveInfo(updRoot);
                if (updDrive.IsReady && updDrive.AvailableFreeSpace < downloadNeed)
                {
                    throw new IOException($"临时目录所在磁盘 {updRoot} 可用空间不足（至少需要约 {FormatSpaceBytes(downloadNeed)}，当前仅剩 {FormatSpaceBytes(updDrive.AvailableFreeSpace)}）。");
                }
                var insDrive = new DriveInfo(insRoot);
                if (insDrive.IsReady && insDrive.AvailableFreeSpace < extractNeed)
                {
                    throw new IOException($"安装目录所在磁盘 {insRoot} 可用空间不足（至少需要约 {FormatSpaceBytes(extractNeed)}，当前仅剩 {FormatSpaceBytes(insDrive.AvailableFreeSpace)}）。");
                }
            }
        }
        catch (IOException)
        {
            throw;
        }
        catch
        {
            // Ignore non-standard / UNC paths where DriveInfo is unsupported
        }
    }

    private static bool IsSafeHttpsUrl(string? url)
    {
        return !string.IsNullOrWhiteSpace(url) &&
               Uri.TryCreate(url.Trim(), UriKind.Absolute, out var uri) &&
               string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase);
    }

    private static void TryDeleteFile(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { }
    }

    private static void TryDeleteDir(string path)
    {
        try { if (Directory.Exists(path)) Directory.Delete(path, recursive: true); } catch { }
    }

    private void EmitState()
    {
        UpdateStateSnapshot copy;
        lock (_sync)
        {
            copy = _state.Clone();
        }
        StateChanged?.Invoke(copy);
    }

    public static string BuildApplyScriptContent() => """
param(
    [Parameter(Mandatory = $true)][int]$TargetPid,
    [Parameter(Mandatory = $true)][string]$InstallDir,
    [Parameter(Mandatory = $true)][string]$StagingDir,
    [string]$RelaunchExe = "",
    [string]$FallbackExe = "",
    [string]$ErrorLog = "",
    [string]$CleanupZip = "",
    [string]$PatchPlanPath = "",
    [int]$MaxMoveRetries = 20
)

$ErrorActionPreference = 'Stop'
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
if ($InstallDir -ne [System.IO.Path]::GetPathRoot($InstallDir)) {
    $InstallDir = $InstallDir.TrimEnd('\')
}

function Move-WithRetry([string]$Src, [string]$Dst, [int]$Retries) {
    $srcRoot = [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($Src))
    $dstRoot = [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($Dst))
    $sameVolume = [string]::Equals($srcRoot, $dstRoot, [System.StringComparison]::OrdinalIgnoreCase)

    for ($i = 1; $i -le $Retries; $i++) {
        try {
            if ($PatchPlanPath) {
                [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($Dst)) | Out-Null
                [System.IO.File]::Move($Src, $Dst)
            } else {
                if (Test-Path -LiteralPath $Dst) {
                    Remove-Item -LiteralPath $Dst -Recurse -Force -ErrorAction Stop
                }
                if ($sameVolume) {
                    Move-Item -LiteralPath $Src -Destination $Dst -Force -ErrorAction Stop
                } else {
                    Copy-Item -LiteralPath $Src -Destination $Dst -Recurse -Force -ErrorAction Stop
                    Remove-Item -LiteralPath $Src -Recurse -Force -ErrorAction SilentlyContinue
                }
            }
            return
        } catch {
            if ($i -ge $Retries) { throw }
            Start-Sleep -Milliseconds 500
        }
    }
}

function Assert-PatchFilePath([string]$Name) {
    $file = Join-Path $InstallDir $Name
    $path = $file
    while ($path -ine $InstallDir) {
        $item = Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
        if ($item -and (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -or
                       ($item.PSIsContainer -ne ($path -ine $file)))) {
            throw "Incompatible path in the installation: $Name"
        }
        $path = [System.IO.Path]::GetDirectoryName($path)
    }
}

# Wait for main process to exit cleanly (up to 20s)
$deadline = (Get-Date).AddSeconds(20)
while ((Get-Date) -lt $deadline) {
    $proc = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
    if (-not $proc) { break }
    Start-Sleep -Milliseconds 250
}
Start-Sleep -Milliseconds 400

$backupDir = Join-Path $InstallDir (".update-backup-" + [Guid]::NewGuid().ToString("N"))

$backedUp = New-Object System.Collections.Generic.List[string]
$placed = New-Object System.Collections.Generic.List[string]

try {
    if (Get-Process -Id $TargetPid -ErrorAction SilentlyContinue) {
        throw "HakimiPet did not exit before the update timeout."
    }
    if ($PatchPlanPath) {
        $plan = Get-Content -LiteralPath $PatchPlanPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $replacements = @($plan.replaced)
        $affected = $replacements + @($plan.removed)
        foreach ($name in $affected) { Assert-PatchFilePath $name }
    } else {
        $replacements = @(Get-ChildItem -LiteralPath $StagingDir -Force | Where-Object {
            $_.Name -ine '.update-backup' -and $_.Name -ine '.update-staging'
        } | ForEach-Object { $_.Name })
        $affected = $replacements
    }
    New-Item -ItemType Directory -Path $backupDir -Force | Out-Null

    # Phase 1: Move existing items into .update-backup (same volume)
    foreach ($name in $affected) {
        $livePath = Join-Path $InstallDir $name
        if (Test-Path -LiteralPath $livePath) {
            $bakPath = Join-Path $backupDir $name
            Move-WithRetry -Src $livePath -Dst $bakPath -Retries $MaxMoveRetries
            $backedUp.Add($name)
        }
    }

    # Phase 2: Move (or cross-volume copy) staged new items into InstallDir
    foreach ($name in $replacements) {
        $dstPath = Join-Path $InstallDir $name
        Move-WithRetry -Src (Join-Path $StagingDir $name) -Dst $dstPath -Retries $MaxMoveRetries
        $placed.Add($name)
    }

    # Phase 3: Cleanup backup, staging, and downloaded zip
    Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue
    $stagingParent = Split-Path -Parent $StagingDir
    if (Test-Path -LiteralPath $StagingDir) {
        Remove-Item -LiteralPath $StagingDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($stagingParent -and ((Split-Path -Leaf $stagingParent) -like 'staging_*' -or (Split-Path -Leaf $stagingParent) -ieq '.update-staging')) {
        Remove-Item -LiteralPath $stagingParent -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($CleanupZip -and (Test-Path -LiteralPath $CleanupZip)) {
        Remove-Item -LiteralPath $CleanupZip -Force -ErrorAction SilentlyContinue
    }
} catch {
    $errMsg = $_.Exception.Message

    # Rollback placed items and restore original backup
    $allRestored = $true
    foreach ($name in $placed) {
        $p = Join-Path $InstallDir $name
        if (Test-Path -LiteralPath $p) {
            try { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction Stop } catch { $allRestored = $false }
        }
    }
    foreach ($name in $backedUp) {
        $bak = Join-Path $backupDir $name
        $dst = Join-Path $InstallDir $name
        if (Test-Path -LiteralPath $bak) {
            try { Move-WithRetry -Src $bak -Dst $dst -Retries 6 } catch { $allRestored = $false }
        }
    }
    if ($allRestored -and (Test-Path -LiteralPath $backupDir)) {
        Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    if (!$allRestored) { $errMsg += " Rollback was incomplete. Backup: $backupDir" }
    if ($ErrorLog) {
        try {
            $errDir = Split-Path -Parent $ErrorLog
            if ($errDir) { New-Item -ItemType Directory -Path $errDir -Force | Out-Null }
            [System.IO.File]::WriteAllText($ErrorLog, $errMsg, [System.Text.UTF8Encoding]::new($false))
        } catch { }
    }
    $stagingRootFallback = Join-Path $InstallDir ".update-staging"
    if (Test-Path -LiteralPath $stagingRootFallback) {
        Remove-Item -LiteralPath $stagingRootFallback -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($CleanupZip -and (Test-Path -LiteralPath $CleanupZip)) {
        Remove-Item -LiteralPath $CleanupZip -Force -ErrorAction SilentlyContinue
    }

    if ($FallbackExe -and (Test-Path -LiteralPath $FallbackExe)) {
        Start-Process -FilePath $FallbackExe -WorkingDirectory (Split-Path -Parent $FallbackExe)
    } elseif ($RelaunchExe -and (Test-Path -LiteralPath $RelaunchExe)) {
        Start-Process -FilePath $RelaunchExe -WorkingDirectory $InstallDir
    }
    exit 1
}

if ($RelaunchExe -and (Test-Path -LiteralPath $RelaunchExe)) {
    Start-Process -FilePath $RelaunchExe -WorkingDirectory $InstallDir
}
exit 0
""";

    public void Dispose()
    {
        PreparedUpdate? abandoned = null;
        lock (_sync)
        {
            if (_disposed) return;
            _disposed = true;
            CancelDownload();
            if (_state.Status != "applying")
            {
                abandoned = _preparedUpdate;
                _preparedUpdate = null;
            }
        }
        _http.Dispose();
        if (abandoned != null)
        {
            TryDeleteDir(abandoned.StagingRoot);
            TryDeleteFile(abandoned.ZipPath);
        }
    }
}
