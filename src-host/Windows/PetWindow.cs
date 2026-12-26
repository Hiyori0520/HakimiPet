using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;
using HakimiPet.Host.Monitors;
using HakimiPet.Host.Services;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Forms = System.Windows.Forms;

namespace HakimiPet.Host.Windows;

public sealed class PetWindow : Window
{
    private const int LogicalWidth = 820;
    private const int LogicalHeight = 460;
    private const int CanvasOffsetXCss = 300;
    private const int PetCenterXCss = 560; // CanvasOffsetXCss (300) + 260
    private const int FootMarginBottomCss = 14;
    private const int HotkeyId = 0x484B;

    private readonly AppPaths _paths;
    private readonly PetSettings _settings;
    private readonly bool _openPanelOnStart;
    private readonly bool _launchedByAgy;
    private readonly Grid _rootGrid;
    private WebView2CompositionControl _webView;
    private readonly AgentMonitorHub _monitorHub;
    private readonly AiChatService _chatService;
    private readonly SystemSenseService _systemSense;
    private readonly PomodoroService _pomodoro;
    private readonly UpdateService _updateService;
    private readonly DispatcherTimer _cursorTimer;
    private readonly DispatcherTimer _agyWatchTimer;
    private readonly Forms.NotifyIcon _trayIcon;
    private readonly Forms.ContextMenuStrip _menu;
    private readonly EventWaitHandle _activateEvent;
    private readonly RegisteredWaitHandle _activateWaitHandle;

    private PanelWindow? _panelWindow;
    private bool _hotkeyRegistered;
    private bool _dndHidden;
    private string _lastSenseKey = "";
    private readonly List<(Forms.ToolStripMenuItem Item, double Value)> _scaleItems = new();
    private readonly List<(Forms.ToolStripMenuItem Item, double Value)> _speedItems = new();

    private Forms.ToolStripMenuItem _gravityItem = null!;
    private Forms.ToolStripMenuItem _pauseItem = null!;
    private Forms.ToolStripMenuItem _edgeItem = null!;
    private Forms.ToolStripMenuItem _statusItem = null!;
    private Forms.ToolStripMenuItem _engineStatusItem = null!;
    private Forms.ToolStripMenuItem _hudItem = null!;
    private Forms.ToolStripMenuItem _hookStatusItem = null!;
    private Forms.ToolStripMenuItem _dndItem = null!;
    private Forms.ToolStripMenuItem _autoStartItem = null!;
    private Forms.ToolStripMenuItem _followAgyItem = null!;
    private Forms.ToolStripMenuItem _chatterItem = null!;
    private Forms.ToolStripMenuItem _updateMenuItem = null!;
    private string? _notifiedUpdateVersion;
    private bool _startupUpdateCheckScheduled;
    private readonly List<(Forms.ToolStripMenuItem Item, string Id)> _personaItems = new();
    private readonly List<(Forms.ToolStripMenuItem Item, string Id)> _themeItems = new();

    private IntPtr _hwnd;
    private bool _webReady;
    private bool _hasCompletedInitialReady;
    private bool _recreatingWebView;
    private readonly Queue<DateTime> _webViewRecoveryTimes = new();
    private bool _clickThrough;
    private bool _dragActive;
    private string _edgeDock = "none";
    private int _lastCursorX = int.MinValue;
    private int _lastCursorY = int.MinValue;
    private bool _wasInsideWindow;

    private enum NativePhysicsMode { Idle, Armed, Dragging, Fling }
    private readonly DispatcherTimer _physicsBackupTimer;
    private readonly List<CursorSample> _cursorSamples = new(64);
    private readonly List<BounceEvent> _frameBounces = new(4);
    private NativePhysicsMode _physicsMode = NativePhysicsMode.Idle;
    private bool _physicsRenderingHooked;
    private int _grabStartCursorX;
    private int _grabStartCursorY;
    private int _grabOffsetX;
    private int _grabOffsetY;
    private int _lastNativeWinX;
    private int _lastNativeWinY;
    private double _lastSwaySentMs;
    private double _lastSwayVx;
    private ThrowPhysicsState _throwState;
    private Rectangle _throwWorkArea;
    private double _throwDpi = 1.0;
    private double _throwStartMs;
    private double _throwLastTickMs;
    private int _throwTotalBounces;
    private int _throwStrongBounces;
    private bool _syncingMenuChecks;
    private bool _sawAgyRunning;
    private DateTime? _agyMissingSince;
    private bool _agyClosing;
    private bool _isClosing;

    public PetWindow(AppPaths paths, PetSettings settings, bool openPanelOnStart = false, bool launchedByAgy = false)
    {
        _paths = paths;
        _settings = settings;
        _openPanelOnStart = openPanelOnStart;
        _launchedByAgy = launchedByAgy;

        Title = "HakimiPet";
        WindowStyle = WindowStyle.None;
        AllowsTransparency = true;
        Background = System.Windows.Media.Brushes.Transparent;
        ResizeMode = ResizeMode.NoResize;
        ShowInTaskbar = false;
        Topmost = true;
        WindowStartupLocation = WindowStartupLocation.Manual;
        UseLayoutRounding = true;
        SnapsToDevicePixels = true;
        Width = LogicalWidth;
        Height = LogicalHeight;

        _webView = CreateWebViewControl();
        _rootGrid = new Grid { Background = System.Windows.Media.Brushes.Transparent };
        _rootGrid.Children.Add(_webView);
        Content = _rootGrid;

        _settings.AutoStart = AutoStartService.IsEnabled();
        if (_settings.AutoStart)
        {
            // Keep registry startup path pointing to current executable when portable folder is moved
            AutoStartService.SetEnabled(true);
        }
        _sawAgyRunning = _launchedByAgy || AgyLifecycleService.IsAntigravityRunning();
        if (_settings.FollowAntigravity)
        {
            AgyLifecycleService.SetGuardEnabled(true);
        }

        _monitorHub = new AgentMonitorHub(_settings);
        _monitorHub.SnapshotUpdated += OnMonitorSnapshotUpdated;
        _chatService = new AiChatService(_paths.ChatHistoryPath);
        _systemSense = new SystemSenseService(_settings, () => _hwnd);
        _systemSense.Updated += OnSystemSenseUpdated;
        _pomodoro = new PomodoroService(_settings, _paths.FocusStatsPath);
        _pomodoro.StateChanged += OnPomodoroChanged;
        _updateService = new UpdateService(_paths);
        _updateService.StateChanged += OnUpdateStateChanged;

        Icon? trayIco = File.Exists(_paths.AppIconPath) ? new Icon(_paths.AppIconPath) : SystemIcons.Application;
        _menu = BuildContextMenu();
        ThemedMenuRenderer.ApplyToMenu(_menu, _settings.ThemeId, _settings.CustomThemeColor);
        _trayIcon = new Forms.NotifyIcon
        {
            Text = "HakimiPet 哈基米桌宠",
            Icon = trayIco,
            ContextMenuStrip = _menu,
            Visible = true,
        };
        _trayIcon.DoubleClick += (_, _) => Dispatcher.Invoke(ResetToTaskbarRight);

        _cursorTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(30) };
        _cursorTimer.Tick += OnCursorPoll;

        _physicsBackupTimer = new DispatcherTimer(DispatcherPriority.Send)
        {
            Interval = TimeSpan.FromMilliseconds(8),
        };
        _physicsBackupTimer.Tick += (_, _) => TickNativePhysics();

        _agyWatchTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(2500) };
        _agyWatchTimer.Tick += OnAgyWatchTick;

        _activateEvent = new EventWaitHandle(false, EventResetMode.AutoReset, "HakimiPet_Activate_Event");
        _activateWaitHandle = ThreadPool.RegisterWaitForSingleObject(
            _activateEvent,
            (_, _) => _ = Dispatcher.BeginInvoke(BringPetToAttention),
            null,
            Timeout.Infinite,
            executeOnlyOnce: false);

        SourceInitialized += OnSourceInitialized;
        Loaded += async (_, _) => await InitializeAsync();
        Closing += (_, _) =>
        {
            _isClosing = true;
            CancelNativePhysics(notifyUi: false);
            _agyWatchTimer.Stop();
            _activateWaitHandle.Unregister(null);
            _activateEvent.Dispose();
            _cursorTimer.Stop();
            UnregisterGlobalHotkey();
            _monitorHub.SnapshotUpdated -= OnMonitorSnapshotUpdated;
            _monitorHub.Dispose();
            _systemSense.Updated -= OnSystemSenseUpdated;
            _systemSense.Dispose();
            _pomodoro.StateChanged -= OnPomodoroChanged;
            _pomodoro.Dispose();
            _updateService.StateChanged -= OnUpdateStateChanged;
            _updateService.Dispose();
            _chatService.Dispose();
            try { _panelWindow?.ForceClose(); } catch { }
            if (_hwnd != IntPtr.Zero && Win32.GetWindowRect(_hwnd, out var r))
            {
                _settings.LastX = r.Left;
                _settings.LastY = r.Top;
                _settings.Save(_paths.ConfigPath);
            }
            _trayIcon.Visible = false;
            _trayIcon.Dispose();
        };
    }

    private void Log(string msg)
    {
        try
        {
            var p = Path.Combine(Path.GetDirectoryName(_paths.ConfigPath)!, "startup.log");
            File.AppendAllText(p, $"[{DateTime.Now:HH:mm:ss.fff}] {msg}\r\n");
        }
        catch { }
    }

    private void OnSourceInitialized(object? sender, EventArgs e)
    {
        Log("OnSourceInitialized");
        _hwnd = new WindowInteropHelper(this).Handle;
        Win32.ConfigurePetExStyle(_hwnd);
        PositionInitialWindow();
        if (HwndSource.FromHwnd(_hwnd) is HwndSource src)
        {
            src.AddHook(WndProc);
        }
        SyncGlobalHotkey();
        Log($"Window positioned HWND={_hwnd} HotkeyRegistered={_hotkeyRegistered}");
    }

    private IntPtr WndProc(IntPtr hwnd, int msg, IntPtr wParam, IntPtr lParam, ref bool handled)
    {
        if (msg == Win32.WM_HOTKEY && wParam.ToInt32() == HotkeyId)
        {
            handled = true;
            Dispatcher.BeginInvoke(() => TogglePanel("chat"));
        }
        return IntPtr.Zero;
    }

    private void SyncGlobalHotkey()
    {
        if (_hwnd == IntPtr.Zero) return;
        if (_settings.HotkeyEnabled)
        {
            if (!_hotkeyRegistered)
            {
                _hotkeyRegistered = Win32.RegisterHotKey(_hwnd, HotkeyId, Win32.MOD_ALT | Win32.MOD_NOREPEAT, Win32.VK_SPACE);
            }
        }
        else
        {
            UnregisterGlobalHotkey();
        }
    }

    private void UnregisterGlobalHotkey()
    {
        if (_hwnd != IntPtr.Zero && _hotkeyRegistered)
        {
            Win32.UnregisterHotKey(_hwnd, HotkeyId);
            _hotkeyRegistered = false;
        }
    }

    private static WebView2CompositionControl CreateWebViewControl()
    {
        var ctrl = new WebView2CompositionControl
        {
            DefaultBackgroundColor = System.Drawing.Color.Transparent,
            HorizontalAlignment = System.Windows.HorizontalAlignment.Stretch,
            VerticalAlignment = System.Windows.VerticalAlignment.Stretch,
            SnapsToDevicePixels = true,
            UseLayoutRounding = true,
        };
        RenderOptions.SetBitmapScalingMode(ctrl, BitmapScalingMode.HighQuality);
        return ctrl;
    }

    private async Task InitializeWebViewCoreAsync(string targetUrl = "https://ui.hakimipet.local/index.html")
    {
        Log($"InitializeWebViewCoreAsync start. UiDist={_paths.UiDistDir}");
        var env = await CoreWebView2Environment.CreateAsync(
            browserExecutableFolder: null,
            userDataFolder: _paths.WebView2UserDataDir);
        Log("CoreWebView2Environment created");

        await _webView.EnsureCoreWebView2Async(env);
        Log("EnsureCoreWebView2Async succeeded");
        var core = _webView.CoreWebView2;

        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.AreDevToolsEnabled = true;
        core.Settings.IsStatusBarEnabled = false;
        core.Settings.IsZoomControlEnabled = false;
        core.Settings.IsPinchZoomEnabled = false;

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

        core.WebMessageReceived += OnWebMessageReceived;
        core.NavigationStarting += OnWebViewNavigationStarting;
        core.NavigationCompleted += (_, navArgs) =>
            Log($"NavigationCompleted IsSuccess={navArgs.IsSuccess} Status={navArgs.WebErrorStatus}");
        core.ProcessFailed += OnWebViewProcessFailed;
        core.Navigate(targetUrl);
        Log($"Navigate called: {targetUrl}");
    }

    private void OnWebViewNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        _webReady = false;
        CancelNativePhysics(notifyUi: false);
        ApplyClickThrough(true);
    }

    private bool TryConsumeRecoveryBudget()
    {
        var now = DateTime.UtcNow;
        while (_webViewRecoveryTimes.Count > 0 && (now - _webViewRecoveryTimes.Peek()).TotalSeconds > 60)
        {
            _webViewRecoveryTimes.Dequeue();
        }
        if (_webViewRecoveryTimes.Count >= 5)
        {
            return false;
        }
        _webViewRecoveryTimes.Enqueue(now);
        return true;
    }

    private void OnWebViewProcessFailed(object? sender, CoreWebView2ProcessFailedEventArgs e)
    {
        Log($"WebView2 ProcessFailed Kind={e.ProcessFailedKind} Reason={e.Reason} ExitCode={e.ExitCode} Desc={e.ProcessDescription}");
        if (_isClosing) return;

        switch (e.ProcessFailedKind)
        {
            case CoreWebView2ProcessFailedKind.GpuProcessExited:
                // WebView2 auto-restarts the GPU process and delivers webglcontextlost/restored to JS.
                // Refresh the WPF composition host visual so DirectComposition re-syncs cleanly.
                Dispatcher.BeginInvoke(() =>
                {
                    if (_isClosing) return;
                    _webView.InvalidateVisual();
                    if (!_webReady && TryConsumeRecoveryBudget())
                    {
                        Log("GPU process exited before UI ready; reloading WebView2");
                        try { _webView.CoreWebView2?.Reload(); } catch { /* ignore */ }
                    }
                });
                break;

            case CoreWebView2ProcessFailedKind.RenderProcessExited:
            case CoreWebView2ProcessFailedKind.RenderProcessUnresponsive:
            case CoreWebView2ProcessFailedKind.FrameRenderProcessExited:
                _webReady = false;
                CancelNativePhysics(notifyUi: false);
                ApplyClickThrough(true);
                if (!TryConsumeRecoveryBudget())
                {
                    Log("WebView2 render recovery rate limit reached; skipping automatic reload");
                    return;
                }
                _ = Dispatcher.InvokeAsync(async () =>
                {
                    await Task.Delay(350);
                    if (_isClosing) return;
                    try
                    {
                        Log($"Reloading WebView2 after {e.ProcessFailedKind}");
                        _webView.CoreWebView2?.Reload();
                    }
                    catch (Exception ex)
                    {
                        Log($"WebView2 reload failed: {ex.Message}");
                    }
                });
                break;

            case CoreWebView2ProcessFailedKind.BrowserProcessExited:
                _webReady = false;
                CancelNativePhysics(notifyUi: false);
                ApplyClickThrough(true);
                if (!TryConsumeRecoveryBudget())
                {
                    Log("WebView2 browser recovery rate limit reached; skipping recreation");
                    return;
                }
                _ = Dispatcher.InvokeAsync(RecreateWebViewAsync);
                break;
        }
    }

    private async Task RecreateWebViewAsync()
    {
        if (_isClosing || _recreatingWebView) return;
        _recreatingWebView = true;
        try
        {
            Log("Recreating WebView2CompositionControl after BrowserProcessExited");
            var oldControl = _webView;
            _rootGrid.Children.Remove(oldControl);
            try { oldControl.Dispose(); } catch { /* ignore */ }

            _webView = CreateWebViewControl();
            _rootGrid.Children.Add(_webView);

            await Task.Delay(400);
            if (_isClosing) return;

            await InitializeWebViewCoreAsync();
        }
        catch (Exception ex)
        {
            Log($"RecreateWebViewAsync failed: {ex}");
        }
        finally
        {
            _recreatingWebView = false;
        }
    }

    private async Task InitializeAsync()
    {
        try
        {
            await InitializeWebViewCoreAsync();

            _monitorHub.Start();
            _systemSense.Start();
            UpdateHookStatusMenu();
            _cursorTimer.Start();
            _agyWatchTimer.Start();
            if (_openPanelOnStart)
            {
                OpenPanel("chat");
            }
        }
        catch (WebView2RuntimeNotFoundException ex)
        {
            Log($"InitializeAsync WebView2 runtime missing: {ex}");
            System.Windows.MessageBox.Show(
                "未检测到 Microsoft Edge WebView2 运行时，无法启动桌宠。\n\nWindows 11 默认自带；如使用精简版或 Windows 10，请前往微软官网下载安装「Microsoft Edge WebView2 Runtime（常青版 / Evergreen）」后重新启动。",
                "HakimiPet 缺少运行组件",
                MessageBoxButton.OK,
                MessageBoxImage.Warning);
        }
        catch (Exception ex)
        {
            Log($"InitializeAsync EXCEPTION: {ex}");
            System.Windows.MessageBox.Show(
                $"WebView2 初始化失败：\n{ex.Message}",
                "HakimiPet 错误",
                MessageBoxButton.OK,
                MessageBoxImage.Error);
        }
    }

    private void PositionInitialWindow()
    {
        var screen = Forms.Screen.PrimaryScreen ?? Forms.Screen.AllScreens[0];
        var work = screen.WorkingArea;
        var dpi = GetDpiScale();
        var winW = (int)Math.Round(LogicalWidth * dpi);
        var winH = (int)Math.Round(LogicalHeight * dpi);
        var petCenterOffset = (int)Math.Round(PetCenterXCss * dpi);
        var footOffset = (int)Math.Round((LogicalHeight - FootMarginBottomCss) * dpi);

        // Migrate saved X once from legacy 520px window width to 820px left-card canvas layout
        if (_settings.LastX.HasValue && _settings.LayoutVersion < 2)
        {
            _settings.LastX = _settings.LastX.Value - (int)Math.Round(CanvasOffsetXCss * dpi);
            _settings.LayoutVersion = 2;
            _settings.Save(_paths.ConfigPath);
        }
        else if (_settings.LayoutVersion < 2)
        {
            _settings.LayoutVersion = 2;
        }

        int x, y;
        if (_settings.LastX.HasValue && _settings.LastY.HasValue)
        {
            var pt = new System.Drawing.Point(_settings.LastX.Value + petCenterOffset, _settings.LastY.Value + winH / 2);
            var targetScreen = Forms.Screen.FromPoint(pt);
            var tw = targetScreen.WorkingArea;
            var pad = (int)Math.Round(60 * dpi);
            x = Math.Clamp(_settings.LastX.Value, tw.Left - petCenterOffset + pad, tw.Right - petCenterOffset - pad);
            y = Math.Clamp(_settings.LastY.Value, tw.Top - winH / 3, tw.Bottom - footOffset);
        }
        else
        {
            x = work.Right - winW + (int)Math.Round(70 * dpi);
            y = work.Bottom - footOffset;
        }

        MoveWindowPhysical(x, y);
    }

    private void BringPetToAttention()
    {
        if (!IsVisible) Show();
        Topmost = true;
        if (_edgeDock != "none")
        {
            ResetToTaskbarRight();
        }
        SendToUi(new { type = "showBubble", text = "哈基米已经在这里啦喵~", durationMs = 2600 });
    }

    private void ResetToTaskbarRight()
    {
        CancelNativePhysics(notifyUi: true);
        _edgeDock = "none";
        UpdateEdgeMenuText();
        var work = (Forms.Screen.PrimaryScreen ?? Forms.Screen.AllScreens[0]).WorkingArea;
        var dpi = GetDpiScale();
        var winW = (int)Math.Round(LogicalWidth * dpi);
        var footOffset = (int)Math.Round((LogicalHeight - FootMarginBottomCss) * dpi);
        MoveWindowPhysical(work.Right - winW + (int)Math.Round(70 * dpi), work.Bottom - footOffset);
        SendToUi(new { type = "resetPosition" });
        SendGeometry();
    }

    private void MoveWindowPhysical(int x, int y, bool keepZOrder = false)
    {
        if (_hwnd != IntPtr.Zero)
        {
            var flags = Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE | (keepZOrder ? Win32.SWP_NOZORDER : 0);
            Win32.SetWindowPos(
                _hwnd,
                Win32.HWND_TOPMOST,
                x,
                y,
                0,
                0,
                flags);
        }
        else
        {
            var dpi = GetDpiScale();
            Left = x / dpi;
            Top = y / dpi;
        }
    }

    private static double NowMs() => Stopwatch.GetTimestamp() * 1000.0 / Stopwatch.Frequency;

    private void StartNativePhysicsLoop()
    {
        if (!_physicsRenderingHooked)
        {
            CompositionTarget.Rendering += OnPhysicsRendering;
            _physicsRenderingHooked = true;
        }
        if (!_physicsBackupTimer.IsEnabled)
        {
            _physicsBackupTimer.Start();
        }
    }

    private void StopNativePhysicsLoop()
    {
        if (_physicsRenderingHooked)
        {
            CompositionTarget.Rendering -= OnPhysicsRendering;
            _physicsRenderingHooked = false;
        }
        if (_physicsBackupTimer.IsEnabled)
        {
            _physicsBackupTimer.Stop();
        }
    }

    private void OnPhysicsRendering(object? sender, EventArgs e) => TickNativePhysics();

    private void ResetCursorPollCache()
    {
        _lastCursorX = int.MinValue;
        _lastCursorY = int.MinValue;
        _wasInsideWindow = false;
    }

    private void BeginNativeGrab(bool fromEdge)
    {
        if (_hwnd == IntPtr.Zero || _isClosing || !IsVisible) return;
        if (!Win32.GetCursorPos(out var pt)) return;
        if (!Win32.GetWindowRect(_hwnd, out var rect)) return;

        var caughtMidFlight = !fromEdge && _physicsMode == NativePhysicsMode.Fling;
        var nowMs = NowMs();
        var dpi = GetDpiScale();

        _cursorSamples.Clear();
        _cursorSamples.Add(new CursorSample(pt.X, pt.Y, nowMs));
        _grabStartCursorX = pt.X;
        _grabStartCursorY = pt.Y;
        _lastNativeWinX = rect.Left;
        _lastNativeWinY = rect.Top;
        _lastSwaySentMs = 0;
        _lastSwayVx = 0;

        if (fromEdge)
        {
            _grabOffsetX = (int)Math.Round(PetCenterXCss * dpi);
            _grabOffsetY = (int)Math.Round(310.0 * dpi);
        }
        else
        {
            _grabOffsetX = pt.X - rect.Left;
            _grabOffsetY = pt.Y - rect.Top;
        }

        // Handle ultra-fast click that already released before the WebView2 IPC arrived
        if (!Win32.IsPrimaryMouseButtonDown())
        {
            StopNativePhysicsLoop();
            _physicsMode = NativePhysicsMode.Idle;
            _dragActive = false;
            ResetCursorPollCache();
            if (caughtMidFlight)
            {
                SendGeometry();
                SendToUi(new { type = "nativePhysics", phase = "dragDrop", gravityEnabled = _settings.GravityEnabled });
            }
            else
            {
                SendToUi(new { type = "nativePhysics", phase = "click" });
            }
            return;
        }

        _dragActive = true;
        ApplyClickThrough(false);

        if (caughtMidFlight)
        {
            _physicsMode = NativePhysicsMode.Dragging;
            SendToUi(new { type = "nativePhysics", phase = "dragStart" });
        }
        else
        {
            _physicsMode = NativePhysicsMode.Armed;
        }

        StartNativePhysicsLoop();
    }

    private void TickNativePhysics()
    {
        if (_physicsMode == NativePhysicsMode.Idle || _isClosing || _hwnd == IntPtr.Zero)
        {
            StopNativePhysicsLoop();
            return;
        }

        var nowMs = NowMs();

        if (_physicsMode is NativePhysicsMode.Armed or NativePhysicsMode.Dragging)
        {
            if (!Win32.GetCursorPos(out var pt)) return;
            var dpi = GetDpiScale();

            if (Win32.IsEscapeKeyDown())
            {
                CancelNativePhysics(notifyUi: true);
                return;
            }

            PetThrowPhysics.RecordSample(_cursorSamples, pt.X, pt.Y, nowMs, dpi);
            var buttonDown = Win32.IsPrimaryMouseButtonDown();

            if (_physicsMode == NativePhysicsMode.Armed)
            {
                var movedDist = double.Hypot(pt.X - _grabStartCursorX, pt.Y - _grabStartCursorY);
                if (movedDist >= PetThrowPhysics.DragStartThresholdCss * dpi)
                {
                    _physicsMode = NativePhysicsMode.Dragging;
                    if (_edgeDock != "none")
                    {
                        _edgeDock = "none";
                        UpdateEdgeMenuText();
                    }
                    SendToUi(new { type = "nativePhysics", phase = "dragStart" });
                }
                else if (!buttonDown)
                {
                    StopNativePhysicsLoop();
                    _physicsMode = NativePhysicsMode.Idle;
                    _dragActive = false;
                    _cursorSamples.Clear();
                    ResetCursorPollCache();
                    SendToUi(new { type = "nativePhysics", phase = "click" });
                    return;
                }
                else
                {
                    return;
                }
            }

            // Dragging: move window directly in native Win32 (zero IPC latency, zero React re-render)
            var nextX = pt.X - _grabOffsetX;
            var nextY = pt.Y - _grabOffsetY;
            if (nextX != _lastNativeWinX || nextY != _lastNativeWinY)
            {
                _lastNativeWinX = nextX;
                _lastNativeWinY = nextY;
                MoveWindowPhysical(nextX, nextY, keepZOrder: true);
            }

            if (!buttonDown)
            {
                FinishNativeDrag(nowMs, dpi);
                return;
            }

            // Throttled lightweight sway update (~30Hz max, skipped when unchanged)
            if (nowMs - _lastSwaySentMs >= 32.0)
            {
                var vel = PetThrowPhysics.EstimateReleaseVelocity(_cursorSamples, nowMs, dpi);
                if (Math.Abs(vel.Vx - _lastSwayVx) >= 40.0 * dpi || (Math.Abs(vel.Vx) < 1.0 && Math.Abs(_lastSwayVx) >= 1.0))
                {
                    _lastSwaySentMs = nowMs;
                    _lastSwayVx = vel.Vx;
                    SendToUi(new { type = "nativePhysics", phase = "dragSway", vx = vel.Vx, dpiScale = dpi });
                }
            }
            return;
        }

        if (_physicsMode == NativePhysicsMode.Fling)
        {
            var dt = (nowMs - _throwLastTickMs) / 1000.0;
            if (dt < 0.002) return;
            _throwLastTickMs = nowMs;

            var bounds = PetThrowPhysics.ComputeBounds(_throwWorkArea, _throwDpi, _settings.Scale);
            var settled = PetThrowPhysics.Step(ref _throwState, bounds, dt, _throwDpi, _settings.GravityEnabled, _frameBounces);
            var timedOut = nowMs - _throwStartMs >= 12_000.0;

            var nx = (int)Math.Round(_throwState.X);
            var ny = (int)Math.Round(_throwState.Y);
            if (nx != _lastNativeWinX || ny != _lastNativeWinY)
            {
                _lastNativeWinX = nx;
                _lastNativeWinY = ny;
                MoveWindowPhysical(nx, ny, keepZOrder: true);
            }

            foreach (var b in _frameBounces)
            {
                _throwTotalBounces++;
                if (b.Intensity >= 0.24)
                {
                    _throwStrongBounces++;
                }
                SendToUi(new
                {
                    type = "nativePhysics",
                    phase = "throwBounce",
                    axis = b.Axis,
                    side = b.Side,
                    intensity = b.Intensity,
                    vx = _throwState.Vx,
                    vy = _throwState.Vy,
                    dpiScale = _throwDpi,
                });
            }

            if (settled || timedOut)
            {
                StopNativePhysicsLoop();
                _physicsMode = NativePhysicsMode.Idle;
                MoveWindowPhysical(nx, ny, keepZOrder: false);
                ResetCursorPollCache();
                SendGeometry();
                SendToUi(new
                {
                    type = "nativePhysics",
                    phase = "throwEnd",
                    totalBounces = _throwTotalBounces,
                    strongBounces = _throwStrongBounces,
                    gravityEnabled = _settings.GravityEnabled,
                });
                return;
            }

            // Keep pet body instantly catchable mid-flight without waiting for JS hitTest roundtrip
            if (Win32.GetCursorPos(out var curPt))
            {
                var overBody = PetThrowPhysics.IsPointOverPetBody(curPt.X, curPt.Y, nx, ny, _throwDpi, _settings.Scale);
                ApplyClickThrough(!overBody);
            }
        }
    }

    private void FinishNativeDrag(double nowMs, double dpi)
    {
        var velocity = PetThrowPhysics.EstimateReleaseVelocity(_cursorSamples, nowMs, dpi);
        _cursorSamples.Clear();
        _dragActive = false;

        var winH = (int)Math.Round(LogicalHeight * dpi);
        var petCenterX = _lastNativeWinX + (int)Math.Round(PetCenterXCss * dpi);
        var screen = Forms.Screen.FromPoint(new System.Drawing.Point(petCenterX, _lastNativeWinY + winH / 2));
        var work = screen.WorkingArea;

        if (PetThrowPhysics.IsFlingVelocity(velocity, dpi))
        {
            _physicsMode = NativePhysicsMode.Fling;
            _throwWorkArea = work;
            _throwDpi = dpi;
            _throwState = new ThrowPhysicsState
            {
                X = _lastNativeWinX,
                Y = _lastNativeWinY,
                Vx = velocity.Vx,
                Vy = velocity.Vy,
            };
            _throwStartMs = nowMs;
            _throwLastTickMs = nowMs;
            _throwTotalBounces = 0;
            _throwStrongBounces = 0;

            MoveWindowPhysical(_lastNativeWinX, _lastNativeWinY, keepZOrder: false);
            SendToUi(new
            {
                type = "nativePhysics",
                phase = "throwStart",
                vx = velocity.Vx,
                vy = velocity.Vy,
                dpiScale = dpi,
                gravityEnabled = _settings.GravityEnabled,
            });
            return;
        }

        // Calm drop: stop loop, preserve existing edge-peek dock and gravity drop behavior
        StopNativePhysicsLoop();
        _physicsMode = NativePhysicsMode.Idle;
        MoveWindowPhysical(_lastNativeWinX, _lastNativeWinY, keepZOrder: false);
        ResetCursorPollCache();
        SendGeometry();

        var edgeMargin = (int)Math.Round(48.0 * dpi);
        if (petCenterX <= work.Left + edgeMargin)
        {
            SendToUi(new { type = "setEdgeDock", side = "left" });
            return;
        }
        if (petCenterX >= work.Right - edgeMargin)
        {
            SendToUi(new { type = "setEdgeDock", side = "right" });
            return;
        }

        SendToUi(new { type = "nativePhysics", phase = "dragDrop", gravityEnabled = _settings.GravityEnabled });
    }

    private void CancelNativePhysics(bool notifyUi)
    {
        var wasActive = _physicsMode != NativePhysicsMode.Idle || _dragActive;
        StopNativePhysicsLoop();
        _physicsMode = NativePhysicsMode.Idle;
        _dragActive = false;
        _cursorSamples.Clear();
        ResetCursorPollCache();

        if (wasActive && notifyUi && _webReady)
        {
            SendGeometry();
            SendToUi(new { type = "nativePhysics", phase = "dragCancel" });
        }
    }

    private void OnCursorPoll(object? sender, EventArgs e)
    {
        if (!_webReady || _dragActive || _physicsMode != NativePhysicsMode.Idle || !IsVisible || _hwnd == IntPtr.Zero) return;
        if (!Win32.GetCursorPos(out var pt)) return;
        if (!Win32.GetWindowRect(_hwnd, out var rect)) return;

        var inside = pt.X >= rect.Left && pt.X < rect.Right && pt.Y >= rect.Top && pt.Y < rect.Bottom;
        if (!inside)
        {
            if (_wasInsideWindow)
            {
                _wasInsideWindow = false;
                _lastCursorX = int.MinValue;
                _lastCursorY = int.MinValue;
                ApplyClickThrough(true);
                SendToUi(new { type = "cursor", x = -1, y = -1, insideWindow = false });
            }
            return;
        }

        _wasInsideWindow = true;
        if (pt.X == _lastCursorX && pt.Y == _lastCursorY) return;
        _lastCursorX = pt.X;
        _lastCursorY = pt.Y;

        var dpi = GetDpiScale();
        var cssX = (pt.X - rect.Left) / dpi;
        var cssY = (pt.Y - rect.Top) / dpi;
        SendToUi(new { type = "cursor", x = cssX, y = cssY, insideWindow = true });
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            var root = doc.RootElement;
            if (!root.TryGetProperty("type", out var typeProp)) return;
            var msgType = typeProp.GetString();

            switch (msgType)
            {
                case "ready":
                {
                    var isInitialReady = !_hasCompletedInitialReady;
                    _hasCompletedInitialReady = true;
                    Log(isInitialReady ? "UI sent READY message!" : "UI sent READY message after recovery/reload!");
                    _webReady = true;
                    SendToUi(new
                    {
                        type = "init",
                        geometry = BuildGeometry(),
                        scale = _settings.Scale,
                        animationSpeed = _settings.AnimationSpeed,
                        gravityEnabled = _settings.GravityEnabled,
                        paused = _settings.Paused,
                        persona = _settings.Persona,
                        customPersona = BuildCustomPersonaDto(),
                        chatterSettings = BuildChatterSettingsDto(),
                        themeId = _settings.ThemeId,
                        customThemeColor = _settings.CustomThemeColor,
                        hudVisible = _settings.HudVisible,
                        fullscreenDndEnabled = _settings.FullscreenDndEnabled,
                        autoStart = _settings.AutoStart,
                        followAntigravity = _settings.FollowAntigravity,
                        pinnedEngineId = _settings.PinnedEngineId,
                        hookPort = _monitorHub.HookPort,
                        calendarSettings = BuildCalendarSettingsDto(),
                        pomodoro = _pomodoro.GetSnapshot(),
                        systemSense = _systemSense.Latest,
                        updateAvailable = new
                        {
                            hasUpdate = _updateService.Latest.HasUpdate,
                            latestVersion = _updateService.Latest.LatestVersion,
                        },
                    });
                    if (!isInitialReady)
                    {
                        if (_edgeDock != "none")
                        {
                            SendToUi(new { type = "setEdgeDock", side = _edgeDock });
                        }
                        if (_dndHidden)
                        {
                            SendToUi(new { type = "setDndHidden", hidden = true });
                        }
                    }
                    var hadLastUpdateError = _updateService.ConsumeLastUpdateError() != null;
                    if (hadLastUpdateError)
                    {
                        SendToUi(new
                        {
                            type = "showBubble",
                            text = "上次自动更新未能完成，已安全恢复原版本，可在设置中查看详情喵~",
                            durationMs = 5000,
                        });
                    }
                    if (!_startupUpdateCheckScheduled)
                    {
                        _startupUpdateCheckScheduled = true;
                        if (_settings.AutoCheckUpdates && !hadLastUpdateError)
                        {
                            _ = Task.Run(async () =>
                            {
                                await Task.Delay(8000);
                                if (!_isClosing && _settings.AutoCheckUpdates)
                                {
                                    await _updateService.CheckForUpdatesAsync(silent: true);
                                }
                            });
                        }
                    }
                    if (isInitialReady && _launchedByAgy)
                    {
                        SendToUi(new
                        {
                            type = "showBubble",
                            text = "检测到 Antigravity 启动，哈基米自动来报道啦喵~",
                            durationMs = 3600,
                        });
                    }
                    if (_monitorHub.LatestSnapshot != null)
                    {
                        SendToUi(new { type = "monitorUpdate", snapshot = _monitorHub.LatestSnapshot });
                    }
                    else
                    {
                        _monitorHub.TriggerImmediatePoll();
                    }
                    break;
                }

                case "rendererLog":
                {
                    var level = root.TryGetProperty("level", out var lvl) ? lvl.GetString() ?? "info" : "info";
                    var message = root.TryGetProperty("message", out var m) ? m.GetString() ?? "" : "";
                    Log($"[UI/{level}] {message}");
                    break;
                }

                case "hitTest":
                    if (!_dragActive && _physicsMode == NativePhysicsMode.Idle && root.TryGetProperty("hit", out var hitProp))
                    {
                        ApplyClickThrough(!hitProp.GetBoolean());
                    }
                    break;

                case "pointerGrab":
                {
                    var fromEdge = root.TryGetProperty("fromEdge", out var fe) && fe.ValueKind == JsonValueKind.True;
                    BeginNativeGrab(fromEdge);
                    break;
                }

                case "cancelPhysics":
                    CancelNativePhysics(notifyUi: false);
                    break;

                case "dragActive":
                    _dragActive = root.GetProperty("active").GetBoolean();
                    if (_dragActive)
                    {
                        ApplyClickThrough(false);
                        if (_edgeDock != "none")
                        {
                            _edgeDock = "none";
                            UpdateEdgeMenuText();
                        }
                    }
                    break;

                case "moveWindow":
                {
                    var nx = root.GetProperty("x").GetInt32();
                    var ny = root.GetProperty("y").GetInt32();
                    var silent = root.TryGetProperty("silent", out var silentProp) && silentProp.ValueKind == JsonValueKind.True;
                    MoveWindowPhysical(nx, ny);
                    if (!silent)
                    {
                        SendGeometry();
                    }
                    break;
                }

                case "dockEdge":
                {
                    var side = root.GetProperty("side").GetString() ?? "none";
                    DockToScreenEdge(side);
                    break;
                }

                case "statusReport":
                {
                    var name = root.TryGetProperty("actionName", out var n) ? n.GetString() : "";
                    var cached = root.TryGetProperty("cachedCount", out var c) ? c.GetInt32() : 0;
                    _statusItem.Text = $"动作：{name}（缓存 {cached} 组）";
                    break;
                }

                case "pinEngine":
                {
                    var engineId = root.TryGetProperty("engineId", out var eid) && eid.ValueKind == JsonValueKind.String
                        ? eid.GetString()
                        : null;
                    _settings.PinnedEngineId = string.IsNullOrWhiteSpace(engineId) ? null : engineId;
                    _settings.Save(_paths.ConfigPath);
                    _monitorHub.SetPinnedEngine(_settings.PinnedEngineId);
                    break;
                }

                case "clearPendingTasks":
                {
                    var taskId = root.TryGetProperty("taskId", out var tid) && tid.ValueKind == JsonValueKind.String
                        ? tid.GetString()
                        : null;
                    _monitorHub.ClearPendingTasks(taskId);
                    break;
                }

                case "refreshMonitors":
                    _monitorHub.ForceRefreshAll();
                    break;

                case "setPersona":
                {
                    var persona = root.TryGetProperty("persona", out var p) ? p.GetString() : null;
                    if (!string.IsNullOrWhiteSpace(persona))
                    {
                        ApplyPersona(persona, notifyUi: false);
                    }
                    break;
                }

                case "setHudVisible":
                {
                    var vis = root.TryGetProperty("visible", out var v) && v.GetBoolean();
                    _settings.HudVisible = vis;
                    _settings.Save(_paths.ConfigPath);
                    if (_hudItem.Checked != vis) _hudItem.Checked = vis;
                    _panelWindow?.SendSettingsSync();
                    break;
                }

                case "setTheme":
                {
                    var tid = root.TryGetProperty("themeId", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString() : null;
                    var custom = root.TryGetProperty("customThemeColor", out var c) && c.ValueKind == JsonValueKind.String ? c.GetString() : null;
                    ApplyTheme(tid ?? _settings.ThemeId, custom ?? _settings.CustomThemeColor, notifyUi: false);
                    break;
                }

                case "setScale":
                {
                    if (root.TryGetProperty("scale", out var sc) && sc.TryGetDouble(out var val))
                    {
                        _settings.Scale = Math.Clamp(val, 0.55, 1.35);
                        _settings.Save(_paths.ConfigPath);
                        foreach (var pair in _scaleItems) pair.Item.Checked = Math.Abs(pair.Value - _settings.Scale) < 0.02;
                        _panelWindow?.SendSettingsSync();
                    }
                    break;
                }

                case "setAnimationSpeed":
                {
                    if (root.TryGetProperty("speed", out var sp) && sp.TryGetDouble(out var val))
                    {
                        _settings.AnimationSpeed = Math.Round(Math.Clamp(val, 0.5, 1.5), 2);
                        _settings.Save(_paths.ConfigPath);
                        foreach (var pair in _speedItems) pair.Item.Checked = Math.Abs(pair.Value - _settings.AnimationSpeed) < 0.03;
                        _panelWindow?.SendSettingsSync();
                    }
                    break;
                }

                case "setGravity":
                {
                    var en = root.TryGetProperty("enabled", out var g) && g.GetBoolean();
                    _settings.GravityEnabled = en;
                    _settings.Save(_paths.ConfigPath);
                    if (_gravityItem.Checked != en) _gravityItem.Checked = en;
                    _panelWindow?.SendSettingsSync();
                    break;
                }

                case "setPaused":
                {
                    var p = root.TryGetProperty("paused", out var pv) && pv.GetBoolean();
                    _settings.Paused = p;
                    _settings.Save(_paths.ConfigPath);
                    if (_pauseItem.Checked != p) _pauseItem.Checked = p;
                    _panelWindow?.SendSettingsSync();
                    break;
                }

                case "setFullscreenDnd":
                {
                    var en = root.TryGetProperty("enabled", out var f) && f.GetBoolean();
                    _settings.FullscreenDndEnabled = en;
                    _settings.Save(_paths.ConfigPath);
                    SyncMenuCheck(_dndItem, en);
                    _panelWindow?.SendSettingsSync();
                    break;
                }

                case "setAutoStart":
                {
                    var desired = root.TryGetProperty("enabled", out var a) && a.GetBoolean();
                    if (AutoStartService.SetEnabled(desired))
                    {
                        _settings.AutoStart = desired;
                        _settings.Save(_paths.ConfigPath);
                        SyncMenuCheck(_autoStartItem, desired);
                        _panelWindow?.SendSettingsSync();
                    }
                    else
                    {
                        SendPrefsToUi();
                    }
                    break;
                }

                case "setFollowAntigravity":
                {
                    var desired = root.TryGetProperty("enabled", out var fa) && fa.GetBoolean();
                    ApplyFollowAntigravity(desired, showBubble: true, notifyPanel: true, notifyPetPrefs: true);
                    break;
                }

                case "setChatterEnabled":
                {
                    var enabled = root.TryGetProperty("enabled", out var ce) && ce.GetBoolean();
                    _settings.ChatterEnabled = enabled;
                    _settings.Save(_paths.ConfigPath);
                    SyncMenuCheck(_chatterItem, enabled);
                    SendToUi(new { type = "setChatterSettings", settings = BuildChatterSettingsDto() });
                    _panelWindow?.SendSettingsSync();
                    break;
                }

                case "requestAiChatter":
                {
                    var reqId = root.TryGetProperty("requestId", out var rid) && rid.ValueKind == JsonValueKind.String
                        ? rid.GetString() ?? ""
                        : "";
                    var sysPrompt = root.TryGetProperty("systemPrompt", out var sp) && sp.ValueKind == JsonValueKind.String
                        ? sp.GetString() ?? ""
                        : "";
                    var scenePrompt = root.TryGetProperty("scenePrompt", out var scp) && scp.ValueKind == JsonValueKind.String
                        ? scp.GetString() ?? ""
                        : "";
                    if (string.IsNullOrEmpty(reqId) || string.IsNullOrWhiteSpace(scenePrompt)) break;
                    _ = Task.Run(async () =>
                    {
                        var text = await _chatService.GenerateAmbientLineAsync(_settings, sysPrompt, scenePrompt);
                        _ = Dispatcher.BeginInvoke(() => SendToUi(new { type = "aiChatterResult", requestId = reqId, text }));
                    });
                    break;
                }

                case "resetPosition":
                    ResetToTaskbarRight();
                    break;

                case "exitApp":
                    Close();
                    break;

                case "copyClaudeHook":
                    CopyClaudeHookConfig();
                    break;

                case "openPanel":
                {
                    var tab = root.TryGetProperty("tab", out var t) && t.ValueKind == JsonValueKind.String
                        ? t.GetString() ?? "chat"
                        : "chat";
                    OpenPanel(tab);
                    break;
                }
            }
        }
        catch { /* ignore malformed IPC */ }
    }

    private void DockToScreenEdge(string side)
    {
        CancelNativePhysics(notifyUi: false);
        _edgeDock = side;
        UpdateEdgeMenuText();
        Win32.GetWindowRect(_hwnd, out var rect);
        var winW = rect.Right - rect.Left;
        var winH = rect.Bottom - rect.Top;
        var dpi = GetDpiScale();
        var petCenterOffset = (int)Math.Round(PetCenterXCss * dpi);
        var screen = Forms.Screen.FromPoint(new System.Drawing.Point(rect.Left + petCenterOffset, rect.Top + winH / 2));
        var work = screen.WorkingArea;
        var footOffset = (int)Math.Round((LogicalHeight - FootMarginBottomCss) * dpi);

        if (side == "left")
        {
            MoveWindowPhysical(work.Left, Math.Clamp(rect.Top, work.Top, work.Bottom - winH));
        }
        else if (side == "right")
        {
            MoveWindowPhysical(work.Right - winW, Math.Clamp(rect.Top, work.Top, work.Bottom - winH));
        }
        else
        {
            var pad = (int)Math.Round(80 * dpi);
            var nx = Math.Clamp(rect.Left, work.Left - petCenterOffset + pad, work.Right - petCenterOffset - pad);
            var ny = _settings.GravityEnabled
                ? work.Bottom - footOffset
                : Math.Clamp(rect.Top, work.Top, work.Bottom - footOffset);
            MoveWindowPhysical(nx, ny);
        }
        SendGeometry();
    }

    private void ApplyClickThrough(bool clickThrough)
    {
        if (_clickThrough == clickThrough) return;
        _clickThrough = clickThrough;
        Win32.SetClickThrough(_hwnd, clickThrough);
    }

    private double GetDpiScale()
    {
        try
        {
            if (_hwnd != IntPtr.Zero)
            {
                var dpi = Win32.GetDpiForWindow(_hwnd);
                if (dpi >= 96) return dpi / 96.0;
            }
            var vdpi = VisualTreeHelper.GetDpi(this);
            if (vdpi.DpiScaleX > 0) return vdpi.DpiScaleX;
        }
        catch { /* fallback */ }
        return 1.0;
    }

    private object BuildGeometry()
    {
        Win32.GetWindowRect(_hwnd, out var rect);
        var winW = rect.Right - rect.Left;
        var winH = rect.Bottom - rect.Top;
        var dpi = GetDpiScale();
        var petCenterOffset = (int)Math.Round(PetCenterXCss * dpi);
        var screen = Forms.Screen.FromPoint(new System.Drawing.Point(rect.Left + petCenterOffset, rect.Top + winH / 2));
        var w = screen.WorkingArea;
        return new
        {
            winX = rect.Left,
            winY = rect.Top,
            winWidth = winW,
            winHeight = winH,
            workLeft = w.Left,
            workTop = w.Top,
            workRight = w.Right,
            workBottom = w.Bottom,
            dpiScale = dpi,
        };
    }

    private void SendGeometry() => SendToUi(new { type = "geometry", geometry = BuildGeometry() });

    private void SendToUi(object payload)
    {
        if (!_webReady || _webView.CoreWebView2 == null) return;
        try
        {
            _webView.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(payload));
        }
        catch { /* ignore during shutdown */ }
    }

    private Forms.ContextMenuStrip BuildContextMenu()
    {
        var menu = new Forms.ContextMenuStrip();

        _statusItem = new Forms.ToolStripMenuItem("HakimiPet 就绪") { Enabled = false };
        menu.Items.Add(_statusItem);

        _engineStatusItem = new Forms.ToolStripMenuItem("多引擎检测中...") { Enabled = false };
        menu.Items.Add(_engineStatusItem);
        menu.Items.Add(new Forms.ToolStripSeparator());

        menu.Items.Add("打开控制面板 · AI 对话 (Alt+Space)", null, (_, _) => Dispatcher.Invoke(() => OpenPanel("chat")));
        menu.Items.Add("151 动作图鉴一键预览", null, (_, _) => Dispatcher.Invoke(() => OpenPanel("gallery")));
        menu.Items.Add("专注番茄钟与健康提醒", null, (_, _) => Dispatcher.Invoke(() => OpenPanel("focus")));
        menu.Items.Add("全年农历节日与作息", null, (_, _) => Dispatcher.Invoke(() => OpenPanel("calendar")));
        menu.Items.Add(new Forms.ToolStripSeparator());

        menu.Items.Add("查看当前额度表现（钱袋动画）", null, (_, _) =>
            Dispatcher.Invoke(() => SendToUi(new { type = "triggerQuotaCheck" })));
        menu.Items.Add("随机说一句 / 吐槽当前场景", null, (_, _) =>
            Dispatcher.Invoke(() => SendToUi(new { type = "triggerChatter", mode = "auto" })));

        _hudItem = new Forms.ToolStripMenuItem("显示悬浮状态胶囊 HUD")
        {
            Checked = _settings.HudVisible,
            CheckOnClick = true,
        };
        _hudItem.CheckedChanged += (_, _) =>
        {
            _settings.HudVisible = _hudItem.Checked;
            _settings.Save(_paths.ConfigPath);
            Dispatcher.Invoke(() => SendToUi(new { type = "setHudVisible", visible = _settings.HudVisible }));
        };
        menu.Items.Add(_hudItem);

        var monitorMenu = new Forms.ToolStripMenuItem("多引擎监控");
        monitorMenu.DropDownItems.Add("立即刷新实时额度与引擎", null, (_, _) => _monitorHub.ForceRefreshAll());
        monitorMenu.DropDownItems.Add("自动跟随活跃引擎", null, (_, _) =>
        {
            _settings.PinnedEngineId = null;
            _settings.Save(_paths.ConfigPath);
            _monitorHub.SetPinnedEngine(null);
        });
        monitorMenu.DropDownItems.Add(new Forms.ToolStripSeparator());
        monitorMenu.DropDownItems.Add("复制 Claude Code Hook 配置", null, (_, _) => Dispatcher.Invoke(CopyClaudeHookConfig));
        _hookStatusItem = new Forms.ToolStripMenuItem($"Hook 端口: 127.0.0.1:{_settings.HookPort}") { Enabled = false };
        monitorMenu.DropDownItems.Add(_hookStatusItem);
        menu.Items.Add(monitorMenu);

        var personaMenu = new Forms.ToolStripMenuItem("性格人设预设");
        var customPersonaLabel = string.IsNullOrWhiteSpace(_settings.CustomPersonaName)
            ? "自定义人设"
            : $"自定义：{_settings.CustomPersonaName}";
        var personas = new (string Label, string Id)[]
        {
            ("均衡元气猫耳娘（默认）", "genki_default"),
            ("傲娇毒舌猫耳娘", "tsundere"),
            ("温柔治愈系", "gentle"),
            ("码农吐槽搭子", "coder_buddy"),
            (customPersonaLabel, "custom"),
        };
        _personaItems.Clear();
        foreach (var (label, id) in personas)
        {
            var item = new Forms.ToolStripMenuItem(label)
            {
                Checked = string.Equals(_settings.Persona, id, StringComparison.OrdinalIgnoreCase),
            };
            _personaItems.Add((item, id));
            item.Click += (_, _) => Dispatcher.Invoke(() => ApplyPersona(id, notifyUi: true));
            personaMenu.DropDownItems.Add(item);
        }
        menu.Items.Add(personaMenu);

        var themeMenu = new Forms.ToolStripMenuItem("主题配色");
        var themes = new (string Label, string Id)[]
        {
            ("星光紫夜（深色默认）", "starlight_purple"),
            ("薰衣草浅紫（浅色）", "lavender_mist"),
            ("樱花粉夜（深色）", "sakura_pink"),
            ("极光青蓝（深色）", "cyber_cyan"),
            ("森系薄荷（深色）", "emerald_mint"),
            ("落日琥珀（深色）", "sunset_amber"),
            ("晴空浅白（浅色）", "cloud_snow"),
            ("草莓奶油（浅色）", "rose_cream"),
        };
        _themeItems.Clear();
        foreach (var (label, id) in themes)
        {
            var item = new Forms.ToolStripMenuItem(label)
            {
                Checked = string.Equals(_settings.ThemeId, id, StringComparison.OrdinalIgnoreCase),
            };
            _themeItems.Add((item, id));
            item.Click += (_, _) => Dispatcher.Invoke(() => ApplyTheme(id, "", notifyUi: true));
            themeMenu.DropDownItems.Add(item);
        }
        menu.Items.Add(themeMenu);

        menu.Items.Add(new Forms.ToolStripSeparator());

        var quickMenu = new Forms.ToolStripMenuItem("快捷表演");
        var showcases = new (string Label, string Id, string? Bubble)[]
        {
            ("可爱宅舞", "talent_dance_cute", "来一段元气宅舞~"),
            ("优雅猫耳娘舞", "talent_dance_elegant", "请欣赏本小姐的舞姿喵~"),
            ("小提琴演奏", "talent_violin", "给你拉一首舒缓的小提琴曲~"),
            ("放烟花", "fest_fireworks", "砰砰！烟花好看吗~"),
            ("吃 Token", "work_eat_token", "啊呜啊呜，Token 真好吃！"),
            ("写代码", "work_coding", "噼里啪啦，Bug 退散！"),
            ("余额-钱袋满溢", "quota_full", "钱包鼓鼓的，今天随便花！"),
            ("余额-分文不剩", "quota_empty", "呜呜…一分钱都不剩啦…"),
            ("涮火锅", "meal_hotpot", "天冷就该涮火锅喵~"),
            ("星星精灵现世", "talent_star_spirit", "星辰之力显现！"),
        };
        foreach (var (label, id, bubble) in showcases)
        {
            quickMenu.DropDownItems.Add(label, null, (_, _) =>
                Dispatcher.Invoke(() => SendToUi(new { type = "playAction", actionId = id, bubble })));
        }
        menu.Items.Add(quickMenu);

        menu.Items.Add("出去逛一圈", null, (_, _) => Dispatcher.Invoke(() => SendToUi(new { type = "triggerPatrol" })));

        _edgeItem = new Forms.ToolStripMenuItem("贴边探头隐藏", null, (_, _) =>
        {
            var next = _edgeDock == "none" ? "right" : "none";
            Dispatcher.Invoke(() => SendToUi(new { type = "setEdgeDock", side = next }));
        });
        menu.Items.Add(_edgeItem);

        var scaleMenu = new Forms.ToolStripMenuItem("显示大小");
        var scales = new (string Label, double Value)[]
        {
            ("小巧 (60%)", 0.60),
            ("精致 (72%)", 0.72),
            ("标准 (82%)", 0.82),
            ("大号 (100%)", 1.00),
            ("超大展示 (125%)", 1.25),
        };
        _scaleItems.Clear();
        foreach (var (label, val) in scales)
        {
            var item = new Forms.ToolStripMenuItem(label)
            {
                Checked = Math.Abs(_settings.Scale - val) < 0.02,
            };
            _scaleItems.Add((item, val));
            item.Click += (_, _) =>
            {
                _settings.Scale = val;
                _settings.Save(_paths.ConfigPath);
                foreach (var pair in _scaleItems) pair.Item.Checked = Math.Abs(pair.Value - val) < 0.02;
                Dispatcher.Invoke(() =>
                {
                    SendToUi(new { type = "setScale", scale = val });
                    _panelWindow?.SendSettingsSync();
                });
            };
            scaleMenu.DropDownItems.Add(item);
        }
        menu.Items.Add(scaleMenu);

        var speedMenu = new Forms.ToolStripMenuItem("动作速度");
        var speeds = new (string Label, double Value)[]
        {
            ("舒缓 (0.75x)", 0.75),
            ("轻柔 (0.85x)", 0.85),
            ("自然 (1.0x)", 1.00),
            ("轻快 (1.2x)", 1.20),
            ("活力 (1.4x)", 1.40),
        };
        _speedItems.Clear();
        foreach (var (label, val) in speeds)
        {
            var item = new Forms.ToolStripMenuItem(label)
            {
                Checked = Math.Abs(_settings.AnimationSpeed - val) < 0.03,
            };
            _speedItems.Add((item, val));
            item.Click += (_, _) =>
            {
                _settings.AnimationSpeed = val;
                _settings.Save(_paths.ConfigPath);
                foreach (var pair in _speedItems) pair.Item.Checked = Math.Abs(pair.Value - val) < 0.03;
                Dispatcher.Invoke(() =>
                {
                    SendToUi(new { type = "setAnimationSpeed", speed = val });
                    _panelWindow?.SendSettingsSync();
                });
            };
            speedMenu.DropDownItems.Add(item);
        }
        menu.Items.Add(speedMenu);

        _gravityItem = new Forms.ToolStripMenuItem("重力吸附任务栏")
        {
            Checked = _settings.GravityEnabled,
            CheckOnClick = true,
        };
        _gravityItem.CheckedChanged += (_, _) =>
        {
            _settings.GravityEnabled = _gravityItem.Checked;
            _settings.Save(_paths.ConfigPath);
            Dispatcher.Invoke(() => SendToUi(new { type = "setGravity", enabled = _settings.GravityEnabled }));
        };
        menu.Items.Add(_gravityItem);

        _pauseItem = new Forms.ToolStripMenuItem("暂停动画")
        {
            Checked = _settings.Paused,
            CheckOnClick = true,
        };
        _pauseItem.CheckedChanged += (_, _) =>
        {
            _settings.Paused = _pauseItem.Checked;
            _settings.Save(_paths.ConfigPath);
            Dispatcher.Invoke(() => SendToUi(new { type = "setPaused", paused = _settings.Paused }));
        };
        menu.Items.Add(_pauseItem);

        _dndItem = new Forms.ToolStripMenuItem("全屏自动免打扰")
        {
            Checked = _settings.FullscreenDndEnabled,
            CheckOnClick = true,
        };
        _dndItem.CheckedChanged += (_, _) =>
        {
            if (_syncingMenuChecks) return;
            _settings.FullscreenDndEnabled = _dndItem.Checked;
            _settings.Save(_paths.ConfigPath);
            Dispatcher.Invoke(() =>
            {
                SendPrefsToUi();
                _panelWindow?.SendSettingsSync();
            });
        };
        menu.Items.Add(_dndItem);

        _autoStartItem = new Forms.ToolStripMenuItem("开机自动启动")
        {
            Checked = _settings.AutoStart,
            CheckOnClick = true,
        };
        _autoStartItem.CheckedChanged += (_, _) =>
        {
            if (_syncingMenuChecks) return;
            var desired = _autoStartItem.Checked;
            if (AutoStartService.SetEnabled(desired))
            {
                _settings.AutoStart = desired;
                _settings.Save(_paths.ConfigPath);
                Dispatcher.Invoke(() =>
                {
                    SendPrefsToUi();
                    _panelWindow?.SendSettingsSync();
                });
            }
            else
            {
                SyncMenuCheck(_autoStartItem, _settings.AutoStart);
            }
        };
        menu.Items.Add(_autoStartItem);

        _followAgyItem = new Forms.ToolStripMenuItem("随 Antigravity 自动启停")
        {
            Checked = _settings.FollowAntigravity,
            CheckOnClick = true,
        };
        _followAgyItem.CheckedChanged += (_, _) =>
        {
            if (_syncingMenuChecks) return;
            var desired = _followAgyItem.Checked;
            Dispatcher.Invoke(() =>
                ApplyFollowAntigravity(desired, showBubble: true, notifyPanel: true, notifyPetPrefs: true));
        };
        menu.Items.Add(_followAgyItem);

        _chatterItem = new Forms.ToolStripMenuItem("自动随机说话与吐槽")
        {
            Checked = _settings.ChatterEnabled,
            CheckOnClick = true,
        };
        _chatterItem.CheckedChanged += (_, _) =>
        {
            if (_syncingMenuChecks) return;
            _settings.ChatterEnabled = _chatterItem.Checked;
            _settings.Save(_paths.ConfigPath);
            Dispatcher.Invoke(() =>
            {
                SendToUi(new { type = "setChatterSettings", settings = BuildChatterSettingsDto() });
                _panelWindow?.SendSettingsSync();
            });
        };
        menu.Items.Add(_chatterItem);

        menu.Items.Add("回到右下角", null, (_, _) => Dispatcher.Invoke(ResetToTaskbarRight));
        _updateMenuItem = new Forms.ToolStripMenuItem("检查更新", null, (_, _) => Dispatcher.Invoke(() =>
        {
            OpenPanel("about");
            _ = _updateService.CheckForUpdatesAsync(silent: false);
        }));
        menu.Items.Add(_updateMenuItem);
        menu.Items.Add(new Forms.ToolStripSeparator());
        menu.Items.Add("退出 HakimiPet", null, (_, _) => Dispatcher.Invoke(Close));

        return menu;
    }

    private void UpdateEdgeMenuText()
    {
        _edgeItem.Text = _edgeDock == "none" ? "贴边探头隐藏" : "退出贴边探头";
    }

    private void UpdateHookStatusMenu()
    {
        _hookStatusItem.Text = _monitorHub.HookRunning
            ? $"本地 Hook 服务已开启 (127.0.0.1:{_monitorHub.HookPort})"
            : $"本地 Hook 服务未启动 (端口 {_monitorHub.HookPort} 被占用)";
    }

    private void ApplyPersona(string personaId, bool notifyUi)
    {
        _settings.Persona = personaId;
        _settings.Save(_paths.ConfigPath);
        foreach (var (item, id) in _personaItems)
        {
            item.Checked = string.Equals(id, personaId, StringComparison.OrdinalIgnoreCase);
        }
        if (notifyUi)
        {
            SendToUi(new { type = "setPersona", persona = personaId });
        }
        _panelWindow?.SendSettingsSync();
    }

    private void ApplyTheme(string themeId, string customColor, bool notifyUi)
    {
        _settings.ThemeId = string.IsNullOrWhiteSpace(themeId) ? "starlight_purple" : themeId.Trim();
        _settings.CustomThemeColor = customColor?.Trim() ?? "";
        _settings.Save(_paths.ConfigPath);

        foreach (var (item, id) in _themeItems)
        {
            item.Checked = string.Equals(id, _settings.ThemeId, StringComparison.OrdinalIgnoreCase);
        }
        ThemedMenuRenderer.ApplyToMenu(_menu, _settings.ThemeId, _settings.CustomThemeColor);
        _panelWindow?.SendSettingsSync();

        if (notifyUi)
        {
            SendToUi(new
            {
                type = "setTheme",
                themeId = _settings.ThemeId,
                customThemeColor = _settings.CustomThemeColor,
            });
        }
    }

    private void SyncMenuCheck(Forms.ToolStripMenuItem item, bool checkedState)
    {
        if (item.Checked == checkedState) return;
        _syncingMenuChecks = true;
        try
        {
            item.Checked = checkedState;
        }
        finally
        {
            _syncingMenuChecks = false;
        }
    }

    private void SendPrefsToUi() => SendToUi(new
    {
        type = "setPrefs",
        fullscreenDndEnabled = _settings.FullscreenDndEnabled,
        autoStart = _settings.AutoStart,
        followAntigravity = _settings.FollowAntigravity,
    });

    private void ApplyFollowAntigravity(bool desired, bool showBubble, bool notifyPanel, bool notifyPetPrefs)
    {
        _settings.FollowAntigravity = desired;
        // Persist BEFORE launching --agy-guard so the background watcher immediately reads FollowAntigravity = true
        _settings.Save(_paths.ConfigPath);

        var ok = AgyLifecycleService.SetGuardEnabled(desired);
        if (!ok && desired)
        {
            _settings.FollowAntigravity = false;
            _settings.Save(_paths.ConfigPath);
        }

        _agyMissingSince = null;
        _agyClosing = false;
        if (_settings.FollowAntigravity)
        {
            _sawAgyRunning = AgyLifecycleService.IsAntigravityRunning();
        }

        SyncMenuCheck(_followAgyItem, _settings.FollowAntigravity);
        if (notifyPetPrefs) SendPrefsToUi();
        if (notifyPanel) _panelWindow?.SendSettingsSync();

        if (showBubble && _webReady)
        {
            var text = _settings.FollowAntigravity
                ? (_sawAgyRunning
                    ? "已开启 Antigravity 联动喵~ 下次打开 AGY 会自动出现，关闭 AGY 后也会跟着休眠！"
                    : "已开启 Antigravity 联动喵~ 当前未检测到 AGY，启动后将自动联动！")
                : (desired && !ok
                    ? "开启 Antigravity 联动失败，请检查权限后重试喵~"
                    : "已关闭 Antigravity 联动，哈基米现在保持独立运行啦~");
            SendToUi(new { type = "showBubble", text, durationMs = 4200 });
        }
    }

    private async void OnAgyWatchTick(object? sender, EventArgs e)
    {
        try
        {
            if (!_settings.FollowAntigravity || _agyClosing || _isClosing)
            {
                _agyMissingSince = null;
                return;
            }

            if (AgyLifecycleService.IsAntigravityRunning())
            {
                _sawAgyRunning = true;
                _agyMissingSince = null;
                return;
            }

            // Only auto-close after Antigravity has been observed running during this session,
            // so launching HakimiPet manually while AGY is closed still lets the user configure it.
            if (!_sawAgyRunning) return;

            var now = DateTime.UtcNow;
            _agyMissingSince ??= now;
            if ((now - _agyMissingSince.Value).TotalSeconds < 6.0) return;

            _agyClosing = true;
            Log("Antigravity exited for >= 6s while FollowAntigravity=true; playing goodbye and closing.");
            if (_webReady)
            {
                SendToUi(new
                {
                    type = "playAction",
                    actionId = "rig_bye",
                    bubble = "Antigravity 已关闭，哈基米先去休息啦，下次打开再见喵~",
                });
                await Task.Delay(1600);
            }

            if (_isClosing) return;

            // Re-check before closing in case the user disabled linkage or reopened Antigravity during goodbye
            if (!_settings.FollowAntigravity || AgyLifecycleService.IsAntigravityRunning())
            {
                _agyClosing = false;
                _agyMissingSince = null;
                return;
            }

            _agyWatchTimer.Stop();
            Close();
        }
        catch
        {
            _agyClosing = false;
        }
    }

    private void CopyClaudeHookConfig()
    {
        var port = _monitorHub.HookPort;
        var cmd = $"powershell -NoProfile -WindowStyle Hidden -Command \"$b=[Console]::In.ReadToEnd(); Invoke-RestMethod -Uri 'http://127.0.0.1:{port}/api/v1/claude/hook' -Method Post -ContentType 'application/json' -Body $b | Out-Null\"";
        var hookObj = new Dictionary<string, object>
        {
            ["hooks"] = new Dictionary<string, object>
            {
                ["UserPromptSubmit"] = new[] { new { hooks = new[] { new { type = "command", command = cmd } } } },
                ["PreToolUse"] = new[] { new { matcher = "*", hooks = new[] { new { type = "command", command = cmd } } } },
                ["PostToolUse"] = new[] { new { matcher = "*", hooks = new[] { new { type = "command", command = cmd } } } },
                ["Notification"] = new[] { new { hooks = new[] { new { type = "command", command = cmd } } } },
                ["PreCompact"] = new[] { new { hooks = new[] { new { type = "command", command = cmd } } } },
                ["Stop"] = new[] { new { hooks = new[] { new { type = "command", command = cmd } } } },
            },
        };
        var json = JsonSerializer.Serialize(hookObj, new JsonSerializerOptions { WriteIndented = true });
        try
        {
            System.Windows.Clipboard.SetText(json);
            SendToUi(new
            {
                type = "showBubble",
                text = "已复制 Claude Code Hook 配置！粘贴到 ~/.claude/settings.json 即可秒级联动喵~",
                durationMs = 4500,
            });
        }
        catch { /* ignore clipboard contention */ }
    }

    private void OnMonitorSnapshotUpdated(MultiEngineHubSnapshot snapshot)
    {
        Dispatcher.BeginInvoke(() =>
        {
            var detected = snapshot.Engines.Where(e => e.Detected).ToList();
            var parts = new List<string>();
            foreach (var eng in detected.Take(4))
            {
                if (eng.LimitingQuota.HasValue)
                    parts.Add($"{eng.ShortName} {Math.Round(eng.LimitingQuota.Value * 100)}%");
                else if (eng.RunningCount > 0)
                    parts.Add($"{eng.ShortName} {eng.ActivityLabel}");
            }
            var summary = parts.Count > 0
                ? $"监控：{string.Join(" · ", parts)}（共 {detected.Count} 引擎）"
                : $"监控：已检测到 {detected.Count} 个 AI 引擎";
            _engineStatusItem.Text = summary;

            var trayTip = parts.Count > 0
                ? $"HakimiPet · {string.Join(" | ", parts.Take(2))}"
                : "HakimiPet 哈基米桌宠";
            _trayIcon.Text = trayTip.Length > 63 ? trayTip[..63] : trayTip;

            if (_webReady)
            {
                SendToUi(new { type = "monitorUpdate", snapshot });
            }
            _panelWindow?.PushMonitorSnapshot(snapshot);
        });
    }

    private object BuildCalendarSettingsDto() => new
    {
        calendarEnabled = _settings.CalendarEnabled,
        userBirthday = _settings.UserBirthday,
        breakfastHour = _settings.BreakfastHour,
        lunchHour = _settings.LunchHour,
        dinnerHour = _settings.DinnerHour,
        lateNightHour = _settings.LateNightHour,
    };

    private object BuildCustomPersonaDto() => new
    {
        name = _settings.CustomPersonaName,
        shortName = _settings.CustomPersonaShortName,
        tagline = _settings.CustomPersonaTagline,
        systemPrompt = _settings.CustomPersonaPrompt,
        styleBase = _settings.CustomPersonaStyleBase,
        catchphrase = _settings.CustomPersonaCatchphrase,
        lines = _settings.CustomPersonaLines,
    };

    private object BuildChatterSettingsDto() => new
    {
        enabled = _settings.ChatterEnabled,
        intervalMinutes = _settings.ChatterIntervalMinutes,
        roastMode = _settings.ChatterRoastMode,
        useAi = _settings.ChatterUseAi,
    };

    private void RefreshCustomPersonaTrayLabel()
    {
        var customItem = _personaItems.FirstOrDefault(p => p.Id == "custom").Item;
        if (customItem != null)
        {
            customItem.Text = string.IsNullOrWhiteSpace(_settings.CustomPersonaName)
                ? "自定义人设"
                : $"自定义：{_settings.CustomPersonaName}";
        }
    }

    private void TogglePanel(string tab)
    {
        if (_panelWindow != null && _panelWindow.IsVisible && _panelWindow.IsActive)
        {
            _panelWindow.Hide();
            return;
        }
        OpenPanel(tab);
    }

    private void OpenPanel(string tab)
    {
        if (_panelWindow == null)
        {
            _panelWindow = new PanelWindow(_paths, _settings, OnPanelMessage);
        }
        _panelWindow.OpenTab(tab, _monitorHub.LatestSnapshot, _chatService.GetStoreSnapshot(), _pomodoro.GetSnapshot(), _systemSense.Latest, _updateService.Latest);
    }

    private void OnUpdateStateChanged(UpdateStateSnapshot state)
    {
        _ = Dispatcher.BeginInvoke(() =>
        {
            if (_isClosing) return;

            if (_updateMenuItem != null)
            {
                _updateMenuItem.Text = state.HasUpdate && !string.IsNullOrWhiteSpace(state.LatestVersion)
                    ? $"检查更新（发现 v{state.LatestVersion}）"
                    : "检查更新";
            }

            _panelWindow?.PushUpdateState(state);

            if (_webReady)
            {
                SendToUi(new
                {
                    type = "updateAvailable",
                    hasUpdate = state.HasUpdate,
                    latestVersion = state.LatestVersion,
                });

                if (state.HasUpdate &&
                    !string.IsNullOrWhiteSpace(state.LatestVersion) &&
                    !string.Equals(_notifiedUpdateVersion, state.LatestVersion, StringComparison.OrdinalIgnoreCase) &&
                    !_dndHidden &&
                    _edgeDock == "none" &&
                    !_dragActive &&
                    _physicsMode == NativePhysicsMode.Idle)
                {
                    _notifiedUpdateVersion = state.LatestVersion;
                    SendToUi(new
                    {
                        type = "playAction",
                        actionId = "rig_update",
                        bubble = $"叮咚！发现新版本 v{state.LatestVersion}，打开「关于与更新」就能一键更新喵~",
                    });
                }
            }
        });
    }

    private void OnSystemSenseUpdated(SystemSenseSnapshot snap, List<SystemSenseEvent> events)
    {
        _ = Dispatcher.BeginInvoke(() =>
        {
            // 1. Apply Zero-CPU Fullscreen / Lock-Screen DND hide & restore
            if (snap.FullscreenDnd != _dndHidden)
            {
                _dndHidden = snap.FullscreenDnd;
                if (_dndHidden)
                {
                    CancelNativePhysics(notifyUi: true);
                    _cursorTimer.Stop();
                    if (_webReady) SendToUi(new { type = "setDndHidden", hidden = true, reason = snap.DndReason });
                    Visibility = Visibility.Hidden;
                }
                else
                {
                    Visibility = Visibility.Visible;
                    if (_hwnd != IntPtr.Zero)
                    {
                        Win32.SetWindowPos(_hwnd, Win32.HWND_TOPMOST, 0, 0, 0, 0,
                            Win32.SWP_NOMOVE | Win32.SWP_NOSIZE | Win32.SWP_NOACTIVATE);
                    }
                    _cursorTimer.Start();
                    if (_webReady) SendToUi(new { type = "setDndHidden", hidden = false });
                }
            }

            // 2. Push snapshot to PetWindow when meaningful fields change or discrete events fire
            var idleBucket = snap.IsAfk ? 2 : (snap.IdleSeconds >= 45 ? 1 : 0);
            var senseKey = $"{snap.Enabled}|{snap.FullscreenDnd}|{snap.ForegroundCategory}|{snap.ForegroundApp ?? ""}|{snap.IsAfk}|{idleBucket}|{snap.ActiveStreakMinutes}";
            if (_webReady && (events.Count > 0 || senseKey != _lastSenseKey))
            {
                _lastSenseKey = senseKey;
                SendToUi(new { type = "systemSenseUpdate", snapshot = snap, events });
            }

            _panelWindow?.PushSystemSenseSnapshot(snap);
        });
    }

    private void OnPomodoroChanged(PomodoroSnapshot snap, string? eventType)
    {
        _ = Dispatcher.BeginInvoke(() =>
        {
            if (_webReady)
            {
                SendToUi(new { type = "pomodoroUpdate", snapshot = snap, eventType });
            }
            _panelWindow?.PushPomodoroSnapshot(snap);
        });
    }

    private void OnPanelMessage(JsonElement root)
    {
        if (!root.TryGetProperty("type", out var tProp) || tProp.ValueKind != JsonValueKind.String) return;
        var msgType = tProp.GetString();

        switch (msgType)
        {
            case "playAction":
            {
                var actionId = root.TryGetProperty("actionId", out var a) ? a.GetString() : null;
                var bubble = root.TryGetProperty("bubble", out var b) && b.ValueKind == JsonValueKind.String ? b.GetString() : null;
                if (!string.IsNullOrWhiteSpace(actionId))
                {
                    SendToUi(new { type = "playAction", actionId, bubble });
                }
                break;
            }

            case "triggerQuotaCheck":
            {
                var eid = root.TryGetProperty("engineId", out var e) && e.ValueKind == JsonValueKind.String ? e.GetString() : null;
                SendToUi(new { type = "triggerQuotaCheck", engineId = eid });
                break;
            }

            case "triggerChatter":
            {
                var mode = root.TryGetProperty("mode", out var m) && m.ValueKind == JsonValueKind.String ? m.GetString() ?? "auto" : "auto";
                var scene = root.TryGetProperty("scene", out var sc) && sc.ValueKind == JsonValueKind.String ? sc.GetString() : null;
                SendToUi(new { type = "triggerChatter", mode, scene });
                break;
            }

            case "triggerPatrol":
                SendToUi(new { type = "triggerPatrol" });
                break;

            case "setEdgeDock":
            {
                var side = root.TryGetProperty("side", out var s) ? s.GetString() ?? "none" : "none";
                SendToUi(new { type = "setEdgeDock", side });
                break;
            }

            case "resetPosition":
                ResetToTaskbarRight();
                break;

            case "pinEngine":
            {
                var eid = root.TryGetProperty("engineId", out var e) && e.ValueKind == JsonValueKind.String ? e.GetString() : null;
                _settings.PinnedEngineId = string.IsNullOrWhiteSpace(eid) ? null : eid;
                _settings.Save(_paths.ConfigPath);
                _monitorHub.SetPinnedEngine(_settings.PinnedEngineId);
                break;
            }

            case "clearPendingTasks":
            {
                var tid = root.TryGetProperty("taskId", out var t) && t.ValueKind == JsonValueKind.String ? t.GetString() : null;
                _monitorHub.ClearPendingTasks(tid);
                break;
            }

            case "refreshMonitors":
                _monitorHub.ForceRefreshAll();
                break;

            case "copyClaudeHook":
                CopyClaudeHookConfig();
                break;

            case "sendTestHook":
            {
                var engineId = root.TryGetProperty("engineId", out var e) ? e.GetString() ?? "claude" : "claude";
                var activity = root.TryGetProperty("activity", out var a) ? a.GetString() ?? "writing" : "writing";
                var title = root.TryGetProperty("title", out var tt) ? tt.GetString() ?? "Hook 联动测试" : "Hook 联动测试";
                var bubble = root.TryGetProperty("bubble", out var bb) && bb.ValueKind == JsonValueKind.String ? bb.GetString() : null;
                var port = _monitorHub.HookPort;
                _ = Task.Run(async () =>
                {
                    try
                    {
                        using var client = new System.Net.Http.HttpClient { Timeout = TimeSpan.FromSeconds(3) };
                        var body = JsonSerializer.Serialize(new { engineId, activity, title, bubble, ttlSeconds = 12 });
                        using var content = new System.Net.Http.StringContent(body, System.Text.Encoding.UTF8, "application/json");
                        await client.PostAsync($"http://127.0.0.1:{port}/api/v1/pet/state", content);
                    }
                    catch { /* ignore */ }
                });
                break;
            }

            case "chatSend":
            {
                var text = root.TryGetProperty("text", out var txt) ? txt.GetString() : null;
                var sysPrompt = root.TryGetProperty("systemPrompt", out var sp) ? sp.GetString() ?? "" : "";
                if (string.IsNullOrWhiteSpace(text)) break;

                _ = Task.Run(() => _chatService.StreamChatAsync(
                    _settings,
                    text.Trim(),
                    sysPrompt,
                    onPhase: (phase, previewBubble) =>
                    {
                        Dispatcher.BeginInvoke(() => SendToUi(new { type = "chatSync", phase, bubble = previewBubble }));
                    },
                    onDelta: (msgId, contentDelta, reasoningDelta) =>
                    {
                        Dispatcher.BeginInvoke(() => _panelWindow?.SendToPanel(new
                        {
                            type = "chatDelta",
                            id = msgId,
                            contentDelta,
                            reasoningDelta,
                        }));
                    },
                    onComplete: (msg, store) =>
                    {
                        Dispatcher.BeginInvoke(() => _panelWindow?.SendToPanel(new
                        {
                            type = "chatDone",
                            message = msg,
                            store,
                        }));
                    },
                    onError: (msgId, errorMsg) =>
                    {
                        Dispatcher.BeginInvoke(() => _panelWindow?.SendToPanel(new
                        {
                            type = "chatError",
                            id = msgId,
                            error = errorMsg,
                        }));
                    }));
                break;
            }

            case "chatCancel":
                _chatService.CancelActive();
                break;

            case "chatClear":
                _chatService.ClearHistory();
                _panelWindow?.SendToPanel(new { type = "chatStore", store = _chatService.GetStoreSnapshot() });
                break;

            case "testAiConnection":
            {
                _ = Task.Run(async () =>
                {
                    var (ok, message, latencyMs) = await _chatService.TestConnectionAsync(_settings);
                    _ = Dispatcher.BeginInvoke(() => _panelWindow?.SendToPanel(new
                    {
                        type = "aiTestResult",
                        ok,
                        message,
                        latencyMs,
                    }));
                });
                break;
            }

            case "updateSettings":
            {
                if (!root.TryGetProperty("patch", out var patch) || patch.ValueKind != JsonValueKind.Object) break;
                ApplySettingsPatch(patch);
                break;
            }

            case "pomoStart":
            {
                var phase = root.TryGetProperty("phase", out var ph) && ph.ValueKind == JsonValueKind.String ? ph.GetString() : null;
                _pomodoro.Start(phase);
                break;
            }

            case "pomoPause":
                _pomodoro.Pause();
                break;

            case "pomoResume":
                _pomodoro.Resume();
                break;

            case "pomoReset":
                _pomodoro.Reset();
                break;

            case "pomoSkip":
                _pomodoro.Skip();
                break;

            case "resetHealthTimers":
                _systemSense.ResetHealthTimers();
                break;

            case "testSystemEvent":
            {
                var evType = root.TryGetProperty("eventType", out var et) ? et.GetString() ?? "sedentary_remind" : "sedentary_remind";
                var fakeEvt = new SystemSenseEvent
                {
                    Type = evType,
                    App = evType == "ide_coding" ? "Code" : evType == "game_detected" ? "Steam" : null,
                    Minutes = evType == "sedentary_remind" ? _settings.SedentaryMinutes : 5,
                };
                SendToUi(new { type = "systemSenseUpdate", snapshot = _systemSense.Latest, events = new[] { fakeEvt } });
                break;
            }

            case "checkForUpdates":
                _ = _updateService.CheckForUpdatesAsync(silent: false);
                break;

            case "startUpdate":
                _ = _updateService.DownloadUpdateAsync();
                break;

            case "applyUpdate":
                if (_updateService.ApplyPreparedUpdate()) _ = Dispatcher.BeginInvoke(Close);
                break;

            case "cancelUpdate":
                _updateService.CancelDownload();
                break;

            case "openReleasePage":
            {
                var targetUrl = _updateService.Latest.ReleaseUrl;
                if (root.TryGetProperty("url", out var uProp) && uProp.ValueKind == JsonValueKind.String)
                {
                    var candidate = uProp.GetString()?.Trim();
                    if (!string.IsNullOrWhiteSpace(candidate) &&
                        candidate.StartsWith("https://github.com/", StringComparison.OrdinalIgnoreCase))
                    {
                        targetUrl = candidate;
                    }
                }
                try
                {
                    Process.Start(new ProcessStartInfo(targetUrl) { UseShellExecute = true });
                }
                catch { }
                break;
            }
        }
    }

    private void ApplySettingsPatch(JsonElement patch)
    {
        bool calChanged = false;
        bool hotkeyChanged = false;

        if (patch.TryGetProperty("scale", out var sc) && sc.TryGetDouble(out var scVal))
        {
            _settings.Scale = Math.Clamp(scVal, 0.5, 1.35);
            foreach (var pair in _scaleItems) pair.Item.Checked = Math.Abs(pair.Value - _settings.Scale) < 0.02;
            SendToUi(new { type = "setScale", scale = _settings.Scale });
        }
        if (patch.TryGetProperty("animationSpeed", out var asp) && asp.TryGetDouble(out var aspVal))
        {
            _settings.AnimationSpeed = Math.Round(Math.Clamp(aspVal, 0.5, 1.5), 2);
            foreach (var pair in _speedItems) pair.Item.Checked = Math.Abs(pair.Value - _settings.AnimationSpeed) < 0.03;
            SendToUi(new { type = "setAnimationSpeed", speed = _settings.AnimationSpeed });
        }
        if (patch.TryGetProperty("gravityEnabled", out var gr) && (gr.ValueKind == JsonValueKind.True || gr.ValueKind == JsonValueKind.False))
        {
            _settings.GravityEnabled = gr.GetBoolean();
            if (_gravityItem.Checked != _settings.GravityEnabled) _gravityItem.Checked = _settings.GravityEnabled;
            SendToUi(new { type = "setGravity", enabled = _settings.GravityEnabled });
        }
        if (patch.TryGetProperty("paused", out var pa) && (pa.ValueKind == JsonValueKind.True || pa.ValueKind == JsonValueKind.False))
        {
            _settings.Paused = pa.GetBoolean();
            if (_pauseItem.Checked != _settings.Paused) _pauseItem.Checked = _settings.Paused;
            SendToUi(new { type = "setPaused", paused = _settings.Paused });
        }
        if (patch.TryGetProperty("hudVisible", out var hv) && (hv.ValueKind == JsonValueKind.True || hv.ValueKind == JsonValueKind.False))
        {
            _settings.HudVisible = hv.GetBoolean();
            if (_hudItem.Checked != _settings.HudVisible) _hudItem.Checked = _settings.HudVisible;
            SendToUi(new { type = "setHudVisible", visible = _settings.HudVisible });
        }
        if (patch.TryGetProperty("persona", out var pe) && pe.ValueKind == JsonValueKind.String)
        {
            var pid = pe.GetString();
            if (!string.IsNullOrWhiteSpace(pid)) ApplyPersona(pid, notifyUi: true);
        }
        bool customPersonaChanged = false;
        if (patch.TryGetProperty("customPersonaName", out var cpn) && cpn.ValueKind == JsonValueKind.String)
        {
            _settings.CustomPersonaName = cpn.GetString() ?? "";
            customPersonaChanged = true;
        }
        if (patch.TryGetProperty("customPersonaShortName", out var cpsn) && cpsn.ValueKind == JsonValueKind.String)
        {
            _settings.CustomPersonaShortName = cpsn.GetString() ?? "";
            customPersonaChanged = true;
        }
        if (patch.TryGetProperty("customPersonaTagline", out var cpt) && cpt.ValueKind == JsonValueKind.String)
        {
            _settings.CustomPersonaTagline = cpt.GetString() ?? "";
            customPersonaChanged = true;
        }
        if (patch.TryGetProperty("customPersonaPrompt", out var cpp) && cpp.ValueKind == JsonValueKind.String)
        {
            _settings.CustomPersonaPrompt = cpp.GetString() ?? "";
            customPersonaChanged = true;
        }
        if (patch.TryGetProperty("customPersonaStyleBase", out var cpsb) && cpsb.ValueKind == JsonValueKind.String)
        {
            var sb = cpsb.GetString()?.Trim();
            if (sb is "genki_default" or "tsundere" or "gentle" or "coder_buddy")
            {
                _settings.CustomPersonaStyleBase = sb;
                customPersonaChanged = true;
            }
        }
        if (patch.TryGetProperty("customPersonaCatchphrase", out var cpc) && cpc.ValueKind == JsonValueKind.String)
        {
            _settings.CustomPersonaCatchphrase = cpc.GetString() ?? "";
            customPersonaChanged = true;
        }
        if (patch.TryGetProperty("customPersonaLines", out var cpl) && cpl.ValueKind == JsonValueKind.String)
        {
            _settings.CustomPersonaLines = cpl.GetString() ?? "";
            customPersonaChanged = true;
        }
        bool chatterChanged = false;
        if (patch.TryGetProperty("chatterEnabled", out var che) && (che.ValueKind == JsonValueKind.True || che.ValueKind == JsonValueKind.False))
        {
            _settings.ChatterEnabled = che.GetBoolean();
            SyncMenuCheck(_chatterItem, _settings.ChatterEnabled);
            chatterChanged = true;
        }
        if (patch.TryGetProperty("chatterIntervalMinutes", out var chi) && chi.TryGetInt32(out var chiv))
        {
            _settings.ChatterIntervalMinutes = Math.Clamp(chiv, 1, 60);
            chatterChanged = true;
        }
        if (patch.TryGetProperty("chatterRoastMode", out var chr) && (chr.ValueKind == JsonValueKind.True || chr.ValueKind == JsonValueKind.False))
        {
            _settings.ChatterRoastMode = chr.GetBoolean();
            chatterChanged = true;
        }
        if (patch.TryGetProperty("chatterUseAi", out var cha) && (cha.ValueKind == JsonValueKind.True || cha.ValueKind == JsonValueKind.False))
        {
            _settings.ChatterUseAi = cha.GetBoolean();
            chatterChanged = true;
        }
        bool themeChanged = false;
        if (patch.TryGetProperty("themeId", out var tid) && tid.ValueKind == JsonValueKind.String)
        {
            var tval = tid.GetString();
            if (!string.IsNullOrWhiteSpace(tval))
            {
                _settings.ThemeId = tval.Trim();
                themeChanged = true;
            }
        }
        if (patch.TryGetProperty("customThemeColor", out var ctc) && ctc.ValueKind == JsonValueKind.String)
        {
            _settings.CustomThemeColor = ctc.GetString()?.Trim() ?? "";
            themeChanged = true;
        }
        if (themeChanged)
        {
            ApplyTheme(_settings.ThemeId, _settings.CustomThemeColor, notifyUi: true);
        }
        if (patch.TryGetProperty("hotkeyEnabled", out var hk) && (hk.ValueKind == JsonValueKind.True || hk.ValueKind == JsonValueKind.False))
        {
            _settings.HotkeyEnabled = hk.GetBoolean();
            hotkeyChanged = true;
        }
        if (patch.TryGetProperty("calendarEnabled", out var ce) && (ce.ValueKind == JsonValueKind.True || ce.ValueKind == JsonValueKind.False))
        {
            _settings.CalendarEnabled = ce.GetBoolean();
            calChanged = true;
        }
        if (patch.TryGetProperty("userBirthday", out var ub) && ub.ValueKind == JsonValueKind.String)
        {
            _settings.UserBirthday = ub.GetString()?.Trim() ?? "";
            calChanged = true;
        }
        if (patch.TryGetProperty("breakfastHour", out var bh) && bh.TryGetInt32(out var bhv))
        {
            _settings.BreakfastHour = Math.Clamp(bhv, 5, 11);
            calChanged = true;
        }
        if (patch.TryGetProperty("lunchHour", out var lh) && lh.TryGetInt32(out var lhv))
        {
            _settings.LunchHour = Math.Clamp(lhv, 10, 15);
            calChanged = true;
        }
        if (patch.TryGetProperty("dinnerHour", out var dh) && dh.TryGetInt32(out var dhv))
        {
            _settings.DinnerHour = Math.Clamp(dhv, 16, 22);
            calChanged = true;
        }
        if (patch.TryGetProperty("lateNightHour", out var nh) && nh.TryGetInt32(out var nhv))
        {
            _settings.LateNightHour = Math.Clamp(nhv, 21, 23);
            calChanged = true;
        }
        if (patch.TryGetProperty("aiProvider", out var ap) && ap.ValueKind == JsonValueKind.String)
            _settings.AiProvider = ap.GetString() ?? "openai";
        if (patch.TryGetProperty("aiBaseUrl", out var ab) && ab.ValueKind == JsonValueKind.String)
            _settings.AiBaseUrl = ab.GetString()?.Trim() ?? "";
        if (patch.TryGetProperty("aiApiKey", out var ak) && ak.ValueKind == JsonValueKind.String)
            _settings.AiApiKey = ak.GetString()?.Trim() ?? "";
        if (patch.TryGetProperty("aiModel", out var am) && am.ValueKind == JsonValueKind.String)
            _settings.AiModel = am.GetString()?.Trim() ?? "";
        if (patch.TryGetProperty("aiCustomSystemPrompt", out var ac) && ac.ValueKind == JsonValueKind.String)
            _settings.AiCustomSystemPrompt = ac.GetString() ?? "";
        if (patch.TryGetProperty("aiTemperature", out var at) && at.TryGetDouble(out var atv))
            _settings.AiTemperature = Math.Clamp(atv, 0.0, 2.0);

        bool pomoChanged = false;
        bool prefsChanged = false;
        if (patch.TryGetProperty("autoStart", out var aus) && (aus.ValueKind == JsonValueKind.True || aus.ValueKind == JsonValueKind.False))
        {
            var desired = aus.GetBoolean();
            if (AutoStartService.SetEnabled(desired))
            {
                _settings.AutoStart = desired;
                SyncMenuCheck(_autoStartItem, desired);
                prefsChanged = true;
            }
        }
        if (patch.TryGetProperty("followAntigravity", out var fa) && (fa.ValueKind == JsonValueKind.True || fa.ValueKind == JsonValueKind.False))
        {
            var desired = fa.GetBoolean();
            if (desired != _settings.FollowAntigravity)
            {
                ApplyFollowAntigravity(desired, showBubble: true, notifyPanel: false, notifyPetPrefs: false);
                prefsChanged = true;
            }
        }
        if (patch.TryGetProperty("autoCheckUpdates", out var acu) && (acu.ValueKind == JsonValueKind.True || acu.ValueKind == JsonValueKind.False))
        {
            _settings.AutoCheckUpdates = acu.GetBoolean();
        }
        if (patch.TryGetProperty("systemSenseEnabled", out var sse) && (sse.ValueKind == JsonValueKind.True || sse.ValueKind == JsonValueKind.False))
            _settings.SystemSenseEnabled = sse.GetBoolean();
        if (patch.TryGetProperty("fullscreenDndEnabled", out var fde) && (fde.ValueKind == JsonValueKind.True || fde.ValueKind == JsonValueKind.False))
        {
            _settings.FullscreenDndEnabled = fde.GetBoolean();
            SyncMenuCheck(_dndItem, _settings.FullscreenDndEnabled);
            prefsChanged = true;
        }
        if (patch.TryGetProperty("appSenseEnabled", out var ase) && (ase.ValueKind == JsonValueKind.True || ase.ValueKind == JsonValueKind.False))
            _settings.AppSenseEnabled = ase.GetBoolean();
        if (patch.TryGetProperty("afkDetectEnabled", out var ade) && (ade.ValueKind == JsonValueKind.True || ade.ValueKind == JsonValueKind.False))
            _settings.AfkDetectEnabled = ade.GetBoolean();
        if (patch.TryGetProperty("afkMinutes", out var afm) && afm.TryGetInt32(out var afmv))
            _settings.AfkMinutes = Math.Clamp(afmv, 1, 60);
        if (patch.TryGetProperty("sedentaryReminderEnabled", out var sre) && (sre.ValueKind == JsonValueKind.True || sre.ValueKind == JsonValueKind.False))
            _settings.SedentaryReminderEnabled = sre.GetBoolean();
        if (patch.TryGetProperty("sedentaryMinutes", out var sm) && sm.TryGetInt32(out var smv))
            _settings.SedentaryMinutes = Math.Clamp(smv, 15, 180);
        if (patch.TryGetProperty("hydrationReminderEnabled", out var hre) && (hre.ValueKind == JsonValueKind.True || hre.ValueKind == JsonValueKind.False))
            _settings.HydrationReminderEnabled = hre.GetBoolean();
        if (patch.TryGetProperty("hydrationMinutes", out var hm) && hm.TryGetInt32(out var hmv))
            _settings.HydrationMinutes = Math.Clamp(hmv, 15, 180);
        if (patch.TryGetProperty("ideApps", out var ia) && ia.ValueKind == JsonValueKind.String)
            _settings.IdeApps = ia.GetString() ?? "";
        if (patch.TryGetProperty("gameApps", out var ga) && ga.ValueKind == JsonValueKind.String)
            _settings.GameApps = ga.GetString() ?? "";
        if (patch.TryGetProperty("dndApps", out var da) && da.ValueKind == JsonValueKind.String)
            _settings.DndApps = da.GetString() ?? "";
        if (patch.TryGetProperty("pomoFocusMinutes", out var pfm) && pfm.TryGetInt32(out var pfmv))
        {
            _settings.PomoFocusMinutes = Math.Clamp(pfmv, 1, 120);
            pomoChanged = true;
        }
        if (patch.TryGetProperty("pomoBreakMinutes", out var pbm) && pbm.TryGetInt32(out var pbmv))
        {
            _settings.PomoBreakMinutes = Math.Clamp(pbmv, 1, 30);
            pomoChanged = true;
        }
        if (patch.TryGetProperty("pomoLongBreakMinutes", out var plm) && plm.TryGetInt32(out var plmv))
        {
            _settings.PomoLongBreakMinutes = Math.Clamp(plmv, 5, 60);
            pomoChanged = true;
        }
        if (patch.TryGetProperty("pomoAutoStartBreak", out var pab) && (pab.ValueKind == JsonValueKind.True || pab.ValueKind == JsonValueKind.False))
            _settings.PomoAutoStartBreak = pab.GetBoolean();

        _settings.Save(_paths.ConfigPath);
        if (hotkeyChanged) SyncGlobalHotkey();
        if (calChanged) SendToUi(new { type = "calendarSettings", settings = BuildCalendarSettingsDto() });
        if (customPersonaChanged)
        {
            RefreshCustomPersonaTrayLabel();
            SendToUi(new { type = "setCustomPersona", customPersona = BuildCustomPersonaDto() });
        }
        if (chatterChanged) SendToUi(new { type = "setChatterSettings", settings = BuildChatterSettingsDto() });
        if (prefsChanged) SendPrefsToUi();
        if (pomoChanged) _pomodoro.RefreshDefaultsIfIdle();
        _panelWindow?.SendSettingsSync();
    }
}
