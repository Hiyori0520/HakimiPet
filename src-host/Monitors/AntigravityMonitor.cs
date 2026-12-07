using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;
using HakimiPet.Host.Services;

namespace HakimiPet.Host.Monitors;

/// <summary>
/// Standalone read-only Antigravity monitor (zero external plugin dependency):
/// - Fetches real-time 5h / weekly quota via the official `agy -p "/usage" --output-format json` CLI (0 LLM tokens).
/// - Tails ~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl for live activity, model,
///   active tool, completed turns, and today's token breakdown.
/// </summary>
public sealed class AntigravityMonitor : IAgentMonitor
{
    public string EngineId => "antigravity";

    private sealed class AgyQuotaGroup
    {
        public string Name { get; init; } = "";
        public bool IsGemini { get; init; }
        public bool IsClaudeGpt { get; init; }
        public QuotaBucketSnapshot? FiveHour { get; init; }
        public QuotaBucketSnapshot? Weekly { get; init; }
        public List<QuotaBucketSnapshot> Buckets { get; init; } = new();
    }

    private sealed class AgyCliQuotaCache
    {
        public long FetchedAtMs { get; init; }
        public List<AgyQuotaGroup> Groups { get; init; } = new();
        public List<QuotaBucketSnapshot> AllBuckets { get; init; } = new();
    }

    private static readonly long MinValidResetMs = new DateTimeOffset(2000, 1, 1, 0, 0, 0, TimeSpan.Zero).ToUnixTimeMilliseconds();

    private readonly string _antigravityDir;
    private readonly string _brainDir;
    private readonly Action? _onQuotaUpdated;

    private readonly object _quotaLock = new();
    private AgyCliQuotaCache? _cachedQuota;
    private long _lastFetchAttemptMs;
    private int _fetchInFlight;

    private readonly object _todayLock = new();
    private TokenBreakdownSnapshot? _cachedTodayBreakdown;
    private long _lastTodayScanMs;
    private string _cachedTodayDate = "";

    private readonly object _pendingLock = new();
    private readonly Dictionary<string, string> _convTitles = new(StringComparer.OrdinalIgnoreCase);
    private string? _lastActiveConvId;
    private bool _wasRunningStandalone;
    private readonly List<PendingTaskItem> _standalonePending = new();

    public AntigravityMonitor(Action? onQuotaUpdated = null)
    {
        _onQuotaUpdated = onQuotaUpdated;
        var userHome = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var geminiDir = Environment.GetEnvironmentVariable("ANTIGRAVITY_GEMINI_DIR")
            ?? Path.Combine(userHome, ".gemini");
        _antigravityDir = Path.Combine(geminiDir, Environment.GetEnvironmentVariable("ANTIGRAVITY_APP_DATA_DIR") ?? "antigravity");
        _brainDir = Path.Combine(_antigravityDir, "brain");
    }

    public EngineSnapshot Poll(DateTimeOffset now)
    {
        var nowMs = now.ToUnixTimeMilliseconds();
        var agyBin = ResolveAgyBinary();
        var hasCli = agyBin != null;
        var procRunning = AgyLifecycleService.IsAntigravityRunning();
        var detected = Directory.Exists(_antigravityDir) || hasCli || procRunning;

        var snap = new EngineSnapshot
        {
            Id = EngineId,
            Name = "Antigravity",
            ShortName = "AGY",
            AccentColor = "#a855f7",
            Detected = detected,
            Connected = procRunning,
            Activity = procRunning ? "idle" : "offline",
            ActivityLabel = procRunning ? "待机中" : "未运行",
            UpdatedAtMs = nowMs,
            SourceDetail = hasCli ? "agy CLI + transcript" : "transcript.jsonl",
        };

        if (!snap.Detected) return snap;

        // 1. Live activity, active tool, model, and completed turns from transcript.jsonl
        PollStandaloneTranscripts(snap, nowMs, procRunning);

        // 2. Today's token breakdown & 24h hourly curve from today's transcripts (cached every 15s)
        var breakdown = ReadTodayBreakdownCached(nowMs);
        if (breakdown != null)
        {
            snap.TokenBreakdown = breakdown;
            snap.TodayTokens = breakdown.Input + breakdown.Cache + breakdown.Output;
        }

        // 3. Real-time quota via official `agy -p "/usage" --output-format json` (non-blocking background refresh)
        AgyCliQuotaCache? quotaCache;
        lock (_quotaLock)
        {
            quotaCache = _cachedQuota;
        }

        if (quotaCache != null)
        {
            ApplyQuotaToSnapshot(snap, quotaCache);
            snap.Connected = snap.Connected || (nowMs - quotaCache.FetchedAtMs < 180_000);
        }

        var refreshIntervalMs = (snap.RunningCount > 0 || snap.SubagentCount > 0) ? 30_000L : 65_000L;
        if (hasCli && (quotaCache == null || nowMs - quotaCache.FetchedAtMs >= refreshIntervalMs))
        {
            TriggerCliQuotaFetch(force: quotaCache == null);
        }

        return snap;
    }

    public void RequestLiveRefresh(bool force)
    {
        TriggerCliQuotaFetch(force);
    }

    public void ClearPendingTasks(string? taskId = null)
    {
        lock (_pendingLock)
        {
            if (string.IsNullOrWhiteSpace(taskId))
                _standalonePending.Clear();
            else
                _standalonePending.RemoveAll(t => t.Id.Equals(taskId, StringComparison.OrdinalIgnoreCase));
        }
    }

    private void TriggerCliQuotaFetch(bool force)
    {
        var bin = ResolveAgyBinary();
        if (string.IsNullOrEmpty(bin)) return;

        var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var minGapMs = force ? 2_500L : 25_000L;
        lock (_quotaLock)
        {
            if (nowMs - _lastFetchAttemptMs < minGapMs) return;
            _lastFetchAttemptMs = nowMs;
        }

        if (Interlocked.CompareExchange(ref _fetchInFlight, 1, 0) != 0) return;

        _ = Task.Run(async () =>
        {
            try
            {
                var parsed = await FetchAgyCliQuotaAsync(bin).ConfigureAwait(false);
                if (parsed != null)
                {
                    lock (_quotaLock)
                    {
                        _cachedQuota = parsed;
                    }
                    _onQuotaUpdated?.Invoke();
                }
            }
            catch
            {
                /* non-fatal: keep last cached quota */
            }
            finally
            {
                Interlocked.Exchange(ref _fetchInFlight, 0);
            }
        });
    }

    private static string? ResolveAgyBinary()
    {
        var envBin = Environment.GetEnvironmentVariable("AGY_BIN")
            ?? Environment.GetEnvironmentVariable("QUOTA_BOARD_AGY_BIN");
        if (!string.IsNullOrWhiteSpace(envBin) && File.Exists(envBin.Trim()))
        {
            return envBin.Trim();
        }

        var localBin = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "agy", "bin", "agy.exe");
        if (File.Exists(localBin)) return localBin;

        var pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (var dir in pathEnv.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            try
            {
                var candidate = Path.Combine(dir.Trim(), "agy.exe");
                if (File.Exists(candidate)) return candidate;
            }
            catch { /* ignore malformed PATH entries */ }
        }

        return null;
    }

    private static async Task<AgyCliQuotaCache?> FetchAgyCliQuotaAsync(string binPath)
    {
        using var proc = new Process
        {
            StartInfo = new ProcessStartInfo
            {
                FileName = binPath,
                Arguments = "-p \"/usage\" --output-format json --print-timeout 15s",
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                RedirectStandardInput = true,
                CreateNoWindow = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            },
        };

        if (!proc.Start()) return null;
        try { proc.StandardInput.Close(); } catch { }

        var stdoutTask = proc.StandardOutput.ReadToEndAsync();
        var stderrTask = proc.StandardError.ReadToEndAsync();

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        try
        {
            await proc.WaitForExitAsync(cts.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            try { proc.Kill(entireProcessTree: true); } catch { }
            return null;
        }

        var stdout = await stdoutTask.ConfigureAwait(false);
        _ = await stderrTask.ConfigureAwait(false);

        if (proc.ExitCode != 0 || string.IsNullOrWhiteSpace(stdout)) return null;
        return ParseAgyUsageJson(stdout, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    }

    private static AgyCliQuotaCache? ParseAgyUsageJson(string stdout, long fetchedAtMs)
    {
        var trimmed = stdout.Trim();
        var startIdx = trimmed.IndexOf('{');
        var endIdx = trimmed.LastIndexOf('}');
        if (startIdx < 0 || endIdx <= startIdx) return null;

        using var doc = JsonDocument.Parse(trimmed.Substring(startIdx, endIdx - startIdx + 1));
        var root = doc.RootElement;
        var status = MonitorHelpers.GetString(root, "status");
        if (!string.IsNullOrEmpty(status) && !status.Equals("SUCCESS", StringComparison.OrdinalIgnoreCase))
            return null;

        if (!root.TryGetProperty("command", out var cmd) || cmd.ValueKind != JsonValueKind.Object) return null;
        if (!cmd.TryGetProperty("data", out var data) || data.ValueKind != JsonValueKind.Object) return null;
        if (!data.TryGetProperty("groups", out var groupsArr) || groupsArr.ValueKind != JsonValueKind.Array) return null;

        var groups = new List<AgyQuotaGroup>();
        var allBuckets = new List<QuotaBucketSnapshot>();

        foreach (var g in groupsArr.EnumerateArray())
        {
            if (g.ValueKind != JsonValueKind.Object) continue;
            var groupName = MonitorHelpers.GetString(g, "name") ?? "Antigravity";
            var lowerName = groupName.ToLowerInvariant();
            var groupBuckets = new List<QuotaBucketSnapshot>();
            QuotaBucketSnapshot? fiveHour = null;
            QuotaBucketSnapshot? weekly = null;

            if (g.TryGetProperty("buckets", out var bArr) && bArr.ValueKind == JsonValueKind.Array)
            {
                foreach (var b in bArr.EnumerateArray())
                {
                    var rem = MonitorHelpers.GetDouble(b, "remaining_fraction") ?? MonitorHelpers.GetDouble(b, "remaining");
                    if (!rem.HasValue) continue;

                    var id = MonitorHelpers.GetString(b, "id") ?? $"{groupName}-quota";
                    var winRaw = (MonitorHelpers.GetString(b, "window") ?? "").ToLowerInvariant();
                    var isWeekly = winRaw == "weekly" || id.Contains("weekly", StringComparison.OrdinalIgnoreCase);
                    var win = isWeekly ? "weekly" : (string.IsNullOrEmpty(winRaw) ? "5h" : winRaw);
                    var label = isWeekly ? "周" : (win == "5h" ? "5h" : win);

                    long? resetAtMs = null;
                    var resetIso = MonitorHelpers.GetString(b, "reset_time");
                    if (!string.IsNullOrEmpty(resetIso) &&
                        DateTimeOffset.TryParse(resetIso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var dto))
                    {
                        var ms = dto.ToUnixTimeMilliseconds();
                        if (ms >= MinValidResetMs) resetAtMs = ms;
                    }

                    var bucket = new QuotaBucketSnapshot
                    {
                        Id = id,
                        Group = groupName,
                        Window = win,
                        Label = label,
                        Remaining = Math.Clamp(rem.Value, 0.0, 1.0),
                        ResetAtMs = resetAtMs,
                    };
                    groupBuckets.Add(bucket);
                    allBuckets.Add(bucket);

                    if (isWeekly) weekly ??= bucket;
                    else fiveHour ??= bucket;
                }
            }

            if (groupBuckets.Count == 0) continue;

            var firstId = groupBuckets[0].Id.ToLowerInvariant();
            groups.Add(new AgyQuotaGroup
            {
                Name = groupName,
                IsGemini = lowerName.Contains("gemini") || firstId.StartsWith("gemini"),
                IsClaudeGpt = lowerName.Contains("claude") || lowerName.Contains("gpt") || firstId.StartsWith("3p"),
                FiveHour = fiveHour,
                Weekly = weekly,
                Buckets = groupBuckets,
            });
        }

        if (allBuckets.Count == 0) return null;

        return new AgyCliQuotaCache
        {
            FetchedAtMs = fetchedAtMs,
            Groups = groups,
            AllBuckets = allBuckets,
        };
    }

    private static void ApplyQuotaToSnapshot(EngineSnapshot snap, AgyCliQuotaCache cache)
    {
        snap.QuotaUpdatedAtMs = cache.FetchedAtMs;
        snap.Buckets = cache.AllBuckets;

        // Pick the group matching the active model if known; otherwise pick the group with the lowest remaining quota (preferring Gemini on ties)
        AgyQuotaGroup? selected = null;
        var modelLower = (snap.Model ?? "").ToLowerInvariant();
        if (modelLower.Contains("claude") || modelLower.Contains("gpt") || modelLower.Contains("opus") || modelLower.Contains("sonnet"))
        {
            selected = cache.Groups.FirstOrDefault(g => g.IsClaudeGpt);
        }
        else if (modelLower.Contains("gemini"))
        {
            selected = cache.Groups.FirstOrDefault(g => g.IsGemini);
        }

        selected ??= cache.Groups
            .OrderBy(g => g.Buckets.Where(b => b.Remaining.HasValue).Select(b => b.Remaining!.Value).DefaultIfEmpty(1.0).Min())
            .ThenByDescending(g => g.IsGemini ? 1 : 0)
            .FirstOrDefault();

        if (selected != null)
        {
            snap.PrimaryQuota = selected.FiveHour ?? selected.Buckets.FirstOrDefault();
            snap.SecondaryQuota = selected.Weekly ?? selected.Buckets.Skip(1).FirstOrDefault();

            var vals = selected.Buckets
                .Where(b => b.Remaining.HasValue)
                .Select(b => b.Remaining!.Value)
                .ToList();
            if (vals.Count > 0)
            {
                snap.LimitingQuota = vals.Min();
                snap.QuotaTier = MonitorHelpers.ComputeQuotaTier(snap.LimitingQuota);
            }
        }
    }

    private void PollStandaloneTranscripts(EngineSnapshot snap, long nowMs, bool procRunning)
    {
        if (!Directory.Exists(_brainDir)) return;

        try
        {
            var latestFile = Directory.EnumerateDirectories(_brainDir)
                .Select(d => new
                {
                    ConvId = Path.GetFileName(d),
                    Path = Path.Combine(d, ".system_generated", "logs", "transcript.jsonl")
                })
                .Where(x => File.Exists(x.Path))
                .Select(x => new { x.ConvId, x.Path, LastWriteUtc = File.GetLastWriteTimeUtc(x.Path) })
                .OrderByDescending(x => x.LastWriteUtc)
                .FirstOrDefault();

            if (latestFile == null) return;

            var lastWriteMs = new DateTimeOffset(latestFile.LastWriteUtc, TimeSpan.Zero).ToUnixTimeMilliseconds();
            var ageMs = nowMs - lastWriteMs;
            snap.LastActivityAtMs = lastWriteMs;

            var lines = MonitorHelpers.ReadTailLinesShared(latestFile.Path, 64 * 1024);
            string? lastTool = null;
            string? lastStepType = null;
            string? lastStepStatus = null;
            string? lastModel = null;
            string? lastUserTitle = null;
            long lastInputTokens = 0;
            long lastOutputTokens = 0;

            foreach (var line in lines)
            {
                try
                {
                    using var doc = JsonDocument.Parse(line);
                    var el = doc.RootElement;
                    var stepType = MonitorHelpers.GetString(el, "type");
                    lastStepType = stepType ?? lastStepType;
                    lastStepStatus = MonitorHelpers.GetString(el, "status") ?? lastStepStatus;

                    if (stepType == "USER_INPUT")
                    {
                        var extracted = ExtractUserRequestTitle(MonitorHelpers.GetString(el, "content"));
                        if (!string.IsNullOrEmpty(extracted)) lastUserTitle = extracted;
                    }

                    var model = MonitorHelpers.GetString(el, "model");
                    if (!string.IsNullOrEmpty(model)) lastModel = model;

                    var inp = MonitorHelpers.GetInt64(el, "input_tokens");
                    if (inp.HasValue && inp.Value > 0) lastInputTokens = inp.Value;
                    var outp = MonitorHelpers.GetInt64(el, "output_tokens");
                    if (outp.HasValue && outp.Value > 0) lastOutputTokens = outp.Value;

                    if (el.TryGetProperty("tool_calls", out var tc) && tc.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var call in tc.EnumerateArray())
                        {
                            var name = MonitorHelpers.GetString(call, "name");
                            if (!string.IsNullOrEmpty(name)) lastTool = name;
                        }
                    }
                }
                catch { /* skip broken line */ }
            }

            string? convTitle = lastUserTitle;
            lock (_pendingLock)
            {
                if (!string.IsNullOrEmpty(lastUserTitle))
                {
                    if (_convTitles.Count > 40) _convTitles.Clear();
                    _convTitles[latestFile.ConvId] = lastUserTitle;
                }
                else if (_convTitles.TryGetValue(latestFile.ConvId, out var cachedTitle))
                {
                    convTitle = cachedTitle;
                }
            }
            if (!string.IsNullOrEmpty(convTitle))
            {
                snap.CurrentTitle = convTitle;
            }

            if (!string.IsNullOrEmpty(lastModel))
            {
                snap.Model = lastModel;
            }
            if (lastInputTokens > 0)
            {
                snap.ContextUsed = lastInputTokens;
                snap.LastTurnTokens = lastInputTokens + lastOutputTokens;
            }

            var convPrefix = $"agy:{latestFile.ConvId}:";
            var isRunning = procRunning && (lastStepStatus == "RUNNING" || ageMs < 12_000);
            if (isRunning)
            {
                snap.Connected = true;
                snap.RunningCount = 1;
                snap.CurrentTool = lastTool;
                snap.ActiveSessionPrefixes.Add(convPrefix);
                if (lastStepType == "CHECKPOINT")
                    snap.Activity = "archiving";
                else if (lastStepType == "ERROR_MESSAGE" || lastStepStatus == "ERROR")
                    snap.Activity = "error";
                else if (ageMs < 10_000 && !string.IsNullOrEmpty(lastTool))
                    snap.Activity = MonitorHelpers.ClassifyTool(lastTool);
                else
                    snap.Activity = "thinking";
                snap.ActivityLabel = MonitorHelpers.ActivityLabel(snap.Activity);
                _lastActiveConvId = latestFile.ConvId;
                _wasRunningStandalone = true;

                // User resumed activity in this conversation: clear its previous completed notification
                // while keeping other conversations' unread tasks visible (no disappear-then-resurrect flicker).
                lock (_pendingLock)
                {
                    _standalonePending.RemoveAll(t => t.Id.StartsWith(convPrefix, StringComparison.OrdinalIgnoreCase));
                    snap.PendingTasks.AddRange(_standalonePending);
                }
            }
            else
            {
                if (_wasRunningStandalone && _lastActiveConvId == latestFile.ConvId)
                {
                    _wasRunningStandalone = false;
                    if (procRunning)
                    {
                        lock (_pendingLock)
                        {
                            _standalonePending.RemoveAll(t => t.Id.StartsWith(convPrefix, StringComparison.OrdinalIgnoreCase));
                            _standalonePending.Add(new PendingTaskItem
                            {
                                Id = $"{convPrefix}{lastWriteMs}",
                                EngineId = EngineId,
                                EngineName = snap.Name,
                                Title = convTitle ?? "Antigravity 任务已完成",
                                CompletedAtMs = lastWriteMs,
                                Ok = lastStepStatus != "ERROR",
                            });
                            if (_standalonePending.Count > 5) _standalonePending.RemoveAt(0);
                        }
                        TriggerCliQuotaFetch(force: true);
                    }
                }
                lock (_pendingLock)
                {
                    snap.PendingTasks.AddRange(_standalonePending);
                }
                snap.Activity = procRunning ? "idle" : "offline";
                snap.ActivityLabel = MonitorHelpers.ActivityLabel(snap.Activity);
            }
        }
        catch { /* ignore */ }
    }

    private static string? ExtractUserRequestTitle(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var text = raw;
        const string openTag = "<USER_REQUEST>";
        const string closeTag = "</USER_REQUEST>";
        var start = text.IndexOf(openTag, StringComparison.OrdinalIgnoreCase);
        if (start >= 0)
        {
            start += openTag.Length;
            var end = text.IndexOf(closeTag, start, StringComparison.OrdinalIgnoreCase);
            text = end > start ? text[start..end] : text[start..];
        }

        foreach (var rawLine in text.Split('\n'))
        {
            var trimmed = rawLine.Trim();
            if (string.IsNullOrEmpty(trimmed) || trimmed.StartsWith('<')) continue;
            return trimmed.Length > 36 ? trimmed[..36] + "…" : trimmed;
        }
        return null;
    }

    private TokenBreakdownSnapshot? ReadTodayBreakdownCached(long nowMs)
    {
        if (!Directory.Exists(_brainDir)) return null;
        var todayLocal = DateTime.Now.Date;
        var todayKey = todayLocal.ToString("yyyy-MM-dd");

        lock (_todayLock)
        {
            if (_cachedTodayBreakdown != null &&
                _cachedTodayDate == todayKey &&
                nowMs - _lastTodayScanMs < 15_000)
            {
                return _cachedTodayBreakdown;
            }
        }

        try
        {
            long input = 0, cache = 0, output = 0;
            int calls = 0;
            var hourly = new long[24];

            foreach (var dir in Directory.EnumerateDirectories(_brainDir))
            {
                var path = Path.Combine(dir, ".system_generated", "logs", "transcript.jsonl");
                if (!File.Exists(path)) continue;
                if (File.GetLastWriteTime(path).Date < todayLocal) continue;

                using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                using var sr = new StreamReader(fs, Encoding.UTF8);
                string? line;
                while ((line = sr.ReadLine()) != null)
                {
                    if (!line.Contains("\"input_tokens\"", StringComparison.Ordinal)) continue;
                    try
                    {
                        using var doc = JsonDocument.Parse(line);
                        var el = doc.RootElement;
                        var createdAt = MonitorHelpers.GetString(el, "created_at");
                        int hour = DateTime.Now.Hour;
                        if (!string.IsNullOrEmpty(createdAt) &&
                            DateTimeOffset.TryParse(createdAt, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var dto))
                        {
                            var localDto = dto.ToLocalTime();
                            if (localDto.Date != todayLocal) continue;
                            hour = Math.Clamp(localDto.Hour, 0, 23);
                        }

                        var inp = MonitorHelpers.GetInt64(el, "input_tokens") ?? 0;
                        var cr = MonitorHelpers.GetInt64(el, "cache_read_tokens") ?? 0;
                        var outp = MonitorHelpers.GetInt64(el, "output_tokens") ?? 0;
                        if (inp <= 0 && cr <= 0 && outp <= 0) continue;

                        input += inp;
                        cache += cr;
                        output += outp;
                        calls++;
                        hourly[hour] += inp + cr + outp;
                    }
                    catch { /* skip malformed line */ }
                }
            }

            var result = calls > 0
                ? new TokenBreakdownSnapshot
                {
                    Input = input,
                    Cache = cache,
                    Output = output,
                    Calls = calls,
                    Hourly = hourly,
                }
                : null;

            lock (_todayLock)
            {
                _cachedTodayBreakdown = result;
                _cachedTodayDate = todayKey;
                _lastTodayScanMs = nowMs;
            }
            return result;
        }
        catch
        {
            lock (_todayLock)
            {
                return _cachedTodayBreakdown;
            }
        }
    }
}
