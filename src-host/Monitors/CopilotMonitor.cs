using System.IO;
using System.Text.RegularExpressions;

namespace HakimiPet.Host.Monitors;

/// <summary>
/// Read-only GitHub Copilot CLI monitor (~/.copilot).
/// Watches session-state PID locks, log write freshness, and running copilot processes.
/// </summary>
public sealed class CopilotMonitor : IAgentMonitor
{
    public string EngineId => "copilot";

    private static readonly Regex LockPidRegex = new(@"inuse\.(\d+)\.(?:lock|hold)$", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private readonly string _copilotDir;

    public CopilotMonitor()
    {
        var userHome = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        _copilotDir = Path.Combine(userHome, ".copilot");
    }

    public EngineSnapshot Poll(DateTimeOffset now)
    {
        var nowMs = now.ToUnixTimeMilliseconds();
        var detected = Directory.Exists(_copilotDir);
        var procRunning = MonitorHelpers.IsProcessRunningAny("copilot");

        var snap = new EngineSnapshot
        {
            Id = EngineId,
            Name = "GitHub Copilot",
            ShortName = "Copilot",
            AccentColor = "#6366f1",
            Detected = detected || procRunning,
            Connected = procRunning,
            Activity = procRunning ? "idle" : "offline",
            ActivityLabel = procRunning ? "待机中" : "未运行",
            UpdatedAtMs = nowMs,
            SourceDetail = "~/.copilot",
        };

        if (!snap.Detected) return snap;

        int liveSessions = 0;
        long latestActivityMs = 0;

        var stateDir = Path.Combine(_copilotDir, "session-state");
        if (Directory.Exists(stateDir))
        {
            try
            {
                foreach (var file in Directory.EnumerateFiles(stateDir, "inuse.*", SearchOption.AllDirectories))
                {
                    var m = LockPidRegex.Match(Path.GetFileName(file));
                    if (m.Success && int.TryParse(m.Groups[1].Value, out var pid) && MonitorHelpers.IsPidAlive(pid))
                    {
                        liveSessions++;
                        var ms = new DateTimeOffset(File.GetLastWriteTimeUtc(file), TimeSpan.Zero).ToUnixTimeMilliseconds();
                        if (ms > latestActivityMs) latestActivityMs = ms;
                    }
                }
            }
            catch { /* ignore */ }
        }

        var logsDir = Path.Combine(_copilotDir, "logs");
        bool recentLogWrite = false;
        if (Directory.Exists(logsDir))
        {
            try
            {
                var latestLog = Directory.EnumerateFiles(logsDir, "process-*.log")
                    .Select(p =>
                    {
                        try { return new FileInfo(p); } catch { return null; }
                    })
                    .Where(fi => fi != null)
                    .OrderByDescending(fi => fi!.LastWriteTimeUtc)
                    .FirstOrDefault();

                if (latestLog != null)
                {
                    var ms = new DateTimeOffset(latestLog.LastWriteTimeUtc, TimeSpan.Zero).ToUnixTimeMilliseconds();
                    if (ms > latestActivityMs) latestActivityMs = ms;
                    if (nowMs - ms < 10_000) recentLogWrite = true;
                }
            }
            catch { /* ignore */ }
        }

        snap.LastActivityAtMs = latestActivityMs;

        if (liveSessions > 0 || procRunning)
        {
            snap.Connected = true;
            if (recentLogWrite)
            {
                snap.RunningCount = Math.Max(1, liveSessions);
                snap.Activity = "thinking";
            }
            else
            {
                snap.Activity = "idle";
            }
        }
        else
        {
            snap.Activity = "offline";
        }
        snap.ActivityLabel = MonitorHelpers.ActivityLabel(snap.Activity);
        return snap;
    }
}
