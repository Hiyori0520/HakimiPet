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

    [JsonPropertyName("isDevWorkspace")]
    public bool IsDevWorkspace { get; set; }

    [JsonPropertyName("canInAppUpdate")]
    public bool CanInAppUpdate { get; set; }

    [JsonPropertyName("status")]
    public string Status { get; set; } = "idle"; // idle | checking | up_to_date | available | downloading | verifying | applying | error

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
        IsDevWorkspace = IsDevWorkspace,
        CanInAppUpdate = CanInAppUpdate,
        Status = Status,
        ReleaseName = ReleaseName,
        ReleaseNotes = ReleaseNotes,
        ReleaseUrl = ReleaseUrl,
        PublishedAt = PublishedAt,
        AssetName = AssetName,
        AssetSizeBytes = AssetSizeBytes,
        IsIncrementalPackage = IsIncrementalPackage,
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
            IsDevWorkspace = paths.IsDevWorkspace,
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
        bool isDevWorkspace,
        bool preferIncremental = true)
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

        string? selectedAssetName = null;
        string? selectedDownloadUrl = null;
        string? selectedDigestSha = null;
        long selectedSize = 0;
        int bestPriority = 0;

        if (root.TryGetProperty("assets", out var assets) && assets.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in assets.EnumerateArray())
            {
                var name = item.TryGetProperty("name", out var an) ? an.GetString() ?? "" : "";
                var dl = item.TryGetProperty("browser_download_url", out var ad) ? ad.GetString() ?? "" : "";
                var sz = item.TryGetProperty("size", out var asz) && asz.TryGetInt64(out var szVal) ? szVal : 0L;

                if (!name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase) || !IsSafeHttpsUrl(dl))
                    continue;

                var isUpdateZip = name.EndsWith("-update.zip", StringComparison.OrdinalIgnoreCase);
                var isFullZip = name.EndsWith("-win-x64.zip", StringComparison.OrdinalIgnoreCase);

                // When local 2x HD assets already exist, prefer lightweight *-update.zip (~80 MB)
                // and automatically fall back to full *-win-x64.zip if a release updates assets or omits -update.zip.
                int priority;
                if (preferIncremental)
                {
                    priority = isUpdateZip ? 3 : isFullZip ? 2 : 1;
                }
                else
                {
                    priority = isFullZip ? 3 : !isUpdateZip ? 2 : 1;
                }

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

        var hasUpdate = !string.IsNullOrWhiteSpace(cleanLatest) && CompareSemVer(cleanLatest, currentVersion) > 0;
        var canInAppUpdate = hasUpdate && !isDevWorkspace && !string.IsNullOrWhiteSpace(selectedDownloadUrl);
        var isIncremental = selectedAssetName != null &&
                            selectedAssetName.EndsWith("-update.zip", StringComparison.OrdinalIgnoreCase);
        var expectedSha = selectedDigestSha ??
                          (selectedAssetName != null ? ExtractExpectedSha256(releaseBody, selectedAssetName) : null);

        return new UpdateStateSnapshot
        {
            CurrentVersion = currentVersion,
            LatestVersion = string.IsNullOrWhiteSpace(cleanLatest) ? null : cleanLatest,
            HasUpdate = hasUpdate,
            IsDevWorkspace = isDevWorkspace,
            CanInAppUpdate = canInAppUpdate,
            Status = hasUpdate ? "available" : "up_to_date",
            ReleaseName = string.IsNullOrWhiteSpace(releaseName) ? tagName : releaseName,
            ReleaseNotes = releaseBody,
            ReleaseUrl = releaseUrl,
            PublishedAt = publishedAt,
            AssetName = selectedAssetName,
            AssetSizeBytes = selectedSize,
            IsIncrementalPackage = isIncremental,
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

        if (!string.IsNullOrWhiteSpace(expectedSha256))
        {
            string actual;
            using (var fs = File.OpenRead(zipPath))
            {
                actual = Convert.ToHexString(SHA256.HashData(fs)).ToLowerInvariant();
            }
            ct.ThrowIfCancellationRequested();
            var expTrim = expectedSha256.Trim();
            if (!string.Equals(actual, expTrim, StringComparison.OrdinalIgnoreCase))
            {
                var expShort = expTrim.Length >= 12 ? expTrim[..12] : expTrim;
                throw new InvalidDataException($"更新包 SHA-256 校验失败（期望 {expShort}…，实际 {actual[..12]}…）。");
            }
        }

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

    public Task<UpdateStateSnapshot> CheckForUpdatesAsync(bool silent = false)
    {
        if (_disposed) return Task.FromResult(Latest);

        Task<UpdateStateSnapshot>? existingTask = null;
        bool shouldEmitChecking = false;

        lock (_sync)
        {
            if (_downloading)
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
            var parsed = ParseReleaseJson(json, GetCurrentVersion(), _paths.IsDevWorkspace, preferIncremental: hasLocalAssets);

            // Optional: if Release didn't inline SHA-256, check sibling checksums.txt asset
            if (parsed.HasUpdate && parsed.CanInAppUpdate && string.IsNullOrWhiteSpace(parsed.ExpectedSha256) && parsed.AssetName != null)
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

    public async Task<bool> StartDownloadAndApplyAsync(Action requestShutdown)
    {
        if (_disposed) return false;

        UpdateStateSnapshot snap;
        CancellationTokenSource cts;
        CancellationToken token;
        string? immediateErr = null;
        lock (_sync)
        {
            if (_disposed || _checking || _downloading) return false;
            if (_state.IsDevWorkspace)
            {
                _state.Status = "error";
                _state.ErrorMessage = "当前运行于源码开发目录，已保护源码不被覆盖；请使用 git pull 或前往 GitHub 发布页查看。";
                immediateErr = _state.ErrorMessage;
            }
            else if (!_state.HasUpdate || !_state.CanInAppUpdate || !IsSafeHttpsUrl(_state.AssetDownloadUrl))
            {
                _state.Status = "error";
                _state.ErrorMessage = "该版本未附带可下载的便携版压缩包，请点击「打开发布页」手动下载。";
                immediateErr = _state.ErrorMessage;
            }
            if (immediateErr != null)
            {
                cts = null!;
                token = default;
                snap = null!;
            }
            else
            {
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
        }
        if (immediateErr != null)
        {
            EmitState();
            return false;
        }
        EmitState();

        var versionTag = snap.LatestVersion ?? "latest";
        var partPath = Path.Combine(_paths.UpdatesDir, $"HakimiPet-{versionTag}.zip.part");
        var zipPath = Path.Combine(_paths.UpdatesDir, $"HakimiPet-{versionTag}.zip");
        // Stage on the same drive as ProjectRoot so Phase 2 swap is an atomic same-volume rename
        var stagingRoot = Path.Combine(_paths.ProjectRoot, ".update-staging");

        try
        {
            EnsureInstallDirWritable(_paths.ProjectRoot);
            Directory.CreateDirectory(_paths.UpdatesDir);
            EnsureEnoughDiskSpace(_paths.UpdatesDir, _paths.ProjectRoot, snap.AssetSizeBytes, snap.IsIncrementalPackage);
            TryDeleteFile(partPath);
            TryDeleteFile(zipPath);

            using (var req = new HttpRequestMessage(HttpMethod.Get, snap.AssetDownloadUrl))
            using (var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, token).ConfigureAwait(false))
            {
                resp.EnsureSuccessStatusCode();
                var totalBytes = resp.Content.Headers.ContentLength ?? snap.AssetSizeBytes;
                await using var netStream = await resp.Content.ReadAsStreamAsync(token).ConfigureAwait(false);
                await using var fileStream = new FileStream(partPath, FileMode.Create, FileAccess.Write, FileShare.None, 131072, useAsync: true);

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
            }

            token.ThrowIfCancellationRequested();
            File.Move(partPath, zipPath, overwrite: true);

            lock (_sync)
            {
                _state.Status = "verifying";
                _state.Percent = 100;
            }
            EmitState();

            var contentRoot = ExtractAndValidateZip(zipPath, stagingRoot, snap.ExpectedSha256, token);

            if (_disposed || token.IsCancellationRequested)
            {
                throw new OperationCanceledException(token);
            }

            lock (_sync)
            {
                _state.Status = "applying";
            }
            EmitState();

            var scriptPath = Path.Combine(_paths.UpdatesDir, "apply-update.ps1");
            File.WriteAllText(scriptPath, BuildApplyScriptContent(), new UTF8Encoding(encoderShouldEmitUTF8Identifier: true));

            // Stop background --agy-guard before replacing bin/ so no other HakimiPet process locks DLLs
            AgyLifecycleService.StopGuardProcess();

            if (_disposed || token.IsCancellationRequested)
            {
                throw new OperationCanceledException(token);
            }

            var relaunchExe = Path.Combine(_paths.ProjectRoot, "HakimiPet.exe");
            if (!File.Exists(relaunchExe))
            {
                relaunchExe = Environment.ProcessPath ?? Path.Combine(_paths.ProjectRoot, "bin", "HakimiPet.exe");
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
            psi.ArgumentList.Add(_paths.ProjectRoot);
            psi.ArgumentList.Add("-StagingDir");
            psi.ArgumentList.Add(contentRoot);
            psi.ArgumentList.Add("-RelaunchExe");
            psi.ArgumentList.Add(relaunchExe);
            psi.ArgumentList.Add("-ErrorLog");
            psi.ArgumentList.Add(_paths.UpdateErrorLogPath);
            psi.ArgumentList.Add("-CleanupZip");
            psi.ArgumentList.Add(zipPath);

            Process.Start(psi);
            requestShutdown();
            return true;
        }
        catch (OperationCanceledException)
        {
            TryDeleteFile(partPath);
            TryDeleteFile(zipPath);
            TryDeleteDir(stagingRoot);
            lock (_sync)
            {
                _downloading = false;
                _state.Status = _state.HasUpdate ? "available" : "idle";
                _state.DownloadedBytes = 0;
                _state.Percent = 0;
                _state.SpeedBytesPerSec = 0;
                _state.ErrorMessage = null;
            }
            if (!_disposed) EmitState();
            return false;
        }
        catch (Exception ex)
        {
            TryDeleteFile(partPath);
            TryDeleteFile(zipPath);
            TryDeleteDir(stagingRoot);
            lock (_sync)
            {
                _downloading = false;
                _state.Status = "error";
                _state.ErrorMessage = $"更新失败：{ex.Message}";
            }
            if (!_disposed) EmitState();
            return false;
        }
        finally
        {
            lock (_sync)
            {
                if (ReferenceEquals(_downloadCts, cts))
                {
                    _downloadCts = null;
                }
            }
            cts.Dispose();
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
                    _state.ErrorMessage = $"上次自动替换未能完成（已自动回滚原版本）：{msg}";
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
    [string]$ErrorLog = "",
    [string]$CleanupZip = "",
    [int]$MaxMoveRetries = 20
)

$ErrorActionPreference = 'Stop'

function Move-WithRetry([string]$Src, [string]$Dst, [int]$Retries) {
    $srcRoot = [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($Src))
    $dstRoot = [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($Dst))
    $sameVolume = [string]::Equals($srcRoot, $dstRoot, [System.StringComparison]::OrdinalIgnoreCase)

    for ($i = 1; $i -le $Retries; $i++) {
        try {
            if (Test-Path -LiteralPath $Dst) {
                Remove-Item -LiteralPath $Dst -Recurse -Force -ErrorAction Stop
            }
            if ($sameVolume) {
                Move-Item -LiteralPath $Src -Destination $Dst -Force -ErrorAction Stop
            } else {
                Copy-Item -LiteralPath $Src -Destination $Dst -Recurse -Force -ErrorAction Stop
                Remove-Item -LiteralPath $Src -Recurse -Force -ErrorAction SilentlyContinue
            }
            return
        } catch {
            if ($i -ge $Retries) { throw }
            Start-Sleep -Milliseconds 500
        }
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

$backupDir = Join-Path $InstallDir ".update-backup"
if (Test-Path -LiteralPath $backupDir) {
    Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue
}
New-Item -ItemType Directory -Path $backupDir -Force | Out-Null

# Collect all top-level items from StagingDir (same-volume rename swaps assets-optimized atomically too)
$stagedItems = Get-ChildItem -LiteralPath $StagingDir -Force | Where-Object {
    $_.Name -ine '.update-backup' -and $_.Name -ine '.update-staging'
}

$backedUp = New-Object System.Collections.Generic.List[string]
$placed = New-Object System.Collections.Generic.List[string]

try {
    # Phase 1: Move existing items into .update-backup (same volume)
    foreach ($item in $stagedItems) {
        $livePath = Join-Path $InstallDir $item.Name
        if (Test-Path -LiteralPath $livePath) {
            $bakPath = Join-Path $backupDir $item.Name
            Move-WithRetry -Src $livePath -Dst $bakPath -Retries $MaxMoveRetries
            $backedUp.Add($item.Name)
        }
    }

    # Phase 2: Move (or cross-volume copy) staged new items into InstallDir
    foreach ($item in $stagedItems) {
        $dstPath = Join-Path $InstallDir $item.Name
        Move-WithRetry -Src $item.FullName -Dst $dstPath -Retries $MaxMoveRetries
        $placed.Add($item.Name)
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
    if ($ErrorLog) {
        try {
            $errDir = Split-Path -Parent $ErrorLog
            if ($errDir) { New-Item -ItemType Directory -Path $errDir -Force | Out-Null }
            [System.IO.File]::WriteAllText($ErrorLog, $errMsg, [System.Text.UTF8Encoding]::new($false))
        } catch { }
    }

    # Rollback placed items and restore original backup
    foreach ($name in $placed) {
        $p = Join-Path $InstallDir $name
        if (Test-Path -LiteralPath $p) {
            Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
    $allRestored = $true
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
    $stagingRootFallback = Join-Path $InstallDir ".update-staging"
    if (Test-Path -LiteralPath $stagingRootFallback) {
        Remove-Item -LiteralPath $stagingRootFallback -Recurse -Force -ErrorAction SilentlyContinue
    }

    if ($RelaunchExe -and (Test-Path -LiteralPath $RelaunchExe)) {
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
        if (_disposed) return;
        _disposed = true;
        CancelDownload();
        _http.Dispose();
    }
}
