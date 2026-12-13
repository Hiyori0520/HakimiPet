using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace HakimiPet.Host.Monitors;

public interface IAgentMonitor
{
    string EngineId { get; }
    EngineSnapshot Poll(DateTimeOffset now);
    void RequestLiveRefresh(bool force) { }
    void ClearPendingTasks(string? taskId = null) { }
}

public sealed class QuotaBucketSnapshot
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = "";

    [JsonPropertyName("group")]
    public string Group { get; set; } = "";

    [JsonPropertyName("window")]
    public string Window { get; set; } = "";

    [JsonPropertyName("label")]
    public string Label { get; set; } = "";

    [JsonPropertyName("remaining")]
    public double? Remaining { get; set; }

    [JsonPropertyName("resetAtMs")]
    public long? ResetAtMs { get; set; }

    [JsonPropertyName("burnPerHour")]
    public double? BurnPerHour { get; set; }

    [JsonPropertyName("etaMs")]
    public long? EtaMs { get; set; }
}

public sealed class PendingTaskItem
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = "";

    [JsonPropertyName("engineId")]
    public string EngineId { get; set; } = "";

    [JsonPropertyName("engineName")]
    public string EngineName { get; set; } = "";

    [JsonPropertyName("title")]
    public string Title { get; set; } = "";

    [JsonPropertyName("completedAtMs")]
    public long CompletedAtMs { get; set; }

    [JsonPropertyName("ok")]
    public bool Ok { get; set; } = true;

    [JsonIgnore]
    public long AddedAtMs { get; set; }

    [JsonIgnore]
    public long ViewedStartMs { get; set; }
}

public sealed class TokenBreakdownSnapshot
{
    [JsonPropertyName("input")]
    public long Input { get; set; }

    [JsonPropertyName("cache")]
    public long Cache { get; set; }

    [JsonPropertyName("output")]
    public long Output { get; set; }

    [JsonPropertyName("calls")]
    public int Calls { get; set; }

    [JsonPropertyName("hourly")]
    public long[]? Hourly { get; set; }
}

public sealed class EngineSnapshot
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = "";

    [JsonPropertyName("name")]
    public string Name { get; set; } = "";

    [JsonPropertyName("shortName")]
    public string ShortName { get; set; } = "";

    [JsonPropertyName("accentColor")]
    public string AccentColor { get; set; } = "#a855f7";

    [JsonPropertyName("detected")]
    public bool Detected { get; set; }

    [JsonPropertyName("connected")]
    public bool Connected { get; set; }

    [JsonPropertyName("activity")]
    public string Activity { get; set; } = "offline";

    [JsonPropertyName("activityLabel")]
    public string ActivityLabel { get; set; } = "未运行";

    [JsonPropertyName("runningCount")]
    public int RunningCount { get; set; }

    [JsonPropertyName("subagentCount")]
    public int SubagentCount { get; set; }

    [JsonPropertyName("waitingForUser")]
    public bool WaitingForUser { get; set; }

    [JsonPropertyName("currentTool")]
    public string? CurrentTool { get; set; }

    [JsonPropertyName("currentTitle")]
    public string? CurrentTitle { get; set; }

    [JsonPropertyName("model")]
    public string? Model { get; set; }

    [JsonPropertyName("plan")]
    public string? Plan { get; set; }

    [JsonPropertyName("todayTokens")]
    public long TodayTokens { get; set; }

    [JsonPropertyName("tokenBreakdown")]
    public TokenBreakdownSnapshot? TokenBreakdown { get; set; }

    [JsonPropertyName("lastTurnTokens")]
    public long LastTurnTokens { get; set; }

    [JsonPropertyName("contextUsed")]
    public long? ContextUsed { get; set; }

    [JsonPropertyName("contextWindow")]
    public long? ContextWindow { get; set; }

    [JsonPropertyName("primaryQuota")]
    public QuotaBucketSnapshot? PrimaryQuota { get; set; }

    [JsonPropertyName("secondaryQuota")]
    public QuotaBucketSnapshot? SecondaryQuota { get; set; }

    [JsonPropertyName("limitingQuota")]
    public double? LimitingQuota { get; set; }

    [JsonPropertyName("quotaTier")]
    public int? QuotaTier { get; set; }

    [JsonPropertyName("buckets")]
    public List<QuotaBucketSnapshot> Buckets { get; set; } = new();

    [JsonPropertyName("pendingTasks")]
    public List<PendingTaskItem> PendingTasks { get; set; } = new();

    [JsonPropertyName("lastActivityAtMs")]
    public long LastActivityAtMs { get; set; }

    [JsonPropertyName("updatedAtMs")]
    public long UpdatedAtMs { get; set; }

    [JsonPropertyName("quotaUpdatedAtMs")]
    public long? QuotaUpdatedAtMs { get; set; }

    [JsonPropertyName("sourceDetail")]
    public string SourceDetail { get; set; } = "";

    [JsonIgnore]
    public List<string> ActiveSessionPrefixes { get; set; } = new();

    [JsonIgnore]
    public bool HasIdeBridge { get; set; }

    [JsonIgnore]
    public bool UsesStructuredCompletion { get; set; }

    public EngineSnapshot ShallowClone() => (EngineSnapshot)MemberwiseClone();
}

public sealed class MonitorEvent
{
    [JsonPropertyName("type")]
    public string Type { get; set; } = "";

    [JsonPropertyName("engineId")]
    public string EngineId { get; set; } = "";

    [JsonPropertyName("engineName")]
    public string EngineName { get; set; } = "";

    [JsonPropertyName("title")]
    public string? Title { get; set; }

    [JsonPropertyName("quotaTier")]
    public int? QuotaTier { get; set; }

    [JsonPropertyName("remaining")]
    public double? Remaining { get; set; }

    [JsonPropertyName("resetInMs")]
    public long? ResetInMs { get; set; }

    [JsonPropertyName("tokens")]
    public long? Tokens { get; set; }

    [JsonPropertyName("bubble")]
    public string? Bubble { get; set; }

    [JsonPropertyName("ok")]
    public bool Ok { get; set; } = true;
}

public sealed class MultiEngineHubSnapshot
{
    [JsonPropertyName("updatedAtMs")]
    public long UpdatedAtMs { get; set; }

    [JsonPropertyName("activeEngineId")]
    public string? ActiveEngineId { get; set; }

    [JsonPropertyName("pinnedEngineId")]
    public string? PinnedEngineId { get; set; }

    [JsonPropertyName("aggregateActivity")]
    public string AggregateActivity { get; set; } = "idle";

    [JsonPropertyName("aggregateActivityLabel")]
    public string AggregateActivityLabel { get; set; } = "待机";

    [JsonPropertyName("totalRunning")]
    public int TotalRunning { get; set; }

    [JsonPropertyName("totalSubagents")]
    public int TotalSubagents { get; set; }

    [JsonPropertyName("totalPending")]
    public int TotalPending { get; set; }

    [JsonPropertyName("lowestQuota")]
    public double? LowestQuota { get; set; }

    [JsonPropertyName("lowestQuotaTier")]
    public int? LowestQuotaTier { get; set; }

    [JsonPropertyName("hookPort")]
    public int HookPort { get; set; }

    [JsonPropertyName("hookRunning")]
    public bool HookRunning { get; set; }

    [JsonPropertyName("engines")]
    public List<EngineSnapshot> Engines { get; set; } = new();

    [JsonPropertyName("pendingTasks")]
    public List<PendingTaskItem> PendingTasks { get; set; } = new();

    [JsonPropertyName("events")]
    public List<MonitorEvent> Events { get; set; } = new();
}

public static class MonitorHelpers
{
    public static int? ComputeQuotaTier(double? remainingFraction)
    {
        if (!remainingFraction.HasValue || double.IsNaN(remainingFraction.Value)) return null;
        var pct = Math.Clamp(remainingFraction.Value, 0.0, 1.0) * 100.0;
        if (pct <= 1.0) return 0;   // 分文不剩
        if (pct < 15.0) return 1;   // 袋空如洗
        if (pct < 35.0) return 2;   // 数金皱眉
        if (pct < 60.0) return 3;   // 钱袋如常
        if (pct < 85.0) return 4;   // 金袋叮当
        return 5;                   // 钱袋满溢
    }

    public static string ActivityLabel(string activity) => activity switch
    {
        "thinking" => "思考中",
        "reading" => "阅读检索",
        "writing" => "写代码中",
        "running" => "运行命令",
        "searching" => "搜索资料",
        "archiving" => "整理归档",
        "delegating" => "协同子代理",
        "eating_token" => "猛吃 Token",
        "waiting" => "等你确认",
        "celebrate" => "任务完成",
        "error" => "遇到异常",
        "idle" => "待机中",
        _ => "未运行",
    };

    public static int ActivityPriority(string activity) => activity switch
    {
        "waiting" => 100,
        "error" => 95,
        "eating_token" => 88,
        "writing" => 85,
        "running" => 82,
        "archiving" => 80,
        "delegating" => 78,
        "searching" => 76,
        "reading" => 74,
        "thinking" => 70,
        "celebrate" => 40,
        "idle" => 10,
        _ => 0,
    };

    public static bool IsWorkingActivity(string activity) => activity is
        "thinking" or "reading" or "writing" or "running" or "searching" or
        "archiving" or "delegating" or "eating_token" or "waiting";

    public static string ClassifyTool(string? toolName)
    {
        if (string.IsNullOrWhiteSpace(toolName)) return "thinking";
        var t = toolName.Trim().ToLowerInvariant();

        if (t is "ask_question" or "ask_permission" or "askuserquestion" or "request_user_input" or "ask_user")
            return "waiting";

        if (t is "invoke_subagent" or "define_subagent" or "manage_subagents" or "send_message" or "agent" or "task" or "swarm" or "run_workflow")
            return "delegating";

        if (t is "write_file" or "edit_file" or "write_to_file" or "replace_file_content" or "multi_replace_file_content"
            or "write" or "edit" or "multiedit" or "notebookedit" or "apply_patch" or "str_replace_editor" or "create_file"
            || t.Contains("write") || t.Contains("edit") || t.Contains("patch") || t.Contains("replace"))
            return "writing";

        if (t is "search_web" or "websearch" or "webfetch" or "read_url_content" or "open_browser_url" or "browser"
            || t.Contains("browser") || t.Contains("web") || t.Contains("fetch") || t.Contains("url"))
            return "searching";

        if (t is "read_file" or "view_file" or "view_file_outline" or "list_dir" or "find_by_name" or "grep_search"
            or "read" or "glob" or "grep" or "ls" or "find" or "code_search"
            || t.Contains("read") || t.Contains("view") || t.Contains("list") || t.Contains("grep") || t.Contains("glob") || t.Contains("search") || t.Contains("find"))
            return "reading";

        if (t is "compact" or "checkpoint" or "summarize")
            return "archiving";

        if (t is "run_command" or "bash" or "exec" or "shell" or "exec_command" or "command_status" or "terminal" or "powershell"
            || t.Contains("exec") || t.Contains("shell") || t.Contains("bash") || t.Contains("command") || t.Contains("run"))
            return "running";

        return "running";
    }

    public static string? ReadAllTextShared(string path, int maxBytes = 4 * 1024 * 1024)
    {
        try
        {
            if (!File.Exists(path)) return null;
            using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            if (fs.Length == 0) return "";
            if (fs.Length > maxBytes)
            {
                fs.Seek(-maxBytes, SeekOrigin.End);
            }
            using var sr = new StreamReader(fs, Encoding.UTF8, detectEncodingFromByteOrderMarks: true);
            return sr.ReadToEnd();
        }
        catch
        {
            return null;
        }
    }

    public static List<string> ReadTailLinesShared(string path, int tailBytes = 192 * 1024)
    {
        var result = new List<string>();
        try
        {
            if (!File.Exists(path)) return result;
            using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            if (fs.Length == 0) return result;

            var startedMid = false;
            if (fs.Length > tailBytes)
            {
                fs.Seek(-tailBytes, SeekOrigin.End);
                startedMid = true;
            }
            using var sr = new StreamReader(fs, Encoding.UTF8, detectEncodingFromByteOrderMarks: true);
            var text = sr.ReadToEnd();
            var lines = text.Split('\n');
            var start = startedMid && lines.Length > 1 ? 1 : 0;
            for (var i = start; i < lines.Length; i++)
            {
                var line = lines[i].Trim();
                if (line.Length > 0) result.Add(line);
            }
        }
        catch { /* ignore transient file race */ }
        return result;
    }

    public static bool IsProcessRunningAny(params string[] exactOrPrefixNames)
    {
        try
        {
            var procs = Process.GetProcesses();
            try
            {
                foreach (var p in procs)
                {
                    var name = p.ProcessName;
                    foreach (var target in exactOrPrefixNames)
                    {
                        if (name.Equals(target, StringComparison.OrdinalIgnoreCase) ||
                            name.StartsWith(target, StringComparison.OrdinalIgnoreCase))
                        {
                            return true;
                        }
                    }
                }
            }
            finally
            {
                foreach (var p in procs) p.Dispose();
            }
        }
        catch { /* ignore */ }
        return false;
    }

    public static bool IsPidAlive(int pid)
    {
        if (pid <= 0) return false;
        try
        {
            using var proc = Process.GetProcessById(pid);
            return !proc.HasExited;
        }
        catch
        {
            return false;
        }
    }

    public static string? GetString(JsonElement el, string prop)
    {
        if (el.ValueKind == JsonValueKind.Object && el.TryGetProperty(prop, out var v) && v.ValueKind == JsonValueKind.String)
            return v.GetString();
        return null;
    }

    public static double? GetDouble(JsonElement el, string prop)
    {
        if (el.ValueKind != JsonValueKind.Object || !el.TryGetProperty(prop, out var v)) return null;
        if (v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var d) && double.IsFinite(d)) return d;
        return null;
    }

    public static long? GetInt64(JsonElement el, string prop)
    {
        if (el.ValueKind != JsonValueKind.Object || !el.TryGetProperty(prop, out var v)) return null;
        if (v.ValueKind == JsonValueKind.Number)
        {
            if (v.TryGetInt64(out var l)) return l;
            if (v.TryGetDouble(out var d) && double.IsFinite(d)) return (long)Math.Round(d);
        }
        return null;
    }

    public static bool? GetBool(JsonElement el, string prop)
    {
        if (el.ValueKind != JsonValueKind.Object || !el.TryGetProperty(prop, out var v)) return null;
        if (v.ValueKind == JsonValueKind.True) return true;
        if (v.ValueKind == JsonValueKind.False) return false;
        return null;
    }

    public static long? ParseIsoOrEpochMs(JsonElement el, string prop)
    {
        if (el.ValueKind != JsonValueKind.Object || !el.TryGetProperty(prop, out var v)) return null;
        if (v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out var n))
        {
            return n > 10_000_000_000L ? n : n * 1000L;
        }
        if (v.ValueKind == JsonValueKind.String && DateTimeOffset.TryParse(v.GetString(), out var dto))
        {
            return dto.ToUnixTimeMilliseconds();
        }
        return null;
    }
}
