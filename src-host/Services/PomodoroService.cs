using System.IO;
using System.Media;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace HakimiPet.Host.Services;

public sealed class FocusStatsFile
{
    [JsonPropertyName("day")]
    public string Day { get; set; } = DateTime.Now.ToString("yyyy-MM-dd");

    [JsonPropertyName("completed")]
    public int Completed { get; set; }

    [JsonPropertyName("focusMinutes")]
    public int FocusMinutes { get; set; }
}

public sealed class PomodoroSnapshot
{
    [JsonPropertyName("phase")]
    public string Phase { get; set; } = "idle"; // "idle" | "focus" | "break" | "long_break"

    [JsonPropertyName("running")]
    public bool Running { get; set; }

    [JsonPropertyName("paused")]
    public bool Paused { get; set; }

    [JsonPropertyName("remainingSeconds")]
    public int RemainingSeconds { get; set; }

    [JsonPropertyName("totalSeconds")]
    public int TotalSeconds { get; set; }

    [JsonPropertyName("cycleCount")]
    public int CycleCount { get; set; }

    [JsonPropertyName("todayCompleted")]
    public int TodayCompleted { get; set; }

    [JsonPropertyName("todayFocusMinutes")]
    public int TodayFocusMinutes { get; set; }
}

/// <summary>
/// Host-resident Pomodoro focus timer so countdowns keep running accurately even while PanelWindow is closed.
/// </summary>
public sealed class PomodoroService : IDisposable
{
    private static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = true };

    private readonly PetSettings _settings;
    private readonly string _statsPath;
    private readonly object _sync = new();

    private FocusStatsFile _stats;
    private System.Threading.Timer? _timer;
    private string _phase = "idle";
    private bool _running;
    private bool _paused;
    private int _remainingSec;
    private int _totalSec;
    private int _cycleCount;

    public event Action<PomodoroSnapshot, string?>? StateChanged; // (snapshot, eventType: "focus_start"|"focus_done"|"break_done"|null)

    public PomodoroService(PetSettings settings, string statsPath)
    {
        _settings = settings;
        _statsPath = statsPath;
        _stats = LoadStats(statsPath);
        _totalSec = Math.Clamp(_settings.PomoFocusMinutes, 1, 120) * 60;
        _remainingSec = _totalSec;
    }

    public PomodoroSnapshot GetSnapshot()
    {
        lock (_sync)
        {
            RollDayIfNeededLocked();
            return BuildSnapshotLocked();
        }
    }

    public void Start(string? requestedPhase = null)
    {
        PomodoroSnapshot snap;
        string? evt = null;
        lock (_sync)
        {
            RollDayIfNeededLocked();
            var phase = string.IsNullOrWhiteSpace(requestedPhase)
                ? (_phase == "idle" ? "focus" : _phase)
                : requestedPhase.Trim().ToLowerInvariant();
            if (phase is not ("focus" or "break" or "long_break")) phase = "focus";

            _phase = phase;
            _totalSec = DurationForPhaseLocked(phase);
            _remainingSec = _totalSec;
            _running = true;
            _paused = false;
            EnsureTimerLocked();
            snap = BuildSnapshotLocked();
            evt = phase == "focus" ? "focus_start" : "break_start";
        }
        StateChanged?.Invoke(snap, evt);
    }

    public void Pause()
    {
        PomodoroSnapshot snap;
        lock (_sync)
        {
            if (!_running || _paused) return;
            _paused = true;
            StopTimerLocked();
            snap = BuildSnapshotLocked();
        }
        StateChanged?.Invoke(snap, null);
    }

    public void Resume()
    {
        PomodoroSnapshot snap;
        lock (_sync)
        {
            if (!_running || !_paused) return;
            _paused = false;
            EnsureTimerLocked();
            snap = BuildSnapshotLocked();
        }
        StateChanged?.Invoke(snap, null);
    }

    public void Reset()
    {
        PomodoroSnapshot snap;
        lock (_sync)
        {
            StopTimerLocked();
            _phase = "idle";
            _running = false;
            _paused = false;
            _totalSec = DurationForPhaseLocked("focus");
            _remainingSec = _totalSec;
            snap = BuildSnapshotLocked();
        }
        StateChanged?.Invoke(snap, "pomo_reset");
    }

    public void Skip()
    {
        CompleteCurrentPhase(awardCredit: false);
    }

    public void RefreshDefaultsIfIdle()
    {
        PomodoroSnapshot? snap = null;
        lock (_sync)
        {
            if (!_running && _phase == "idle")
            {
                _totalSec = DurationForPhaseLocked("focus");
                _remainingSec = _totalSec;
                snap = BuildSnapshotLocked();
            }
        }
        if (snap != null) StateChanged?.Invoke(snap, null);
    }

    private void OnTick(object? state)
    {
        bool finished = false;
        PomodoroSnapshot? snap = null;
        lock (_sync)
        {
            if (!_running || _paused) return;
            _remainingSec = Math.Max(0, _remainingSec - 1);
            if (_remainingSec <= 0)
            {
                finished = true;
            }
            else
            {
                snap = BuildSnapshotLocked();
            }
        }

        if (finished)
        {
            CompleteCurrentPhase(awardCredit: true);
        }
        else if (snap != null)
        {
            StateChanged?.Invoke(snap, null);
        }
    }

    private void CompleteCurrentPhase(bool awardCredit)
    {
        PomodoroSnapshot snap;
        string evt;
        lock (_sync)
        {
            RollDayIfNeededLocked();
            StopTimerLocked();

            if (_phase == "focus")
            {
                if (awardCredit)
                {
                    _cycleCount++;
                    _stats.Completed++;
                    _stats.FocusMinutes += Math.Max(1, _totalSec / 60);
                    SaveStatsLocked();
                }

                var nextBreak = (_cycleCount > 0 && _cycleCount % 4 == 0) ? "long_break" : "break";
                _phase = nextBreak;
                _totalSec = DurationForPhaseLocked(nextBreak);
                _remainingSec = _totalSec;
                if (_settings.PomoAutoStartBreak)
                {
                    _running = true;
                    _paused = false;
                    EnsureTimerLocked();
                }
                else
                {
                    _running = false;
                    _paused = false;
                }
                evt = "focus_done";
            }
            else
            {
                _phase = "idle";
                _running = false;
                _paused = false;
                _totalSec = DurationForPhaseLocked("focus");
                _remainingSec = _totalSec;
                evt = "break_done";
            }
            snap = BuildSnapshotLocked();
        }

        if (awardCredit)
        {
            try { SystemSounds.Asterisk.Play(); } catch { /* ignore */ }
        }
        StateChanged?.Invoke(snap, evt);
    }

    private int DurationForPhaseLocked(string phase) => phase switch
    {
        "break" => Math.Clamp(_settings.PomoBreakMinutes, 1, 30) * 60,
        "long_break" => Math.Clamp(_settings.PomoLongBreakMinutes, 5, 60) * 60,
        _ => Math.Clamp(_settings.PomoFocusMinutes, 1, 120) * 60,
    };

    private void EnsureTimerLocked()
    {
        StopTimerLocked();
        _timer = new System.Threading.Timer(OnTick, null, 1000, 1000);
    }

    private void StopTimerLocked()
    {
        _timer?.Dispose();
        _timer = null;
    }

    private PomodoroSnapshot BuildSnapshotLocked() => new()
    {
        Phase = _phase,
        Running = _running,
        Paused = _paused,
        RemainingSeconds = _remainingSec,
        TotalSeconds = _totalSec,
        CycleCount = _cycleCount,
        TodayCompleted = _stats.Completed,
        TodayFocusMinutes = _stats.FocusMinutes,
    };

    private void RollDayIfNeededLocked()
    {
        var today = DateTime.Now.ToString("yyyy-MM-dd");
        if (_stats.Day != today)
        {
            _stats.Day = today;
            _stats.Completed = 0;
            _stats.FocusMinutes = 0;
            SaveStatsLocked();
        }
    }

    private static FocusStatsFile LoadStats(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                var loaded = JsonSerializer.Deserialize<FocusStatsFile>(File.ReadAllText(path));
                if (loaded != null) return loaded;
            }
        }
        catch { /* fallback */ }
        return new FocusStatsFile();
    }

    private void SaveStatsLocked()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(_statsPath)!);
            File.WriteAllText(_statsPath, JsonSerializer.Serialize(_stats, JsonOpts));
        }
        catch { /* ignore */ }
    }

    public void Dispose()
    {
        lock (_sync) StopTimerLocked();
    }
}
