using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using HakimiPet.Host.Monitors;
using HakimiPet.Host.Services;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace HakimiPet.Host.Windows;

/// <summary>
/// Dedicated Control Center, AI Streaming Chat, 100-Action Gallery, Calendar Rituals & Settings window.
/// Created lazily on demand (Alt+Space / Tray / HUD) so idle memory stays near-zero when unused.
/// Hides on close for instant zero-flicker reopen; fully disposed when PetWindow exits.
/// </summary>
public sealed class PanelWindow : Window
{
    private readonly AppPaths _paths;
    private readonly PetSettings _settings;
    private readonly WebView2 _webView;
    private readonly Action<JsonElement> _onPanelAction;

    private bool _initStarted;
    private bool _webReady;
    private readonly Queue<DateTime> _recoveryTimes = new();
    private bool _allowClose;
    private string _pendingTab = "chat";
    private MultiEngineHubSnapshot? _latestMonitor;
    private ChatStoreData? _initialChatStore;
    private PomodoroSnapshot? _latestPomodoro;
    private SystemSenseSnapshot? _latestSystemSense;
    private UpdateStateSnapshot? _latestUpdateState;

    public PanelWindow(
        AppPaths paths,
        PetSettings settings,
        Action<JsonElement> onPanelAction)
    {
        _paths = paths;
        _settings = settings;
        _onPanelAction = onPanelAction;

        Title = "HakimiPet 控制中心";
        Width = 960;
        Height = 650;
        MinWidth = 760;
        MinHeight = 520;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Background = new SolidColorBrush(System.Windows.Media.Color.FromRgb(14, 11, 26));

        if (File.Exists(_paths.AppIconPath))
        {
            try
            {
                Icon = BitmapFrame.Create(new Uri(_paths.AppIconPath, UriKind.Absolute));
            }
            catch { /* ignore */ }
        }

        _webView = new WebView2
        {
            DefaultBackgroundColor = System.Drawing.Color.FromArgb(255, 14, 11, 26),
        };
        Content = _webView;

        SourceInitialized += (_, _) =>
        {
            ApplyWindowTheme(_settings.ThemeId);
        };
        Loaded += async (_, _) => await InitializeAsync();
        Closing += (_, args) =>
        {
            if (!_allowClose)
            {
                args.Cancel = true;
                Hide();
            }
        };
    }

    public void ForceClose()
    {
        _allowClose = true;
        Close();
    }

    public void OpenTab(
        string tab,
        MultiEngineHubSnapshot? monitorSnapshot,
        ChatStoreData chatStore,
        PomodoroSnapshot? pomodoroSnapshot = null,
        SystemSenseSnapshot? systemSenseSnapshot = null,
        UpdateStateSnapshot? updateState = null)
    {
        _pendingTab = string.IsNullOrWhiteSpace(tab) ? "chat" : tab;
        _latestMonitor = monitorSnapshot;
        _initialChatStore = chatStore;
        if (pomodoroSnapshot != null) _latestPomodoro = pomodoroSnapshot;
        if (systemSenseSnapshot != null) _latestSystemSense = systemSenseSnapshot;
        if (updateState != null) _latestUpdateState = updateState;

        if (!IsVisible)
        {
            Show();
        }
        if (WindowState == WindowState.Minimized)
        {
            WindowState = WindowState.Normal;
        }
        Activate();
        Topmost = true;
        Topmost = false;
        Focus();

        if (_webReady)
        {
            SendToPanel(new { type = "panelSelectTab", tab = _pendingTab });
            SendSettingsSync();
            if (_latestMonitor != null)
            {
                SendToPanel(new { type = "monitorUpdate", snapshot = _latestMonitor });
            }
            if (_latestPomodoro != null)
            {
                SendToPanel(new { type = "pomodoroUpdate", snapshot = _latestPomodoro });
            }
            if (_latestSystemSense != null)
            {
                SendToPanel(new { type = "systemSenseUpdate", snapshot = _latestSystemSense });
            }
            if (_latestUpdateState != null)
            {
                SendToPanel(new { type = "updateState", state = _latestUpdateState });
            }
        }
    }

    public void PushMonitorSnapshot(MultiEngineHubSnapshot snapshot)
    {
        _latestMonitor = snapshot;
        if (_webReady && IsVisible)
        {
            SendToPanel(new { type = "monitorUpdate", snapshot });
        }
    }

    public void PushPomodoroSnapshot(PomodoroSnapshot snapshot)
    {
        _latestPomodoro = snapshot;
        if (_webReady && IsVisible)
        {
            SendToPanel(new { type = "pomodoroUpdate", snapshot });
        }
    }

    public void PushSystemSenseSnapshot(SystemSenseSnapshot snapshot)
    {
        _latestSystemSense = snapshot;
        if (_webReady && IsVisible)
        {
            SendToPanel(new { type = "systemSenseUpdate", snapshot });
        }
    }

    public void PushUpdateState(UpdateStateSnapshot state)
    {
        _latestUpdateState = state;
        if (_webReady)
        {
            SendToPanel(new { type = "updateState", state });
        }
    }

    public void SendSettingsSync()
    {
        ApplyWindowTheme(_settings.ThemeId);
        if (!_webReady) return;
        SendToPanel(new
        {
            type = "panelSettings",
            settings = BuildPanelSettingsDto(),
        });
    }

    public void ApplyWindowTheme(string themeId)
    {
        var isLight = ThemedMenuRenderer.IsLightTheme(themeId);
        var hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd != IntPtr.Zero)
        {
            Win32.EnableDarkTitleBar(hwnd, !isLight);
        }
        Background = new SolidColorBrush(isLight
            ? System.Windows.Media.Color.FromRgb(245, 242, 255)
            : System.Windows.Media.Color.FromRgb(14, 11, 26));
    }

    public void SendToPanel(object payload)
    {
        if (!_webReady || _webView.CoreWebView2 == null) return;
        try
        {
            _webView.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(payload));
        }
        catch { /* ignore during shutdown */ }
    }

    private async Task InitializeAsync()
    {
        if (_initStarted || _webView.CoreWebView2 != null) return;
        _initStarted = true;
        try
        {
            // Dedicated userDataFolder avoids HRESULT 0x8007139F when mixing HWND WebView2
            // with PetWindow's WebView2CompositionControl in the same process.
            Directory.CreateDirectory(_paths.PanelWebView2UserDataDir);
            var env = await CoreWebView2Environment.CreateAsync(
                browserExecutableFolder: null,
                userDataFolder: _paths.PanelWebView2UserDataDir);
            await _webView.EnsureCoreWebView2Async(env);
            var core = _webView.CoreWebView2;
            if (core == null) return;

            core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.AreDevToolsEnabled = true;
            core.Settings.IsStatusBarEnabled = false;

            core.SetVirtualHostNameToFolderMapping(
                "ui.hakimipet.local",
                _paths.UiDistDir,
                CoreWebView2HostResourceAccessKind.Allow);
            core.SetVirtualHostNameToFolderMapping(
                "assets.hakimipet.local",
                _paths.AssetsOptimizedDir,
                CoreWebView2HostResourceAccessKind.Allow);
            core.SetVirtualHostNameToFolderMapping(
                "uiassets.hakimipet.local",
                _paths.AssetsUiDir,
                CoreWebView2HostResourceAccessKind.Allow);

            core.WebMessageReceived += (_, e) =>
            {
                try
                {
                    using var doc = JsonDocument.Parse(e.WebMessageAsJson);
                    var root = doc.RootElement.Clone();
                    if (root.TryGetProperty("type", out var t) && t.GetString() == "panelReady")
                    {
                        _webReady = true;
                        LogPanel("PanelWindow received panelReady!");
                        SendToPanel(new
                        {
                            type = "panelInit",
                            tab = _pendingTab,
                            settings = BuildPanelSettingsDto(),
                            monitor = _latestMonitor,
                            chatStore = _initialChatStore,
                            pomodoro = _latestPomodoro,
                            systemSense = _latestSystemSense,
                            updateState = _latestUpdateState,
                        });
                        return;
                    }
                    _onPanelAction(root);
                }
                catch { /* ignore malformed message */ }
            };

            core.NavigationStarting += (_, _) => _webReady = false;
            core.ProcessFailed += (_, pf) =>
            {
                LogPanel($"ProcessFailed Kind={pf.ProcessFailedKind} Reason={pf.Reason} ExitCode={pf.ExitCode} Desc={pf.ProcessDescription}");
                if (_allowClose) return;
                if (pf.ProcessFailedKind is CoreWebView2ProcessFailedKind.RenderProcessExited
                    or CoreWebView2ProcessFailedKind.RenderProcessUnresponsive
                    or CoreWebView2ProcessFailedKind.FrameRenderProcessExited)
                {
                    _webReady = false;
                    var now = DateTime.UtcNow;
                    while (_recoveryTimes.Count > 0 && (now - _recoveryTimes.Peek()).TotalSeconds > 60)
                    {
                        _recoveryTimes.Dequeue();
                    }
                    if (_recoveryTimes.Count < 4)
                    {
                        _recoveryTimes.Enqueue(now);
                        _ = Dispatcher.InvokeAsync(async () =>
                        {
                            await Task.Delay(350);
                            if (_allowClose) return;
                            try { _webView.CoreWebView2?.Reload(); } catch { /* ignore */ }
                        });
                    }
                }
                else if (pf.ProcessFailedKind == CoreWebView2ProcessFailedKind.GpuProcessExited)
                {
                    Dispatcher.BeginInvoke(() =>
                    {
                        if (!_allowClose) _webView.InvalidateVisual();
                    });
                }
            };

            core.Navigate("https://ui.hakimipet.local/index.html?view=panel");
            LogPanel("PanelWindow Navigate called successfully");
        }
        catch (WebView2RuntimeNotFoundException ex)
        {
            _initStarted = false;
            LogPanel($"PanelWindow WebView2 runtime missing: {ex}");
            System.Windows.MessageBox.Show(
                "未检测到 Microsoft Edge WebView2 运行时，无法打开控制中心。\n\n请先从微软官网下载安装「Microsoft Edge WebView2 Runtime（常青版 / Evergreen）」后重试。",
                "HakimiPet 控制中心",
                MessageBoxButton.OK,
                MessageBoxImage.Warning);
        }
        catch (Exception ex)
        {
            _initStarted = false;
            LogPanel($"PanelWindow INIT ERROR: {ex}");
            System.Windows.MessageBox.Show(
                $"控制中心初始化失败：\n{ex.Message}",
                "HakimiPet 控制中心",
                MessageBoxButton.OK,
                MessageBoxImage.Error);
        }
    }

    private void LogPanel(string msg)
    {
        try
        {
            var p = Path.Combine(Path.GetDirectoryName(_paths.ConfigPath)!, "startup.log");
            File.AppendAllText(p, $"[{DateTime.Now:HH:mm:ss.fff}] [Panel] {msg}\r\n");
        }
        catch { }
    }

    private object BuildPanelSettingsDto() => new
    {
        scale = _settings.Scale,
        animationSpeed = _settings.AnimationSpeed,
        gravityEnabled = _settings.GravityEnabled,
        paused = _settings.Paused,
        persona = _settings.Persona,
        customPersonaName = _settings.CustomPersonaName,
        customPersonaShortName = _settings.CustomPersonaShortName,
        customPersonaTagline = _settings.CustomPersonaTagline,
        customPersonaPrompt = _settings.CustomPersonaPrompt,
        customPersonaStyleBase = _settings.CustomPersonaStyleBase,
        customPersonaCatchphrase = _settings.CustomPersonaCatchphrase,
        customPersonaLines = _settings.CustomPersonaLines,
        chatterEnabled = _settings.ChatterEnabled,
        chatterIntervalMinutes = _settings.ChatterIntervalMinutes,
        chatterRoastMode = _settings.ChatterRoastMode,
        chatterUseAi = _settings.ChatterUseAi,
        themeId = _settings.ThemeId,
        customThemeColor = _settings.CustomThemeColor,
        hudVisible = _settings.HudVisible,
        pinnedEngineId = _settings.PinnedEngineId,
        hookPort = _settings.HookPort,
        hotkeyEnabled = _settings.HotkeyEnabled,
        calendarEnabled = _settings.CalendarEnabled,
        userBirthday = _settings.UserBirthday,
        breakfastHour = _settings.BreakfastHour,
        lunchHour = _settings.LunchHour,
        dinnerHour = _settings.DinnerHour,
        lateNightHour = _settings.LateNightHour,
        aiProvider = _settings.AiProvider,
        aiBaseUrl = _settings.AiBaseUrl,
        aiApiKey = _settings.AiApiKey,
        aiModel = _settings.AiModel,
        aiCustomSystemPrompt = _settings.AiCustomSystemPrompt,
        aiTemperature = _settings.AiTemperature,
        autoStart = _settings.AutoStart,
        followAntigravity = _settings.FollowAntigravity,
        autoCheckUpdates = _settings.AutoCheckUpdates,
        systemSenseEnabled = _settings.SystemSenseEnabled,
        fullscreenDndEnabled = _settings.FullscreenDndEnabled,
        appSenseEnabled = _settings.AppSenseEnabled,
        afkDetectEnabled = _settings.AfkDetectEnabled,
        afkMinutes = _settings.AfkMinutes,
        sedentaryReminderEnabled = _settings.SedentaryReminderEnabled,
        sedentaryMinutes = _settings.SedentaryMinutes,
        hydrationReminderEnabled = _settings.HydrationReminderEnabled,
        hydrationMinutes = _settings.HydrationMinutes,
        ideApps = _settings.IdeApps,
        gameApps = _settings.GameApps,
        dndApps = _settings.DndApps,
        pomoFocusMinutes = _settings.PomoFocusMinutes,
        pomoBreakMinutes = _settings.PomoBreakMinutes,
        pomoLongBreakMinutes = _settings.PomoLongBreakMinutes,
        pomoAutoStartBreak = _settings.PomoAutoStartBreak,
    };
}
