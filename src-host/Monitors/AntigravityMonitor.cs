using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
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

    private const int MaxScannedConversations = 8;
    private const int TranscriptTailBytes = 256 * 1024;
    private const long NonTerminalStaleTimeoutMs = 10 * 60 * 1000L;
    private const long BackgroundTaskStaleTimeoutMs = 20 * 60 * 1000L;
    private const long WaitingForUserStaleTimeoutMs = 30 * 60 * 1000L;
    private const long SubagentHandoffGraceMs = 60 * 1000L;
    private const long RecentCompletionWindowMs = 10 * 60 * 1000L;
    private const long RecentErrorWindowMs = 60 * 1000L;

    private static readonly Regex BgTaskIdRegex = new(
        @"task id:\s*([^\s\r\n""']+)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex SubagentConvIdRegex = new(
        @"""conversationId""\s*:\s*""([^""]+)""",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex SysMsgSenderRegex = new(
        @"\bsender=([^\s\r\n]+)",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex SubagentCanceledRegex = new(
        @"Subagent\s+""([^""]+)""",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static readonly Regex UuidLikeRegex = new(
        @"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
        RegexOptions.Compiled);

    private static readonly HashSet<string> MetaTools = new(StringComparer.OrdinalIgnoreCase)
    {
        "update_focus",
        "update_steps",
    };

    private sealed class ConvHeaderInfo
    {
        public bool IsSubagent { get; init; }
        public string? InitialTitle { get; init; }
    }

    private sealed class PlannerToolCallInfo
    {
        public string Name { get; init; } = "";
        public bool IsDaemon { get; init; }
        public bool IsTimer { get; init; }
    }

    private sealed class ParsedTranscriptTail
    {
        public string ConvId { get; init; } = "";
        public string FilePath { get; init; } = "";
        public string BrainConvDir { get; init; } = "";
        public long LastWriteTicksUtc { get; init; }
        public long LastWriteMs { get; init; }
        public long FileLength { get; init; }
        public bool IsSubagent { get; init; }
        public string? Model { get; set; }
        public string? Title { get; set; }
        public long LastInputTokens { get; set; }
        public long LastOutputTokens { get; set; }

        public int LastStepIndex { get; set; } = -1;
        public string? LastStepType { get; set; }
        public string? LastStepStatus { get; set; }
        public string? LastStepCreatedAt { get; set; }
        public bool LastPlannerHasToolCalls { get; set; }
        public int PendingToolCallCount { get; set; }
        public string? LastTool { get; set; }
        public bool LastToolWasAskQuestion { get; set; }

        public HashSet<string> OpenBackgroundTaskIds { get; } = new(StringComparer.OrdinalIgnoreCase);
        public HashSet<string> OpenTimerTaskIds { get; } = new(StringComparer.OrdinalIgnoreCase);
        public HashSet<string> OpenSubagentIds { get; } = new(StringComparer.OrdinalIgnoreCase);
    }

    private sealed class ConversationEval
    {
        public bool IsRunning { get; init; }
        public bool WaitingForUser { get; init; }
        public bool IsCompletedTerminal { get; init; }
        public bool IsErrorState { get; init; }
        public string Activity { get; init; } = "idle";
        public string? CurrentTool { get; init; }
        public string? CompletedTurnKey { get; init; }
    }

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
    private readonly Dictionary<string, ConvHeaderInfo> _convHeaders = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, ParsedTranscriptTail> _tailCache = new(StringComparer.OrdinalIgnoreCase);
    private readonly HashSet<string> _seenCompletedTurns = new(StringComparer.OrdinalIgnoreCase);
    private bool _baselinePrimed;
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
            UsesStructuredCompletion = true,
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
            var recentFiles = new List<(string ConvId, string BrainConvDir, string Path, DateTime LastWriteUtc, long Length)>();
            foreach (var dir in Directory.EnumerateDirectories(_brainDir))
            {
                var transcriptPath = Path.Combine(dir, ".system_generated", "logs", "transcript.jsonl");
                try
                {
                    var fi = new FileInfo(transcriptPath);
                    if (!fi.Exists || fi.Length == 0) continue;
                    recentFiles.Add((Path.GetFileName(dir), dir, transcriptPath, fi.LastWriteTimeUtc, fi.Length));
                }
                catch { /* ignore transient file race */ }
            }

            if (recentFiles.Count == 0)
            {
                lock (_pendingLock)
                {
                    _baselinePrimed = true;
                    snap.PendingTasks.AddRange(_standalonePending);
                }
                return;
            }

            recentFiles.Sort((a, b) => b.LastWriteUtc.CompareTo(a.LastWriteUtc));
            if (recentFiles.Count > MaxScannedConversations)
            {
                recentFiles.RemoveRange(MaxScannedConversations, recentFiles.Count - MaxScannedConversations);
            }

            var parsedList = new List<ParsedTranscriptTail>(recentFiles.Count);
            var parsedById = new Dictionary<string, ParsedTranscriptTail>(StringComparer.OrdinalIgnoreCase);

            foreach (var entry in recentFiles)
            {
                var parsed = GetOrParseTail(entry.ConvId, entry.BrainConvDir, entry.Path, entry.LastWriteUtc, entry.Length);
                if (parsed == null) continue;
                parsedList.Add(parsed);
                parsedById[parsed.ConvId] = parsed;
            }

            if (parsedList.Count == 0) return;

            var evals = new Dictionary<string, ConversationEval>(StringComparer.OrdinalIgnoreCase);
            foreach (var tail in parsedList)
            {
                evals[tail.ConvId] = EvaluateConversationState(tail, parsedById, nowMs, procRunning, allowSubagentLookup: true);
            }

            int runningRoots = 0;
            int runningSubagents = 0;
            bool waitingForUser = false;
            bool hasRecentError = false;
            bool newlyCompleted = false;

            string? bestActivity = null;
            string? bestTool = null;
            string? bestTitle = null;
            string? bestModel = null;
            long bestContextUsed = 0;
            long bestLastTurnTokens = 0;
            long latestActivityMs = 0;

            ParsedTranscriptTail? fallbackRoot = null;

            foreach (var tail in parsedList)
            {
                if (tail.LastWriteMs > latestActivityMs)
                {
                    latestActivityMs = tail.LastWriteMs;
                }
                if (!tail.IsSubagent && fallbackRoot == null)
                {
                    fallbackRoot = tail;
                }

                var eval = evals[tail.ConvId];
                var convPrefix = $"agy:{tail.ConvId}:";
                var convTitle = ResolveConversationTitle(tail);

                if (eval.IsRunning)
                {
                    if (tail.IsSubagent)
                    {
                        runningSubagents++;
                    }
                    else
                    {
                        runningRoots++;
                        snap.ActiveSessionPrefixes.Add(convPrefix);
                        lock (_pendingLock)
                        {
                            _standalonePending.RemoveAll(t => t.Id.StartsWith(convPrefix, StringComparison.OrdinalIgnoreCase));
                        }
                    }

                    if (eval.WaitingForUser) waitingForUser = true;

                    var candidateActivity = tail.IsSubagent ? "delegating" : eval.Activity;
                    if (bestActivity == null ||
                        (!tail.IsSubagent && MonitorHelpers.ActivityPriority(candidateActivity) > MonitorHelpers.ActivityPriority(bestActivity)) ||
                        (bestActivity == "delegating" && !tail.IsSubagent))
                    {
                        bestActivity = candidateActivity;
                        bestTool = eval.CurrentTool;
                        if (!string.IsNullOrEmpty(convTitle)) bestTitle = convTitle;
                        if (!string.IsNullOrEmpty(tail.Model)) bestModel = tail.Model;
                        if (tail.LastInputTokens > 0)
                        {
                            bestContextUsed = tail.LastInputTokens;
                            bestLastTurnTokens = tail.LastInputTokens + tail.LastOutputTokens;
                        }
                    }
                }
                else if (eval.IsErrorState && !tail.IsSubagent)
                {
                    hasRecentError = true;
                }
                else if (!tail.IsSubagent && eval.IsCompletedTerminal && !string.IsNullOrEmpty(eval.CompletedTurnKey))
                {
                    lock (_pendingLock)
                    {
                        if (!_baselinePrimed)
                        {
                            _seenCompletedTurns.Add(eval.CompletedTurnKey);
                        }
                        else if (_seenCompletedTurns.Add(eval.CompletedTurnKey))
                        {
                            if (procRunning && nowMs - tail.LastWriteMs < RecentCompletionWindowMs)
                            {
                                _standalonePending.RemoveAll(t => t.Id.StartsWith(convPrefix, StringComparison.OrdinalIgnoreCase));
                                _standalonePending.Add(new PendingTaskItem
                                {
                                    Id = $"{convPrefix}s{tail.LastStepIndex}-{tail.LastWriteMs}",
                                    EngineId = EngineId,
                                    EngineName = snap.Name,
                                    Title = convTitle ?? "Antigravity 任务已完成",
                                    CompletedAtMs = tail.LastWriteMs,
                                    Ok = true,
                                });
                                if (_standalonePending.Count > 5) _standalonePending.RemoveAt(0);
                                newlyCompleted = true;
                            }
                        }
                    }
                }
            }

            var metaSource = fallbackRoot ?? parsedList[0];
            snap.LastActivityAtMs = latestActivityMs;
            snap.CurrentTitle = bestTitle ?? ResolveConversationTitle(metaSource);
            snap.Model = bestModel ?? metaSource.Model;
            if (bestContextUsed > 0)
            {
                snap.ContextUsed = bestContextUsed;
                snap.LastTurnTokens = bestLastTurnTokens;
            }
            else if (metaSource.LastInputTokens > 0)
            {
                snap.ContextUsed = metaSource.LastInputTokens;
                snap.LastTurnTokens = metaSource.LastInputTokens + metaSource.LastOutputTokens;
            }

            snap.RunningCount = runningRoots;
            snap.SubagentCount = runningSubagents;
            snap.WaitingForUser = waitingForUser;

            lock (_pendingLock)
            {
                _baselinePrimed = true;
                snap.PendingTasks.AddRange(_standalonePending);
            }

            if (newlyCompleted)
            {
                TriggerCliQuotaFetch(force: true);
            }

            if (runningRoots > 0 || runningSubagents > 0)
            {
                snap.Connected = true;
                snap.CurrentTool = bestTool;
                snap.Activity = bestActivity ?? (runningSubagents > 0 ? "delegating" : "thinking");
            }
            else if (hasRecentError)
            {
                snap.Connected = procRunning;
                snap.Activity = "error";
            }
            else
            {
                snap.Activity = procRunning ? "idle" : "offline";
            }
            snap.ActivityLabel = MonitorHelpers.ActivityLabel(snap.Activity);
        }
        catch { /* ignore */ }
    }

    private string? ResolveConversationTitle(ParsedTranscriptTail tail)
    {
        lock (_pendingLock)
        {
            if (!string.IsNullOrEmpty(tail.Title))
            {
                if (_convTitles.Count > 80) _convTitles.Clear();
                _convTitles[tail.ConvId] = tail.Title;
                return tail.Title;
            }
            if (_convTitles.TryGetValue(tail.ConvId, out var cachedTitle))
            {
                return cachedTitle;
            }
            if (_convHeaders.TryGetValue(tail.ConvId, out var hdr) && !string.IsNullOrEmpty(hdr.InitialTitle))
            {
                _convTitles[tail.ConvId] = hdr.InitialTitle;
                return hdr.InitialTitle;
            }
        }
        return null;
    }

    private ConvHeaderInfo GetOrReadHeaderInfo(string convId, string path)
    {
        lock (_pendingLock)
        {
            if (_convHeaders.TryGetValue(convId, out var existing)) return existing;
        }

        var isSubagent = false;
        string? initialTitle = null;

        try
        {
            using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var sr = new StreamReader(fs, Encoding.UTF8, detectEncodingFromByteOrderMarks: true);
            var inspected = 0;
            var sawUserInput = false;
            var sawSubagentParentMsg = false;

            while (inspected < 4)
            {
                var line = sr.ReadLine();
                if (line == null) break;
                var trimmed = line.Trim();
                if (trimmed.Length == 0) continue;
                inspected++;

                try
                {
                    using var doc = JsonDocument.Parse(trimmed);
                    var el = doc.RootElement;
                    var type = MonitorHelpers.GetString(el, "type");
                    var content = MonitorHelpers.GetString(el, "content");

                    if (type == "USER_INPUT")
                    {
                        sawUserInput = true;
                        initialTitle ??= ExtractUserRequestTitle(content);
                    }
                    else if (type == "SYSTEM_MESSAGE" && !string.IsNullOrEmpty(content))
                    {
                        var senderMatch = SysMsgSenderRegex.Match(content);
                        if (senderMatch.Success && UuidLikeRegex.IsMatch(senderMatch.Groups[1].Value))
                        {
                            sawSubagentParentMsg = true;
                        }
                    }
                }
                catch { /* ignore broken header line */ }
            }

            isSubagent = !sawUserInput && sawSubagentParentMsg;
        }
        catch { /* ignore */ }

        var info = new ConvHeaderInfo
        {
            IsSubagent = isSubagent,
            InitialTitle = initialTitle,
        };

        lock (_pendingLock)
        {
            if (_convHeaders.Count > 120) _convHeaders.Clear();
            _convHeaders[convId] = info;
        }
        return info;
    }

    private ParsedTranscriptTail? GetOrParseTail(string convId, string brainConvDir, string path, DateTime lastWriteUtc, long fileLength)
    {
        var ticks = lastWriteUtc.Ticks;
        lock (_pendingLock)
        {
            if (_tailCache.TryGetValue(convId, out var cached) &&
                cached.LastWriteTicksUtc == ticks &&
                cached.FileLength == fileLength)
            {
                return cached;
            }
        }

        var header = GetOrReadHeaderInfo(convId, path);
        var lastWriteMs = new DateTimeOffset(lastWriteUtc, TimeSpan.Zero).ToUnixTimeMilliseconds();
        var lines = MonitorHelpers.ReadTailLinesShared(path, TranscriptTailBytes);
        if (lines.Count == 0) return null;

        var parsed = new ParsedTranscriptTail
        {
            ConvId = convId,
            FilePath = path,
            BrainConvDir = brainConvDir,
            LastWriteTicksUtc = ticks,
            LastWriteMs = lastWriteMs,
            FileLength = fileLength,
            IsSubagent = header.IsSubagent,
            Title = header.InitialTitle,
        };

        var lastPlannerToolCalls = new List<PlannerToolCallInfo>();
        int completedResultsSincePlanner = 0;
        int prevStepIndex = -1;

        foreach (var line in lines)
        {
            try
            {
                using var doc = JsonDocument.Parse(line);
                var el = doc.RootElement;

                var stepIndex = (int)(MonitorHelpers.GetInt64(el, "step_index") ?? -1);
                if (stepIndex >= 0 && prevStepIndex >= 0 && stepIndex < prevStepIndex)
                {
                    // Compaction or server restart rolled back step_index: drop stale open tasks
                    parsed.OpenBackgroundTaskIds.Clear();
                    parsed.OpenTimerTaskIds.Clear();
                    parsed.PendingToolCallCount = 0;
                    lastPlannerToolCalls.Clear();
                    completedResultsSincePlanner = 0;
                }
                if (stepIndex >= 0)
                {
                    prevStepIndex = stepIndex;
                    parsed.LastStepIndex = stepIndex;
                }

                var stepType = MonitorHelpers.GetString(el, "type");
                var stepStatus = MonitorHelpers.GetString(el, "status");
                var createdAt = MonitorHelpers.GetString(el, "created_at");
                var content = MonitorHelpers.GetString(el, "content");

                if (!string.IsNullOrEmpty(stepType)) parsed.LastStepType = stepType;
                if (!string.IsNullOrEmpty(stepStatus)) parsed.LastStepStatus = stepStatus;
                if (!string.IsNullOrEmpty(createdAt)) parsed.LastStepCreatedAt = createdAt;

                var model = MonitorHelpers.GetString(el, "model");
                if (!string.IsNullOrEmpty(model)) parsed.Model = model;

                var inp = MonitorHelpers.GetInt64(el, "input_tokens");
                if (inp.HasValue && inp.Value > 0) parsed.LastInputTokens = inp.Value;
                var outp = MonitorHelpers.GetInt64(el, "output_tokens");
                if (outp.HasValue && outp.Value > 0) parsed.LastOutputTokens = outp.Value;

                if (stepType == "USER_INPUT")
                {
                    var extracted = ExtractUserRequestTitle(content);
                    if (!string.IsNullOrEmpty(extracted)) parsed.Title = extracted;
                    parsed.OpenBackgroundTaskIds.Clear();
                    parsed.OpenTimerTaskIds.Clear();
                    parsed.OpenSubagentIds.Clear();
                    parsed.PendingToolCallCount = 0;
                    parsed.LastPlannerHasToolCalls = false;
                    parsed.LastTool = null;
                    parsed.LastToolWasAskQuestion = false;
                    lastPlannerToolCalls.Clear();
                    completedResultsSincePlanner = 0;
                }
                else if (stepType == "PLANNER_RESPONSE")
                {
                    lastPlannerToolCalls.Clear();
                    completedResultsSincePlanner = 0;
                    parsed.LastToolWasAskQuestion = false;

                    string? preferredTool = null;
                    string? fallbackTool = null;

                    if (el.TryGetProperty("tool_calls", out var tc) && tc.ValueKind == JsonValueKind.Array && tc.GetArrayLength() > 0)
                    {
                        foreach (var call in tc.EnumerateArray())
                        {
                            var name = MonitorHelpers.GetString(call, "name") ?? "";
                            if (string.IsNullOrEmpty(name)) continue;

                            var isDaemon = false;
                            var isTimer = name.Equals("schedule", StringComparison.OrdinalIgnoreCase);

                            if (call.TryGetProperty("args", out var argsEl) && argsEl.ValueKind == JsonValueKind.Object)
                            {
                                isDaemon = IsTruthyArg(argsEl, "IsDaemon");

                                if (name.Equals("manage_task", StringComparison.OrdinalIgnoreCase))
                                {
                                    var action = ReadNormalizedArgString(argsEl, "Action");
                                    var targetTid = ReadNormalizedArgString(argsEl, "TaskId");
                                    if (!string.IsNullOrEmpty(action) &&
                                        action.Contains("kill", StringComparison.OrdinalIgnoreCase) &&
                                        !string.IsNullOrEmpty(targetTid))
                                    {
                                        parsed.OpenBackgroundTaskIds.Remove(targetTid);
                                        parsed.OpenTimerTaskIds.Remove(targetTid);
                                    }
                                }
                                else if (name.Equals("manage_subagents", StringComparison.OrdinalIgnoreCase))
                                {
                                    var action = ReadNormalizedArgString(argsEl, "Action");
                                    if (!string.IsNullOrEmpty(action) && action.Contains("kill_all", StringComparison.OrdinalIgnoreCase))
                                    {
                                        parsed.OpenSubagentIds.Clear();
                                    }
                                    else if (!string.IsNullOrEmpty(action) &&
                                             action.Contains("kill", StringComparison.OrdinalIgnoreCase) &&
                                             argsEl.TryGetProperty("ConversationIds", out var idsEl))
                                    {
                                        RemoveMentionedIds(idsEl.ToString(), parsed.OpenSubagentIds);
                                    }
                                }
                                else if (name.Equals("send_message", StringComparison.OrdinalIgnoreCase))
                                {
                                    var recipient = ReadNormalizedArgString(argsEl, "Recipient");
                                    if (!string.IsNullOrEmpty(recipient) && UuidLikeRegex.IsMatch(recipient))
                                    {
                                        parsed.OpenSubagentIds.Add(recipient);
                                    }
                                }
                            }

                            lastPlannerToolCalls.Add(new PlannerToolCallInfo
                            {
                                Name = name,
                                IsDaemon = isDaemon,
                                IsTimer = isTimer,
                            });

                            if (MonitorHelpers.ClassifyTool(name) == "waiting")
                            {
                                parsed.LastToolWasAskQuestion = true;
                                preferredTool = name;
                            }
                            else if (!MetaTools.Contains(name))
                            {
                                preferredTool = name;
                            }
                            else
                            {
                                fallbackTool ??= name;
                            }
                        }
                    }

                    parsed.LastPlannerHasToolCalls = lastPlannerToolCalls.Count > 0;
                    parsed.PendingToolCallCount = lastPlannerToolCalls.Count;
                    if (parsed.LastPlannerHasToolCalls)
                    {
                        parsed.LastTool = preferredTool ?? fallbackTool;
                    }
                }
                else if (stepType == "GENERIC")
                {
                    if (parsed.PendingToolCallCount > 0) parsed.PendingToolCallCount--;
                    var callIdx = completedResultsSincePlanner++;

                    if (stepStatus == "RUNNING" && !string.IsNullOrEmpty(content))
                    {
                        var m = BgTaskIdRegex.Match(content);
                        if (m.Success)
                        {
                            var tid = m.Groups[1].Value;
                            var isDaemon = IsBackgroundCallDaemon(lastPlannerToolCalls, callIdx);
                            var isTimer = IsBackgroundCallTimer(lastPlannerToolCalls, callIdx, content);

                            if (!isDaemon)
                            {
                                if (isTimer) parsed.OpenTimerTaskIds.Add(tid);
                                else parsed.OpenBackgroundTaskIds.Add(tid);
                            }
                        }
                    }
                    else if (stepStatus == "DONE" && !string.IsNullOrEmpty(content))
                    {
                        if (content.Contains("Created the following subagent", StringComparison.OrdinalIgnoreCase))
                        {
                            var sm = SubagentConvIdRegex.Match(content);
                            if (sm.Success)
                            {
                                parsed.OpenSubagentIds.Add(sm.Groups[1].Value);
                            }
                        }
                        else if (content.Contains("cancelled", StringComparison.OrdinalIgnoreCase) ||
                                 content.Contains("canceled", StringComparison.OrdinalIgnoreCase) ||
                                 content.Contains("killed", StringComparison.OrdinalIgnoreCase))
                        {
                            RemoveMentionedIds(content, parsed.OpenBackgroundTaskIds);
                            RemoveMentionedIds(content, parsed.OpenTimerTaskIds);
                        }
                    }
                }
                else if (stepType == "SYSTEM_MESSAGE" && !string.IsNullOrEmpty(content))
                {
                    if (content.Contains("All your background tasks have been stopped", StringComparison.OrdinalIgnoreCase))
                    {
                        parsed.OpenBackgroundTaskIds.Clear();
                        parsed.OpenTimerTaskIds.Clear();
                    }

                    var senderMatch = SysMsgSenderRegex.Match(content);
                    if (senderMatch.Success)
                    {
                        var sender = senderMatch.Groups[1].Value;
                        parsed.OpenBackgroundTaskIds.Remove(sender);
                        parsed.OpenTimerTaskIds.Remove(sender);
                        parsed.OpenSubagentIds.Remove(sender);

                        // Any non-system task/subagent wakeup cancels conditional timers
                        if (!sender.Equals("system", StringComparison.OrdinalIgnoreCase))
                        {
                            parsed.OpenTimerTaskIds.Clear();
                        }
                    }

                    var subCancelMatch = SubagentCanceledRegex.Match(content);
                    if (subCancelMatch.Success)
                    {
                        parsed.OpenSubagentIds.Remove(subCancelMatch.Groups[1].Value);
                    }
                }
                else if (stepType == "CHECKPOINT")
                {
                    parsed.PendingToolCallCount = 0;
                }
            }
            catch { /* skip broken line */ }
        }

        lock (_pendingLock)
        {
            if (_tailCache.Count > 32) _tailCache.Clear();
            _tailCache[convId] = parsed;
        }
        return parsed;
    }

    private ConversationEval EvaluateConversationState(
        ParsedTranscriptTail tail,
        Dictionary<string, ParsedTranscriptTail> parsedById,
        long nowMs,
        bool procRunning,
        bool allowSubagentLookup)
    {
        if (!procRunning)
        {
            return new ConversationEval { IsRunning = false, Activity = "offline" };
        }

        var ageMs = Math.Max(0, nowMs - tail.LastWriteMs);
        var hasOpenTasks = tail.OpenBackgroundTaskIds.Count > 0 || tail.OpenTimerTaskIds.Count > 0;
        var hasOpenSubagents = tail.OpenSubagentIds.Count > 0;

        var hasActiveBgTask = hasOpenTasks && GetMinBackgroundTaskAgeMs(tail, nowMs) < BackgroundTaskStaleTimeoutMs;
        var hasActiveSubagent = allowSubagentLookup && hasOpenSubagents && HasAnyActiveSubagent(tail, parsedById, nowMs, ageMs);

        // Explicitly canceled step -> not running, not completed
        if (string.Equals(tail.LastStepStatus, "CANCELED", StringComparison.OrdinalIgnoreCase))
        {
            return new ConversationEval { IsRunning = false, Activity = "idle" };
        }

        // PLANNER_RESPONSE with NO tool calls
        if (tail.LastStepType == "PLANNER_RESPONSE" &&
            string.Equals(tail.LastStepStatus, "DONE", StringComparison.OrdinalIgnoreCase) &&
            !tail.LastPlannerHasToolCalls)
        {
            if (hasActiveSubagent)
            {
                return new ConversationEval
                {
                    IsRunning = true,
                    Activity = "delegating",
                    CurrentTool = "invoke_subagent",
                };
            }
            if (hasActiveBgTask)
            {
                return new ConversationEval
                {
                    IsRunning = true,
                    Activity = "running",
                    CurrentTool = "run_command",
                };
            }
            if (hasOpenTasks || hasOpenSubagents)
            {
                // Waited on an async task/subagent that never reported back before timeout -> stale, NOT completed
                return new ConversationEval { IsRunning = false, Activity = "idle" };
            }

            return new ConversationEval
            {
                IsRunning = false,
                IsCompletedTerminal = true,
                Activity = "idle",
                CompletedTurnKey = $"{tail.ConvId}:s{tail.LastStepIndex}:{tail.LastStepCreatedAt ?? tail.LastWriteMs.ToString()}",
            };
        }

        // PLANNER_RESPONSE WITH tool calls (tools currently executing, or waiting for user via ask_question)
        if (tail.LastStepType == "PLANNER_RESPONSE" && tail.LastPlannerHasToolCalls)
        {
            if (tail.LastToolWasAskQuestion)
            {
                if (ageMs < WaitingForUserStaleTimeoutMs)
                {
                    return new ConversationEval
                    {
                        IsRunning = true,
                        WaitingForUser = true,
                        Activity = "waiting",
                        CurrentTool = tail.LastTool ?? "ask_question",
                    };
                }
                return new ConversationEval { IsRunning = false, Activity = "idle" };
            }

            if (ageMs < NonTerminalStaleTimeoutMs)
            {
                var act = MonitorHelpers.ClassifyTool(tail.LastTool);
                return new ConversationEval
                {
                    IsRunning = true,
                    WaitingForUser = act == "waiting",
                    Activity = act,
                    CurrentTool = tail.LastTool,
                };
            }
            return new ConversationEval { IsRunning = false, Activity = "idle" };
        }

        // GENERIC RUNNING (background task just spawned, model about to proceed)
        if (tail.LastStepType == "GENERIC" &&
            string.Equals(tail.LastStepStatus, "RUNNING", StringComparison.OrdinalIgnoreCase))
        {
            if (GetMinBackgroundTaskAgeMs(tail, nowMs) < BackgroundTaskStaleTimeoutMs)
            {
                return new ConversationEval
                {
                    IsRunning = true,
                    Activity = "running",
                    CurrentTool = tail.LastTool ?? "run_command",
                };
            }
            return new ConversationEval { IsRunning = false, Activity = "idle" };
        }

        // CHECKPOINT (compaction finished, model continuing)
        if (tail.LastStepType == "CHECKPOINT")
        {
            if (ageMs < NonTerminalStaleTimeoutMs)
            {
                return new ConversationEval
                {
                    IsRunning = true,
                    Activity = "archiving",
                };
            }
            return new ConversationEval { IsRunning = false, Activity = "idle" };
        }

        // ERROR_MESSAGE (API/system error)
        if (tail.LastStepType == "ERROR_MESSAGE")
        {
            if (ageMs < RecentErrorWindowMs)
            {
                return new ConversationEval
                {
                    IsRunning = false,
                    IsErrorState = true,
                    Activity = "error",
                };
            }
            return new ConversationEval { IsRunning = false, Activity = "idle" };
        }

        // Non-terminal steps: USER_INPUT, GENERIC(DONE/ERROR/INVALID), SYSTEM_MESSAGE, or any RUNNING step
        if (ageMs < NonTerminalStaleTimeoutMs || hasActiveBgTask || hasActiveSubagent)
        {
            if (tail.PendingToolCallCount > 0 && !string.IsNullOrEmpty(tail.LastTool))
            {
                var act = MonitorHelpers.ClassifyTool(tail.LastTool);
                return new ConversationEval
                {
                    IsRunning = true,
                    WaitingForUser = act == "waiting",
                    Activity = act,
                    CurrentTool = tail.LastTool,
                };
            }
            if (hasActiveSubagent)
            {
                return new ConversationEval
                {
                    IsRunning = true,
                    Activity = "delegating",
                    CurrentTool = "invoke_subagent",
                };
            }
            return new ConversationEval
            {
                IsRunning = true,
                Activity = "thinking",
            };
        }

        return new ConversationEval { IsRunning = false, Activity = "idle" };
    }

    private long GetMinBackgroundTaskAgeMs(ParsedTranscriptTail tail, long nowMs)
    {
        var minAge = Math.Max(0, nowMs - tail.LastWriteMs);
        var tasksDir = Path.Combine(tail.BrainConvDir, ".system_generated", "tasks");
        if (!Directory.Exists(tasksDir)) return minAge;

        foreach (var tid in tail.OpenBackgroundTaskIds)
        {
            var slash = tid.LastIndexOf('/');
            var taskName = slash >= 0 ? tid[(slash + 1)..] : tid;
            if (string.IsNullOrWhiteSpace(taskName)) continue;
            var logPath = Path.Combine(tasksDir, taskName + ".log");
            try
            {
                if (File.Exists(logPath))
                {
                    var logMs = new DateTimeOffset(File.GetLastWriteTimeUtc(logPath), TimeSpan.Zero).ToUnixTimeMilliseconds();
                    var logAge = Math.Max(0, nowMs - logMs);
                    if (logAge < minAge) minAge = logAge;
                }
            }
            catch { /* ignore */ }
        }
        return minAge;
    }

    private bool HasAnyActiveSubagent(
        ParsedTranscriptTail parent,
        Dictionary<string, ParsedTranscriptTail> parsedById,
        long nowMs,
        long parentAgeMs)
    {
        foreach (var subId in parent.OpenSubagentIds)
        {
            if (!parsedById.TryGetValue(subId, out var subTail))
            {
                var subDir = Path.Combine(_brainDir, subId);
                var subPath = Path.Combine(subDir, ".system_generated", "logs", "transcript.jsonl");
                try
                {
                    var fi = new FileInfo(subPath);
                    if (fi.Exists && fi.Length > 0)
                    {
                        subTail = GetOrParseTail(subId, subDir, subPath, fi.LastWriteTimeUtc, fi.Length);
                        if (subTail != null) parsedById[subId] = subTail;
                    }
                }
                catch { /* ignore */ }
            }

            if (subTail == null)
            {
                // Subagent was just created and hasn't flushed its transcript yet
                if (parentAgeMs < SubagentHandoffGraceMs) return true;
                continue;
            }

            var subEval = EvaluateConversationState(subTail, parsedById, nowMs, procRunning: true, allowSubagentLookup: false);
            if (subEval.IsRunning) return true;

            // Keep parent delegating briefly during handoff after subagent finishes, before parent receives SYSTEM_MESSAGE
            var subAgeMs = Math.Max(0, nowMs - subTail.LastWriteMs);
            if (subEval.IsCompletedTerminal && subAgeMs < SubagentHandoffGraceMs)
            {
                return true;
            }
        }
        return false;
    }

    private static bool IsTruthyArg(JsonElement argsEl, string propName)
    {
        if (!argsEl.TryGetProperty(propName, out var v)) return false;
        if (v.ValueKind == JsonValueKind.True) return true;
        if (v.ValueKind == JsonValueKind.String)
        {
            var s = v.GetString()?.Trim().Trim('"');
            return string.Equals(s, "true", StringComparison.OrdinalIgnoreCase);
        }
        return false;
    }

    private static string? ReadNormalizedArgString(JsonElement argsEl, string propName)
    {
        if (!argsEl.TryGetProperty(propName, out var v) || v.ValueKind != JsonValueKind.String) return null;
        return v.GetString()?.Trim().Trim('"');
    }

    private static bool IsBackgroundCallDaemon(List<PlannerToolCallInfo> calls, int callIdx)
    {
        if (callIdx >= 0 && callIdx < calls.Count)
        {
            return calls[callIdx].IsDaemon;
        }
        var asyncCalls = calls.Where(c =>
            c.Name.Equals("run_command", StringComparison.OrdinalIgnoreCase) ||
            c.Name.Equals("schedule", StringComparison.OrdinalIgnoreCase)).ToList();
        return asyncCalls.Count > 0 && asyncCalls.All(c => c.IsDaemon);
    }

    private static bool IsBackgroundCallTimer(List<PlannerToolCallInfo> calls, int callIdx, string content)
    {
        if (content.Contains("Task Description: Timer:", StringComparison.OrdinalIgnoreCase)) return true;
        if (callIdx >= 0 && callIdx < calls.Count) return calls[callIdx].IsTimer;
        return false;
    }

    private static void RemoveMentionedIds(string text, HashSet<string> ids)
    {
        if (ids.Count == 0 || string.IsNullOrEmpty(text)) return;
        List<string>? toRemove = null;
        foreach (var id in ids)
        {
            if (text.Contains(id, StringComparison.OrdinalIgnoreCase))
            {
                toRemove ??= new List<string>();
                toRemove.Add(id);
            }
        }
        if (toRemove != null)
        {
            foreach (var id in toRemove) ids.Remove(id);
        }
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
