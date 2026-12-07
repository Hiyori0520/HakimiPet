using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

[assembly: AssemblyTitle("HakimiPet")]
[assembly: AssemblyDescription("HakimiPet Desktop Pet Launcher")]
[assembly: AssemblyProduct("HakimiPet")]
[assembly: AssemblyVersion("1.0.0.0")]

namespace HakimiPet.Utilities
{
    internal static class LauncherProgram
    {
        [STAThread]
        private static int Main(string[] args)
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string targetExe = Path.Combine(baseDir, "bin", "HakimiPet.exe");

            if (!File.Exists(targetExe))
            {
                MessageBox.Show(
                    "找不到主程序 bin\\HakimiPet.exe。\r\n\r\n如果你刚下载了 ZIP 压缩包，请先【完整解压】到文件夹后再运行，切勿在压缩包预览窗口内直接双击，并保持 HakimiPet.exe 与 bin、ui、assets-ui、assets-optimized 在同一目录。",
                    "HakimiPet 启动提示",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning);
                return 1;
            }

            try
            {
                var psi = new ProcessStartInfo();
                psi.FileName = targetExe;
                psi.Arguments = BuildArgumentString(args);
                psi.WorkingDirectory = baseDir;
                psi.UseShellExecute = false;
                using (Process p = Process.Start(psi))
                {
                    return p != null ? 0 : 1;
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "启动 HakimiPet 失败：\r\n" + ex.Message,
                    "HakimiPet 启动错误",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                return 1;
            }
        }

        private static string BuildArgumentString(string[] args)
        {
            if (args == null || args.Length == 0) return "";
            var sb = new StringBuilder();
            for (int i = 0; i < args.Length; i++)
            {
                if (i > 0) sb.Append(' ');
                sb.Append(QuoteArg(args[i] ?? ""));
            }
            return sb.ToString();
        }

        private static string QuoteArg(string arg)
        {
            if (arg.Length == 0) return "\"\"";
            bool needsQuotes = false;
            for (int i = 0; i < arg.Length; i++)
            {
                if (char.IsWhiteSpace(arg[i]) || arg[i] == '"')
                {
                    needsQuotes = true;
                    break;
                }
            }
            if (!needsQuotes) return arg;

            var sb = new StringBuilder();
            sb.Append('"');
            int backslashes = 0;
            for (int i = 0; i < arg.Length; i++)
            {
                char c = arg[i];
                if (c == '\\')
                {
                    backslashes++;
                }
                else if (c == '"')
                {
                    sb.Append('\\', backslashes * 2 + 1);
                    sb.Append('"');
                    backslashes = 0;
                }
                else
                {
                    if (backslashes > 0)
                    {
                        sb.Append('\\', backslashes);
                        backslashes = 0;
                    }
                    sb.Append(c);
                }
            }
            if (backslashes > 0) sb.Append('\\', backslashes * 2);
            sb.Append('"');
            return sb.ToString();
        }
    }
}
