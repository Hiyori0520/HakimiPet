using System.Diagnostics;
using System.Text.Json.Serialization;
using Microsoft.Win32;

namespace HakimiPet.Host.Services;

public sealed class SystemSenseSnapshot
{
    [JsonPropertyName("enabled")]
    public bool Enabled { get; set; }

    [JsonPropertyName("fullscreenDnd")]
    public bool FullscreenDnd { get; set; }

    [JsonPropertyName("dndReason")]
    public string? DndReason { get; set; }

    [JsonPropertyName("foregroundApp")]
    public string? ForegroundApp { get; set; }

    [JsonPropertyName("foregroundCategory")]
    public string ForegroundCategory { get; set; } = "other"; // "ide" | "game" | "media" | "other"

    [JsonPropertyName("idleSeconds")]
    public int IdleSeconds { get; set; }

    [JsonPropertyName("isAfk")]
    public bool IsAfk { get; set; }

    [JsonPropertyName("activeStreakMinutes")]
    public int ActiveStreakMinutes { get; set; }

    [JsonPropertyName("sessionLocked")]
    public bool SessionLocked { get; set; }
}

public sealed class SystemSenseEvent
{
    [JsonPropertyName("type")]
    public string Type { get; set; } = ""; // "afk_enter" | "afk_return" | "sedentary_remind" | "hydration_remind" | "ide_coding" | "game_detected"

    [JsonPropertyName("app")]
    public string? App { get; set; }

    [JsonPropertyName("minutes")]
    public int Minutes { get; set; }
}

/// <summary>
/// 100% local Win32 system awareness service:
/// - Full-screen DND detection (D3D games / fullscreen video / presentation mode / user blacklist)
/// - Foreground process category (IDE / Game / Media) — only reads process name, zero titles or screenshots
/// - Keyboard/mouse idle (AFK) & startled return detection
/// - Continuous active streak tracking for gentle sedentary & hydration reminders
/// - Windows session lock / sleep pause
/// </summary>
public sealed class SystemSenseService : IDisposable
{
    private static readonly HashSet<string> ShellIgnoreProcesses = new(StringComparer.OrdinalIgnoreCase)
    {
        "explorer",
        "ShellExperienceHost",
        "SearchHost",
        "StartMenuExperienceHost",
        "LockApp",
        "HakimiPet",
        "dwm",
        "Idle",
        "System",
    };

    private static readonly HashSet<string> MediaProcesses = new(StringComparer.OrdinalIgnoreCase)
    {
        "PotPlayerMini64",
        "PotPlayerMini",
        "vlc",
        "mpv",
        "cloudmusic",
        "QQMusic",
        "Spotify",
        "Bilibili",
    };

    private readonly PetSettings _settings;
    private readonly Func<IntPtr> _selfHwndProvider;
    private readonly object _sync = new();

    private CancellationTokenSource? _cts;
    private Task? _loopTask;
    private SystemSenseSnapshot _latest = new();

    private uint _cachedPid;
    private string? _cachedProcName;
    private bool _sessionLocked;
    private bool _wasAfk;
    private int _afkPeakSeconds;
    private DateTimeOffset _activeStreakStart = DateTimeOffset.UtcNow;
    private DateTimeOffset _lastSedentaryAlert = DateTimeOffset.MinValue;
    private DateTimeOffset _lastHydrationAlert = DateTimeOffset.MinValue;
    private string _lastCategory = "other";
    private DateTimeOffset _lastCategoryAlert = DateTimeOffset.MinValue;

    public event Action<SystemSenseSnapshot, List<SystemSenseEvent>>? Updated;

    public SystemSenseSnapshot Latest
    {
        get { lock (_sync) return _latest; }
    }

    public SystemSenseService(PetSettings settings, Func<IntPtr> selfHwndProvider)
    {
        _settings = settings;
        _selfHwndProvider = selfHwndProvider;
        SystemEvents.SessionSwitch += OnSessionSwitch;
        SystemEvents.PowerModeChanged += OnPowerModeChanged;
    }

    public void Start()
    {
        if (_cts != null) return;
        _cts = new CancellationTokenSource();
        _loopTask = Task.Run(() => LoopAsync(_cts.Token));
    }

    public void ResetHealthTimers()
    {
        lock (_sync)
        {
            _activeStreakStart = DateTimeOffset.UtcNow;
            _lastSedentaryAlert = DateTimeOffset.UtcNow;
            _lastHydrationAlert = DateTimeOffset.UtcNow;
        }
    }

    private void OnSessionSwitch(object? sender, SessionSwitchEventArgs e)
    {
        lock (_sync)
        {
            if (e.Reason is SessionSwitchReason.SessionLock or SessionSwitchReason.ConsoleDisconnect)
            {
                _sessionLocked = true;
            }
            else if (e.Reason is SessionSwitchReason.SessionUnlock or SessionSwitchReason.ConsoleConnect)
            {
                _sessionLocked = false;
                _activeStreakStart = DateTimeOffset.UtcNow;
            }
        }
    }

    private void OnPowerModeChanged(object? sender, PowerModeChangedEventArgs e)
    {
        lock (_sync)
        {
            if (e.Mode == PowerModes.Suspend)
            {
                _sessionLocked = true;
            }
            else if (e.Mode == PowerModes.Resume)
            {
                _sessionLocked = false;
                _activeStreakStart = DateTimeOffset.UtcNow;
            }
        }
    }

    private async Task LoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            try
            {
                PollOnce();
            }
            catch { /* resilient */ }

            try
            {
                await Task.Delay(1500, ct);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    private void PollOnce()
    {
        var now = DateTimeOffset.UtcNow;
        var events = new List<SystemSenseEvent>();

        if (!_settings.SystemSenseEnabled)
        {
            var disabledSnap = new SystemSenseSnapshot
            {
                Enabled = false,
                FullscreenDnd = _sessionLocked,
                DndReason = _sessionLocked ? "系统已锁屏" : null,
                SessionLocked = _sessionLocked,
            };
            lock (_sync) _latest = disabledSnap;
            Updated?.Invoke(disabledSnap, events);
            return;
        }

        // 1. Foreground window & process name
        var fgHwnd = Win32.GetForegroundWindow();
        var selfHwnd = _selfHwndProvider();
        string? fgProc = null;
        if (fgHwnd != IntPtr.Zero && fgHwnd != selfHwnd)
        {
            Win32.GetWindowThreadProcessId(fgHwnd, out var pid);
            fgProc = ResolveProcessName(pid);
        }

        var ideSet = ParseNameList(_settings.IdeApps);
        var gameSet = ParseNameList(_settings.GameApps);
        var dndSet = ParseNameList(_settings.DndApps);

        var category = "other";
        if (!string.IsNullOrEmpty(fgProc))
        {
            if (ideSet.Contains(fgProc)) category = "ide";
            else if (gameSet.Contains(fgProc)) category = "game";
            else if (MediaProcesses.Contains(fgProc)) category = "media";
        }

        // 2. Full-screen / Blacklist DND detection
        var dnd = false;
        string? dndReason = null;

        if (_sessionLocked)
        {
            dnd = true;
            dndReason = "系统已锁屏";
        }
        else if (_settings.FullscreenDndEnabled)
        {
            if (!string.IsNullOrEmpty(fgProc) && dndSet.Contains(fgProc))
            {
                dnd = true;
                dndReason = $"免打扰应用 ({fgProc})";
            }
            else if (Win32.SHQueryUserNotificationState(out var qState) == 0 &&
                     qState is Win32.QUERY_USER_NOTIFICATION_STATE.QUNS_RUNNING_D3D_FULL_SCREEN
                         or Win32.QUERY_USER_NOTIFICATION_STATE.QUNS_PRESENTATION_MODE)
            {
                dnd = true;
                dndReason = qState == Win32.QUERY_USER_NOTIFICATION_STATE.QUNS_PRESENTATION_MODE
                    ? "演示全屏模式"
                    : $"全屏独占 ({fgProc ?? "全屏应用"})";
            }
            else if (fgHwnd != IntPtr.Zero &&
                     fgHwnd != selfHwnd &&
                     !string.IsNullOrEmpty(fgProc) &&
                     !ShellIgnoreProcesses.Contains(fgProc) &&
                     Win32.IsWindowCoveringMonitor(fgHwnd))
            {
                dnd = true;
                dndReason = $"全屏运行 ({fgProc})";
            }
        }

        // 3. Idle (AFK) & Return startled easter egg
        var idleSec = (int)Math.Floor(Win32.GetSystemIdleSeconds());
        var afkThresholdSec = Math.Clamp(_settings.AfkMinutes, 1, 60) * 60;
        var isAfk = _settings.AfkDetectEnabled && idleSec >= afkThresholdSec && !dnd;

        lock (_sync)
        {
            if (isAfk)
            {
                if (!_wasAfk)
                {
                    _wasAfk = true;
                    _afkPeakSeconds = idleSec;
                    events.Add(new SystemSenseEvent
                    {
                        Type = "afk_enter",
                        Minutes = Math.Max(1, idleSec / 60),
                    });
                }
                else
                {
                    _afkPeakSeconds = Math.Max(_afkPeakSeconds, idleSec);
                }

                // Taking an AFK break >= 3 minutes refreshes continuous active streak!
                if (idleSec >= 180)
                {
                    _activeStreakStart = now;
                }
            }
            else if (_wasAfk)
            {
                var awayMin = Math.Max(1, _afkPeakSeconds / 60);
                _wasAfk = false;
                _afkPeakSeconds = 0;
                _activeStreakStart = now;
                if (!dnd)
                {
                    events.Add(new SystemSenseEvent
                    {
                        Type = "afk_return",
                        Minutes = awayMin,
                    });
                }
            }

            // 4. Sedentary & Hydration reminders (only when user is actively at desk and not in DND)
            var activeStreakMin = (int)Math.Floor((now - _activeStreakStart).TotalMinutes);
            if (!isAfk && !dnd && !_sessionLocked)
            {
                var sedThreshold = Math.Clamp(_settings.SedentaryMinutes, 15, 180);
                if (_settings.SedentaryReminderEnabled &&
                    activeStreakMin >= sedThreshold &&
                    (now - _lastSedentaryAlert).TotalMinutes >= sedThreshold)
                {
                    _lastSedentaryAlert = now;
                    events.Add(new SystemSenseEvent
                    {
                        Type = "sedentary_remind",
                        Minutes = activeStreakMin,
                    });
                }

                var hydThreshold = Math.Clamp(_settings.HydrationMinutes, 15, 180);
                if (_settings.HydrationReminderEnabled &&
                    activeStreakMin >= hydThreshold &&
                    (now - _lastHydrationAlert).TotalMinutes >= hydThreshold &&
                    (now - _lastSedentaryAlert).TotalMinutes >= 3) // Avoid back-to-back collision
                {
                    _lastHydrationAlert = now;
                    events.Add(new SystemSenseEvent
                    {
                        Type = "hydration_remind",
                        Minutes = activeStreakMin,
                    });
                }

                // 5. Foreground app category transition cue (rate-limited once per 12 min)
                if (_settings.AppSenseEnabled && category != _lastCategory)
                {
                    _lastCategory = category;
                    if ((now - _lastCategoryAlert).TotalMinutes >= 12)
                    {
                        if (category == "ide")
                        {
                            _lastCategoryAlert = now;
                            events.Add(new SystemSenseEvent { Type = "ide_coding", App = fgProc });
                        }
                        else if (category == "game")
                        {
                            _lastCategoryAlert = now;
                            events.Add(new SystemSenseEvent { Type = "game_detected", App = fgProc });
                        }
                    }
                }
            }

            _latest = new SystemSenseSnapshot
            {
                Enabled = true,
                FullscreenDnd = dnd,
                DndReason = dndReason,
                ForegroundApp = _settings.AppSenseEnabled ? fgProc : null,
                ForegroundCategory = _settings.AppSenseEnabled ? category : "other",
                IdleSeconds = idleSec,
                IsAfk = isAfk,
                ActiveStreakMinutes = Math.Max(0, activeStreakMin),
                SessionLocked = _sessionLocked,
            };
        }

        Updated?.Invoke(Latest, events);
    }

    private string? ResolveProcessName(uint pid)
    {
        if (pid == 0) return null;
        if (pid == _cachedPid && _cachedProcName != null) return _cachedProcName;
        try
        {
            using var proc = Process.GetProcessById((int)pid);
            _cachedPid = pid;
            _cachedProcName = proc.ProcessName;
            return _cachedProcName;
        }
        catch
        {
            return null;
        }
    }

    private static HashSet<string> ParseNameList(string? csv)
    {
        var set = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(csv)) return set;
        foreach (var raw in csv.Split(new[] { ',', ';', '\n', '\r' }, StringSplitOptions.RemoveEmptyEntries))
        {
            var name = raw.Trim();
            if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                name = name[..^4];
            if (name.Length > 0) set.Add(name);
        }
        return set;
    }

    public void Dispose()
    {
        SystemEvents.SessionSwitch -= OnSessionSwitch;
        SystemEvents.PowerModeChanged -= OnPowerModeChanged;
        try { _cts?.Cancel(); } catch { }
        try { _cts?.Dispose(); } catch { }
    }
}
