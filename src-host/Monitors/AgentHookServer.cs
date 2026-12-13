using System.Collections.Concurrent;
using System.IO;
using System.Net;
using System.Text;
using System.Text.Json;

namespace HakimiPet.Host.Monitors;

public sealed class HookEngineOverlay
{
    public string EngineId { get; set; } = "hook";
    public string EngineName { get; set; } = "External Agent";
    public string ShortName { get; set; } = "Agent";
    public string AccentColor { get; set; } = "#ec4899";
    public string Activity { get; set; } = "thinking";
    public string? Tool { get; set; }
    public string? Title { get; set; }
    public string? Model { get; set; }
    public double? Remaining { get; set; }
    public long? ResetAtMs { get; set; }
    public long? Tokens { get; set; }
    public string? Bubble { get; set; }
    public bool WaitingForUser { get; set; }
    public long ReceivedAtMs { get; set; }
    public long ExpiresAtMs { get; set; }
}

/// <summary>
/// Universal lightweight localhost HTTP Hook server (default http://127.0.0.1:27182/).
/// Supports:
/// - GET  /api/v1/health
/// - GET  /api/v1/status
/// - POST /api/v1/pet/state     (Generic hook for OpenCode, Gemini CLI, Cursor, Aider, custom scripts)
/// - POST /api/v1/claude/hook   (Native Claude Code Hooks: PreToolUse, PostToolUse, Notification, Stop, PreCompact, UserPromptSubmit)
/// - POST /api/v1/dsh/hook      (Native DeepSeek Harness plugin hook)
/// </summary>
public sealed class AgentHookServer : IDisposable
{
    private readonly int _port;
    private readonly Func<MultiEngineHubSnapshot?> _snapshotProvider;
    private readonly Action<HookEngineOverlay, MonitorEvent?> _onHookEvent;
    private readonly ConcurrentDictionary<string, HookEngineOverlay> _overlays = new(StringComparer.OrdinalIgnoreCase);

    private HttpListener? _listener;
    private CancellationTokenSource? _cts;
    private Task? _loopTask;

    public int Port => _port;
    public bool IsRunning { get; private set; }

    public AgentHookServer(
        int port,
        Func<MultiEngineHubSnapshot?> snapshotProvider,
        Action<HookEngineOverlay, MonitorEvent?> onHookEvent)
    {
        _port = port > 0 ? port : 27182;
        _snapshotProvider = snapshotProvider;
        _onHookEvent = onHookEvent;
    }

    public void Start()
    {
        if (IsRunning) return;
        try
        {
            var listener = new HttpListener();
            listener.Prefixes.Add($"http://127.0.0.1:{_port}/");
            listener.Start();
            _listener = listener;
            _cts = new CancellationTokenSource();
            IsRunning = true;
            _loopTask = Task.Run(() => ListenLoopAsync(listener, _cts.Token));
        }
        catch
        {
            // Port may be in use by another instance; gracefully keep monitors working without crashing
            IsRunning = false;
        }
    }

    public IReadOnlyList<HookEngineOverlay> GetActiveOverlays(long nowMs)
    {
        var list = new List<HookEngineOverlay>();
        foreach (var kv in _overlays)
        {
            if (kv.Value.ExpiresAtMs >= nowMs)
                list.Add(kv.Value);
            else
                _overlays.TryRemove(kv.Key, out _);
        }
        return list;
    }

    public void ClearCelebrateOverlays(string? engineId = null)
    {
        foreach (var kv in _overlays)
        {
            if (!string.Equals(kv.Value.Activity, "celebrate", StringComparison.OrdinalIgnoreCase))
                continue;
            if (!string.IsNullOrWhiteSpace(engineId) &&
                !string.Equals(kv.Key, engineId, StringComparison.OrdinalIgnoreCase))
                continue;
            _overlays.TryRemove(kv.Key, out _);
        }
    }

    private async Task ListenLoopAsync(HttpListener listener, CancellationToken ct)
    {
        while (!ct.IsCancellationRequested && listener.IsListening)
        {
            try
            {
                var ctx = await listener.GetContextAsync().WaitAsync(ct);
                _ = Task.Run(() => HandleRequestAsync(ctx), ct);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (HttpListenerException)
            {
                break;
            }
            catch
            {
                // continue serving
            }
        }
    }

    private async Task HandleRequestAsync(HttpListenerContext ctx)
    {
        var req = ctx.Request;
        var resp = ctx.Response;
        resp.Headers["Access-Control-Allow-Origin"] = "*";
        resp.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
        resp.Headers["Access-Control-Allow-Headers"] = "Content-Type";

        try
        {
            if (req.HttpMethod == "OPTIONS")
            {
                resp.StatusCode = 204;
                resp.Close();
                return;
            }

            var path = (req.Url?.AbsolutePath ?? "/").TrimEnd('/').ToLowerInvariant();
            if (req.HttpMethod == "GET" && path == "/api/v1/health")
            {
                var snap = _snapshotProvider();
                await WriteJsonAsync(resp, 200, new
                {
                    ok = true,
                    app = "HakimiPet",
                    port = _port,
                    engines = snap?.Engines.Select(e => (object)new { e.Id, e.Name, e.Detected, e.Activity }).ToArray() ?? Array.Empty<object>(),
                });
                return;
            }

            if (req.HttpMethod == "GET" && path == "/api/v1/status")
            {
                await WriteJsonAsync(resp, 200, _snapshotProvider() ?? new MultiEngineHubSnapshot());
                return;
            }

            if (req.HttpMethod == "POST")
            {
                using var reader = new StreamReader(req.InputStream, Encoding.UTF8);
                var body = await reader.ReadToEndAsync();
                if (string.IsNullOrWhiteSpace(body))
                {
                    await WriteJsonAsync(resp, 400, new { ok = false, error = "Empty body" });
                    return;
                }

                using var doc = JsonDocument.Parse(body);
                var root = doc.RootElement;

                if (path == "/api/v1/claude/hook")
                {
                    HandleClaudeHook(root);
                    await WriteJsonAsync(resp, 200, new { ok = true });
                    return;
                }

                if (path == "/api/v1/dsh/hook")
                {
                    HandleGenericHook(root, defaultEngineId: "dsh", defaultName: "DeepSeek Harness", defaultShort: "DSH", defaultColor: "#38bdf8");
                    await WriteJsonAsync(resp, 200, new { ok = true });
                    return;
                }

                if (path is "/api/v1/pet/state" or "/api/v1/pet/event" or "/api/v1/hook")
                {
                    HandleGenericHook(root, defaultEngineId: "hook", defaultName: "External Agent", defaultShort: "Hook", defaultColor: "#ec4899");
                    await WriteJsonAsync(resp, 200, new { ok = true });
                    return;
                }
            }

            await WriteJsonAsync(resp, 404, new { ok = false, error = "Not found" });
        }
        catch (Exception ex)
        {
            try
            {
                await WriteJsonAsync(resp, 400, new { ok = false, error = ex.Message });
            }
            catch { /* ignore */ }
        }
    }

    private void HandleClaudeHook(JsonElement root)
    {
        var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var hookEvent = MonitorHelpers.GetString(root, "hook_event_name")
            ?? MonitorHelpers.GetString(root, "event")
            ?? "";
        var toolName = MonitorHelpers.GetString(root, "tool_name");
        var cwd = MonitorHelpers.GetString(root, "cwd");
        var projectTitle = !string.IsNullOrEmpty(cwd) ? Path.GetFileName(cwd.TrimEnd('\\', '/')) : "Claude Code";

        var overlay = new HookEngineOverlay
        {
            EngineId = "claude",
            EngineName = "Claude Code",
            ShortName = "Claude",
            AccentColor = "#f97316",
            Tool = toolName,
            Title = projectTitle,
            ReceivedAtMs = nowMs,
            ExpiresAtMs = nowMs + 60_000,
        };

        MonitorEvent? evt = null;

        switch (hookEvent)
        {
            case "UserPromptSubmit":
                overlay.Activity = "thinking";
                evt = new MonitorEvent { Type = "turn_start", EngineId = "claude", EngineName = "Claude Code", Title = projectTitle };
                break;

            case "PreToolUse":
                overlay.Activity = MonitorHelpers.ClassifyTool(toolName);
                overlay.WaitingForUser = overlay.Activity == "waiting";
                if (overlay.WaitingForUser)
                {
                    evt = new MonitorEvent { Type = "waiting_user", EngineId = "claude", EngineName = "Claude Code", Title = projectTitle };
                }
                break;

            case "PostToolUse":
                overlay.Activity = "thinking";
                overlay.ExpiresAtMs = nowMs + 25_000;
                break;

            case "PreCompact":
                overlay.Activity = "archiving";
                evt = new MonitorEvent { Type = "compacting", EngineId = "claude", EngineName = "Claude Code", Title = projectTitle };
                break;

            case "Notification":
                var nType = MonitorHelpers.GetString(root, "notification_type") ?? "";
                var msg = MonitorHelpers.GetString(root, "message");
                if (nType.Contains("permission", StringComparison.OrdinalIgnoreCase) ||
                    nType.Contains("elicitation", StringComparison.OrdinalIgnoreCase) ||
                    nType.Contains("idle", StringComparison.OrdinalIgnoreCase))
                {
                    overlay.Activity = "waiting";
                    overlay.WaitingForUser = true;
                    overlay.Bubble = msg;
                    evt = new MonitorEvent { Type = "waiting_user", EngineId = "claude", EngineName = "Claude Code", Title = projectTitle, Bubble = msg };
                }
                else
                {
                    overlay.Activity = "thinking";
                    overlay.Bubble = msg;
                }
                break;

            case "SubagentStop":
                overlay.Activity = "thinking";
                overlay.ExpiresAtMs = nowMs + 30_000;
                break;

            case "Stop":
                overlay.Activity = "celebrate";
                overlay.ExpiresAtMs = nowMs + 8_000;
                evt = new MonitorEvent
                {
                    Type = "turn_complete",
                    EngineId = "claude",
                    EngineName = "Claude Code",
                    Title = projectTitle,
                    Ok = true,
                };
                break;

            default:
                overlay.Activity = !string.IsNullOrEmpty(toolName) ? MonitorHelpers.ClassifyTool(toolName) : "thinking";
                break;
        }

        _overlays["claude"] = overlay;
        _onHookEvent(overlay, evt);
    }

    private void HandleGenericHook(JsonElement root, string defaultEngineId, string defaultName, string defaultShort, string defaultColor)
    {
        var nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var engineId = (MonitorHelpers.GetString(root, "engineId") ?? MonitorHelpers.GetString(root, "engine") ?? defaultEngineId).Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(engineId)) engineId = defaultEngineId;

        var engineName = MonitorHelpers.GetString(root, "engineName") ?? engineId switch
        {
            "claude" => "Claude Code",
            "dsh" => "DeepSeek Harness",
            "codex" => "Codex",
            "antigravity" => "Antigravity",
            "opencode" => "OpenCode",
            "gemini" => "Gemini CLI",
            "cursor" => "Cursor",
            "aider" => "Aider",
            _ => defaultName,
        };

        var shortName = MonitorHelpers.GetString(root, "shortName") ?? engineId switch
        {
            "claude" => "Claude",
            "dsh" => "DSH",
            "codex" => "Codex",
            "antigravity" => "AGY",
            "opencode" => "OpenCode",
            "gemini" => "Gemini",
            "cursor" => "Cursor",
            "aider" => "Aider",
            _ => defaultShort,
        };

        var color = MonitorHelpers.GetString(root, "accentColor") ?? engineId switch
        {
            "claude" => "#f97316",
            "dsh" => "#38bdf8",
            "codex" => "#10b981",
            "antigravity" => "#a855f7",
            "opencode" => "#14b8a6",
            "gemini" => "#60a5fa",
            _ => defaultColor,
        };

        var rawActivity = (MonitorHelpers.GetString(root, "activity") ?? MonitorHelpers.GetString(root, "state") ?? "thinking").Trim().ToLowerInvariant();
        var tool = MonitorHelpers.GetString(root, "tool");
        var activity = rawActivity switch
        {
            "complete" or "done" or "celebrate" or "finished" => "celebrate",
            "wait" or "waiting" or "confirm" or "ask" => "waiting",
            "err" or "error" or "fail" or "failed" => "error",
            "idle" or "stop" or "stopped" => "idle",
            "compact" or "compacting" or "archiving" => "archiving",
            "token" or "eating_token" => "eating_token",
            "read" or "reading" => "reading",
            "write" or "writing" or "coding" => "writing",
            "run" or "running" or "busy" => "running",
            "search" or "searching" => "searching",
            "delegate" or "delegating" => "delegating",
            "think" or "thinking" => "thinking",
            _ => !string.IsNullOrEmpty(tool) ? MonitorHelpers.ClassifyTool(tool) : "thinking",
        };

        var ttlSec = (int)(MonitorHelpers.GetInt64(root, "ttlSeconds") ?? (activity is "idle" or "celebrate" ? 8 : 65));
        var remaining = MonitorHelpers.GetDouble(root, "remaining");
        if (remaining.HasValue && remaining.Value > 1.0) remaining = Math.Clamp(remaining.Value / 100.0, 0.0, 1.0);

        var overlay = new HookEngineOverlay
        {
            EngineId = engineId,
            EngineName = engineName,
            ShortName = shortName,
            AccentColor = color,
            Activity = activity,
            Tool = tool,
            Title = MonitorHelpers.GetString(root, "title"),
            Model = MonitorHelpers.GetString(root, "model"),
            Remaining = remaining,
            ResetAtMs = MonitorHelpers.ParseIsoOrEpochMs(root, "resetAt"),
            Tokens = MonitorHelpers.GetInt64(root, "tokens"),
            Bubble = MonitorHelpers.GetString(root, "bubble"),
            WaitingForUser = activity == "waiting",
            ReceivedAtMs = nowMs,
            ExpiresAtMs = nowMs + Math.Clamp(ttlSec, 3, 600) * 1000L,
        };

        MonitorEvent? evt = activity switch
        {
            "celebrate" => new MonitorEvent { Type = "turn_complete", EngineId = engineId, EngineName = engineName, Title = overlay.Title, Bubble = overlay.Bubble, Ok = true },
            "error" => new MonitorEvent { Type = "turn_error", EngineId = engineId, EngineName = engineName, Title = overlay.Title, Bubble = overlay.Bubble, Ok = false },
            "waiting" => new MonitorEvent { Type = "waiting_user", EngineId = engineId, EngineName = engineName, Title = overlay.Title, Bubble = overlay.Bubble },
            "archiving" => new MonitorEvent { Type = "compacting", EngineId = engineId, EngineName = engineName, Title = overlay.Title },
            _ => null,
        };

        _overlays[engineId] = overlay;
        _onHookEvent(overlay, evt);
    }

    private static async Task WriteJsonAsync(HttpListenerResponse resp, int statusCode, object payload)
    {
        var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(payload));
        resp.StatusCode = statusCode;
        resp.ContentType = "application/json; charset=utf-8";
        resp.ContentLength64 = bytes.Length;
        await resp.OutputStream.WriteAsync(bytes);
        resp.Close();
    }

    public void Dispose()
    {
        IsRunning = false;
        try { _cts?.Cancel(); } catch { }
        try { _listener?.Stop(); _listener?.Close(); } catch { }
        try { _cts?.Dispose(); } catch { }
    }
}
