using System.IO;
using System.Windows;
using HakimiPet.Host.Services;
using HakimiPet.Host.Windows;

namespace HakimiPet.Host;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        var isGuardMode = args.Any(a => a.Equals(AgyLifecycleService.GuardArg, StringComparison.OrdinalIgnoreCase));
        var logPath = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "HakimiPet",
            "crash.log");

        AppDomain.CurrentDomain.UnhandledException += (_, exArgs) =>
        {
            var detail = exArgs.ExceptionObject?.ToString() ?? "Unknown fatal exception";
            LogCrash(logPath, detail);
            if (isGuardMode)
            {
                AgyLifecycleService.LogGuard($"FATAL UnhandledException: {detail}");
            }
        };

        // Ultra-lightweight standby guard mode: no WPF / WebView2 overhead while waiting for Antigravity
        if (isGuardMode)
        {
            try
            {
                AgyLifecycleService.RunGuardLoop();
            }
            catch (Exception ex)
            {
                LogCrash(logPath, $"[--agy-guard] {ex}");
                AgyLifecycleService.LogGuard($"Guard fatal exception: {ex}");
            }
            return;
        }

        var openPanelOnStart = args.Any(a => a.Equals("--panel", StringComparison.OrdinalIgnoreCase));
        var launchedByAgy = args.Any(a => a.Equals(AgyLifecycleService.LaunchedByAgyArg, StringComparison.OrdinalIgnoreCase));
        // Must be set before any WebView2 initialization to eliminate opaque white/black backing
        Environment.SetEnvironmentVariable("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "0");

        using var singleInstance = new Mutex(true, "HakimiPet_SingleInstance_Mutex", out var isNew);
        if (!isNew)
        {
            try
            {
                using var wakeEvt = EventWaitHandle.OpenExisting("HakimiPet_Activate_Event");
                wakeEvt.Set();
            }
            catch { /* ignore */ }
            return;
        }

        var paths = new AppPaths();
        var settings = PetSettings.Load(paths.ConfigPath);

        var manifestPath = Path.Combine(paths.AssetsOptimizedDir, "manifest.json");
        var hasUiAndUiAssets = Directory.Exists(paths.UiDistDir) && Directory.Exists(paths.AssetsUiDir);
        var assetSetupExe = Path.Combine(paths.ProjectRoot, "HakimiPetAssetSetup.exe");

        if (hasUiAndUiAssets && !File.Exists(manifestPath) && File.Exists(assetSetupExe))
        {
            var choice = System.Windows.MessageBox.Show(
                "尚未安装清晰度素材包（compact / native / hd）。\n\n是否立即打开「HakimiPetAssetSetup.exe」选择清晰度并在线下载或导入本地 ZIP 资源包？",
                "HakimiPet 首次素材配置",
                MessageBoxButton.YesNo,
                MessageBoxImage.Information);
            if (choice == MessageBoxResult.Yes)
            {
                try
                {
                    System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo
                    {
                        FileName = assetSetupExe,
                        WorkingDirectory = paths.ProjectRoot,
                        UseShellExecute = true,
                    });
                }
                catch (Exception ex)
                {
                    System.Windows.MessageBox.Show(
                        $"无法启动素材配置工具：{ex.Message}",
                        "HakimiPet 启动提示",
                        MessageBoxButton.OK,
                        MessageBoxImage.Warning);
                }
            }
            return;
        }

        if (!hasUiAndUiAssets || !File.Exists(manifestPath))
        {
            System.Windows.MessageBox.Show(
                "缺少运行所需的界面或素材文件。\n\n如果你刚下载了 ZIP 便携包，请先【完整解压】到文件夹后再运行，不要在压缩包预览窗口中直接双击；并确保 HakimiPet.exe 与 ui、assets-ui、assets-optimized 文件夹在同一目录下。\n\n" +
                $"UI: {paths.UiDistDir}\nUI Assets: {paths.AssetsUiDir}\nAssets: {paths.AssetsOptimizedDir}",
                "HakimiPet 启动提示",
                MessageBoxButton.OK,
                MessageBoxImage.Warning);
            return;
        }

        var app = new System.Windows.Application
        {
            ShutdownMode = ShutdownMode.OnMainWindowClose,
        };
        app.DispatcherUnhandledException += (_, args) =>
        {
            LogCrash(logPath, args.Exception.ToString());
            System.Windows.MessageBox.Show(
                $"HakimiPet 遇到异常（已写入 crash.log）：\n{args.Exception.Message}",
                "HakimiPet 错误",
                MessageBoxButton.OK,
                MessageBoxImage.Error);
            args.Handled = true;
        };

        EnsureWebView2LoaderPath();
        var petWindow = new PetWindow(paths, settings, openPanelOnStart, launchedByAgy);
        app.Run(petWindow);
    }

    private static void EnsureWebView2LoaderPath()
    {
        try
        {
            if (File.Exists(Path.Combine(AppContext.BaseDirectory, "WebView2Loader.dll")))
                return;
            var nativeDirs = AppContext.GetData("NATIVE_DLL_SEARCH_DIRECTORIES") as string;
            if (string.IsNullOrWhiteSpace(nativeDirs)) return;
            foreach (var raw in nativeDirs.Split(Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
            {
                var dir = raw.Trim();
                if (!string.IsNullOrEmpty(dir) && File.Exists(Path.Combine(dir, "WebView2Loader.dll")))
                {
                    Microsoft.Web.WebView2.Core.CoreWebView2Environment.SetLoaderDllFolderPath(dir);
                    return;
                }
            }
        }
        catch { /* fall back to default WebView2 SDK probing */ }
    }

    private static void LogCrash(string path, string content)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.AppendAllText(path, $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}]\r\n{content}\r\n\r\n");
        }
        catch { /* ignore */ }
    }
}
