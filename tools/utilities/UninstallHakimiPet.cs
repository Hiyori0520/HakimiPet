using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("HakimiPet 一键卸载工具")]
[assembly: AssemblyDescription("Clean uninstaller for HakimiPet Desktop Pet")]
[assembly: AssemblyProduct("HakimiPet")]
[assembly: AssemblyVersion("1.0.0.0")]

namespace HakimiPet.Utilities
{
    internal enum InstallKind
    {
        DevWorkspace,
        PortableDedicated,
        PortableSharedFolder,
        Unrecognized
    }

    internal sealed class InspectInfo
    {
        public string BaseDir;
        public InstallKind Kind;
        public int RunningCount;
        public bool HasAutoStart;
        public string AutoStartValue;
        public bool HasAgyGuard;
        public string AgyGuardValue;
        public string DesktopLink;
        public bool HasDesktopLink;
        public string StartMenuLink;
        public bool HasStartMenuLink;
        public string AppDataDir;
        public bool HasAppData;
        public long AppDataBytes;
        public long FolderBytes;
    }

    internal static class UninstallLogic
    {
        private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string AutoStartValueName = "HakimiPet";
        private const string AgyGuardValueName = "HakimiPetAgyGuard";
        private const string AgyGuardStopEventName = "HakimiPet_AgyGuard_Stop_Event";

        private static readonly string[] KnownPortableDirs = new string[]
        {
            "bin",
            "ui",
            "assets-ui",
            "assets-optimized",
            "runtimes"
        };

        private static readonly string[] KnownPortableFiles = new string[]
        {
            "HakimiPet.exe",
            "HakimiPet.dll",
            "HakimiPet.deps.json",
            "HakimiPet.runtimeconfig.json",
            "HakimiPet.pdb",
            "WebView2Loader.dll",
            "Microsoft.Web.WebView2.Core.dll",
            "Microsoft.Web.WebView2.WinForms.dll",
            "Microsoft.Web.WebView2.Wpf.dll",
            "Microsoft.Windows.SDK.NET.dll",
            "WinRT.Runtime.dll",
            "启动HakimiPet.cmd",
            "使用说明.txt",
            "HakimiPet.lnk",
            "HakimiPetAssetSetup.exe",
            "asset-sources.json",
            "UninstallHakimiPet.exe"
        };

        public static string NormalizeDir(string path)
        {
            if (string.IsNullOrWhiteSpace(path)) return "";
            try
            {
                string full = Path.GetFullPath(path);
                string root = Path.GetPathRoot(full);
                if (!string.Equals(full, root, StringComparison.OrdinalIgnoreCase))
                {
                    full = full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                }
                return full;
            }
            catch
            {
                return path.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            }
        }

        public static bool IsUnsafeSharedDirectory(string dir)
        {
            string norm = NormalizeDir(dir);
            if (string.IsNullOrEmpty(norm)) return true;

            try
            {
                string root = Path.GetPathRoot(norm);
                if (string.Equals(norm, root, StringComparison.OrdinalIgnoreCase)) return true;
            }
            catch
            {
                return true;
            }

            var protectedList = new List<string>();
            AddSpecial(protectedList, Environment.SpecialFolder.Desktop);
            AddSpecial(protectedList, Environment.SpecialFolder.DesktopDirectory);
            AddSpecial(protectedList, Environment.SpecialFolder.CommonDesktopDirectory);
            AddSpecial(protectedList, Environment.SpecialFolder.MyDocuments);
            AddSpecial(protectedList, Environment.SpecialFolder.UserProfile);
            AddSpecial(protectedList, Environment.SpecialFolder.ProgramFiles);
            AddSpecial(protectedList, Environment.SpecialFolder.ProgramFilesX86);
            AddSpecial(protectedList, Environment.SpecialFolder.Windows);
            AddSpecial(protectedList, Environment.SpecialFolder.System);
            AddSpecial(protectedList, Environment.SpecialFolder.ApplicationData);
            AddSpecial(protectedList, Environment.SpecialFolder.LocalApplicationData);
            AddSpecial(protectedList, Environment.SpecialFolder.StartMenu);
            AddSpecial(protectedList, Environment.SpecialFolder.Programs);

            string userProfile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            if (!string.IsNullOrEmpty(userProfile))
            {
                protectedList.Add(NormalizeDir(Path.Combine(userProfile, "Downloads")));
            }
            protectedList.Add(NormalizeDir(Path.GetTempPath()));

            foreach (string p in protectedList)
            {
                if (!string.IsNullOrEmpty(p) && string.Equals(norm, p, StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
            return false;
        }

        private static void AddSpecial(List<string> list, Environment.SpecialFolder folder)
        {
            try
            {
                string p = Environment.GetFolderPath(folder);
                if (!string.IsNullOrEmpty(p)) list.Add(NormalizeDir(p));
            }
            catch { }
        }

        public static InstallKind DetectInstallKind(string baseDir)
        {
            string norm = NormalizeDir(baseDir);
            bool hasDevMarkers =
                File.Exists(Path.Combine(norm, "src-host", "HakimiPet.Host.csproj")) ||
                File.Exists(Path.Combine(norm, "src-ui", "package.json")) ||
                Directory.Exists(Path.Combine(norm, "src-host")) ||
                Directory.Exists(Path.Combine(norm, "src-ui")) ||
                Directory.Exists(Path.Combine(norm, "Character"));

            if (hasDevMarkers)
            {
                return InstallKind.DevWorkspace;
            }

            bool looksLikePortable =
                File.Exists(Path.Combine(norm, "HakimiPet.exe")) ||
                Directory.Exists(Path.Combine(norm, "ui")) ||
                Directory.Exists(Path.Combine(norm, "assets-ui")) ||
                Directory.Exists(Path.Combine(norm, "assets-optimized"));

            if (!looksLikePortable)
            {
                return InstallKind.Unrecognized;
            }

            if (IsUnsafeSharedDirectory(norm))
            {
                return InstallKind.PortableSharedFolder;
            }

            return InstallKind.PortableDedicated;
        }

        public static InspectInfo Inspect(string baseDir)
        {
            var info = new InspectInfo();
            info.BaseDir = NormalizeDir(baseDir);
            info.Kind = DetectInstallKind(info.BaseDir);

            try
            {
                Process[] procs = Process.GetProcessesByName("HakimiPet");
                info.RunningCount = procs.Length;
                foreach (var p in procs) { try { p.Dispose(); } catch { } }
            }
            catch
            {
                info.RunningCount = 0;
            }

            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKeyPath, false))
                {
                    if (key != null)
                    {
                        info.AutoStartValue = key.GetValue(AutoStartValueName) as string;
                        info.HasAutoStart = !string.IsNullOrWhiteSpace(info.AutoStartValue);
                        info.AgyGuardValue = key.GetValue(AgyGuardValueName) as string;
                        info.HasAgyGuard = !string.IsNullOrWhiteSpace(info.AgyGuardValue);
                    }
                }
            }
            catch { }

            string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            info.DesktopLink = Path.Combine(desktop, "HakimiPet.lnk");
            info.HasDesktopLink = File.Exists(info.DesktopLink);

            string startMenu = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                "Microsoft", "Windows", "Start Menu", "Programs");
            info.StartMenuLink = Path.Combine(startMenu, "HakimiPet.lnk");
            info.HasStartMenuLink = File.Exists(info.StartMenuLink);

            info.AppDataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "HakimiPet");
            info.HasAppData = Directory.Exists(info.AppDataDir);
            info.AppDataBytes = info.HasAppData ? SafeDirSize(info.AppDataDir) : 0;
            info.FolderBytes = info.Kind == InstallKind.PortableDedicated ? SafeDirSize(info.BaseDir) : 0;

            return info;
        }

        public static long SafeDirSize(string dir)
        {
            long total = 0;
            try
            {
                var stack = new Stack<string>();
                stack.Push(dir);
                while (stack.Count > 0)
                {
                    string current = stack.Pop();
                    try
                    {
                        foreach (string f in Directory.GetFiles(current))
                        {
                            try { total += new FileInfo(f).Length; } catch { }
                        }
                        foreach (string sub in Directory.GetDirectories(current))
                        {
                            // Do not follow reparse points / symlinks
                            try
                            {
                                var attrs = File.GetAttributes(sub);
                                if ((attrs & FileAttributes.ReparsePoint) == 0)
                                {
                                    stack.Push(sub);
                                }
                            }
                            catch { }
                        }
                    }
                    catch { }
                }
            }
            catch { }
            return total;
        }

        public static string FormatBytes(long bytes)
        {
            if (bytes < 1024) return bytes + " B";
            double kb = bytes / 1024.0;
            if (kb < 1024) return string.Format("{0:N1} KB", kb);
            double mb = kb / 1024.0;
            if (mb < 1024) return string.Format("{0:N1} MB", mb);
            double gb = mb / 1024.0;
            return string.Format("{0:N2} GB", gb);
        }

        public static void StopAllHakimiProcesses(Action<string> log)
        {
            // 1. Signal headless --agy-guard to exit cleanly first so it won't respawn the pet
            try
            {
                EventWaitHandle stopEvt;
                if (EventWaitHandle.TryOpenExisting(AgyGuardStopEventName, out stopEvt))
                {
                    using (stopEvt)
                    {
                        stopEvt.Set();
                        log("[OK] 已发送停止信号给 Antigravity 后台守护进程 (--agy-guard)");
                    }
                    Thread.Sleep(500);
                }
            }
            catch (Exception ex)
            {
                log("[跳过] 通知守护进程时出现提示: " + ex.Message);
            }

            Process[] procs;
            try
            {
                procs = Process.GetProcessesByName("HakimiPet");
            }
            catch (Exception ex)
            {
                log("[警告] 无法枚举 HakimiPet 进程: " + ex.Message);
                return;
            }

            if (procs.Length == 0)
            {
                log("[跳过] 未检测到正在运行的 HakimiPet 进程");
                return;
            }

            foreach (Process p in procs)
            {
                try
                {
                    if (!p.HasExited && p.MainWindowHandle != IntPtr.Zero)
                    {
                        p.CloseMainWindow();
                    }
                }
                catch { }
            }

            DateTime deadline = DateTime.UtcNow.AddMilliseconds(2500);
            while (DateTime.UtcNow < deadline)
            {
                bool anyAlive = false;
                foreach (Process p in procs)
                {
                    try { if (!p.HasExited) anyAlive = true; } catch { }
                }
                if (!anyAlive) break;
                Thread.Sleep(150);
            }

            int stopped = 0;
            foreach (Process p in procs)
            {
                try
                {
                    if (!p.HasExited)
                    {
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                    stopped++;
                }
                catch (Exception ex)
                {
                    log(string.Format("[警告] 结束进程 PID={0} 失败: {1}", SafePid(p), ex.Message));
                }
                finally
                {
                    try { p.Dispose(); } catch { }
                }
            }
            log(string.Format("[OK] 已结束 {0} 个 HakimiPet 进程", stopped));
        }

        private static int SafePid(Process p)
        {
            try { return p.Id; } catch { return -1; }
        }

        public static void RemoveStartupEntries(Action<string> log)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKeyPath, true))
                {
                    if (key == null)
                    {
                        log("[跳过] 未找到当前用户自启注册表项");
                        return;
                    }

                    DeleteRunValue(key, AutoStartValueName, "开机自启 (HakimiPet)", log);
                    DeleteRunValue(key, AgyGuardValueName, "随 Antigravity 自动启停 (HakimiPetAgyGuard)", log);
                }
            }
            catch (Exception ex)
            {
                log("[失败] 清理注册表自启项失败: " + ex.Message);
            }
        }

        private static void DeleteRunValue(RegistryKey key, string name, string label, Action<string> log)
        {
            if (key.GetValue(name) != null)
            {
                key.DeleteValue(name, false);
                log("[OK] 已移除注册表项: " + label);
            }
            else
            {
                log("[跳过] 未启用: " + label);
            }
        }

        public static void RemoveShortcuts(InspectInfo info, Action<string> log)
        {
            TryDeleteFile(info.DesktopLink, "桌面快捷方式", log);
            TryDeleteFile(info.StartMenuLink, "开始菜单快捷方式", log);
        }

        private static void TryDeleteFile(string path, string label, Action<string> log)
        {
            if (!File.Exists(path))
            {
                log("[跳过] 不存在" + label);
                return;
            }
            try
            {
                File.Delete(path);
                log("[OK] 已删除" + label + ": " + path);
            }
            catch (Exception ex)
            {
                log("[失败] 删除" + label + "失败: " + ex.Message);
            }
        }

        public static void RemoveAppData(string appDataDir, Action<string> log)
        {
            if (!Directory.Exists(appDataDir))
            {
                log("[跳过] 用户数据目录不存在: " + appDataDir);
                return;
            }

            Exception lastErr = null;
            for (int i = 0; i < 4; i++)
            {
                try
                {
                    Directory.Delete(appDataDir, true);
                    log("[OK] 已删除个人配置与缓存目录: " + appDataDir);
                    return;
                }
                catch (Exception ex)
                {
                    lastErr = ex;
                    Thread.Sleep(450);
                }
            }
            log("[警告] 部分用户数据文件仍被占用，请稍后手动删除 " + appDataDir + " (" + (lastErr != null ? lastErr.Message : "") + ")");
        }

        public static void SchedulePortableSelfDelete(string baseDir, InstallKind kind, Action<string> log)
        {
            string selfExe = NormalizeDir(Assembly.GetExecutingAssembly().Location);
            int pid = Process.GetCurrentProcess().Id;

            var ps = new StringBuilder();
            ps.AppendLine("$ErrorActionPreference = 'SilentlyContinue'");
            ps.AppendLine(string.Format("Wait-Process -Id {0} -Timeout 15 -ErrorAction SilentlyContinue", pid));
            ps.AppendLine("Start-Sleep -Milliseconds 450");

            if (kind == InstallKind.PortableDedicated)
            {
                string escaped = EscapePsSingle(baseDir);
                ps.AppendLine(string.Format("$dir = '{0}'", escaped));
                ps.AppendLine("for ($i = 0; $i -lt 8; $i++) {");
                ps.AppendLine("  if (-not (Test-Path -LiteralPath $dir)) { break }");
                ps.AppendLine("  Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue");
                ps.AppendLine("  if (-not (Test-Path -LiteralPath $dir)) { break }");
                ps.AppendLine("  Start-Sleep -Milliseconds 600");
                ps.AppendLine("}");
                log("[OK] 已安排在卸载窗口关闭后自动删除便携版目录: " + baseDir);
            }
            else if (kind == InstallKind.PortableSharedFolder)
            {
                // Shared directory safety: NEVER delete unrelated user files on Desktop/Downloads
                ps.AppendLine(string.Format("$dir = '{0}'", EscapePsSingle(baseDir)));
                foreach (string sub in KnownPortableDirs)
                {
                    ps.AppendLine(string.Format("Remove-Item -LiteralPath (Join-Path $dir '{0}') -Recurse -Force -ErrorAction SilentlyContinue", EscapePsSingle(sub)));
                }
                foreach (string f in KnownPortableFiles)
                {
                    ps.AppendLine(string.Format("Remove-Item -LiteralPath (Join-Path $dir '{0}') -Force -ErrorAction SilentlyContinue", EscapePsSingle(f)));
                }
                ps.AppendLine(string.Format("Remove-Item -LiteralPath '{0}' -Force -ErrorAction SilentlyContinue", EscapePsSingle(selfExe)));
                log("[OK] 当前位于共享目录，已安排仅删除 HakimiPet 已知文件（保留你的其他文件）");
            }
            else
            {
                return;
            }

            byte[] bytes = Encoding.Unicode.GetBytes(ps.ToString());
            string encoded = Convert.ToBase64String(bytes);

            var psi = new ProcessStartInfo();
            psi.FileName = "powershell.exe";
            psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -EncodedCommand " + encoded;
            psi.WorkingDirectory = Path.GetTempPath();
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            Process.Start(psi);
        }

        private static string EscapePsSingle(string s)
        {
            return (s ?? "").Replace("'", "''");
        }
    }

    internal sealed class UninstallForm : Form
    {
        private readonly string _baseDir;
        private InspectInfo _info;

        private Label _modeBadge;
        private Label _bannerLabel;
        private Panel _bannerPanel;
        private Label _statusLabel;
        private CheckBox _chkStopProc;
        private CheckBox _chkAutoStart;
        private CheckBox _chkShortcuts;
        private CheckBox _chkAppData;
        private CheckBox _chkProgramDir;
        private TextBox _logBox;
        private Button _btnUninstall;
        private Button _btnRefresh;
        private Button _btnClose;

        private bool _selfDeleteScheduled;
        private bool _isBusy;

        public UninstallForm(string baseDir)
        {
            _baseDir = baseDir;
            InitializeUi();
            RefreshInspection();
        }

        private void InitializeUi()
        {
            Text = "HakimiPet 一键卸载工具";
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = true;
            ClientSize = new Size(560, 520);
            BackColor = Color.FromArgb(24, 21, 34);
            ForeColor = Color.FromArgb(241, 236, 255);
            Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Regular);

            try
            {
                string exePath = Assembly.GetExecutingAssembly().Location;
                Icon = Icon.ExtractAssociatedIcon(exePath);
            }
            catch { }

            var title = new Label();
            title.Text = "卸载 HakimiPet 哈基米桌宠";
            title.Font = new Font("Microsoft YaHei UI", 14f, FontStyle.Bold);
            title.ForeColor = Color.White;
            title.Location = new Point(22, 18);
            title.AutoSize = true;
            Controls.Add(title);

            _modeBadge = new Label();
            _modeBadge.Font = new Font("Microsoft YaHei UI", 8.5f, FontStyle.Bold);
            _modeBadge.Location = new Point(378, 22);
            _modeBadge.Size = new Size(160, 24);
            _modeBadge.TextAlign = ContentAlignment.MiddleCenter;
            Controls.Add(_modeBadge);

            var sub = new Label();
            sub.Text = "目录: " + _baseDir;
            sub.ForeColor = Color.FromArgb(182, 171, 212);
            sub.Font = new Font("Microsoft YaHei UI", 8.5f);
            sub.Location = new Point(24, 50);
            sub.Size = new Size(514, 18);
            sub.AutoEllipsis = true;
            Controls.Add(sub);

            _bannerPanel = new Panel();
            _bannerPanel.Location = new Point(22, 76);
            _bannerPanel.Size = new Size(516, 48);
            _bannerPanel.BackColor = Color.FromArgb(56, 42, 24);
            _bannerPanel.Visible = false;

            _bannerLabel = new Label();
            _bannerLabel.Location = new Point(12, 6);
            _bannerLabel.Size = new Size(492, 36);
            _bannerLabel.Font = new Font("Microsoft YaHei UI", 8.5f);
            _bannerLabel.ForeColor = Color.FromArgb(255, 226, 168);
            _bannerPanel.Controls.Add(_bannerLabel);
            Controls.Add(_bannerPanel);

            var card = new Panel();
            card.Location = new Point(22, 134);
            card.Size = new Size(516, 186);
            card.BackColor = Color.FromArgb(35, 31, 49);

            _statusLabel = new Label();
            _statusLabel.Location = new Point(14, 10);
            _statusLabel.Size = new Size(488, 20);
            _statusLabel.ForeColor = Color.FromArgb(196, 181, 253);
            _statusLabel.Font = new Font("Microsoft YaHei UI", 8.8f, FontStyle.Bold);
            card.Controls.Add(_statusLabel);

            _chkStopProc = MakeCheck("停止运行中的 HakimiPet 与后台联动守护进程 (--agy-guard)", 38, true);
            _chkAutoStart = MakeCheck("清理 Windows 自启注册表项（开机自启 / 随 Antigravity 启停）", 66, true);
            _chkShortcuts = MakeCheck("删除桌面与开始菜单中的 HakimiPet 快捷方式", 94, true);
            _chkAppData = MakeCheck("同时删除个人配置、AI 密钥、聊天记录与缓存", 122, false);
            _chkProgramDir = MakeCheck("删除当前便携版程序目录", 150, false);

            card.Controls.Add(_chkStopProc);
            card.Controls.Add(_chkAutoStart);
            card.Controls.Add(_chkShortcuts);
            card.Controls.Add(_chkAppData);
            card.Controls.Add(_chkProgramDir);
            Controls.Add(card);

            var logTitle = new Label();
            logTitle.Text = "执行日志";
            logTitle.ForeColor = Color.FromArgb(182, 171, 212);
            logTitle.Font = new Font("Microsoft YaHei UI", 8.5f);
            logTitle.Location = new Point(22, 330);
            logTitle.AutoSize = true;
            Controls.Add(logTitle);

            _logBox = new TextBox();
            _logBox.Multiline = true;
            _logBox.ReadOnly = true;
            _logBox.ScrollBars = ScrollBars.Vertical;
            _logBox.BorderStyle = BorderStyle.FixedSingle;
            _logBox.BackColor = Color.FromArgb(17, 15, 25);
            _logBox.ForeColor = Color.FromArgb(220, 214, 240);
            _logBox.Font = new Font("Consolas", 8.8f);
            _logBox.Location = new Point(22, 350);
            _logBox.Size = new Size(516, 106);
            Controls.Add(_logBox);

            _btnRefresh = new Button();
            _btnRefresh.Text = "重新检测";
            _btnRefresh.FlatStyle = FlatStyle.Flat;
            _btnRefresh.FlatAppearance.BorderColor = Color.FromArgb(88, 76, 122);
            _btnRefresh.BackColor = Color.FromArgb(43, 38, 60);
            _btnRefresh.ForeColor = Color.White;
            _btnRefresh.Location = new Point(22, 470);
            _btnRefresh.Size = new Size(96, 34);
            _btnRefresh.Click += delegate { RefreshInspection(); };
            Controls.Add(_btnRefresh);

            _btnUninstall = new Button();
            _btnUninstall.Text = "开始卸载";
            _btnUninstall.FlatStyle = FlatStyle.Flat;
            _btnUninstall.FlatAppearance.BorderSize = 0;
            _btnUninstall.BackColor = Color.FromArgb(220, 62, 85);
            _btnUninstall.ForeColor = Color.White;
            _btnUninstall.Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold);
            _btnUninstall.Location = new Point(316, 470);
            _btnUninstall.Size = new Size(122, 34);
            _btnUninstall.Click += OnUninstallClick;
            Controls.Add(_btnUninstall);

            _btnClose = new Button();
            _btnClose.Text = "取消";
            _btnClose.FlatStyle = FlatStyle.Flat;
            _btnClose.FlatAppearance.BorderColor = Color.FromArgb(88, 76, 122);
            _btnClose.BackColor = Color.FromArgb(43, 38, 60);
            _btnClose.ForeColor = Color.White;
            _btnClose.Location = new Point(448, 470);
            _btnClose.Size = new Size(90, 34);
            _btnClose.Click += delegate { Close(); };
            Controls.Add(_btnClose);
        }

        private CheckBox MakeCheck(string text, int y, bool isChecked)
        {
            var cb = new CheckBox();
            cb.Text = text;
            cb.Checked = isChecked;
            cb.ForeColor = Color.FromArgb(241, 236, 255);
            cb.Location = new Point(16, y);
            cb.Size = new Size(486, 24);
            return cb;
        }

        private void RefreshInspection()
        {
            if (_isBusy) return;
            _info = UninstallLogic.Inspect(_baseDir);

            int regCount = (_info.HasAutoStart ? 1 : 0) + (_info.HasAgyGuard ? 1 : 0);
            int lnkCount = (_info.HasDesktopLink ? 1 : 0) + (_info.HasStartMenuLink ? 1 : 0);

            _statusLabel.Text = string.Format(
                "当前检测：运行中进程 {0} 个 · 自启项 {1} 个 · 外部快捷方式 {2} 个",
                _info.RunningCount, regCount, lnkCount);

            _chkStopProc.Text = string.Format(
                "停止运行中的 HakimiPet 与守护进程（当前 {0} 个）", _info.RunningCount);
            _chkAutoStart.Text = string.Format(
                "清理 Windows 自启注册表项（开机自启:{0} / AGY联动:{1}）",
                _info.HasAutoStart ? "已开" : "无",
                _info.HasAgyGuard ? "已开" : "无");
            _chkShortcuts.Text = string.Format(
                "删除桌面 / 开始菜单快捷方式（检测到 {0} 个）", lnkCount);
            _chkAppData.Text = _info.HasAppData
                ? string.Format("同时删除个人配置、AI 密钥与缓存（{0}）", UninstallLogic.FormatBytes(_info.AppDataBytes))
                : "同时删除个人配置、AI 密钥与缓存（当前无数据）";
            _chkAppData.Enabled = _info.HasAppData;
            if (!_info.HasAppData) _chkAppData.Checked = false;

            if (_info.Kind == InstallKind.DevWorkspace)
            {
                _modeBadge.Text = "源码开发目录 · 受保护";
                _modeBadge.BackColor = Color.FromArgb(113, 63, 18);
                _modeBadge.ForeColor = Color.FromArgb(254, 240, 138);
                _bannerPanel.Visible = true;
                _bannerPanel.BackColor = Color.FromArgb(58, 40, 18);
                _bannerLabel.ForeColor = Color.FromArgb(254, 240, 138);
                _bannerLabel.Text = "检测到当前为源码开发目录（含 src-host / src-ui / Character），已自动锁定禁止删除项目文件夹，防止误删源码与原始素材；仅清理进程、注册表自启项、外部快捷方式及可选用户数据。";
                _chkProgramDir.Checked = false;
                _chkProgramDir.Enabled = false;
                _chkProgramDir.Text = "删除程序目录（源码开发目录已保护跳过）";
            }
            else if (_info.Kind == InstallKind.PortableDedicated)
            {
                _modeBadge.Text = "独立便携版 · 可完整卸载";
                _modeBadge.BackColor = Color.FromArgb(88, 28, 135);
                _modeBadge.ForeColor = Color.FromArgb(233, 213, 255);
                _bannerPanel.Visible = true;
                _bannerPanel.BackColor = Color.FromArgb(41, 29, 64);
                _bannerLabel.ForeColor = Color.FromArgb(221, 214, 254);
                _bannerLabel.Text = "提示：若只是准备升级新版桌宠，请勿勾选「删除个人配置」，你的 AI 密钥、自定义人设、主题、聊天记录与番茄钟统计都会自动保留。";
                _chkProgramDir.Enabled = true;
                _chkProgramDir.Checked = true;
                _chkProgramDir.Text = string.Format(
                    "退出后自动删除当前便携版程序目录（约 {0}）",
                    UninstallLogic.FormatBytes(_info.FolderBytes));
            }
            else if (_info.Kind == InstallKind.PortableSharedFolder)
            {
                _modeBadge.Text = "共享目录 · 安全清理";
                _modeBadge.BackColor = Color.FromArgb(113, 63, 18);
                _modeBadge.ForeColor = Color.FromArgb(254, 240, 138);
                _bannerPanel.Visible = true;
                _bannerPanel.BackColor = Color.FromArgb(58, 40, 18);
                _bannerLabel.ForeColor = Color.FromArgb(254, 240, 138);
                _bannerLabel.Text = "检测到程序被直接解压在系统共享目录（如桌面/下载/磁盘根目录）。为保护你的其他文件，仅会删除 HakimiPet 已知文件与子目录，绝不会清空整个文件夹。";
                _chkProgramDir.Enabled = true;
                _chkProgramDir.Checked = true;
                _chkProgramDir.Text = "仅删除当前目录中的 HakimiPet 已知文件与素材子目录";
            }
            else
            {
                _modeBadge.Text = "未识别安装目录";
                _modeBadge.BackColor = Color.FromArgb(63, 63, 70);
                _modeBadge.ForeColor = Color.FromArgb(228, 228, 231);
                _bannerPanel.Visible = true;
                _bannerPanel.BackColor = Color.FromArgb(46, 46, 56);
                _bannerLabel.ForeColor = Color.FromArgb(228, 228, 231);
                _bannerLabel.Text = "当前目录未找到 HakimiPet 主程序或素材目录，已锁定不删除文件夹；仍可用来停止进程、清理开机自启项、快捷方式及 %LOCALAPPDATA%\\HakimiPet 数据。";
                _chkProgramDir.Checked = false;
                _chkProgramDir.Enabled = false;
                _chkProgramDir.Text = "删除程序目录（未识别为 HakimiPet 目录，已跳过）";
            }
        }

        private void AppendLog(string line)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<string>(AppendLog), line);
                return;
            }
            if (_logBox.TextLength > 0) _logBox.AppendText(Environment.NewLine);
            _logBox.AppendText(line);
        }

        private void OnUninstallClick(object sender, EventArgs e)
        {
            if (_isBusy) return;

            bool doStop = _chkStopProc.Checked;
            bool doReg = _chkAutoStart.Checked;
            bool doLnk = _chkShortcuts.Checked;
            bool doData = _chkAppData.Enabled && _chkAppData.Checked;
            bool doDir = _chkProgramDir.Enabled && _chkProgramDir.Checked;

            if (!doStop && !doReg && !doLnk && !doData && !doDir)
            {
                MessageBox.Show(this, "请至少勾选一项要清理的内容。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            var summary = new StringBuilder();
            summary.AppendLine("即将执行以下卸载/清理操作：");
            if (doStop) summary.AppendLine("• 停止 HakimiPet 及后台守护进程");
            if (doReg) summary.AppendLine("• 移除开机自启与随 Antigravity 启停注册表项");
            if (doLnk) summary.AppendLine("• 删除桌面 / 开始菜单 HakimiPet 快捷方式");
            if (doData) summary.AppendLine("• 【不可恢复】删除 " + _info.AppDataDir + "（含 AI 密钥、配置、聊天记录）");
            if (doDir)
            {
                if (_info.Kind == InstallKind.PortableDedicated)
                    summary.AppendLine("• 【不可恢复】删除整个程序目录：" + _info.BaseDir);
                else
                    summary.AppendLine("• 删除当前目录中的 HakimiPet 已知文件");
            }
            summary.AppendLine();
            summary.Append("确定要继续吗？");

            DialogResult ans = MessageBox.Show(
                this,
                summary.ToString(),
                "确认卸载 HakimiPet",
                MessageBoxButtons.YesNo,
                (doData || doDir) ? MessageBoxIcon.Warning : MessageBoxIcon.Question,
                MessageBoxDefaultButton.Button2);

            if (ans != DialogResult.Yes) return;

            _isBusy = true;
            _btnUninstall.Enabled = false;
            _btnRefresh.Enabled = false;
            _btnClose.Enabled = false;
            _logBox.Clear();
            AppendLog("开始执行卸载...");

            var t = new Thread(delegate()
            {
                try
                {
                    if (doStop) UninstallLogic.StopAllHakimiProcesses(AppendLog);
                    if (doReg) UninstallLogic.RemoveStartupEntries(AppendLog);
                    if (doLnk) UninstallLogic.RemoveShortcuts(_info, AppendLog);
                    if (doData) UninstallLogic.RemoveAppData(_info.AppDataDir, AppendLog);
                    if (doDir)
                    {
                        UninstallLogic.SchedulePortableSelfDelete(_info.BaseDir, _info.Kind, AppendLog);
                        _selfDeleteScheduled = true;
                    }
                    AppendLog("----------------------------------------");
                    AppendLog(_selfDeleteScheduled
                        ? "清理完成！点击「完成并退出」后将自动移除程序文件。"
                        : "清理完成！");
                }
                catch (Exception ex)
                {
                    AppendLog("[错误] " + ex.Message);
                }
                finally
                {
                    BeginInvoke(new Action(delegate()
                    {
                        _isBusy = false;
                        _btnClose.Enabled = true;
                        _btnClose.Text = _selfDeleteScheduled ? "完成并退出" : "关闭";
                        if (!_selfDeleteScheduled)
                        {
                            _btnRefresh.Enabled = true;
                            _btnUninstall.Enabled = true;
                            RefreshInspection();
                        }
                    }));
                }
            });
            t.IsBackground = true;
            t.Start();
        }
    }

    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string inspectOut = null;
            bool isInspect = false;

            for (int i = 0; i < args.Length; i++)
            {
                if (string.Equals(args[i], "--inspect", StringComparison.OrdinalIgnoreCase))
                {
                    isInspect = true;
                }
                else if (string.Equals(args[i], "--dir", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    baseDir = args[++i];
                }
                else if (string.Equals(args[i], "--out", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    inspectOut = args[++i];
                }
            }

            if (isInspect)
            {
                InspectInfo info = UninstallLogic.Inspect(baseDir);
                string text = string.Format(
                    "baseDir={0}\r\nkind={1}\r\nrunningCount={2}\r\nhasAutoStart={3}\r\nhasAgyGuard={4}\r\nhasDesktopLink={5}\r\nhasStartMenuLink={6}\r\nhasAppData={7}\r\nappDataBytes={8}\r\n",
                    info.BaseDir,
                    info.Kind,
                    info.RunningCount,
                    info.HasAutoStart,
                    info.HasAgyGuard,
                    info.HasDesktopLink,
                    info.HasStartMenuLink,
                    info.HasAppData,
                    info.AppDataBytes);
                if (!string.IsNullOrEmpty(inspectOut))
                {
                    File.WriteAllText(inspectOut, text, new UTF8Encoding(false));
                }
                else
                {
                    Console.Write(text);
                }
                return 0;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new UninstallForm(UninstallLogic.NormalizeDir(baseDir)));
            return 0;
        }
    }
}
