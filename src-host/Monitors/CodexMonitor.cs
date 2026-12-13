using System.IO;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace HakimiPet.Host.Monitors;

/// <summary>
/// Read-only OpenAI Codex monitor (~/.codex).
/// Parses session_index.jsonl and latest sessions/**/*.jsonl to extract:
/// - 5h & weekly rate limits + reset countdowns + plan type
/// - token usage & context window
/// - real-time active turns, subagents, tool calls, and completions
/// </summary>
public sealed class CodexMonitor : IAgentMonitor
{
    public string EngineId => "codex";

    private static readonly Regex UuidRegex = new(
        @"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})",
        RegexOptions.Compiled);

    private readonly string _codexHome;
    private readonly Dictionary<string, string> _threadNames = new(StringComparer.OrdinalIgnoreCase);
    private DateTime _lastIndexWriteUtc = DateTime.MinValue;

    private readonly HashSet<string> _seenCompletedTurns = new(StringComparer.OrdinalIgnoreCase);
    private bool _baselinePrimed;

    public CodexMonitor(string? customCodexHome = null)
    {
        var userHome = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        _codexHome = !string.IsNullOrWhiteSpace(customCodexHome)
            ? customCodexHome
            : (Environment.GetEnvironmentVariable("CODEX_HOME") ?? Path.Combine(userHome, ".codex"));
    }

    public EngineSnapshot Poll(DateTimeOffset now)
    {
        var nowMs = now.ToUnixTimeMilliseconds();
        var sessionsDir = Path.Combine(_codexHome, "sessions");
        var detected = Directory.Exists(_codexHome) && (Directory.Exists(sessionsDir) || File.Exists(Path.Combine(_codexHome, "config.toml")));
        var procRunning = MonitorHelpers.IsProcessRunningAny("codex", "Codex");

        var snap = new EngineSnapshot
        {
            Id = EngineId,
            Name = "Codex",
            ShortName = "Codex",
            AccentColor = "#10b981",
            Detected = detected || procRunning,
            Connected = detected || procRunning,
            Activity = procRunning ? "idle" : (detected ? "idle" : "offline"),
            ActivityLabel = (detected || procRunning) ? "待机中" : "未运行",
            UpdatedAtMs = nowMs,
            SourceDetail = "~/.codex/sessions",
            UsesStructuredCompletion = true,
        };

        if (!snap.Detected || !Directory.Exists(sessionsDir)) return snap;

        RefreshThreadNames();

        var recentFiles = FindRecentSessionFiles(sessionsDir, maxFiles: 6);
        if (recentFiles.Count == 0) return snap;

        QuotaBucketSnapshot? latestPrimary = null;
        QuotaBucketSnapshot? latestSecondary = null;
        long latestRateLimitTs = 0;
        string? latestPlan = null;
        string? latestModel = null;
        long todayTokens = 0;
        long lastTurnTokens = 0;
        long? contextUsed = null;
        long? contextWindow = null;

        var runningRoots = 0;
        var runningSubagents = 0;
        string? bestActivity = null;
        string? bestTool = null;
        string? bestTitle = null;
        long latestActivityMs = 0;

        var todayDate = DateTime.Now.Date;

        foreach (var file in recentFiles)
        {
            var info = ParseSessionTail(file, nowMs, todayDate);
            if (info == null) continue;

            if (info.LastEventMs > latestActivityMs)
            {
                latestActivityMs = info.LastEventMs;
                if (!string.IsNullOrEmpty(info.Model)) latestModel = info.Model;
                if (!string.IsNullOrEmpty(info.Title) && string.IsNullOrEmpty(bestTitle)) bestTitle = info.Title;
                if (info.LastTurnTokens > 0) lastTurnTokens = info.LastTurnTokens;
                if (info.ContextUsed.HasValue) contextUsed = info.ContextUsed;
                if (info.ContextWindow.HasValue) contextWindow = info.ContextWindow;
            }

            if (info.IsToday)
            {
                todayTokens += info.TotalTokens;
            }

            if (info.RateLimitTsMs > latestRateLimitTs && (info.Primary != null || info.Secondary != null))
            {
                latestRateLimitTs = info.RateLimitTsMs;
                latestPrimary = info.Primary;
                latestSecondary = info.Secondary;
                latestPlan = info.PlanType ?? latestPlan;
            }

            if (info.IsRunning)
            {
                if (info.IsSubagent) runningSubagents++;
                else
                {
                    runningRoots++;
                    if (!string.IsNullOrEmpty(info.SessionId))
                        snap.ActiveSessionPrefixes.Add($"codex:{info.SessionId}:");
                }

                if (bestActivity == null || MonitorHelpers.ActivityPriority(info.Activity) > MonitorHelpers.ActivityPriority(bestActivity))
                {
                    bestActivity = info.Activity;
                    bestTool = info.LastTool;
                    if (!string.IsNullOrEmpty(info.Title)) bestTitle = info.Title;
                }
            }
            else if (!info.IsSubagent && !string.IsNullOrEmpty(info.LastCompletedTurnKey))
            {
                if (_baselinePrimed && _seenCompletedTurns.Add(info.LastCompletedTurnKey))
                {
                    snap.PendingTasks.Add(new PendingTaskItem
                    {
                        Id = $"codex:{info.LastCompletedTurnKey}",
                        EngineId = EngineId,
                        EngineName = snap.Name,
                        Title = info.Title ?? "Codex 任务完成",
                        CompletedAtMs = info.LastEventMs > 0 ? info.LastEventMs : nowMs,
                        Ok = !info.LastTurnAborted,
                    });
                }
                else if (!_baselinePrimed)
                {
                    _seenCompletedTurns.Add(info.LastCompletedTurnKey);
                }
            }
        }
        _baselinePrimed = true;

        snap.Plan = latestPlan;
        snap.Model = latestModel ?? "Codex";
        snap.TodayTokens = todayTokens;
        snap.LastTurnTokens = lastTurnTokens;
        snap.ContextUsed = contextUsed;
        snap.ContextWindow = contextWindow;
        snap.LastActivityAtMs = latestActivityMs;
        snap.CurrentTitle = bestTitle;
        snap.RunningCount = runningRoots;
        snap.SubagentCount = runningSubagents;
        snap.CurrentTool = bestTool;

        var groupLabel = string.IsNullOrWhiteSpace(latestPlan)
            ? "Codex 配额"
            : $"Codex ({char.ToUpperInvariant(latestPlan[0])}{latestPlan[1..]})";

        if (latestPrimary != null)
        {
            latestPrimary.Group = groupLabel;
            snap.PrimaryQuota = latestPrimary;
            snap.Buckets.Add(latestPrimary);
        }
        if (latestSecondary != null)
        {
            latestSecondary.Group = groupLabel;
            snap.SecondaryQuota = latestSecondary;
            snap.Buckets.Add(latestSecondary);
        }

        var remList = snap.Buckets.Where(b => b.Remaining.HasValue).Select(b => b.Remaining!.Value).ToList();
        if (remList.Count > 0)
        {
            snap.LimitingQuota = remList.Min();
            snap.QuotaTier = MonitorHelpers.ComputeQuotaTier(snap.LimitingQuota);
        }

        if (runningRoots > 0 || runningSubagents > 0)
        {
            snap.Activity = bestActivity ?? "thinking";
            snap.WaitingForUser = snap.Activity == "waiting";
            snap.Connected = true;
        }
        else if (snap.PendingTasks.Count > 0)
        {
            snap.Activity = "celebrate";
        }
        else
        {
            snap.Activity = "idle";
        }
        snap.ActivityLabel = MonitorHelpers.ActivityLabel(snap.Activity);
        return snap;
    }

    private void RefreshThreadNames()
    {
        var indexPath = Path.Combine(_codexHome, "session_index.jsonl");
        try
        {
            if (!File.Exists(indexPath)) return;
            var writeUtc = File.GetLastWriteTimeUtc(indexPath);
            if (writeUtc == _lastIndexWriteUtc) return;
            _lastIndexWriteUtc = writeUtc;

            var lines = MonitorHelpers.ReadTailLinesShared(indexPath, 128 * 1024);
            foreach (var line in lines)
            {
                try
                {
                    using var doc = JsonDocument.Parse(line);
                    var id = MonitorHelpers.GetString(doc.RootElement, "id");
                    var name = MonitorHelpers.GetString(doc.RootElement, "thread_name");
                    if (!string.IsNullOrEmpty(id) && !string.IsNullOrWhiteSpace(name))
                    {
                        _threadNames[id] = name.Trim();
                    }
                }
                catch { /* skip */ }
            }
        }
        catch { /* ignore */ }
    }

    private static List<FileInfo> FindRecentSessionFiles(string sessionsDir, int maxFiles)
    {
        var files = new List<FileInfo>();
        try
        {
            // Traverse recent year/month/day dirs in reverse order for fast startup
            foreach (var f in Directory.EnumerateFiles(sessionsDir, "*.jsonl", SearchOption.AllDirectories))
            {
                try
                {
                    files.Add(new FileInfo(f));
                }
                catch { /* ignore */ }
            }
            return files
                .OrderByDescending(f => f.LastWriteTimeUtc)
                .Take(maxFiles)
                .ToList();
        }
        catch
        {
            return files;
        }
    }

    private sealed class SessionParseResult
    {
        public string? SessionId;
        public string? Title;
        public string? Model;
        public string? PlanType;
        public bool IsSubagent;
        public bool IsRunning;
        public bool IsToday;
        public bool LastTurnAborted;
        public string Activity = "idle";
        public string? LastTool;
        public string? LastCompletedTurnKey;
        public long LastEventMs;
        public long TotalTokens;
        public long LastTurnTokens;
        public long? ContextUsed;
        public long? ContextWindow;
        public long RateLimitTsMs;
        public QuotaBucketSnapshot? Primary;
        public QuotaBucketSnapshot? Secondary;
    }

    private SessionParseResult? ParseSessionTail(FileInfo file, long nowMs, DateTime todayDate)
    {
        try
        {
            var res = new SessionParseResult
            {
                IsToday = file.LastWriteTime.Date == todayDate,
            };

            var match = UuidRegex.Match(file.Name);
            var sessionId = match.Success ? match.Groups[1].Value : Path.GetFileNameWithoutExtension(file.Name);
            res.SessionId = sessionId;
            if (_threadNames.TryGetValue(sessionId, out var friendly))
                res.Title = friendly;

            // Check first few lines for session_meta (subagent detection) if file is small/medium
            var lines = MonitorHelpers.ReadTailLinesShared(file.FullName, 256 * 1024);
            if (lines.Count == 0) return null;

            bool turnOpen = false;
            string? activeTool = null;
            long lastToolEventMs = 0;
            bool hasReasoningAfterTool = false;

            foreach (var line in lines)
            {
                try
                {
                    using var doc = JsonDocument.Parse(line);
                    var root = doc.RootElement;
                    var tsMs = MonitorHelpers.ParseIsoOrEpochMs(root, "timestamp") ?? 0;
                    if (tsMs > res.LastEventMs) res.LastEventMs = tsMs;

                    var type = MonitorHelpers.GetString(root, "type");
                    if (!root.TryGetProperty("payload", out var payload) || payload.ValueKind != JsonValueKind.Object)
                        continue;

                    var pType = MonitorHelpers.GetString(payload, "type");

                    if (type == "session_meta")
                    {
                        var agentPath = MonitorHelpers.GetString(payload, "agent_path");
                        if (!string.IsNullOrWhiteSpace(agentPath) && agentPath.Trim() != "/root")
                            res.IsSubagent = true;
                        if (payload.TryGetProperty("source", out var src))
                        {
                            if (src.ValueKind == JsonValueKind.String && src.GetString() == "subagent")
                                res.IsSubagent = true;
                            else if (src.ValueKind == JsonValueKind.Object && src.TryGetProperty("subagent", out _))
                                res.IsSubagent = true;
                        }
                        var model = MonitorHelpers.GetString(payload, "model");
                        if (!string.IsNullOrEmpty(model)) res.Model = model;
                    }
                    else if (type == "turn_context")
                    {
                        var model = MonitorHelpers.GetString(payload, "model");
                        if (!string.IsNullOrEmpty(model)) res.Model = model;
                    }
                    else if (type == "event_msg")
                    {
                        if (pType == "task_started")
                        {
                            turnOpen = true;
                            activeTool = null;
                            hasReasoningAfterTool = false;
                            res.LastTurnAborted = false;
                        }
                        else if (pType == "task_complete")
                        {
                            turnOpen = false;
                            activeTool = null;
                            res.LastTurnAborted = false;
                            var turnId = MonitorHelpers.GetString(payload, "turn_id") ?? tsMs.ToString();
                            res.LastCompletedTurnKey = $"{sessionId}:{turnId}";
                        }
                        else if (pType == "turn_aborted")
                        {
                            turnOpen = false;
                            activeTool = null;
                            res.LastTurnAborted = true;
                            var turnId = MonitorHelpers.GetString(payload, "turn_id") ?? tsMs.ToString();
                            res.LastCompletedTurnKey = $"{sessionId}:{turnId}";
                        }
                        else if (pType == "token_count")
                        {
                            if (payload.TryGetProperty("info", out var infoEl) && infoEl.ValueKind == JsonValueKind.Object)
                            {
                                if (infoEl.TryGetProperty("total_token_usage", out var tot) && tot.ValueKind == JsonValueKind.Object)
                                {
                                    res.TotalTokens = MonitorHelpers.GetInt64(tot, "total_tokens") ?? res.TotalTokens;
                                }
                                if (infoEl.TryGetProperty("last_token_usage", out var last) && last.ValueKind == JsonValueKind.Object)
                                {
                                    res.LastTurnTokens = MonitorHelpers.GetInt64(last, "total_tokens") ?? res.LastTurnTokens;
                                    res.ContextUsed = MonitorHelpers.GetInt64(last, "input_tokens") ?? res.ContextUsed;
                                }
                                res.ContextWindow = MonitorHelpers.GetInt64(infoEl, "model_context_window") ?? res.ContextWindow;
                            }

                            if (payload.TryGetProperty("rate_limits", out var rl) && rl.ValueKind == JsonValueKind.Object)
                            {
                                res.RateLimitTsMs = tsMs > 0 ? tsMs : nowMs;
                                res.PlanType = MonitorHelpers.GetString(rl, "plan_type") ?? res.PlanType;
                                res.Primary = ParseCodexLimit(rl, "primary", "codex-5h", nowMs);
                                res.Secondary = ParseCodexLimit(rl, "secondary", "codex-weekly", nowMs);
                            }
                        }
                    }
                    else if (type == "response_item")
                    {
                        if (pType is "function_call" or "custom_tool_call")
                        {
                            activeTool = MonitorHelpers.GetString(payload, "name") ?? activeTool;
                            lastToolEventMs = tsMs;
                            hasReasoningAfterTool = false;
                        }
                        else if (pType is "function_call_output" or "custom_tool_call_output")
                        {
                            activeTool = null;
                        }
                        else if (pType == "reasoning")
                        {
                            hasReasoningAfterTool = true;
                        }
                    }
                }
                catch { /* ignore malformed jsonl line */ }
            }

            var fileAgeMs = nowMs - new DateTimeOffset(file.LastWriteTimeUtc, TimeSpan.Zero).ToUnixTimeMilliseconds();
            // A turn is truly live if turnOpen AND file was touched recently (within 5 minutes)
            res.IsRunning = turnOpen && fileAgeMs < 5 * 60 * 1000;

            if (res.IsRunning)
            {
                if (!string.IsNullOrEmpty(activeTool) && (nowMs - lastToolEventMs < 60_000 || fileAgeMs < 15_000))
                {
                    res.LastTool = activeTool;
                    res.Activity = MonitorHelpers.ClassifyTool(activeTool);
                }
                else if (hasReasoningAfterTool)
                {
                    res.Activity = "thinking";
                }
                else if (res.LastTurnTokens > 150_000 && fileAgeMs < 12_000)
                {
                    res.Activity = "eating_token";
                }
                else
                {
                    res.Activity = "thinking";
                }
            }

            return res;
        }
        catch
        {
            return null;
        }
    }

    private static QuotaBucketSnapshot? ParseCodexLimit(JsonElement rl, string key, string id, long nowMs)
    {
        if (!rl.TryGetProperty(key, out var lim) || lim.ValueKind != JsonValueKind.Object) return null;
        var usedPct = MonitorHelpers.GetDouble(lim, "used_percent");
        if (!usedPct.HasValue) return null;

        var windowMin = MonitorHelpers.GetInt64(lim, "window_minutes") ?? (key == "primary" ? 300 : 10080);
        var resetsAtSec = MonitorHelpers.GetInt64(lim, "resets_at");
        long? resetAtMs = resetsAtSec.HasValue ? resetsAtSec.Value * 1000L : null;

        double remaining;
        if (resetAtMs.HasValue && resetAtMs.Value <= nowMs)
        {
            // Window already rolled over -> quota has reset!
            remaining = 1.0;
            resetAtMs = null;
        }
        else
        {
            remaining = Math.Clamp(1.0 - usedPct.Value / 100.0, 0.0, 1.0);
        }

        var win = windowMin <= 420 ? "5h" : windowMin >= 7200 ? "weekly" : $"{windowMin}m";
        var label = win switch
        {
            "5h" => "5h",
            "weekly" => "周",
            _ => win,
        };

        return new QuotaBucketSnapshot
        {
            Id = id,
            Group = "Codex",
            Window = win,
            Label = label,
            Remaining = remaining,
            ResetAtMs = resetAtMs,
        };
    }
}
