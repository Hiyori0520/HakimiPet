using System.Diagnostics;
using HakimiPet.Host.Services;

namespace HakimiPet.Host.Monitors;

/// <summary>
/// Central multi-engine telemetry orchestrator.
/// Polls Antigravity, Codex, Claude Code, DeepSeek Harness (DSH), GitHub Copilot, and Local HTTP Hooks in parallel,
/// fuses states, detects discrete transition events, tracks unread completed tasks, and publishes snapshots.
/// </summary>
public sealed class AgentMonitorHub : IDisposable
{
    private sealed class EngineTrackState
    {
        public bool WasWorking;
        public bool WasWaiting;
        public int? LastQuotaTier;
        public double? LastLimitingQuota;
        public bool ResetSoonNotified;
        public long LastHighTokenAlertMs;
    }

    private enum ForegroundMatchKind
    {
        None,
        Host,
        Dedicated,
    }

    private readonly record struct ForegroundSample(
        string? ProcName,
        long IdleMs,
        bool AgyDesktopRunning,
        bool CodexDesktopRunning,
        bool DshDesktopRunning);

    private static readonly HashSet<string> IgnoredForegroundProcesses = new(StringComparer.OrdinalIgnoreCase)
    {
        "explorer",
        "ShellExperienceHost",
        "SearchHost",
        "StartMenuExperienceHost",
        "LockApp",
        "LogonUI",
        "HakimiPet",
        "dwm",
        "Idle",
        "System",
    };

    private static readonly HashSet<string> TerminalHostProcesses = new(StringComparer.OrdinalIgnoreCase)
    {
        "WindowsTerminal",
        "wt",
        "pwsh",
        "powershell",
        "cmd",
        "wezterm-gui",
        "alacritty",
        "kitty",
        "Tabby",
        "Hyper",
        "mintty",
        "ConEmu64",
        "ConEmu",
    };

    private static readonly HashSet<string> IdeHostProcesses = new(StringComparer.OrdinalIgnoreCase)
    {
        "Code",
        "Code - Insiders",
        "Cursor",
        "Windsurf",
        "Trae",
        "Kiro",
        "Zed",
        "idea64",
        "pycharm64",
        "webstorm64",
        "rider64",
        "goland64",
        "clion64",
        "devenv",
    };

    private const long DedicatedMinVisibleMs = 4_000;
    private const long DedicatedDwellMs = 3_500;
    private const long DedicatedMaxIdleMs = 30_000;
    private const long HostMinVisibleMs = 5_000;
    private const long HostDwellMs = 5_000;
    private const long HostMaxIdleMs = 25_000;

    private readonly List<IAgentMonitor> _monitors;
    private readonly AgentHookServer _hookServer;
    private readonly object _sync = new();
    private readonly Dictionary<string, EngineTrackState> _trackers = new(StringComparer.OrdinalIgnoreCase);
    private readonly List<PendingTaskItem> _pendingTasks = new();
    private readonly HashSet<string> _dismissedTaskIds = new(StringComparer.OrdinalIgnoreCase);
    private readonly Queue<MonitorEvent> _pendingHookEvents = new();

    private sealed record FgProcCache(uint Pid, string Name);

    private CancellationTokenSource? _cts;
    private Task? _pollTask;
    private MultiEngineHubSnapshot? _latestSnapshot;
    private string? _pinnedEngineId;
    private volatile FgProcCache? _fgProcCache;
    private string? _lastFgProc;
    private long _fgSwitchWindowStartMs;
    private long _lastPollMs;

    public event Action<MultiEngineHubSnapshot>? SnapshotUpdated;

    public AgentMonitorHub(PetSettings settings)
    {
        _pinnedEngineId = settings.PinnedEngineId;
        _monitors = new List<IAgentMonitor>
        {
            new AntigravityMonitor(TriggerImmediatePoll),
            new CodexMonitor(settings.CodexHomePath),
            new ClaudeCodeMonitor(settings.ClaudeHomePath),
            new DshMonitor(settings.DshHomePath),
            new CopilotMonitor(),
        };

        _hookServer = new AgentHookServer(
            settings.HookPort,
            () => LatestSnapshot,
            OnHookOverlayReceived);
    }

    public MultiEngineHubSnapshot? LatestSnapshot
    {
        get { lock (_sync) return _latestSnapshot; }
    }

    public bool HookRunning => _hookServer.IsRunning;
    public int HookPort => _hookServer.Port;

    public void Start()
    {
        _hookServer.Start();
        _cts = new CancellationTokenSource();
        _pollTask = Task.Run(() => PollLoopAsync(_cts.Token));
    }

    public void SetPinnedEngine(string? engineId)
    {
        lock (_sync)
        {
            _pinnedEngineId = string.IsNullOrWhiteSpace(engineId) ? null : engineId.Trim();
        }
        TriggerImmediatePoll();
    }

    public void ClearPendingTasks(string? taskId = null)
    {
        MultiEngineHubSnapshot? immediateSnap = null;
        var clearAll = string.IsNullOrWhiteSpace(taskId);
        var clearedEmptyEngines = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        lock (_sync)
        {
            if (clearAll)
            {
                foreach (var t in _pendingTasks)
                {
                    _dismissedTaskIds.Add(t.Id);
                    clearedEmptyEngines.Add(t.EngineId);
                }
                _pendingTasks.Clear();
            }
            else
            {
                var id = taskId!;
                _dismissedTaskIds.Add(id);
                var affectedEngines = _pendingTasks
                    .Where(t => t.Id.Equals(id, StringComparison.OrdinalIgnoreCase))
                    .Select(t => t.EngineId)
                    .ToList();
                _pendingTasks.RemoveAll(t => t.Id.Equals(id, StringComparison.OrdinalIgnoreCase));
                foreach (var eid in affectedEngines)
                {
                    if (!_pendingTasks.Any(t => t.EngineId.Equals(eid, StringComparison.OrdinalIgnoreCase)))
                    {
                        clearedEmptyEngines.Add(eid);
                    }
                }
            }

            if (_latestSnapshot != null)
            {
                var clonedEngines = new List<EngineSnapshot>(_latestSnapshot.Engines.Count);
                foreach (var eng in _latestSnapshot.Engines)
                {
                    var copy = eng.ShallowClone();
                    copy.PendingTasks = _pendingTasks
                        .Where(p => p.EngineId.Equals(copy.Id, StringComparison.OrdinalIgnoreCase))
                        .ToList();
                    if (copy.Activity == "celebrate" && copy.PendingTasks.Count == 0 &&
                        (clearAll || clearedEmptyEngines.Contains(copy.Id)))
                    {
                        copy.Activity = copy.Connected ? "idle" : "offline";
                        copy.ActivityLabel = MonitorHelpers.ActivityLabel(copy.Activity);
                    }
                    clonedEngines.Add(copy);
                }

                var detectedEngines = clonedEngines.Where(e => e.Detected).ToList();
                var topWorkEngine = detectedEngines
                    .OrderByDescending(e => MonitorHelpers.ActivityPriority(e.Activity))
                    .ThenByDescending(e => e.LastActivityAtMs)
                    .FirstOrDefault();

                var aggregateActivity = topWorkEngine != null && MonitorHelpers.ActivityPriority(topWorkEngine.Activity) > 10
                    ? topWorkEngine.Activity
                    : (_pendingTasks.Count > 0 ? "celebrate" : "idle");

                immediateSnap = new MultiEngineHubSnapshot
                {
                    UpdatedAtMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                    ActiveEngineId = _latestSnapshot.ActiveEngineId,
                    PinnedEngineId = _latestSnapshot.PinnedEngineId,
                    AggregateActivity = aggregateActivity,
                    AggregateActivityLabel = MonitorHelpers.ActivityLabel(aggregateActivity),
                    TotalRunning = _latestSnapshot.TotalRunning,
                    TotalSubagents = _latestSnapshot.TotalSubagents,
                    TotalPending = _pendingTasks.Count,
                    LowestQuota = _latestSnapshot.LowestQuota,
                    LowestQuotaTier = _latestSnapshot.LowestQuotaTier,
                    HookPort = _latestSnapshot.HookPort,
                    HookRunning = _latestSnapshot.HookRunning,
                    Engines = clonedEngines,
                    PendingTasks = _pendingTasks.OrderByDescending(t => t.CompletedAtMs).Take(10).ToList(),
                    Events = new List<MonitorEvent>(),
                };
                _latestSnapshot = immediateSnap;
            }
        }

        foreach (var monitor in _monitors)
        {
            try { monitor.ClearPendingTasks(taskId); } catch { /* ignore */ }
        }

        if (clearAll)
        {
            _hookServer.ClearCelebrateOverlays();
        }
        else
        {
            foreach (var eid in clearedEmptyEngines)
            {
                _hookServer.ClearCelebrateOverlays(eid);
            }
        }

        if (immediateSnap != null)
        {
            SnapshotUpdated?.Invoke(immediateSnap);
        }
        else
        {
            TriggerImmediatePoll();
        }
    }

    public void TriggerImmediatePoll()
    {
        Task.Run(() =>
        {
            try { PollOnce(); } catch { /* ignore */ }
        });
    }

    /// <summary>
    /// Force real-time quota & telemetry refresh across all monitors (including asking sidecars to
    /// re-fetch live API quota immediately) with quick follow-up polls to capture the fresh response.
    /// </summary>
    public void ForceRefreshAll()
    {
        foreach (var monitor in _monitors)
        {
            try { monitor.RequestLiveRefresh(force: true); } catch { /* ignore */ }
        }

        Task.Run(async () =>
        {
            try { PollOnce(); } catch { /* ignore */ }
            try
            {
                await Task.Delay(1800);
                PollOnce();
                await Task.Delay(1800);
                PollOnce();
            }
            catch { /* ignore */ }
        });
    }

    private void OnHookOverlayReceived(HookEngineOverlay overlay, MonitorEvent? evt)
    {
        lock (_sync)
        {
            if (evt != null) _pendingHookEvents.Enqueue(evt);
        }
        TriggerImmediatePoll();
    }

    private async Task PollLoopAsync(CancellationToken ct)
    {
        // Initial fast poll right after startup
        try { PollOnce(); } catch { /* ignore */ }

        while (!ct.IsCancellationRequested)
        {
            try
            {
                var snap = LatestSnapshot;
                var delayMs = (snap != null && (snap.TotalRunning > 0 || snap.TotalSubagents > 0))
                    ? 1800
                    : (snap != null && snap.TotalPending > 0 ? 2000 : 3200);
                await Task.Delay(delayMs, ct);
                PollOnce();
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch
            {
                // Keep monitoring resilient
            }
        }
    }

    public MultiEngineHubSnapshot PollOnce()
    {
        var now = DateTimeOffset.UtcNow;
        var nowMs = now.ToUnixTimeMilliseconds();

        // Poll all registered file/process monitors in parallel
        var tasks = _monitors.Select(m => Task.Run(() =>
        {
            try
            {
                return m.Poll(now);
            }
            catch
            {
                return new EngineSnapshot
                {
                    Id = m.EngineId,
                    Name = m.EngineId,
                    ShortName = m.EngineId,
                    Detected = false,
                    UpdatedAtMs = nowMs,
                };
            }
        })).ToArray();

        Task.WaitAll(tasks);
        var engines = tasks.Select(t => t.Result).ToList();

        // Merge live HTTP hook overlays (either upgrading an existing engine or appending a new custom engine!)
        var overlays = _hookServer.GetActiveOverlays(nowMs);
        foreach (var ov in overlays)
        {
            var existing = engines.FirstOrDefault(e => e.Id.Equals(ov.EngineId, StringComparison.OrdinalIgnoreCase));
            if (existing != null)
            {
                existing.Detected = true;
                existing.Connected = true;
                if (MonitorHelpers.ActivityPriority(ov.Activity) >= MonitorHelpers.ActivityPriority(existing.Activity)
                    || ov.Activity is "celebrate" or "waiting" or "error")
                {
                    existing.Activity = ov.Activity;
                    existing.ActivityLabel = MonitorHelpers.ActivityLabel(ov.Activity);
                    existing.WaitingForUser = ov.WaitingForUser;
                    if (!string.IsNullOrEmpty(ov.Tool)) existing.CurrentTool = ov.Tool;
                    if (!string.IsNullOrEmpty(ov.Title)) existing.CurrentTitle = ov.Title;
                    if (!string.IsNullOrEmpty(ov.Model)) existing.Model = ov.Model;
                    if (MonitorHelpers.IsWorkingActivity(ov.Activity))
                        existing.RunningCount = Math.Max(1, existing.RunningCount);
                }
                if (ov.Remaining.HasValue)
                {
                    existing.LimitingQuota = ov.Remaining.Value;
                    existing.QuotaTier = MonitorHelpers.ComputeQuotaTier(ov.Remaining.Value);
                    if (existing.PrimaryQuota == null)
                    {
                        var b = new QuotaBucketSnapshot
                        {
                            Id = $"{ov.EngineId}-hook",
                            Group = existing.Name,
                            Window = "quota",
                            Label = "额度",
                            Remaining = ov.Remaining.Value,
                            ResetAtMs = ov.ResetAtMs,
                        };
                        existing.PrimaryQuota = b;
                        existing.Buckets.Add(b);
                    }
                }
                if (ov.Tokens.HasValue && ov.Tokens.Value > 0)
                {
                    existing.TodayTokens = Math.Max(existing.TodayTokens, ov.Tokens.Value);
                }
                existing.LastActivityAtMs = Math.Max(existing.LastActivityAtMs, ov.ReceivedAtMs);
                existing.SourceDetail = $"{existing.SourceDetail} + Hook";
            }
            else
            {
                var hookSnap = new EngineSnapshot
                {
                    Id = ov.EngineId,
                    Name = ov.EngineName,
                    ShortName = ov.ShortName,
                    AccentColor = ov.AccentColor,
                    Detected = true,
                    Connected = true,
                    Activity = ov.Activity,
                    ActivityLabel = MonitorHelpers.ActivityLabel(ov.Activity),
                    RunningCount = MonitorHelpers.IsWorkingActivity(ov.Activity) ? 1 : 0,
                    WaitingForUser = ov.WaitingForUser,
                    CurrentTool = ov.Tool,
                    CurrentTitle = ov.Title,
                    Model = ov.Model,
                    TodayTokens = ov.Tokens ?? 0,
                    LimitingQuota = ov.Remaining,
                    QuotaTier = MonitorHelpers.ComputeQuotaTier(ov.Remaining),
                    LastActivityAtMs = ov.ReceivedAtMs,
                    UpdatedAtMs = nowMs,
                    SourceDetail = "HTTP Hook",
                };
                if (ov.Remaining.HasValue)
                {
                    var b = new QuotaBucketSnapshot
                    {
                        Id = $"{ov.EngineId}-hook",
                        Group = ov.EngineName,
                        Window = "quota",
                        Label = "额度",
                        Remaining = ov.Remaining.Value,
                        ResetAtMs = ov.ResetAtMs,
                    };
                    hookSnap.PrimaryQuota = b;
                    hookSnap.Buckets.Add(b);
                }
                engines.Add(hookSnap);
            }
        }

        bool hasAnyPending;
        lock (_sync)
        {
            hasAnyPending = _pendingTasks.Count > 0 || _pendingHookEvents.Count > 0;
        }
        if (!hasAnyPending)
        {
            hasAnyPending = engines.Any(e => e.PendingTasks.Count > 0);
        }
        var fgSample = SampleForegroundWindow(checkDesktopHosts: hasAnyPending);

        var events = new List<MonitorEvent>();
        var clearedMonitorTaskIds = new List<string>();
        var clearedCelebrateEngines = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        MultiEngineHubSnapshot hubSnapshot;

        lock (_sync)
        {
            if (!string.Equals(fgSample.ProcName, _lastFgProc, StringComparison.OrdinalIgnoreCase))
            {
                _fgSwitchWindowStartMs = _lastPollMs > 0 ? _lastPollMs : nowMs;
                _lastFgProc = fgSample.ProcName;
            }
            _lastPollMs = nowMs;

            while (_pendingHookEvents.Count > 0)
            {
                var he = _pendingHookEvents.Dequeue();
                events.Add(he);
                if (he.Type == "turn_complete")
                {
                    AddPendingTaskLocked(new PendingTaskItem
                    {
                        Id = $"hook:{he.EngineId}:{nowMs}",
                        EngineId = he.EngineId,
                        EngineName = he.EngineName,
                        Title = he.Title ?? $"{he.EngineName} 任务完成",
                        CompletedAtMs = nowMs,
                        Ok = he.Ok,
                    }, nowMs, clearedMonitorTaskIds);
                }
            }

            foreach (var eng in engines)
            {
                // Auto-clear prior unread tasks for any session that has resumed working
                if (eng.ActiveSessionPrefixes.Count > 0)
                {
                    for (var i = _pendingTasks.Count - 1; i >= 0; i--)
                    {
                        var p = _pendingTasks[i];
                        if (!p.EngineId.Equals(eng.Id, StringComparison.OrdinalIgnoreCase)) continue;
                        if (eng.ActiveSessionPrefixes.Any(prefix => p.Id.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)))
                        {
                            _dismissedTaskIds.Add(p.Id);
                            clearedMonitorTaskIds.Add(p.Id);
                            _pendingTasks.RemoveAt(i);
                        }
                    }
                }

                // Antigravity monitor is authoritative for its own agy:* pending list: once the user
                // resumes that conversation (or clears it), drop stale agy:* items so the badge stays in sync.
                if (eng.Id.Equals("antigravity", StringComparison.OrdinalIgnoreCase))
                {
                    var liveIds = new HashSet<string>(eng.PendingTasks.Select(t => t.Id), StringComparer.OrdinalIgnoreCase);
                    _pendingTasks.RemoveAll(p =>
                        p.EngineId.Equals(eng.Id, StringComparison.OrdinalIgnoreCase) &&
                        p.Id.StartsWith("agy:", StringComparison.OrdinalIgnoreCase) &&
                        !liveIds.Contains(p.Id));
                }

                // Merge unread finished tasks reported by monitor
                var newlyAddedPending = 0;
                foreach (var task in eng.PendingTasks)
                {
                    if (AddPendingTaskLocked(task, nowMs, clearedMonitorTaskIds))
                    {
                        newlyAddedPending++;
                    }
                }

                if (!_trackers.TryGetValue(eng.Id, out var tr))
                {
                    tr = new EngineTrackState
                    {
                        WasWorking = MonitorHelpers.IsWorkingActivity(eng.Activity),
                        WasWaiting = eng.WaitingForUser,
                        LastQuotaTier = eng.QuotaTier,
                        LastLimitingQuota = eng.LimitingQuota,
                    };
                    _trackers[eng.Id] = tr;
                    continue;
                }

                var isWorking = MonitorHelpers.IsWorkingActivity(eng.Activity);

                // Waiting transition
                if (eng.WaitingForUser && !tr.WasWaiting)
                {
                    events.Add(new MonitorEvent
                    {
                        Type = "waiting_user",
                        EngineId = eng.Id,
                        EngineName = eng.Name,
                        Title = eng.CurrentTitle,
                    });
                }

                // Start / Complete transitions (skip if hook already emitted the exact transition event)
                if (!tr.WasWorking && isWorking)
                {
                    // Resuming a hook-driven engine clears its previous hook completed notifications
                    var hookPrefix = $"hook:{eng.Id}:";
                    for (var i = _pendingTasks.Count - 1; i >= 0; i--)
                    {
                        if (_pendingTasks[i].Id.StartsWith(hookPrefix, StringComparison.OrdinalIgnoreCase))
                        {
                            _dismissedTaskIds.Add(_pendingTasks[i].Id);
                            _pendingTasks.RemoveAt(i);
                        }
                    }

                    if (!events.Any(e => e.EngineId.Equals(eng.Id, StringComparison.OrdinalIgnoreCase) && e.Type == "turn_start"))
                    {
                        events.Add(new MonitorEvent
                        {
                            Type = "turn_start",
                            EngineId = eng.Id,
                            EngineName = eng.Name,
                            Title = eng.CurrentTitle,
                        });
                    }
                }
                else if (tr.WasWorking && !isWorking)
                {
                    var isErr = eng.Activity == "error";
                    var hasConfirmedCompletion = !eng.UsesStructuredCompletion
                        || newlyAddedPending > 0
                        || eng.Activity == "celebrate";
                    if (isErr || hasConfirmedCompletion)
                    {
                        var evtType = isErr ? "turn_error" : "turn_complete";
                        if (!events.Any(e => e.EngineId.Equals(eng.Id, StringComparison.OrdinalIgnoreCase) && e.Type == evtType))
                        {
                            events.Add(new MonitorEvent
                            {
                                Type = evtType,
                                EngineId = eng.Id,
                                EngineName = eng.Name,
                                Title = eng.CurrentTitle,
                                Ok = !isErr,
                            });
                        }
                    }
                }
                else if (!isWorking && newlyAddedPending > 0 && eng.UsesStructuredCompletion)
                {
                    if (!events.Any(e => e.EngineId.Equals(eng.Id, StringComparison.OrdinalIgnoreCase) && e.Type == "turn_complete"))
                    {
                        events.Add(new MonitorEvent
                        {
                            Type = "turn_complete",
                            EngineId = eng.Id,
                            EngineName = eng.Name,
                            Title = eng.CurrentTitle,
                            Ok = true,
                        });
                    }
                }

                // High token eating burst
                if (eng.Activity == "eating_token" && nowMs - tr.LastHighTokenAlertMs > 180_000)
                {
                    tr.LastHighTokenAlertMs = nowMs;
                    events.Add(new MonitorEvent
                    {
                        Type = "high_token",
                        EngineId = eng.Id,
                        EngineName = eng.Name,
                        Tokens = eng.LastTurnTokens > 0 ? eng.LastTurnTokens : eng.TodayTokens,
                    });
                }

                // Quota tier drop / refill
                if (eng.QuotaTier.HasValue && tr.LastQuotaTier.HasValue)
                {
                    if (eng.QuotaTier.Value < tr.LastQuotaTier.Value)
                    {
                        events.Add(new MonitorEvent
                        {
                            Type = "quota_drop",
                            EngineId = eng.Id,
                            EngineName = eng.Name,
                            QuotaTier = eng.QuotaTier.Value,
                            Remaining = eng.LimitingQuota,
                        });
                    }
                    else if (eng.LimitingQuota.HasValue && tr.LastLimitingQuota.HasValue &&
                             eng.LimitingQuota.Value - tr.LastLimitingQuota.Value >= 0.15)
                    {
                        events.Add(new MonitorEvent
                        {
                            Type = "quota_refilled",
                            EngineId = eng.Id,
                            EngineName = eng.Name,
                            QuotaTier = eng.QuotaTier.Value,
                            Remaining = eng.LimitingQuota,
                        });
                    }
                }

                // Reset soon (< 20 minutes and remaining < 55%)
                var soonBucket = eng.Buckets
                    .Where(b => b.ResetAtMs.HasValue && b.Remaining.HasValue && b.Remaining.Value < 0.55)
                    .Select(b => new { Bucket = b, LeftMs = b.ResetAtMs!.Value - nowMs })
                    .Where(x => x.LeftMs > 0 && x.LeftMs <= 20 * 60 * 1000L)
                    .OrderBy(x => x.LeftMs)
                    .FirstOrDefault();

                if (soonBucket != null && !tr.ResetSoonNotified)
                {
                    tr.ResetSoonNotified = true;
                    events.Add(new MonitorEvent
                    {
                        Type = "quota_reset_soon",
                        EngineId = eng.Id,
                        EngineName = eng.Name,
                        Remaining = soonBucket.Bucket.Remaining,
                        ResetInMs = soonBucket.LeftMs,
                    });
                }
                else if (soonBucket == null)
                {
                    tr.ResetSoonNotified = false;
                }

                tr.WasWorking = isWorking;
                tr.WasWaiting = eng.WaitingForUser;
                if (eng.QuotaTier.HasValue) tr.LastQuotaTier = eng.QuotaTier;
                if (eng.LimitingQuota.HasValue) tr.LastLimitingQuota = eng.LimitingQuota;
            }

            // Auto-read pending tasks after the user actively focuses & views the owning AI app window
            AutoReadViewedPendingTasksLocked(engines, fgSample, nowMs, clearedMonitorTaskIds);

            // Reflect non-dismissed tasks back onto each engine snapshot and clear stale celebrate activity
            foreach (var eng in engines)
            {
                eng.PendingTasks = _pendingTasks
                    .Where(p => p.EngineId.Equals(eng.Id, StringComparison.OrdinalIgnoreCase))
                    .ToList();
                if (eng.Activity == "celebrate" && eng.PendingTasks.Count == 0)
                {
                    eng.Activity = eng.Connected ? "idle" : "offline";
                    eng.ActivityLabel = MonitorHelpers.ActivityLabel(eng.Activity);
                    clearedCelebrateEngines.Add(eng.Id);
                }
            }

            // Pick active engine: pinned (if exists) -> highest working priority -> most recently active with quota -> first detected
            var detectedEngines = engines.Where(e => e.Detected).ToList();
            EngineSnapshot? active = null;

            if (!string.IsNullOrEmpty(_pinnedEngineId))
            {
                active = detectedEngines.FirstOrDefault(e => e.Id.Equals(_pinnedEngineId, StringComparison.OrdinalIgnoreCase));
            }
            active ??= detectedEngines
                .OrderByDescending(e => MonitorHelpers.ActivityPriority(e.Activity))
                .ThenByDescending(e => e.Connected ? 1 : 0)
                .ThenByDescending(e => e.LimitingQuota.HasValue ? 1 : 0)
                .ThenByDescending(e => e.LastActivityAtMs)
                .FirstOrDefault();

            // Aggregate activity across ALL detected engines (even if another engine is pinned in HUD)
            var topWorkEngine = detectedEngines
                .OrderByDescending(e => MonitorHelpers.ActivityPriority(e.Activity))
                .ThenByDescending(e => e.LastActivityAtMs)
                .FirstOrDefault();

            var aggregateActivity = topWorkEngine != null && MonitorHelpers.ActivityPriority(topWorkEngine.Activity) > 10
                ? topWorkEngine.Activity
                : (_pendingTasks.Count > 0 ? "celebrate" : "idle");

            var allQuotas = detectedEngines
                .Where(e => e.LimitingQuota.HasValue)
                .Select(e => e.LimitingQuota!.Value)
                .ToList();
            double? lowestQuota = allQuotas.Count > 0 ? allQuotas.Min() : null;

            hubSnapshot = new MultiEngineHubSnapshot
            {
                UpdatedAtMs = nowMs,
                ActiveEngineId = active?.Id,
                PinnedEngineId = _pinnedEngineId,
                AggregateActivity = aggregateActivity,
                AggregateActivityLabel = MonitorHelpers.ActivityLabel(aggregateActivity),
                TotalRunning = detectedEngines.Sum(e => e.RunningCount),
                TotalSubagents = detectedEngines.Sum(e => e.SubagentCount),
                TotalPending = _pendingTasks.Count,
                LowestQuota = lowestQuota,
                LowestQuotaTier = MonitorHelpers.ComputeQuotaTier(lowestQuota),
                HookPort = _hookServer.Port,
                HookRunning = _hookServer.IsRunning,
                Engines = engines,
                PendingTasks = _pendingTasks.OrderByDescending(t => t.CompletedAtMs).Take(10).ToList(),
                Events = events,
            };

            _latestSnapshot = hubSnapshot;
        }

        if (clearedMonitorTaskIds.Count > 0)
        {
            foreach (var id in clearedMonitorTaskIds)
            {
                foreach (var monitor in _monitors)
                {
                    try { monitor.ClearPendingTasks(id); } catch { /* ignore */ }
                }
            }
        }
        foreach (var eid in clearedCelebrateEngines)
        {
            _hookServer.ClearCelebrateOverlays(eid);
        }

        SnapshotUpdated?.Invoke(hubSnapshot);

        // Right after an AI turn finishes, trigger a fresh quota pull so post-turn balance updates immediately
        if (events.Any(e => e.Type is "turn_complete" or "turn_error"))
        {
            var finishedIds = events
                .Where(e => e.Type is "turn_complete" or "turn_error")
                .Select(e => e.EngineId)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            foreach (var m in _monitors)
            {
                if (finishedIds.Contains(m.EngineId))
                {
                    try { m.RequestLiveRefresh(force: true); } catch { /* ignore */ }
                }
            }
            Task.Run(async () =>
            {
                try
                {
                    await Task.Delay(2200);
                    PollOnce();
                }
                catch { /* ignore */ }
            });
        }

        return hubSnapshot;
    }

    private bool AddPendingTaskLocked(PendingTaskItem task, long nowMs, List<string> clearedMonitorTaskIds)
    {
        if (_dismissedTaskIds.Contains(task.Id)) return false;
        if (_pendingTasks.Any(p => p.Id.Equals(task.Id, StringComparison.OrdinalIgnoreCase))) return false;

        // Keep at most one unread completed notification per conversation/session
        var sessionPrefix = TryGetSessionPrefix(task.Id);
        if (sessionPrefix != null)
        {
            for (var i = _pendingTasks.Count - 1; i >= 0; i--)
            {
                var existing = _pendingTasks[i];
                if (existing.Id.StartsWith(sessionPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    _dismissedTaskIds.Add(existing.Id);
                    clearedMonitorTaskIds.Add(existing.Id);
                    _pendingTasks.RemoveAt(i);
                }
            }
        }

        task.AddedAtMs = nowMs;
        task.ViewedStartMs = 0;
        _pendingTasks.Add(task);
        if (_pendingTasks.Count > 15)
        {
            _pendingTasks.RemoveAt(0);
        }
        return true;
    }

    private void AutoReadViewedPendingTasksLocked(
        List<EngineSnapshot> engines,
        ForegroundSample fg,
        long nowMs,
        List<string> clearedMonitorTaskIds)
    {
        if (_pendingTasks.Count == 0) return;

        if (string.IsNullOrEmpty(fg.ProcName))
        {
            foreach (var t in _pendingTasks) t.ViewedStartMs = 0;
            return;
        }

        var engineById = engines.ToDictionary(e => e.Id, StringComparer.OrdinalIgnoreCase);
        var lastInputMs = nowMs - fg.IdleMs;

        for (var i = _pendingTasks.Count - 1; i >= 0; i--)
        {
            var task = _pendingTasks[i];
            engineById.TryGetValue(task.EngineId, out var eng);
            var match = MatchForegroundWindow(task.EngineId, fg, eng);
            if (match == ForegroundMatchKind.None)
            {
                task.ViewedStartMs = 0;
                continue;
            }

            var minVisibleMs = match == ForegroundMatchKind.Dedicated ? DedicatedMinVisibleMs : HostMinVisibleMs;
            var dwellMs = match == ForegroundMatchKind.Dedicated ? DedicatedDwellMs : HostDwellMs;
            var maxIdleMs = match == ForegroundMatchKind.Dedicated ? DedicatedMaxIdleMs : HostMaxIdleMs;

            var hasActiveViewingInput =
                fg.IdleMs <= maxIdleMs &&
                lastInputMs >= task.CompletedAtMs &&
                lastInputMs >= _fgSwitchWindowStartMs - 150;

            if (!hasActiveViewingInput)
            {
                task.ViewedStartMs = 0;
                continue;
            }

            if (task.ViewedStartMs == 0)
            {
                task.ViewedStartMs = nowMs;
                continue;
            }

            if (nowMs - task.ViewedStartMs >= dwellMs && nowMs - task.AddedAtMs >= minVisibleMs)
            {
                _dismissedTaskIds.Add(task.Id);
                clearedMonitorTaskIds.Add(task.Id);
                _pendingTasks.RemoveAt(i);
            }
        }
    }

    private static ForegroundMatchKind MatchForegroundWindow(string engineId, ForegroundSample fg, EngineSnapshot? eng)
    {
        var proc = fg.ProcName;
        if (string.IsNullOrEmpty(proc)) return ForegroundMatchKind.None;

        var isTerminal = TerminalHostProcesses.Contains(proc);
        var isIde = IdeHostProcesses.Contains(proc);

        switch (engineId.ToLowerInvariant())
        {
            case "antigravity":
                if (proc.Equals("Antigravity", StringComparison.OrdinalIgnoreCase) ||
                    proc.Equals("agy", StringComparison.OrdinalIgnoreCase))
                    return ForegroundMatchKind.Dedicated;
                if (isTerminal && !fg.AgyDesktopRunning)
                    return ForegroundMatchKind.Host;
                return ForegroundMatchKind.None;

            case "codex":
                if (proc.Equals("Codex", StringComparison.OrdinalIgnoreCase))
                    return ForegroundMatchKind.Dedicated;
                if ((isTerminal || isIde) && !fg.CodexDesktopRunning)
                    return ForegroundMatchKind.Host;
                return ForegroundMatchKind.None;

            case "claude":
                if (proc.Equals("Claude", StringComparison.OrdinalIgnoreCase))
                    return ForegroundMatchKind.Dedicated;
                if (isTerminal)
                    return ForegroundMatchKind.Host;
                if (isIde && eng?.HasIdeBridge == true)
                    return ForegroundMatchKind.Host;
                return ForegroundMatchKind.None;

            case "dsh":
                if (proc.Equals("dsh", StringComparison.OrdinalIgnoreCase) ||
                    proc.Equals("dsh-desktop", StringComparison.OrdinalIgnoreCase) ||
                    proc.Equals("deepseek-harness", StringComparison.OrdinalIgnoreCase) ||
                    proc.Equals("DeepSeek Harness", StringComparison.OrdinalIgnoreCase))
                    return ForegroundMatchKind.Dedicated;
                if (isTerminal && !fg.DshDesktopRunning)
                    return ForegroundMatchKind.Host;
                return ForegroundMatchKind.None;

            case "copilot":
                if (proc.Equals("copilot", StringComparison.OrdinalIgnoreCase))
                    return ForegroundMatchKind.Dedicated;
                if (isTerminal)
                    return ForegroundMatchKind.Host;
                return ForegroundMatchKind.None;

            default:
                return ForegroundMatchKind.None;
        }
    }

    private ForegroundSample SampleForegroundWindow(bool checkDesktopHosts)
    {
        string? procName = null;
        try
        {
            var fgHwnd = Win32.GetForegroundWindow();
            if (fgHwnd != IntPtr.Zero && !Win32.IsIconic(fgHwnd))
            {
                Win32.GetWindowThreadProcessId(fgHwnd, out var pid);
                if (pid > 0 && pid != (uint)Environment.ProcessId)
                {
                    var resolved = ResolveForegroundProcessName(pid);
                    if (!string.IsNullOrEmpty(resolved) && !IgnoredForegroundProcesses.Contains(resolved))
                    {
                        procName = resolved;
                    }
                }
            }
        }
        catch { /* ignore transient Win32 errors */ }

        var idleMs = (long)Math.Max(0, Win32.GetSystemIdleSeconds() * 1000.0);
        var isHost = procName != null &&
            (TerminalHostProcesses.Contains(procName) || IdeHostProcesses.Contains(procName));

        if (!checkDesktopHosts || !isHost)
        {
            return new ForegroundSample(procName, idleMs, false, false, false);
        }

        return new ForegroundSample(
            procName,
            idleMs,
            AgyLifecycleService.IsAntigravityDesktopRunning(),
            HasProcessWithMainWindow("Codex"),
            HasProcessWithMainWindow("dsh-desktop", "deepseek-harness", "DeepSeek Harness"));
    }

    private string? ResolveForegroundProcessName(uint pid)
    {
        if (pid == 0) return null;
        var cached = _fgProcCache;
        if (cached != null && cached.Pid == pid) return cached.Name;
        try
        {
            using var proc = Process.GetProcessById((int)pid);
            var name = proc.ProcessName;
            _fgProcCache = new FgProcCache(pid, name);
            return name;
        }
        catch
        {
            return null;
        }
    }

    private static bool HasProcessWithMainWindow(params string[] names)
    {
        foreach (var name in names)
        {
            Process[]? procs = null;
            try
            {
                procs = Process.GetProcessesByName(name);
                foreach (var p in procs)
                {
                    try
                    {
                        if (p.MainWindowHandle != IntPtr.Zero) return true;
                    }
                    catch { /* ignore */ }
                }
            }
            catch { /* ignore */ }
            finally
            {
                if (procs != null)
                {
                    foreach (var p in procs)
                    {
                        try { p.Dispose(); } catch { }
                    }
                }
            }
        }
        return false;
    }

    private static string? TryGetSessionPrefix(string taskId)
    {
        var i1 = taskId.IndexOf(':');
        if (i1 <= 0) return null;
        var ns = taskId.AsSpan(0, i1);
        if (!ns.Equals("agy", StringComparison.OrdinalIgnoreCase) &&
            !ns.Equals("codex", StringComparison.OrdinalIgnoreCase) &&
            !ns.Equals("claude", StringComparison.OrdinalIgnoreCase) &&
            !ns.Equals("dsh", StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }
        var i2 = taskId.IndexOf(':', i1 + 1);
        return i2 > i1 + 1 ? taskId[..(i2 + 1)] : null;
    }

    public void Dispose()
    {
        try { _cts?.Cancel(); } catch { }
        _hookServer.Dispose();
        try { _cts?.Dispose(); } catch { }
    }
}
