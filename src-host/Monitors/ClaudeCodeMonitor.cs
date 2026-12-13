using System.IO;
using System.Text.Json;

namespace HakimiPet.Host.Monitors;

/// <summary>
/// Read-only Claude Code monitor (~/.claude).
/// Automatically detects:
/// - Active CLI sessions (~/.claude/sessions/*.json with PID liveness check)
/// - Active IDE bridges (~/.claude/ide/*.lock)
/// - Live session JSONL transcripts (~/.claude/projects/**/*.jsonl) for real-time tool use, thinking, errors, and token usage
/// - Daily stats (~/.claude/stats-cache.json)
/// - Running claude processes
/// (Also seamlessly fused with instant HTTP Hook events at /api/v1/claude/hook in AgentMonitorHub!)
/// </summary>
public sealed class ClaudeCodeMonitor : IAgentMonitor
{
    public string EngineId => "claude";

    private readonly string _claudeDir;
    private readonly HashSet<string> _seenFinishedSessions = new(StringComparer.OrdinalIgnoreCase);
    private bool _baselinePrimed;

    public ClaudeCodeMonitor(string? customClaudeDir = null)
    {
        var userHome = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        _claudeDir = !string.IsNullOrWhiteSpace(customClaudeDir)
            ? customClaudeDir
            : (Environment.GetEnvironmentVariable("CLAUDE_CONFIG_DIR") ?? Path.Combine(userHome, ".claude"));
    }

    public EngineSnapshot Poll(DateTimeOffset now)
    {
        var nowMs = now.ToUnixTimeMilliseconds();
        var detected = Directory.Exists(_claudeDir);
        var procRunning = MonitorHelpers.IsProcessRunningAny("claude");

        var snap = new EngineSnapshot
        {
            Id = EngineId,
            Name = "Claude Code",
            ShortName = "Claude",
            AccentColor = "#f97316",
            Detected = detected || procRunning,
            Connected = procRunning,
            Activity = procRunning ? "idle" : "offline",
            ActivityLabel = procRunning ? "待机中" : "未运行",
            UpdatedAtMs = nowMs,
            SourceDetail = "~/.claude",
            UsesStructuredCompletion = true,
        };

        if (!snap.Detected) return snap;

        // 1. Check ~/.claude/sessions/*.json for live PIDs
        var liveSessionCount = 0;
        var sessionsDir = Path.Combine(_claudeDir, "sessions");
        if (Directory.Exists(sessionsDir))
        {
            try
            {
                foreach (var f in Directory.EnumerateFiles(sessionsDir, "*.json"))
                {
                    var raw = MonitorHelpers.ReadAllTextShared(f, 32 * 1024);
                    if (string.IsNullOrWhiteSpace(raw)) continue;
                    using var doc = JsonDocument.Parse(raw);
                    var pid = (int)(MonitorHelpers.GetInt64(doc.RootElement, "pid") ?? 0);
                    if (pid > 0 && MonitorHelpers.IsPidAlive(pid))
                    {
                        liveSessionCount++;
                    }
                }
            }
            catch { /* ignore */ }
        }

        // 2. Check ~/.claude/ide/*.lock
        var liveIdeCount = 0;
        var ideDir = Path.Combine(_claudeDir, "ide");
        if (Directory.Exists(ideDir))
        {
            try
            {
                foreach (var f in Directory.EnumerateFiles(ideDir, "*.lock"))
                {
                    var raw = MonitorHelpers.ReadAllTextShared(f, 16 * 1024);
                    if (string.IsNullOrWhiteSpace(raw)) continue;
                    using var doc = JsonDocument.Parse(raw);
                    var pid = (int)(MonitorHelpers.GetInt64(doc.RootElement, "pid") ?? 0);
                    if (pid > 0 && MonitorHelpers.IsPidAlive(pid)) liveIdeCount++;
                }
            }
            catch { /* ignore */ }
        }

        snap.HasIdeBridge = liveIdeCount > 0;
        if (liveSessionCount > 0 || liveIdeCount > 0 || procRunning)
        {
            snap.Connected = true;
            snap.Activity = "idle";
            snap.ActivityLabel = "待机中";
        }

        // 3. Parse ~/.claude/projects/**/*.jsonl for real-time work state & tokens
        var projectsDir = Path.Combine(_claudeDir, "projects");
        if (Directory.Exists(projectsDir))
        {
            PollProjectTranscripts(projectsDir, snap, nowMs, DateTime.Now.Date);
        }

        // 4. Supplement today's tokens from stats-cache.json if present
        if (snap.TodayTokens == 0)
        {
            snap.TodayTokens = ReadStatsCacheTodayTokens();
        }

        return snap;
    }

    private void PollProjectTranscripts(string projectsDir, EngineSnapshot snap, long nowMs, DateTime todayDate)
    {
        try
        {
            var recent = Directory.EnumerateFiles(projectsDir, "*.jsonl", SearchOption.AllDirectories)
                .Select(p =>
                {
                    try { return new FileInfo(p); } catch { return null; }
                })
                .Where(fi => fi != null && (nowMs - new DateTimeOffset(fi.LastWriteTimeUtc, TimeSpan.Zero).ToUnixTimeMilliseconds()) < 24 * 3600 * 1000L)
                .OrderByDescending(fi => fi!.LastWriteTimeUtc)
                .Take(5)
                .ToList();

            if (recent.Count == 0)
            {
                _baselinePrimed = true;
                return;
            }

            snap.SourceDetail = "~/.claude/projects";

            int running = 0;
            string? bestActivity = null;
            string? bestTool = null;
            string? bestTitle = null;
            string? latestModel = null;
            long todayTokens = 0;
            long lastTurnTokens = 0;
            long latestMs = 0;

            foreach (var file in recent)
            {
                if (file == null) continue;
                var fileMs = new DateTimeOffset(file.LastWriteTimeUtc, TimeSpan.Zero).ToUnixTimeMilliseconds();
                var ageMs = nowMs - fileMs;
                var lines = MonitorHelpers.ReadTailLinesShared(file.FullName, 192 * 1024);
                if (lines.Count == 0) continue;

                string? lastType = null;
                string? lastStopReason = null;
                string? lastTool = null;
                string? lastModel = null;
                string? lastUserPrompt = null;
                bool hasThinking = false;
                bool hasError = false;
                long sessionTokens = 0;
                long sessionLastTokens = 0;
                string? lastMsgId = null;

                foreach (var line in lines)
                {
                    try
                    {
                        using var doc = JsonDocument.Parse(line);
                        var root = doc.RootElement;
                        var type = MonitorHelpers.GetString(root, "type");
                        if (!string.IsNullOrEmpty(type)) lastType = type;

                        if (MonitorHelpers.GetBool(root, "isApiErrorMessage") == true)
                            hasError = true;

                        if (type == "user" && root.TryGetProperty("message", out var uMsg))
                        {
                            hasError = false;
                            lastStopReason = null;
                            lastMsgId = null;
                            hasThinking = false;
                            lastTool = null;
                            if (uMsg.ValueKind == JsonValueKind.Object && uMsg.TryGetProperty("content", out var uc) && uc.ValueKind == JsonValueKind.String)
                            {
                                var txt = uc.GetString()?.Trim();
                                if (!string.IsNullOrEmpty(txt))
                                    lastUserPrompt = txt.Length > 36 ? txt[..36] + "…" : txt;
                            }
                        }
                        else if (type == "assistant" && root.TryGetProperty("message", out var aMsg) && aMsg.ValueKind == JsonValueKind.Object)
                        {
                            lastModel = MonitorHelpers.GetString(aMsg, "model") ?? lastModel;
                            lastStopReason = MonitorHelpers.GetString(aMsg, "stop_reason");
                            lastMsgId = MonitorHelpers.GetString(aMsg, "id") ?? lastMsgId;

                            if (aMsg.TryGetProperty("usage", out var usage) && usage.ValueKind == JsonValueKind.Object)
                            {
                                var inp = MonitorHelpers.GetInt64(usage, "input_tokens") ?? 0;
                                var outp = MonitorHelpers.GetInt64(usage, "output_tokens") ?? 0;
                                var cw = MonitorHelpers.GetInt64(usage, "cache_creation_input_tokens") ?? 0;
                                var cr = MonitorHelpers.GetInt64(usage, "cache_read_input_tokens") ?? 0;
                                var tot = inp + outp + cw + cr;
                                if (tot > 0)
                                {
                                    sessionTokens += tot;
                                    sessionLastTokens = tot;
                                }
                            }

                            if (aMsg.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.Array)
                            {
                                hasThinking = false;
                                foreach (var block in content.EnumerateArray())
                                {
                                    var bt = MonitorHelpers.GetString(block, "type");
                                    if (bt == "thinking") hasThinking = true;
                                    else if (bt == "tool_use")
                                    {
                                        lastTool = MonitorHelpers.GetString(block, "name") ?? lastTool;
                                    }
                                }
                            }
                        }
                    }
                    catch { /* skip */ }
                }

                if (file.LastWriteTime.Date == todayDate)
                    todayTokens += sessionTokens;

                if (fileMs > latestMs)
                {
                    latestMs = fileMs;
                    latestModel = lastModel ?? latestModel;
                    if (!string.IsNullOrEmpty(lastUserPrompt)) bestTitle = lastUserPrompt;
                    if (sessionLastTokens > 0) lastTurnTokens = sessionLastTokens;
                }

                // Structural active detection:
                // - end_turn finishes immediately (no artificial delay)
                // - user / progress / tool_use / streaming assistant (stop_reason=null) stays active up to 5m
                var isInProgressStep = lastType == "user"
                    || lastType == "progress"
                    || lastStopReason == "tool_use"
                    || (lastType == "assistant" && string.IsNullOrEmpty(lastStopReason));
                var isActive = lastStopReason != "end_turn"
                    && (isInProgressStep ? ageMs < 5 * 60 * 1000L : ageMs < 15_000);

                if (isActive)
                {
                    running++;
                    snap.Connected = true;
                    snap.ActiveSessionPrefixes.Add($"claude:{Path.GetFileNameWithoutExtension(file.Name)}:");
                    string act;
                    if (hasError) act = "error";
                    else if (lastStopReason == "tool_use" && !string.IsNullOrEmpty(lastTool))
                        act = MonitorHelpers.ClassifyTool(lastTool);
                    else if (hasThinking || lastType == "user")
                        act = "thinking";
                    else if (sessionLastTokens > 150_000)
                        act = "eating_token";
                    else
                        act = "writing";

                    if (bestActivity == null || MonitorHelpers.ActivityPriority(act) > MonitorHelpers.ActivityPriority(bestActivity))
                    {
                        bestActivity = act;
                        bestTool = lastTool;
                        if (!string.IsNullOrEmpty(lastUserPrompt)) bestTitle = lastUserPrompt;
                    }
                }
                else if (lastStopReason == "end_turn" && !string.IsNullOrEmpty(lastMsgId))
                {
                    var key = $"{Path.GetFileNameWithoutExtension(file.Name)}:{lastMsgId}";
                    if (_baselinePrimed && _seenFinishedSessions.Add(key) && ageMs < 10 * 60 * 1000L)
                    {
                        snap.PendingTasks.Add(new PendingTaskItem
                        {
                            Id = $"claude:{key}",
                            EngineId = EngineId,
                            EngineName = snap.Name,
                            Title = lastUserPrompt ?? "Claude Code 任务完成",
                            CompletedAtMs = fileMs,
                            Ok = !hasError,
                        });
                    }
                    else if (!_baselinePrimed)
                    {
                        _seenFinishedSessions.Add(key);
                    }
                }
            }

            _baselinePrimed = true;
            snap.TodayTokens = todayTokens;
            snap.LastTurnTokens = lastTurnTokens;
            snap.Model = latestModel ?? snap.Model;
            snap.CurrentTitle = bestTitle ?? snap.CurrentTitle;
            snap.LastActivityAtMs = latestMs;
            snap.RunningCount = running;
            snap.CurrentTool = bestTool;

            if (running > 0)
            {
                snap.Activity = bestActivity ?? "thinking";
                snap.WaitingForUser = snap.Activity == "waiting";
                snap.ActivityLabel = MonitorHelpers.ActivityLabel(snap.Activity);
            }
            else if (snap.PendingTasks.Count > 0)
            {
                snap.Activity = "celebrate";
                snap.ActivityLabel = MonitorHelpers.ActivityLabel("celebrate");
            }
        }
        catch { /* ignore */ }
    }

    private long ReadStatsCacheTodayTokens()
    {
        try
        {
            var statsPath = Path.Combine(_claudeDir, "stats-cache.json");
            if (!File.Exists(statsPath)) return 0;
            var raw = MonitorHelpers.ReadAllTextShared(statsPath, 256 * 1024);
            if (string.IsNullOrWhiteSpace(raw)) return 0;
            using var doc = JsonDocument.Parse(raw);
            var todayStr = DateTime.Now.ToString("yyyy-MM-dd");
            if (doc.RootElement.TryGetProperty("dailyModelTokens", out var arr) && arr.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in arr.EnumerateArray())
                {
                    if (MonitorHelpers.GetString(item, "date") == todayStr &&
                        item.TryGetProperty("tokensByModel", out var byModel) &&
                        byModel.ValueKind == JsonValueKind.Object)
                    {
                        long sum = 0;
                        foreach (var prop in byModel.EnumerateObject())
                        {
                            if (prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetInt64(out var n))
                                sum += n;
                        }
                        return sum;
                    }
                }
            }
        }
        catch { /* ignore */ }
        return 0;
    }
}
