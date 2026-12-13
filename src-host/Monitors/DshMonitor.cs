using System.IO;
using System.Text.Json;

namespace HakimiPet.Host.Monitors;

/// <summary>
/// Read-only DeepSeek Harness (dsh / dsh-desktop) monitor (~/.dsh).
/// Parses uncompressed session projcache JSON files (~/.dsh/storages/session_projcache/sessions/*.json)
/// and checks session .zstd write freshness + process state.
/// </summary>
public sealed class DshMonitor : IAgentMonitor
{
    public string EngineId => "dsh";

    private readonly string _dshHome;
    private readonly Dictionary<string, long> _lastSeenTurns = new(StringComparer.OrdinalIgnoreCase);
    private bool _baselinePrimed;

    public DshMonitor(string? customDshHome = null)
    {
        var userHome = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        _dshHome = !string.IsNullOrWhiteSpace(customDshHome)
            ? customDshHome
            : (Environment.GetEnvironmentVariable("DSH_HOME") ?? Path.Combine(userHome, ".dsh"));
    }

    public EngineSnapshot Poll(DateTimeOffset now)
    {
        var nowMs = now.ToUnixTimeMilliseconds();
        var projCacheDir = Path.Combine(_dshHome, "storages", "session_projcache", "sessions");
        var sessionsDir = Path.Combine(_dshHome, "sessions");
        var detected = Directory.Exists(_dshHome) && (Directory.Exists(projCacheDir) || Directory.Exists(sessionsDir));
        var procRunning = MonitorHelpers.IsProcessRunningAny("dsh", "deepseek-harness", "DeepSeek Harness");

        var snap = new EngineSnapshot
        {
            Id = EngineId,
            Name = "DeepSeek Harness",
            ShortName = "DSH",
            AccentColor = "#38bdf8",
            Detected = detected || procRunning,
            Connected = procRunning,
            Activity = procRunning ? "idle" : (detected ? "idle" : "offline"),
            ActivityLabel = (detected || procRunning) ? "待机中" : "未运行",
            UpdatedAtMs = nowMs,
            SourceDetail = "~/.dsh/projcache",
            UsesStructuredCompletion = true,
        };

        if (!snap.Detected) return snap;

        long latestActivityMs = 0;
        long todayTokens = 0;
        long lastTurnTokens = 0;
        long? contextUsed = null;
        long? contextWindow = null;
        string? latestModel = null;
        string? latestProvider = null;
        string? bestTitle = null;
        string? bestActivity = null;
        string? bestTool = null;
        int runningRoots = 0;
        int subagentCount = 0;
        bool waitingForUser = false;

        var todayDate = DateTime.Now.Date;

        if (Directory.Exists(projCacheDir))
        {
            try
            {
                var files = Directory.EnumerateFiles(projCacheDir, "session-*.json")
                    .Select(p =>
                    {
                        try { return new FileInfo(p); } catch { return null; }
                    })
                    .Where(fi => fi != null)
                    .OrderByDescending(fi => fi!.LastWriteTimeUtc)
                    .Take(8)
                    .ToList();

                foreach (var file in files)
                {
                    if (file == null) continue;
                    var raw = MonitorHelpers.ReadAllTextShared(file.FullName, 512 * 1024);
                    if (string.IsNullOrWhiteSpace(raw)) continue;

                    try
                    {
                        using var doc = JsonDocument.Parse(raw);
                        if (!doc.RootElement.TryGetProperty("record", out var rec) ||
                            !rec.TryGetProperty("rows", out var rows) ||
                            rows.ValueKind != JsonValueKind.Object)
                            continue;

                        var sessionId = Path.GetFileNameWithoutExtension(file.Name);
                        var fileWriteMs = new DateTimeOffset(file.LastWriteTimeUtc, TimeSpan.Zero).ToUnixTimeMilliseconds();

                        // Title
                        var title = ReadRowValString(rows, "title");

                        // Model & provider
                        string? model = null;
                        string? provider = null;
                        if (TryGetRowVal(rows, "modelSelection", out var msVal) &&
                            msVal.TryGetProperty("lastUsed", out var lu) && lu.ValueKind == JsonValueKind.Object)
                        {
                            model = MonitorHelpers.GetString(lu, "model");
                            provider = MonitorHelpers.GetString(lu, "provider");
                        }

                        // Last message timestamp
                        long msgTimeMs = fileWriteMs;
                        if (TryGetRowVal(rows, "timeContext", out var tcVal))
                        {
                            var lm = MonitorHelpers.GetInt64(tcVal, "lastMessageTime");
                            if (lm.HasValue && lm.Value > 0) msgTimeMs = Math.Max(msgTimeMs, lm.Value);
                        }

                        // Turn boundary & active state
                        bool turnOpen = false;
                        long lastTurn = 0;
                        if (TryGetRowVal(rows, "turnBoundary", out var tbVal))
                        {
                            if (tbVal.TryGetProperty("openTurnStartSeq", out var ots) && ots.ValueKind == JsonValueKind.Number)
                                turnOpen = true;
                            if (tbVal.TryGetProperty("lastStepBoundary", out var lsb) && lsb.ValueKind == JsonValueKind.Object)
                            {
                                if (MonitorHelpers.GetString(lsb, "kind") == "start")
                                    turnOpen = true;
                            }
                            lastTurn = MonitorHelpers.GetInt64(tbVal, "lastTurn") ?? 0;
                        }

                        // Approval / User questions waiting state
                        bool sessionWaiting = false;
                        if (TryGetRowVal(rows, "userQuestions", out var uqVal) &&
                            uqVal.TryGetProperty("questions", out var qObj) &&
                            qObj.TryGetProperty("active", out var actArr) &&
                            actArr.ValueKind == JsonValueKind.Array &&
                            actArr.GetArrayLength() > 0)
                        {
                            sessionWaiting = true;
                        }

                        // Session stats: openStep & pendingCalls
                        bool hasOpenStep = false;
                        string? pendingTool = null;
                        if (TryGetRowVal(rows, "sessionStats", out var ssVal))
                        {
                            if (ssVal.TryGetProperty("openStep", out var os) && os.ValueKind != JsonValueKind.Null)
                                hasOpenStep = true;
                            if (ssVal.TryGetProperty("pendingCalls", out var pc) && pc.ValueKind == JsonValueKind.Object)
                            {
                                foreach (var prop in pc.EnumerateObject())
                                {
                                    if (prop.Value.ValueKind == JsonValueKind.Object)
                                        pendingTool = MonitorHelpers.GetString(prop.Value, "name") ?? prop.Name;
                                    else
                                        pendingTool = prop.Name;
                                    break;
                                }
                            }
                        }

                        // LLM retry / error state
                        bool hasRetryError = false;
                        if (TryGetRowVal(rows, "llmRetry", out var retryVal) && retryVal.ValueKind == JsonValueKind.Object)
                        {
                            foreach (var _ in retryVal.EnumerateObject())
                            {
                                hasRetryError = true;
                                break;
                            }
                        }

                        // Subagents
                        if (TryGetRowVal(rows, "subagent", out var subVal) && subVal.ValueKind == JsonValueKind.Object)
                        {
                            foreach (var prop in subVal.EnumerateObject())
                            {
                                if (prop.Value.ValueKind == JsonValueKind.Object &&
                                    MonitorHelpers.GetString(prop.Value, "status") is "running" or "active")
                                {
                                    subagentCount++;
                                }
                            }
                        }

                        // Token usage
                        long sessTotal = 0;
                        long sessLast = 0;
                        if (TryGetRowVal(rows, "tokenUsage", out var tuVal))
                        {
                            if (tuVal.TryGetProperty("totals", out var totals) && totals.ValueKind == JsonValueKind.Object)
                            {
                                sessTotal = (MonitorHelpers.GetInt64(totals, "uncachedInputTokens") ?? 0)
                                    + (MonitorHelpers.GetInt64(totals, "outputTokens") ?? 0)
                                    + (MonitorHelpers.GetInt64(totals, "cacheReadTokens") ?? 0)
                                    + (MonitorHelpers.GetInt64(totals, "cacheWriteTokens") ?? 0);
                            }
                            if (tuVal.TryGetProperty("last", out var lastObj) &&
                                lastObj.ValueKind == JsonValueKind.Object &&
                                lastObj.TryGetProperty("buckets", out var lb) &&
                                lb.ValueKind == JsonValueKind.Object)
                            {
                                sessLast = (MonitorHelpers.GetInt64(lb, "uncachedInputTokens") ?? 0)
                                    + (MonitorHelpers.GetInt64(lb, "outputTokens") ?? 0)
                                    + (MonitorHelpers.GetInt64(lb, "cacheReadTokens") ?? 0)
                                    + (MonitorHelpers.GetInt64(lb, "cacheWriteTokens") ?? 0);
                            }
                        }

                        // Context pressure
                        long? ctxUsed = null;
                        long? ctxWin = null;
                        if (TryGetRowVal(rows, "contextPressure", out var cpVal))
                        {
                            ctxUsed = MonitorHelpers.GetInt64(cpVal, "pressureTokens");
                            ctxWin = MonitorHelpers.GetInt64(cpVal, "contextWindow");
                        }

                        if (file.LastWriteTime.Date == todayDate)
                            todayTokens += sessTotal;

                        if (msgTimeMs > latestActivityMs)
                        {
                            latestActivityMs = msgTimeMs;
                            latestModel = model ?? latestModel;
                            latestProvider = provider ?? latestProvider;
                            if (!string.IsNullOrEmpty(title)) bestTitle = title;
                            if (sessLast > 0) lastTurnTokens = sessLast;
                            if (ctxUsed.HasValue) contextUsed = ctxUsed;
                            if (ctxWin.HasValue) contextWindow = ctxWin;
                        }

                        // Guard against stale crashed turnOpen older than 5 minutes
                        var fileAgeMs = nowMs - fileWriteMs;
                        var isSessionActive = (turnOpen || hasOpenStep || pendingTool != null || sessionWaiting) && fileAgeMs < 5 * 60 * 1000;

                        if (isSessionActive)
                        {
                            runningRoots++;
                            snap.Connected = true;
                            snap.ActiveSessionPrefixes.Add($"dsh:{sessionId}:");
                            string act;
                            if (sessionWaiting)
                            {
                                waitingForUser = true;
                                act = "waiting";
                            }
                            else if (hasRetryError)
                            {
                                act = "error";
                            }
                            else if (!string.IsNullOrEmpty(pendingTool))
                            {
                                act = MonitorHelpers.ClassifyTool(pendingTool);
                            }
                            else if (sessLast > 150_000 && fileAgeMs < 15_000)
                            {
                                act = "eating_token";
                            }
                            else
                            {
                                act = "thinking";
                            }

                            if (bestActivity == null || MonitorHelpers.ActivityPriority(act) > MonitorHelpers.ActivityPriority(bestActivity))
                            {
                                bestActivity = act;
                                bestTool = pendingTool;
                                if (!string.IsNullOrEmpty(title)) bestTitle = title;
                            }
                        }
                        else if (lastTurn > 0)
                        {
                            if (_baselinePrimed &&
                                _lastSeenTurns.TryGetValue(sessionId, out var prevTurn) &&
                                lastTurn > prevTurn)
                            {
                                snap.PendingTasks.Add(new PendingTaskItem
                                {
                                    Id = $"dsh:{sessionId}:t{lastTurn}",
                                    EngineId = EngineId,
                                    EngineName = snap.Name,
                                    Title = string.IsNullOrEmpty(title) ? "DSH 对话完成" : title,
                                    CompletedAtMs = msgTimeMs,
                                    Ok = !hasRetryError,
                                });
                            }
                            _lastSeenTurns[sessionId] = lastTurn;
                        }
                    }
                    catch { /* skip single file parse error */ }
                }
            }
            catch { /* ignore */ }
        }

        _baselinePrimed = true;

        // Secondary real-time freshness check: if a session .zstd was written within 6s even before projcache flushes
        if (runningRoots == 0 && Directory.Exists(sessionsDir))
        {
            try
            {
                var newestZstd = Directory.EnumerateFiles(sessionsDir, "*.zstd", SearchOption.AllDirectories)
                    .Select(p =>
                    {
                        try { return new FileInfo(p); } catch { return null; }
                    })
                    .Where(fi => fi != null)
                    .OrderByDescending(fi => fi!.LastWriteTimeUtc)
                    .FirstOrDefault();

                if (newestZstd != null)
                {
                    var zstdMs = new DateTimeOffset(newestZstd.LastWriteTimeUtc, TimeSpan.Zero).ToUnixTimeMilliseconds();
                    if (nowMs - zstdMs < 8_000)
                    {
                        runningRoots = 1;
                        snap.Connected = true;
                        bestActivity = "thinking";
                        latestActivityMs = Math.Max(latestActivityMs, zstdMs);
                    }
                }
            }
            catch { /* ignore */ }
        }

        snap.Model = latestModel;
        snap.Plan = latestProvider;
        snap.TodayTokens = todayTokens;
        snap.LastTurnTokens = lastTurnTokens;
        snap.ContextUsed = contextUsed;
        snap.ContextWindow = contextWindow;
        snap.CurrentTitle = bestTitle;
        snap.LastActivityAtMs = latestActivityMs;
        snap.RunningCount = runningRoots;
        snap.SubagentCount = subagentCount;
        snap.WaitingForUser = waitingForUser;
        snap.CurrentTool = bestTool;

        if (contextUsed.HasValue && contextWindow.HasValue && contextWindow.Value > 0)
        {
            var ctxRem = Math.Clamp(1.0 - (double)contextUsed.Value / contextWindow.Value, 0.0, 1.0);
            snap.Buckets.Add(new QuotaBucketSnapshot
            {
                Id = "dsh-context",
                Group = "DeepSeek 上下文",
                Window = "context",
                Label = "上下文余量",
                Remaining = ctxRem,
            });
        }

        if (runningRoots > 0 || subagentCount > 0)
        {
            snap.Activity = bestActivity ?? "thinking";
        }
        else if (snap.PendingTasks.Count > 0)
        {
            snap.Activity = "celebrate";
        }
        else
        {
            snap.Activity = procRunning || detected ? "idle" : "offline";
        }
        snap.ActivityLabel = MonitorHelpers.ActivityLabel(snap.Activity);
        return snap;
    }

    private static bool TryGetRowVal(JsonElement rows, string key, out JsonElement val)
    {
        if (rows.TryGetProperty(key, out var row) &&
            row.ValueKind == JsonValueKind.Object &&
            row.TryGetProperty("val", out val) &&
            val.ValueKind == JsonValueKind.Object)
        {
            return true;
        }
        val = default;
        return false;
    }

    private static string? ReadRowValString(JsonElement rows, string key)
    {
        if (rows.TryGetProperty(key, out var row) &&
            row.ValueKind == JsonValueKind.Object &&
            row.TryGetProperty("val", out var val) &&
            val.ValueKind == JsonValueKind.String)
        {
            return val.GetString();
        }
        return null;
    }
}
