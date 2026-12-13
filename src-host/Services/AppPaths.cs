using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.Json;

namespace HakimiPet.Host.Services;

public sealed class AppPaths
{
    public string ProjectRoot { get; }
    public string UiDistDir { get; }
    public string AssetsOptimizedDir { get; }
    public string AssetsUiDir { get; }
    public string WebView2UserDataDir { get; }
    public string PanelWebView2UserDataDir { get; }
    public string ConfigPath { get; }
    public string ChatHistoryPath { get; }
    public string FocusStatsPath { get; }
    public string UpdatesDir { get; }
    public string UpdateErrorLogPath { get; }
    public string AppIconPath { get; }
    public bool IsDevWorkspace { get; }
    public string UpdateInstallDir => IsDevWorkspace ? Path.Combine(ProjectRoot, ".hakimipet-runtime") : ProjectRoot;

    public AppPaths()
    {
        ProjectRoot = ResolveProjectRoot();
        var portableUi = Path.Combine(ProjectRoot, "ui");
        UiDistDir = Directory.Exists(portableUi)
            ? portableUi
            : Path.Combine(ProjectRoot, "src-ui", "dist");
        AssetsOptimizedDir = Path.Combine(ProjectRoot, "assets-optimized");
        AssetsUiDir = Path.Combine(ProjectRoot, "assets-ui");

        var appData = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "HakimiPet");
        Directory.CreateDirectory(appData);
        WebView2UserDataDir = Path.Combine(appData, "WebView2");
        PanelWebView2UserDataDir = Path.Combine(appData, "WebView2-Panel");
        ConfigPath = Path.Combine(appData, "settings.json");
        ChatHistoryPath = Path.Combine(appData, "chat-history.json");
        FocusStatsPath = Path.Combine(appData, "focus-stats.json");
        UpdatesDir = Path.Combine(appData, "updates");
        UpdateErrorLogPath = Path.Combine(appData, "update-error.log");
        AppIconPath = Path.Combine(AssetsUiDir, "app.ico");
        IsDevWorkspace = Directory.Exists(Path.Combine(ProjectRoot, "src-host")) &&
                         Directory.Exists(Path.Combine(ProjectRoot, "src-ui"));
    }

    public string? FindWorkspacePatchBase(string version)
    {
        if (!IsDevWorkspace) return null;

        var portable = Path.Combine(ProjectRoot, "dist-release", "HakimiPet");
        foreach (var directory in new[] { UpdateInstallDir, portable })
        {
            var installed = ReadRuntimeVersion(directory);
            if (installed != null && UpdateService.CompareSemVer(installed, version) == 0)
                return directory;
        }
        return null;
    }

    public string? FindUpdatedRuntime(string sourceVersion)
    {
        if (!IsDevWorkspace) return null;

        var version = ReadRuntimeVersion(UpdateInstallDir);
        return version != null && UpdateService.CompareSemVer(version, sourceVersion) > 0
            ? Path.Combine(UpdateInstallDir, "bin", "HakimiPet.exe")
            : null;
    }

    internal static string? ReadRuntimeVersion(string directory)
    {
        var bin = Path.Combine(directory, "bin");
        var dll = Path.Combine(bin, "HakimiPet.dll");
        if (!File.Exists(dll) ||
            !File.Exists(Path.Combine(bin, "HakimiPet.exe")) ||
            !File.Exists(Path.Combine(bin, "HakimiPet.runtimeconfig.json")) ||
            !File.Exists(Path.Combine(directory, "ui", "index.html")) ||
            !Directory.Exists(Path.Combine(directory, "assets-ui")) ||
            !File.Exists(Path.Combine(directory, "assets-optimized", "manifest.json")))
        {
            return null;
        }

        return FileVersionInfo.GetVersionInfo(dll).ProductVersion;
    }

    private static string ResolveProjectRoot()
    {
        var baseDir = AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        // Portable package (root or bin\ subfolder, including lite packages without assets-optimized yet)
        if (Directory.Exists(Path.Combine(baseDir, "ui")) && Directory.Exists(Path.Combine(baseDir, "assets-ui")))
            return baseDir;

        var parentDir = Directory.GetParent(baseDir)?.FullName;
        if (!string.IsNullOrEmpty(parentDir) &&
            Directory.Exists(Path.Combine(parentDir, "ui")) &&
            Directory.Exists(Path.Combine(parentDir, "assets-ui")))
            return parentDir;

        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (var i = 0; i < 8 && dir != null; i++)
        {
            if (File.Exists(Path.Combine(dir.FullName, "assets-optimized", "manifest.json")))
                return dir.FullName;
            dir = dir.Parent;
        }
        return baseDir;
    }
}

public sealed class PetSettings
{
    public double Scale { get; set; } = 0.82;
    public double AnimationSpeed { get; set; } = 1.0;
    public bool GravityEnabled { get; set; } = true;
    public bool Paused { get; set; } = false;
    public string Persona { get; set; } = "genki_default";
    public string CustomPersonaName { get; set; } = "自定义人设";
    public string CustomPersonaShortName { get; set; } = "自定义";
    public string CustomPersonaTagline { get; set; } = "按你的设定自由发挥语气与台词";
    public string CustomPersonaPrompt { get; set; } = "你是哈基米，一只住在桌面的紫发星光猫耳娘。请用简短生动、带一点小机灵和趣味吐槽的语气陪伴主人工作和摸鱼。";
    public string CustomPersonaStyleBase { get; set; } = "genki_default";
    public string CustomPersonaCatchphrase { get; set; } = "";
    public string CustomPersonaLines { get; set; } = "";

    // Ambient Scenario Chatter & Roast Settings
    public bool ChatterEnabled { get; set; } = true;
    public int ChatterIntervalMinutes { get; set; } = 4;
    public bool ChatterRoastMode { get; set; } = true;
    public bool ChatterUseAi { get; set; } = false;

    public string ThemeId { get; set; } = "starlight_purple";
    public string CustomThemeColor { get; set; } = "";
    public bool HudVisible { get; set; } = true;
    public string? PinnedEngineId { get; set; }
    public int HookPort { get; set; } = 27182;
    public string? CodexHomePath { get; set; }
    public string? ClaudeHomePath { get; set; }
    public string? DshHomePath { get; set; }
    public bool HotkeyEnabled { get; set; } = true;

    // Phase 3: Offline Lunar Calendar & Routine Settings
    public bool CalendarEnabled { get; set; } = true;
    public string UserBirthday { get; set; } = "";
    public int BreakfastHour { get; set; } = 8;
    public int LunchHour { get; set; } = 12;
    public int DinnerHour { get; set; } = 18;
    public int LateNightHour { get; set; } = 23;

    // Phase 3: Universal AI Chat Settings (OpenAI-compatible / Gemini / Ollama)
    public string AiProvider { get; set; } = "openai";
    public string AiBaseUrl { get; set; } = "https://api.openai.com/v1";
    public string AiApiKey { get; set; } = "";
    public string AiModel { get; set; } = "gpt-4o-mini";
    public string AiCustomSystemPrompt { get; set; } = "";
    public double AiTemperature { get; set; } = 0.75;

    // Phase 4: System Sense, DND, Health Reminders, Pomodoro & AutoStart
    public bool AutoStart { get; set; } = false;
    public bool FollowAntigravity { get; set; } = false;
    public bool AutoCheckUpdates { get; set; } = true;
    public bool SystemSenseEnabled { get; set; } = true;
    public bool FullscreenDndEnabled { get; set; } = true;
    public bool AppSenseEnabled { get; set; } = true;
    public bool AfkDetectEnabled { get; set; } = true;
    public int AfkMinutes { get; set; } = 5;
    public bool SedentaryReminderEnabled { get; set; } = true;
    public int SedentaryMinutes { get; set; } = 50;
    public bool HydrationReminderEnabled { get; set; } = true;
    public int HydrationMinutes { get; set; } = 45;
    public string IdeApps { get; set; } = "Code,Cursor,Antigravity,devenv,idea64,rider64,pycharm64,webstorm64,goland64,clion64,WindowsTerminal,wt,Windsurf,Trae,Kiro,Zed,sublime_text";
    public string GameApps { get; set; } = "GenshinImpact,StarRail,ZenlessZoneZero,League of Legends,VALORANT,cs2,dota2,Overwatch,Cyberpunk2077,b1-Win64-Shipping,eldenring,javaw";
    public string DndApps { get; set; } = "";

    public int PomoFocusMinutes { get; set; } = 25;
    public int PomoBreakMinutes { get; set; } = 5;
    public int PomoLongBreakMinutes { get; set; } = 15;
    public bool PomoAutoStartBreak { get; set; } = false;

    public int? LastX { get; set; }
    public int? LastY { get; set; }
    public int LayoutVersion { get; set; } = 1;

    private static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = true };
    private static readonly object SaveLock = new();

    public static bool TryLoad(string path, out PetSettings settings, out bool exists)
    {
        try
        {
            if (!File.Exists(path))
            {
                exists = false;
                settings = new PetSettings();
                return true;
            }

            exists = true;
            using var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var sr = new StreamReader(fs, Encoding.UTF8);
            var json = sr.ReadToEnd();
            if (string.IsNullOrWhiteSpace(json))
            {
                settings = new PetSettings();
                return false;
            }

            var loaded = JsonSerializer.Deserialize<PetSettings>(json);
            if (loaded != null)
            {
                loaded.AnimationSpeed = loaded.AnimationSpeed <= 0 ? 1.0 : Math.Clamp(loaded.AnimationSpeed, 0.5, 1.5);
                settings = loaded;
                return true;
            }
        }
        catch
        {
            // Caller decides whether to retry or keep previous state
        }

        exists = File.Exists(path);
        settings = new PetSettings();
        return false;
    }

    public static PetSettings Load(string path)
    {
        for (var attempt = 0; attempt < 3; attempt++)
        {
            if (TryLoad(path, out var loaded, out _))
            {
                return loaded;
            }
            if (attempt < 2)
            {
                Thread.Sleep(25 * (attempt + 1));
            }
        }
        return new PetSettings();
    }

    public void Save(string path)
    {
        lock (SaveLock)
        {
            string? tmpPath = null;
            try
            {
                var dir = Path.GetDirectoryName(path);
                if (!string.IsNullOrEmpty(dir))
                {
                    Directory.CreateDirectory(dir);
                }

                var json = JsonSerializer.Serialize(this, JsonOpts);
                var tempFile = Path.Combine(
                    string.IsNullOrEmpty(dir) ? "." : dir,
                    $".{Path.GetFileName(path)}.{Environment.ProcessId}.{Guid.NewGuid():N}.tmp");
                tmpPath = tempFile;
                File.WriteAllText(tempFile, json, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));

                for (var attempt = 0; attempt < 4; attempt++)
                {
                    try
                    {
                        File.Move(tempFile, path, overwrite: true);
                        tmpPath = null;
                        return;
                    }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException && attempt < 3)
                    {
                        Thread.Sleep(20 * (1 << attempt));
                    }
                }
            }
            catch
            {
                // ignore save failures
            }
            finally
            {
                if (tmpPath != null)
                {
                    try { File.Delete(tmpPath); } catch { }
                }
            }
        }
    }
}
