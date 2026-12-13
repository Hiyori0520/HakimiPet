using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;

namespace HakimiPet.Host.Services;

internal sealed record PreparedFileUpdate(string ContentRoot, string PlanPath, List<string> Replaced, List<string> Removed)
{
    public void ApplyToCopy(string runtime, CancellationToken token)
    {
        foreach (var relative in Removed)
        {
            token.ThrowIfCancellationRequested();
            var path = Path.Combine(runtime, relative);
            if (File.Exists(path)) File.Delete(path);
        }
        foreach (var relative in Replaced)
        {
            token.ThrowIfCancellationRequested();
            var path = Path.Combine(runtime, relative);
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.Move(Path.Combine(ContentRoot, relative), path, overwrite: true);
        }
    }
}

internal static class FileUpdatePatch
{
    private const string RuntimeConfig = "bin/HakimiPet.runtimeconfig.json";
    private static readonly HashSet<string> AppFolders = new(StringComparer.OrdinalIgnoreCase)
    {
        "bin", "ui", "assets-ui", "assets-optimized",
    };
    private static readonly HashSet<string> RootFiles = new(StringComparer.OrdinalIgnoreCase)
    {
        "HakimiPet.exe", "UninstallHakimiPet.exe", "使用说明.txt",
    };

    internal static PreparedFileUpdate Prepare(
        string zipPath, string stagingRoot, string installDir,
        string currentVersion, string? targetVersion, CancellationToken token)
    {
        using var archive = ZipFile.OpenRead(zipPath);
        var manifest = archive.GetEntry("patch.json") ??
                       throw new InvalidDataException("差异更新包缺少文件清单。");
        using var manifestStream = manifest.Open();
        using var document = JsonDocument.Parse(manifestStream);
        var patch = document.RootElement;

        if (!string.Equals(patch.GetProperty("fromVersion").GetString(), currentVersion, StringComparison.OrdinalIgnoreCase) ||
            !string.Equals(patch.GetProperty("toVersion").GetString(), targetVersion, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidDataException("差异更新包与当前版本或目标版本不匹配。");
        }

        var runtimePath = CheckInstallPath(installDir, RuntimeConfig);
        if (!File.Exists(runtimePath))
            throw new InvalidDataException("当前安装缺少差异包所需的运行时配置。");
        using (var runtime = File.OpenRead(runtimePath))
        {
            var hash = Convert.ToHexString(SHA256.HashData(runtime));
            if (!string.Equals(hash, patch.GetProperty("baseRuntimeSha256").GetString(), StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("当前安装的运行时类型与差异包不匹配。");
        }

        var contentRoot = Path.Combine(stagingRoot, "files");
        var planPath = Path.Combine(stagingRoot, "patch-plan.json");
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var replaced = new List<string>();
        var removed = new List<string>();

        if (Directory.Exists(stagingRoot)) Directory.Delete(stagingRoot, recursive: true);
        Directory.CreateDirectory(contentRoot);
        foreach (var entry in archive.Entries)
        {
            if (ReferenceEquals(entry, manifest)) continue;
            token.ThrowIfCancellationRequested();
            var relative = ValidatePath(entry.FullName, installDir, seen);
            var destination = Path.Combine(contentRoot, relative);
            Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
            entry.ExtractToFile(destination);
            replaced.Add(relative);
        }
        if (!replaced.Contains(@"bin\HakimiPet.dll", StringComparer.OrdinalIgnoreCase))
            throw new InvalidDataException("差异更新包缺少目标版本的主程序。");

        foreach (var item in patch.GetProperty("removed").EnumerateArray())
        {
            token.ThrowIfCancellationRequested();
            removed.Add(ValidatePath(item.GetString() ?? "", installDir, seen));
        }

        File.WriteAllText(planPath, JsonSerializer.Serialize(new { replaced, removed }));
        return new PreparedFileUpdate(contentRoot, planPath, replaced, removed);
    }

    private static string ValidatePath(string path, string installDir, HashSet<string> seen)
    {
        var parts = path.Split('/');
        if (parts.Any(part => part.Length == 0 || part.EndsWith('.') || part.EndsWith(' ') ||
                              part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) ||
            (parts.Length == 1 ? !RootFiles.Contains(parts[0]) : !AppFolders.Contains(parts[0])))
        {
            throw new InvalidDataException($"差异更新包中包含非法路径：{path}");
        }

        var relative = Path.Combine(parts);
        if (!seen.Add(relative))
            throw new InvalidDataException($"差异更新包中包含重复路径：{path}");
        CheckInstallPath(installDir, relative);
        return relative;
    }

    private static string CheckInstallPath(string installDir, string relative)
    {
        installDir = Path.TrimEndingDirectorySeparator(Path.GetFullPath(installDir));
        var path = Path.GetFullPath(Path.Combine(installDir, relative));
        var parent = path;
        while (!string.Equals(parent, installDir, StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                var attributes = File.GetAttributes(parent);
                var needsDirectory = !string.Equals(parent, path, StringComparison.OrdinalIgnoreCase);
                if (attributes.HasFlag(FileAttributes.ReparsePoint) ||
                    attributes.HasFlag(FileAttributes.Directory) != needsDirectory)
                {
                    throw new InvalidDataException($"当前安装中的路径与差异包不兼容：{relative}");
                }
            }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
            parent = Path.GetDirectoryName(parent)!;
        }
        return path;
    }
}
