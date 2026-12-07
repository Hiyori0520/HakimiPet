using System.Diagnostics;
using System.IO;
using System.Text;
using Microsoft.Win32;

namespace HakimiPet.Host.Services;

/// <summary>
/// Manages automatic lifecycle coupling with Antigravity:
/// - Runs a near-zero-overhead background guard process (`--agy-guard`, no WPF/WebView2)
///   that auto-launches HakimiPet whenever an Antigravity main session starts.
/// - Filters out Electron child processes (`--type=...`), `agy-node.cmd` (`ELECTRON_RUN_AS_NODE=1`)
///   sidecar workers (which may linger after Antigravity closes), and non-interactive `agy` CLI probes
///   such as `agy -p "/usage" --output-format json`.
/// - Registers/unregisters a per-user HKCU Run entry for the guard so linkage survives reboots.
/// - Exposes a clean process presence check for PetWindow to auto-close when Antigravity exits.
/// </summary>
public static class AgyLifecycleService
{
    public const string GuardArg = "--agy-guard";
    public const string LaunchedByAgyArg = "--launched-by-agy";

    private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string GuardRunValueName = "HakimiPetAgyGuard";
    private const string GuardMutexName = "HakimiPet_AgyGuard_Mutex";
    private const string GuardStopEventName = "HakimiPet_AgyGuard_Stop_Event";
    private const string PetMutexName = "HakimiPet_SingleInstance_Mutex";
    private const int PollIntervalMs = 2500;
    private const long MaxGuardLogBytes = 128 * 1024;

    private static readonly HashSet<string> NonInteractiveAgySubcommands = new(StringComparer.OrdinalIgnoreCase)
    {
        "daemon", "serve", "mcp", "update", "upgrade", "auth", "doctor", "status", "version", "help",
    };

    public static string GuardLogPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "HakimiPet",
        "agy-guard.log");

    public static bool IsAntigravityRunning()
    {
        return GetRunningAntigravityMainPids().Count > 0;
    }

    public static bool IsAntigravityDesktopRunning()
    {
        var result = new HashSet<int>();
        CollectMatchingPids("Antigravity", isDesktop: true, result);
        return result.Count > 0;
    }

    public static HashSet<int> GetRunningAntigravityMainPids()
    {
        var result = new HashSet<int>();
        CollectMatchingPids("Antigravity", isDesktop: true, result);
        CollectMatchingPids("agy", isDesktop: false, result);
        return result;
    }

    private static void CollectMatchingPids(string processName, bool isDesktop, HashSet<int> destination)
    {
        Process[]? procs = null;
        var selfPid = Environment.ProcessId;
        try
        {
            procs = Process.GetProcessesByName(processName);
            foreach (var proc in procs)
            {
                int pid;
                try
                {
                    pid = proc.Id;
                }
                catch
                {
                    continue;
                }

                if (pid <= 0 || pid == selfPid) continue;

                if (!Win32.TryGetProcessCommandLine(pid, out var cmdLine, out var accessDenied))
                {
                    // If elevated (access denied), only trust desktop processes that expose a top-level window handle
                    if (isDesktop && accessDenied && SafeHasMainWindow(proc))
                    {
                        destination.Add(pid);
                    }
                    continue;
                }

                if (isDesktop)
                {
                    if (!IsAntigravityDesktopMainCommandLine(cmdLine)) continue;
                    if (IsSpawnedByAgyNode(pid)) continue;
                    destination.Add(pid);
                }
                else
                {
                    if (IsInteractiveAgyCliCommandLine(cmdLine))
                    {
                        destination.Add(pid);
                    }
                }
            }
        }
        catch
        {
            // ignore transient enumeration error
        }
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

    private static bool SafeHasMainWindow(Process proc)
    {
        try { return proc.MainWindowHandle != IntPtr.Zero; }
        catch { return false; }
    }

    private static bool IsSpawnedByAgyNode(int pid)
    {
        if (!Win32.TryGetParentProcessId(pid, out var parentPid) || parentPid <= 0)
            return false;

        if (!Win32.TryGetProcessCommandLine(parentPid, out var parentCmd, out _) || string.IsNullOrEmpty(parentCmd))
            return false;

        return parentCmd.Contains("agy-node", StringComparison.OrdinalIgnoreCase);
    }

    internal static bool IsAntigravityDesktopMainCommandLine(string? commandLine)
    {
        if (string.IsNullOrWhiteSpace(commandLine)) return false;

        var args = ParseArgumentsAfterExecutable(commandLine);
        foreach (var arg in args)
        {
            // Electron subprocesses (renderer / gpu-process / utility / zygote / crashpad)
            if (arg.Equals("--type", StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith("--type=", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--crash-reporter", StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith("--crash-reporter-", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--monitor-self", StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith("--monitor-self-", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }

            // Electron-as-Node / Antigravity sidecar / MCP worker processes
            if (arg.Equals("--ms-enable-electron-run-as-node", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--import", StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith("--import=", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--loader", StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith("--loader=", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--experimental-loader", StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith("--experimental-loader=", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--require", StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith("--require=", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("-r", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--eval", StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith("--eval=", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("-e", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--print", StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith("--print=", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("-p", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--inspect", StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith("--inspect=", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--inspect-brk", StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith("--inspect-brk=", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--stdio", StringComparison.OrdinalIgnoreCase) ||
                arg.Contains("sidecar_sdk", StringComparison.OrdinalIgnoreCase) ||
                arg.Contains("register_loader", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }

            // One-shot info / extension management invocations
            if (arg.Equals("--version", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("-v", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--help", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("-h", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--status", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--list-extensions", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--install-extension", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--uninstall-extension", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
        }

        return true;
    }

    internal static bool IsInteractiveAgyCliCommandLine(string? commandLine)
    {
        if (string.IsNullOrWhiteSpace(commandLine)) return false;

        var args = ParseArgumentsAfterExecutable(commandLine);
        string? firstPositional = null;

        foreach (var arg in args)
        {
            if (arg.Equals("-p", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--prompt", StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith("--prompt=", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--print", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--output-format", StringComparison.OrdinalIgnoreCase) ||
                arg.StartsWith("--output-format=", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("/usage", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--version", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("-v", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--help", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("-h", StringComparison.OrdinalIgnoreCase) ||
                arg.Equals("--stdio", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }

            if (firstPositional == null && !arg.StartsWith('-'))
            {
                firstPositional = arg;
            }
        }

        if (firstPositional != null && NonInteractiveAgySubcommands.Contains(firstPositional))
        {
            return false;
        }

        return true;
    }

    internal static bool ShouldTriggerLaunch(HashSet<int> previousPids, HashSet<int> currentPids)
    {
        if (currentPids.Count == 0) return false;
        if (previousPids.Count == 0) return true;
        // Fast restart overlap within a single poll tick: all previous main PIDs exited and new one(s) started
        return !currentPids.Overlaps(previousPids);
    }

    internal static List<string> ParseArgumentsAfterExecutable(string commandLine)
    {
        var result = new List<string>();
        var len = commandLine.Length;
        var i = 0;

        while (i < len && char.IsWhiteSpace(commandLine[i])) i++;
        if (i >= len) return result;

        // Skip argv[0] (supports quoted path and unquoted path with spaces ending in .exe)
        if (commandLine[i] == '"')
        {
            i++;
            while (i < len && commandLine[i] != '"') i++;
            if (i < len) i++;
        }
        else
        {
            var exeEnd = FindUnquotedExeEnd(commandLine, i);
            if (exeEnd > i)
            {
                i = exeEnd;
            }
            else
            {
                while (i < len && !char.IsWhiteSpace(commandLine[i])) i++;
            }
        }

        var sb = new StringBuilder();
        while (i < len)
        {
            while (i < len && char.IsWhiteSpace(commandLine[i])) i++;
            if (i >= len) break;

            sb.Clear();
            var inQuotes = false;
            while (i < len)
            {
                var ch = commandLine[i];
                if (ch == '\\')
                {
                    var slashCount = 0;
                    while (i < len && commandLine[i] == '\\')
                    {
                        slashCount++;
                        i++;
                    }
                    if (i < len && commandLine[i] == '"')
                    {
                        sb.Append('\\', slashCount / 2);
                        if (slashCount % 2 == 1)
                        {
                            sb.Append('"');
                        }
                        else
                        {
                            inQuotes = !inQuotes;
                        }
                        i++;
                    }
                    else
                    {
                        sb.Append('\\', slashCount);
                    }
                }
                else if (ch == '"')
                {
                    if (inQuotes && i + 1 < len && commandLine[i + 1] == '"')
                    {
                        sb.Append('"');
                        i += 2;
                    }
                    else
                    {
                        inQuotes = !inQuotes;
                        i++;
                    }
                }
                else if (char.IsWhiteSpace(ch) && !inQuotes)
                {
                    break;
                }
                else
                {
                    sb.Append(ch);
                    i++;
                }
            }

            result.Add(sb.ToString());
        }

        return result;
    }

    private static int FindUnquotedExeEnd(string commandLine, int start)
    {
        var searchPos = start;
        while (searchPos < commandLine.Length)
        {
            var idx = commandLine.IndexOf(".exe", searchPos, StringComparison.OrdinalIgnoreCase);
            if (idx < 0) return -1;
            var end = idx + 4;
            if (end == commandLine.Length || char.IsWhiteSpace(commandLine[end]))
            {
                // Avoid matching an .exe argument after a simple argv[0] like `agy C:\foo\bar.exe`
                var firstSpace = commandLine.IndexOf(' ', start);
                if (firstSpace < 0 || firstSpace > idx) return end;
                var firstToken = commandLine.AsSpan(start, firstSpace - start);
                if (firstToken.Contains('\\') || firstToken.Contains('/') || firstToken.Contains(':'))
                {
                    return end;
                }
                return -1;
            }
            searchPos = end;
        }
        return -1;
    }

    /// <summary>
    /// Enable or disable background Antigravity auto-launch guard (registry + live guard process).
    /// </summary>
    public static bool SetGuardEnabled(bool enabled)
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKeyPath, writable: true)
                ?? Registry.CurrentUser.CreateSubKey(RunKeyPath);
            if (key == null) return false;

            if (enabled)
            {
                var exePath = Environment.ProcessPath;
                if (string.IsNullOrWhiteSpace(exePath)) return false;
                key.SetValue(GuardRunValueName, $"\"{exePath}\" {GuardArg}");
                EnsureGuardProcessRunning(exePath);
                return true;
            }
            else
            {
                if (key.GetValue(GuardRunValueName) != null)
                    key.DeleteValue(GuardRunValueName, throwOnMissingValue: false);
                StopGuardProcess();
                return true;
            }
        }
        catch (Exception ex)
        {
            LogGuard($"SetGuardEnabled({enabled}) failed: {ex.Message}");
            return false;
        }
    }

    private static void EnsureGuardProcessRunning(string exePath)
    {
        try
        {
            if (Mutex.TryOpenExisting(GuardMutexName, out var existing))
            {
                existing.Dispose();
                return; // Guard is already active
            }
        }
        catch { /* not running */ }

        try
        {
            var proc = Process.Start(new ProcessStartInfo
            {
                FileName = exePath,
                Arguments = GuardArg,
                WorkingDirectory = Path.GetDirectoryName(exePath) ?? "",
                UseShellExecute = false,
                CreateNoWindow = true,
            });
            if (proc != null)
            {
                LogGuard($"Spawned guard process PID={proc.Id} exe={exePath}");
                proc.Dispose();
            }
        }
        catch (Exception ex)
        {
            LogGuard($"EnsureGuardProcessRunning failed: {ex.Message}");
        }
    }

    public static void StopGuardProcess()
    {
        try
        {
            using var stopEvt = EventWaitHandle.OpenExisting(GuardStopEventName);
            stopEvt.Set();
            LogGuard("Sent stop signal to guard process.");
        }
        catch { /* guard not running */ }
    }

    /// <summary>
    /// Ultra-lightweight headless standby loop (`HakimiPet.exe --agy-guard`).
    /// Never initializes WPF, WinForms, WebView2, or WebGL2.
    /// Edge-triggers HakimiPet launch whenever an Antigravity main session starts or fully restarts.
    /// </summary>
    public static void RunGuardLoop()
    {
        using var guardMutex = new Mutex(true, GuardMutexName, out var isNew);
        if (!isNew)
        {
            LogGuard("Duplicate guard instance detected; exiting.");
            return;
        }

        using var stopEvt = new EventWaitHandle(false, EventResetMode.ManualReset, GuardStopEventName);
        var paths = new AppPaths();
        var exePath = Environment.ProcessPath;
        if (string.IsNullOrWhiteSpace(exePath))
        {
            LogGuard("Environment.ProcessPath is empty; exiting.");
            return;
        }

        // Initial settings check with retries so transient I/O at logon never kills the guard
        var initialLoaded = false;
        var initialExists = false;
        var initialFollow = true;
        for (var attempt = 0; attempt < 4; attempt++)
        {
            if (PetSettings.TryLoad(paths.ConfigPath, out var loaded, out initialExists))
            {
                initialLoaded = true;
                initialFollow = initialExists && loaded.FollowAntigravity;
                break;
            }
            if (attempt < 3 && stopEvt.WaitOne(150))
            {
                LogGuard("Stop signal received during initial settings read; exiting.");
                return;
            }
        }

        if (initialLoaded && !initialFollow)
        {
            LogGuard(initialExists
                ? "Initial settings have FollowAntigravity=false; exiting."
                : $"Config file missing ({paths.ConfigPath}); exiting.");
            return;
        }

        if (!initialLoaded)
        {
            LogGuard("Warning: could not read settings.json after retries at startup; staying active until next readable update.");
        }

        var lastStamp = GetFileStamp(paths.ConfigPath);
        var pendingSettingsRetry = !initialLoaded;
        var settingsErrorLogged = !initialLoaded;

        var previousPids = GetRunningAntigravityMainPids();
        LogGuard($"Guard started. exe={exePath} initialAgyMainPids=[{FormatPids(previousPids)}]");

        // If AGY is ALREADY running at guard startup (e.g. Windows boot or manual guard restart),
        // launch Pet if Pet UI is not already running.
        if (previousPids.Count > 0 && !IsPetUiRunning())
        {
            LogGuard("AGY already running at guard startup and Pet UI not running; launching Pet.");
            LaunchPetUi(exePath);
        }

        while (!stopEvt.WaitOne(PollIntervalMs))
        {
            try
            {
                var currentStamp = GetFileStamp(paths.ConfigPath);
                if (pendingSettingsRetry || currentStamp != lastStamp)
                {
                    if (!currentStamp.Exists)
                    {
                        LogGuard($"Config file removed ({paths.ConfigPath}); exiting guard.");
                        break;
                    }

                    if (PetSettings.TryLoad(paths.ConfigPath, out var settings, out var exists))
                    {
                        lastStamp = currentStamp;
                        pendingSettingsRetry = false;
                        settingsErrorLogged = false;
                        if (!exists || !settings.FollowAntigravity)
                        {
                            LogGuard("FollowAntigravity disabled in settings.json; exiting guard.");
                            break;
                        }
                    }
                    else
                    {
                        // Transient sharing violation or partial write: never exit on read error
                        pendingSettingsRetry = true;
                        if (!settingsErrorLogged)
                        {
                            settingsErrorLogged = true;
                            LogGuard("Transient settings.json read error; keeping guard active and retrying.");
                        }
                    }
                }

                var currentPids = GetRunningAntigravityMainPids();
                if (ShouldTriggerLaunch(previousPids, currentPids))
                {
                    var edgeKind = previousPids.Count == 0 ? "start" : "restart";
                    LogGuard($"Detected AGY {edgeKind}: [{FormatPids(previousPids)}] -> [{FormatPids(currentPids)}]");

                    if (!IsPetUiRunning())
                    {
                        LaunchPetUi(exePath);
                    }
                    else
                    {
                        // Handle brief race where PetWindow is mid-shutdown during rapid AGY reopen
                        if (stopEvt.WaitOne(400)) break;
                        if (!IsPetUiRunning())
                        {
                            LogGuard("Pet UI finished closing right after AGY edge; launching Pet.");
                            LaunchPetUi(exePath);
                        }
                        else
                        {
                            LogGuard("Pet UI already running; skipping launch.");
                        }
                    }
                }
                else if (previousPids.Count > 0 && currentPids.Count == 0)
                {
                    LogGuard($"All AGY main processes exited (was [{FormatPids(previousPids)}]).");
                }

                previousPids = currentPids;
            }
            catch (Exception ex)
            {
                LogGuard($"Guard poll iteration exception: {ex.Message}");
            }
        }

        LogGuard("Guard stopped.");
    }

    private readonly record struct FileStamp(bool Exists, long LastWriteTicksUtc, long Length);

    private static FileStamp GetFileStamp(string path)
    {
        try
        {
            var info = new FileInfo(path);
            if (!info.Exists) return default;
            return new FileStamp(true, info.LastWriteTimeUtc.Ticks, info.Length);
        }
        catch
        {
            return new FileStamp(true, -1, -1);
        }
    }

    private static string FormatPids(HashSet<int> pids)
    {
        if (pids.Count == 0) return "";
        return string.Join(",", pids.OrderBy(p => p));
    }

    private static bool IsPetUiRunning()
    {
        try
        {
            if (Mutex.TryOpenExisting(PetMutexName, out var existing))
            {
                existing.Dispose();
                return true;
            }
        }
        catch { /* ignore */ }
        return false;
    }

    private static void LaunchPetUi(string exePath)
    {
        try
        {
            var proc = Process.Start(new ProcessStartInfo
            {
                FileName = exePath,
                Arguments = LaunchedByAgyArg,
                WorkingDirectory = Path.GetDirectoryName(exePath) ?? "",
                UseShellExecute = false,
                CreateNoWindow = false,
            });
            if (proc != null)
            {
                LogGuard($"Launched HakimiPet UI PID={proc.Id}");
                proc.Dispose();
            }
            else
            {
                LogGuard("Process.Start returned null when launching HakimiPet UI.");
            }
        }
        catch (Exception ex)
        {
            LogGuard($"LaunchPetUi failed: {ex.Message}");
        }
    }

    internal static void LogGuard(string message)
    {
        try
        {
            var path = GuardLogPath;
            var dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
            }

            if (File.Exists(path))
            {
                var info = new FileInfo(path);
                if (info.Length > MaxGuardLogBytes)
                {
                    var all = File.ReadAllText(path, Encoding.UTF8);
                    var keepFrom = Math.Max(0, all.Length - (int)(MaxGuardLogBytes / 2));
                    var nextLine = all.IndexOf('\n', keepFrom);
                    var trimmed = nextLine >= 0 ? all[(nextLine + 1)..] : all[keepFrom..];
                    File.WriteAllText(path, trimmed, Encoding.UTF8);
                }
            }

            File.AppendAllText(
                path,
                $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff}] [PID {Environment.ProcessId}] {message}\r\n",
                Encoding.UTF8);
        }
        catch
        {
            // ignore logging errors
        }
    }
}
