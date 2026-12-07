using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("HakimiPet 清晰度素材下载与配置")]
[assembly: AssemblyDescription("Download, verify, import and switch HakimiPet sprite quality packs")]
[assembly: AssemblyProduct("HakimiPet")]
[assembly: AssemblyVersion("1.0.0.0")]

namespace HakimiPet.Utilities
{
    internal sealed class TierSource
    {
        public string Key;
        public string Name;
        public string Badge;
        public string Description;
        public double SizeMB;
        public string Url;
        public string Sha256;
        public string FileName;

        public TierSource()
        {
            Key = "";
            Name = "";
            Badge = "";
            Description = "";
            Url = "";
            Sha256 = "";
            FileName = "";
        }
    }

    internal sealed class AssetSourcesConfig
    {
        public int Version;
        public string ConfigUrl;
        public string UpdatedAt;
        public string Note;
        public Dictionary<string, TierSource> Tiers;

        public AssetSourcesConfig()
        {
            Version = 1;
            ConfigUrl = "";
            UpdatedAt = "";
            Note = "为各清晰度填入可公开访问的直链 HTTPS URL（如 GitHub Releases、Cloudflare R2、对象存储或 Alist 直链），也可直接导入本地 ZIP 资源包。";
            Tiers = new Dictionary<string, TierSource>(StringComparer.OrdinalIgnoreCase);
            Tiers["compact"] = new TierSource
            {
                Key = "compact",
                Name = "轻量精简版 (Compact)",
                Badge = "省流量 · 小体积",
                Description = "最大帧高 220px，适合 1080p 小尺寸挂机、低显存核显或快速下载",
                SizeMB = 120,
                FileName = "hakimipet-assets-compact.zip"
            };
            Tiers["native"] = new TierSource
            {
                Key = "native",
                Name = "原画无损版 (Native)",
                Badge = "推荐 · 均衡",
                Description = "1x 原始无损雪碧图，清晰流畅、体积与显存占用均衡",
                SizeMB = 298,
                FileName = "hakimipet-assets-native.zip"
            };
            Tiers["hd"] = new TierSource
            {
                Key = "hd",
                Name = "2x 超分旗舰版 (HD)",
                Badge = "极致清晰 · 大屏",
                Description = "Real-ESRGAN 2x AI 超分雪碧图，适合 2K / 4K 显示器与放大欣赏",
                SizeMB = 1250,
                FileName = "hakimipet-assets-hd.zip"
            };
        }
    }

    internal sealed class InstalledAssetInfo
    {
        public bool Installed;
        public string ActiveTier;
        public int ActionCount;
        public int SheetCount;
        public int MissingSheets;
        public bool IsDevWorkspace;
        public List<string> PresentTierDirs;
        public long FreeDriveBytes;
        public string PetExePath;

        public InstalledAssetInfo()
        {
            ActiveTier = "none";
            PresentTierDirs = new List<string>();
            PetExePath = "";
        }
    }

    internal sealed class DownloadProgressInfo
    {
        public string Stage;
        public int Percent;
        public string Detail;
    }

    internal static class AssetSetupCore
    {
        public static readonly string[] TierOrder = new string[] { "compact", "native", "hd" };
        private const string AgyGuardStopEventName = "HakimiPet_AgyGuard_Stop_Event";
        private const string UserAgent = "HakimiPetAssetSetup/1.0";

        public static void EnableModernTls()
        {
            try
            {
                // TLS 1.2 (3072) | TLS 1.3 (12288)
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)12288;
            }
            catch
            {
                try
                {
                    ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072;
                }
                catch { }
            }
            ServicePointManager.Expect100Continue = false;
        }

        private static JavaScriptSerializer CreateSerializer()
        {
            var js = new JavaScriptSerializer();
            js.MaxJsonLength = 32 * 1024 * 1024;
            js.RecursionLimit = 64;
            return js;
        }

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

        public static bool IsDevWorkspace(string baseDir)
        {
            return File.Exists(Path.Combine(baseDir, "src-host", "HakimiPet.Host.csproj")) ||
                   File.Exists(Path.Combine(baseDir, "src-ui", "package.json")) ||
                   Directory.Exists(Path.Combine(baseDir, "Character"));
        }

        public static string FindPetExe(string baseDir)
        {
            string direct = Path.Combine(baseDir, "HakimiPet.exe");
            if (File.Exists(direct)) return direct;
            string devRelease = Path.Combine(baseDir, "src-host", "bin", "Release", "net11.0-windows10.0.19041.0", "HakimiPet.exe");
            if (File.Exists(devRelease)) return devRelease;
            return "";
        }

        public static long GetFreeDriveBytes(string dir)
        {
            try
            {
                string root = Path.GetPathRoot(Path.GetFullPath(dir));
                if (!string.IsNullOrEmpty(root))
                {
                    return new DriveInfo(root).AvailableFreeSpace;
                }
            }
            catch { }
            return -1;
        }

        public static InstalledAssetInfo InspectInstalled(string baseDir)
        {
            var info = new InstalledAssetInfo();
            info.IsDevWorkspace = IsDevWorkspace(baseDir);
            info.FreeDriveBytes = GetFreeDriveBytes(baseDir);
            info.PetExePath = FindPetExe(baseDir);

            string optDir = Path.Combine(baseDir, "assets-optimized");
            if (!Directory.Exists(optDir)) return info;

            foreach (string key in TierOrder)
            {
                string td = Path.Combine(optDir, key);
                if (Directory.Exists(td) && Directory.GetFiles(td, "*.webp").Length > 0)
                {
                    info.PresentTierDirs.Add(key);
                }
            }

            string manifestPath = Path.Combine(optDir, "manifest.json");
            if (!File.Exists(manifestPath)) return info;

            try
            {
                int actionCount;
                int sheetCount;
                int missingCount;
                string tier = InspectManifestFile(optDir, manifestPath, out actionCount, out sheetCount, out missingCount);
                info.Installed = actionCount > 0 && missingCount == 0;
                info.ActiveTier = tier;
                info.ActionCount = actionCount;
                info.SheetCount = sheetCount;
                info.MissingSheets = missingCount;
            }
            catch
            {
                info.Installed = false;
                info.ActiveTier = "invalid";
            }

            return info;
        }

        public static string InspectManifestFile(
            string assetsRoot,
            string manifestPath,
            out int actionCount,
            out int sheetCount,
            out int missingCount)
        {
            actionCount = 0;
            sheetCount = 0;
            missingCount = 0;

            string raw = File.ReadAllText(manifestPath, Encoding.UTF8);
            var root = CreateSerializer().DeserializeObject(raw) as Dictionary<string, object>;
            if (root == null) throw new InvalidDataException("manifest.json 根节点不是有效 JSON 对象");

            var actions = root.ContainsKey("actions") ? root["actions"] as object[] : null;
            if (actions == null || actions.Length == 0)
            {
                throw new InvalidDataException("manifest.json 缺少有效的 actions 列表");
            }

            string rootFull = EnsureTrailingSeparator(Path.GetFullPath(assetsRoot));
            var counts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var seenSheets = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (object obj in actions)
            {
                var act = obj as Dictionary<string, object>;
                if (act == null) continue;
                actionCount++;

                var sheets = act.ContainsKey("sheets") ? act["sheets"] as object[] : null;
                if (sheets == null || sheets.Length == 0)
                {
                    missingCount++;
                    continue;
                }

                foreach (object sObj in sheets)
                {
                    var sh = sObj as Dictionary<string, object>;
                    if (sh == null) continue;
                    string rel = GetString(sh, "file", "").Replace('\\', '/').Trim();
                    if (string.IsNullOrEmpty(rel) || Path.IsPathRooted(rel) || rel.StartsWith("/"))
                    {
                        throw new InvalidDataException("manifest.json 包含非法素材路径: " + rel);
                    }

                    string full = Path.GetFullPath(Path.Combine(assetsRoot, rel.Replace('/', Path.DirectorySeparatorChar)));
                    if (!full.StartsWith(rootFull, StringComparison.OrdinalIgnoreCase))
                    {
                        throw new InvalidDataException("manifest.json 检测到越界路径: " + rel);
                    }

                    if (seenSheets.Add(rel))
                    {
                        sheetCount++;
                        if (!File.Exists(full)) missingCount++;
                    }

                    int slash = rel.IndexOf('/');
                    if (slash > 0)
                    {
                        string prefix = rel.Substring(0, slash).ToLowerInvariant();
                        int cur;
                        counts.TryGetValue(prefix, out cur);
                        counts[prefix] = cur + 1;
                    }
                }
            }

            string bestTier = GetString(root, "defaultTier", "unknown").ToLowerInvariant();
            int bestCount = -1;
            foreach (var kv in counts)
            {
                if (kv.Value > bestCount)
                {
                    bestCount = kv.Value;
                    bestTier = kv.Key;
                }
            }
            return bestTier;
        }

        public static AssetSourcesConfig LoadConfig(string configPath)
        {
            var cfg = new AssetSourcesConfig();
            if (!File.Exists(configPath)) return cfg;

            string raw = File.ReadAllText(configPath, Encoding.UTF8);
            MergeConfigJson(cfg, raw);
            return cfg;
        }

        public static void MergeConfigJson(AssetSourcesConfig target, string json)
        {
            var root = CreateSerializer().DeserializeObject(json) as Dictionary<string, object>;
            if (root == null) throw new InvalidDataException("asset-sources.json 格式无效");

            if (root.ContainsKey("version"))
            {
                int v;
                if (int.TryParse(Convert.ToString(root["version"], CultureInfo.InvariantCulture), out v))
                {
                    target.Version = v;
                }
            }
            string cfgUrl = GetString(root, "configUrl", null);
            if (cfgUrl != null) target.ConfigUrl = cfgUrl.Trim();
            string updatedAt = GetString(root, "updatedAt", null);
            if (updatedAt != null) target.UpdatedAt = updatedAt.Trim();
            string note = GetString(root, "note", null);
            if (!string.IsNullOrWhiteSpace(note)) target.Note = note.Trim();

            var tiersObj = root.ContainsKey("tiers") ? root["tiers"] as Dictionary<string, object> : null;
            if (tiersObj != null)
            {
                foreach (string key in TierOrder)
                {
                    if (!tiersObj.ContainsKey(key)) continue;
                    var td = tiersObj[key] as Dictionary<string, object>;
                    if (td == null) continue;

                    TierSource t = target.Tiers[key];
                    string name = GetString(td, "name", null);
                    if (!string.IsNullOrWhiteSpace(name)) t.Name = name.Trim();
                    string badge = GetString(td, "badge", null);
                    if (badge != null) t.Badge = badge.Trim();
                    string desc = GetString(td, "description", null);
                    if (!string.IsNullOrWhiteSpace(desc)) t.Description = desc.Trim();
                    if (td.ContainsKey("sizeMB") && td["sizeMB"] != null)
                    {
                        double mb;
                        if (double.TryParse(Convert.ToString(td["sizeMB"], CultureInfo.InvariantCulture), NumberStyles.Float, CultureInfo.InvariantCulture, out mb) && mb > 0)
                        {
                            t.SizeMB = mb;
                        }
                    }
                    string url = GetString(td, "url", null);
                    if (url != null) t.Url = url.Trim();
                    string sha = GetString(td, "sha256", null);
                    if (sha != null) t.Sha256 = sha.Trim().ToLowerInvariant();
                    string fn = GetString(td, "fileName", null);
                    if (!string.IsNullOrWhiteSpace(fn)) t.FileName = fn.Trim();
                }
            }
        }

        public static void SaveConfig(string configPath, AssetSourcesConfig cfg)
        {
            var sb = new StringBuilder();
            sb.AppendLine("{");
            sb.AppendFormat("  \"version\": {0},\r\n", cfg.Version);
            sb.AppendFormat("  \"configUrl\": \"{0}\",\r\n", EscapeJson(cfg.ConfigUrl));
            sb.AppendFormat("  \"updatedAt\": \"{0}\",\r\n", EscapeJson(cfg.UpdatedAt));
            sb.AppendFormat("  \"note\": \"{0}\",\r\n", EscapeJson(cfg.Note));
            sb.AppendLine("  \"tiers\": {");
            for (int i = 0; i < TierOrder.Length; i++)
            {
                string key = TierOrder[i];
                TierSource t = cfg.Tiers[key];
                sb.AppendFormat("    \"{0}\": {{\r\n", EscapeJson(key));
                sb.AppendFormat("      \"name\": \"{0}\",\r\n", EscapeJson(t.Name));
                sb.AppendFormat("      \"badge\": \"{0}\",\r\n", EscapeJson(t.Badge));
                sb.AppendFormat("      \"description\": \"{0}\",\r\n", EscapeJson(t.Description));
                sb.AppendFormat(CultureInfo.InvariantCulture, "      \"sizeMB\": {0:0.#},\r\n", t.SizeMB);
                sb.AppendFormat("      \"url\": \"{0}\",\r\n", EscapeJson(t.Url));
                sb.AppendFormat("      \"sha256\": \"{0}\",\r\n", EscapeJson((t.Sha256 ?? "").Trim().ToLowerInvariant()));
                sb.AppendFormat("      \"fileName\": \"{0}\"\r\n", EscapeJson(t.FileName));
                sb.Append(i < TierOrder.Length - 1 ? "    },\r\n" : "    }\r\n");
            }
            sb.AppendLine("  }");
            sb.AppendLine("}");

            string tmp = configPath + ".tmp";
            File.WriteAllText(tmp, sb.ToString(), new UTF8Encoding(false));
            if (File.Exists(configPath)) File.Delete(configPath);
            File.Move(tmp, configPath);
        }

        private static string EscapeJson(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            var sb = new StringBuilder(s.Length + 8);
            foreach (char c in s)
            {
                switch (c)
                {
                    case '\\': sb.Append("\\\\"); break;
                    case '"': sb.Append("\\\""); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20)
                            sb.AppendFormat("\\u{0:x4}", (int)c);
                        else
                            sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }

        private static string GetString(Dictionary<string, object> dict, string key, string fallback)
        {
            object val;
            if (!dict.TryGetValue(key, out val) || val == null) return fallback;
            return Convert.ToString(val, CultureInfo.InvariantCulture);
        }

        public static bool IsValidHttpUrl(string url)
        {
            if (string.IsNullOrWhiteSpace(url)) return false;
            Uri uri;
            if (!Uri.TryCreate(url.Trim(), UriKind.Absolute, out uri)) return false;
            return string.Equals(uri.Scheme, Uri.UriSchemeHttp, StringComparison.OrdinalIgnoreCase) ||
                   string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase);
        }

        public static string FetchText(string url, CancellationToken ct)
        {
            if (!IsValidHttpUrl(url)) throw new ArgumentException("请输入有效的 http:// 或 https:// 网址");
            EnableModernTls();
            var req = (HttpWebRequest)WebRequest.Create(url.Trim());
            req.Method = "GET";
            req.UserAgent = UserAgent;
            req.AllowAutoRedirect = true;
            req.MaximumAutomaticRedirections = 10;
            req.Timeout = 15000;
            req.ReadWriteTimeout = 15000;

            using (ct.Register(delegate() { try { req.Abort(); } catch { } }))
            using (var resp = (HttpWebResponse)req.GetResponse())
            using (var stream = resp.GetResponseStream())
            using (var reader = new StreamReader(stream, Encoding.UTF8))
            {
                return reader.ReadToEnd();
            }
        }

        public static string DownloadFileWithSha256(
            string url,
            string destPartPath,
            string expectedSha256,
            Action<DownloadProgressInfo> onProgress,
            Action<string> log,
            CancellationToken ct)
        {
            if (!IsValidHttpUrl(url)) throw new ArgumentException("无效的下载链接，仅支持 http:// 或 https://");
            EnableModernTls();

            string parent = Path.GetDirectoryName(destPartPath);
            if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
            if (File.Exists(destPartPath)) File.Delete(destPartPath);

            log("连接下载源: " + url.Trim());
            var req = (HttpWebRequest)WebRequest.Create(url.Trim());
            req.Method = "GET";
            req.UserAgent = UserAgent;
            req.AllowAutoRedirect = true;
            req.MaximumAutomaticRedirections = 10;
            req.Timeout = 30000;
            req.ReadWriteTimeout = 45000;

            string actualSha256;
            long received = 0;
            long totalBytes = -1;

            try
            {
                using (ct.Register(delegate() { try { req.Abort(); } catch { } }))
                using (var resp = (HttpWebResponse)req.GetResponse())
                {
                    totalBytes = resp.ContentLength;
                    string ctype = resp.ContentType ?? "";
                    if (ctype.IndexOf("text/html", StringComparison.OrdinalIgnoreCase) >= 0)
                    {
                        throw new InvalidDataException("服务器返回了 HTML 网页而非 ZIP 文件（请确认这是文件直链，而非网盘分享页）。");
                    }

                    log(totalBytes > 0
                        ? string.Format("开始下载，文件大小: {0}", FormatBytes(totalBytes))
                        : "开始下载（服务器未返回总大小）...");

                    using (Stream respStream = resp.GetResponseStream())
                    using (var fs = new FileStream(destPartPath, FileMode.Create, FileAccess.Write, FileShare.None, 262144))
                    using (var sha = SHA256.Create())
                    {
                        byte[] buf = new byte[262144];
                        var sw = Stopwatch.StartNew();
                        long lastReportMs = -500;
                        int read;

                        while ((read = respStream.Read(buf, 0, buf.Length)) > 0)
                        {
                            ct.ThrowIfCancellationRequested();
                            fs.Write(buf, 0, read);
                            sha.TransformBlock(buf, 0, read, null, 0);
                            received += read;

                            long nowMs = sw.ElapsedMilliseconds;
                            if (nowMs - lastReportMs >= 120)
                            {
                                lastReportMs = nowMs;
                                double sec = Math.Max(0.05, nowMs / 1000.0);
                                double speedBps = received / sec;
                                int pct = totalBytes > 0 ? (int)Math.Min(99, (received * 100L) / totalBytes) : 0;
                                string eta = "";
                                if (totalBytes > 0 && speedBps > 1024)
                                {
                                    double remSec = Math.Max(0, (totalBytes - received) / speedBps);
                                    eta = string.Format(" · 剩余约 {0}", FormatDuration(remSec));
                                }
                                if (onProgress != null)
                                {
                                    onProgress(new DownloadProgressInfo
                                    {
                                        Stage = "downloading",
                                        Percent = pct,
                                        Detail = totalBytes > 0
                                            ? string.Format("下载中 {0} / {1} ({2}%) · {3}/s{4}", FormatBytes(received), FormatBytes(totalBytes), pct, FormatBytes((long)speedBps), eta)
                                            : string.Format("下载中 {0} · {1}/s", FormatBytes(received), FormatBytes((long)speedBps))
                                    });
                                }
                            }
                        }

                        ct.ThrowIfCancellationRequested();
                        sha.TransformFinalBlock(new byte[0], 0, 0);
                        actualSha256 = BytesToHex(sha.Hash);
                    }
                }
            }
            catch (WebException wex)
            {
                SafeDeleteFile(destPartPath);
                if (ct.IsCancellationRequested || wex.Status == WebExceptionStatus.RequestCanceled)
                {
                    throw new OperationCanceledException("下载已取消");
                }
                throw;
            }
            catch
            {
                SafeDeleteFile(destPartPath);
                throw;
            }

            if (totalBytes > 0 && received != totalBytes)
            {
                SafeDeleteFile(destPartPath);
                throw new IOException(string.Format("下载不完整：已接收 {0}，预期 {1}", FormatBytes(received), FormatBytes(totalBytes)));
            }

            log(string.Format("下载完成（{0}），SHA-256: {1}", FormatBytes(received), actualSha256));

            string exp = (expectedSha256 ?? "").Trim().ToLowerInvariant();
            if (!string.IsNullOrEmpty(exp) && !string.Equals(actualSha256, exp, StringComparison.OrdinalIgnoreCase))
            {
                SafeDeleteFile(destPartPath);
                throw new InvalidDataException(string.Format("SHA-256 校验失败！\r\n预期: {0}\r\n实际: {1}", exp, actualSha256));
            }
            if (!string.IsNullOrEmpty(exp))
            {
                log("[OK] SHA-256 完整性校验通过");
            }

            return actualSha256;
        }

        public static string ComputeFileSha256(string path, CancellationToken ct)
        {
            using (var fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 262144))
            using (var sha = SHA256.Create())
            {
                byte[] buf = new byte[262144];
                int read;
                while ((read = fs.Read(buf, 0, buf.Length)) > 0)
                {
                    ct.ThrowIfCancellationRequested();
                    sha.TransformBlock(buf, 0, read, null, 0);
                }
                sha.TransformFinalBlock(new byte[0], 0, 0);
                return BytesToHex(sha.Hash);
            }
        }

        public static string ExtractAndApplyZip(
            string zipPath,
            string baseDir,
            bool cleanOldTiers,
            Action<DownloadProgressInfo> onProgress,
            Action<string> log,
            CancellationToken ct)
        {
            if (!File.Exists(zipPath)) throw new FileNotFoundException("找不到指定的 ZIP 资源包", zipPath);

            string token = Guid.NewGuid().ToString("N").Substring(0, 8);
            string stageDir = Path.Combine(baseDir, "assets-optimized.__stage_" + token);
            string optDir = Path.Combine(baseDir, "assets-optimized");
            string backupDir = Path.Combine(baseDir, "assets-optimized.__bak_" + token);

            Directory.CreateDirectory(stageDir);
            string stageFull = EnsureTrailingSeparator(Path.GetFullPath(stageDir));

            try
            {
                log("正在解压资源包到临时校验目录...");
                using (ZipArchive archive = ZipFile.Open(zipPath, ZipArchiveMode.Read, Encoding.UTF8))
                {
                    int totalEntries = archive.Entries.Count;
                    if (totalEntries == 0) throw new InvalidDataException("ZIP 压缩包为空");

                    // Support both root manifest.json and single top-level assets-optimized/ wrapper
                    bool stripPrefix = DetectAssetsOptimizedWrapper(archive);
                    int done = 0;

                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        ct.ThrowIfCancellationRequested();
                        string rel = entry.FullName.Replace('\\', '/');
                        if (stripPrefix)
                        {
                            if (rel.StartsWith("assets-optimized/", StringComparison.OrdinalIgnoreCase))
                            {
                                rel = rel.Substring("assets-optimized/".Length);
                            }
                        }

                        if (string.IsNullOrEmpty(rel) || rel.EndsWith("/"))
                        {
                            done++;
                            continue;
                        }

                        if (Path.IsPathRooted(rel) || rel.StartsWith("/"))
                        {
                            throw new InvalidDataException("压缩包内包含不安全的绝对路径: " + entry.FullName);
                        }

                        string destPath = Path.GetFullPath(Path.Combine(stageDir, rel.Replace('/', Path.DirectorySeparatorChar)));
                        if (!destPath.StartsWith(stageFull, StringComparison.OrdinalIgnoreCase))
                        {
                            throw new InvalidDataException("检测到路径穿越风险 (Zip Slip)，已中止解压: " + entry.FullName);
                        }

                        string destParent = Path.GetDirectoryName(destPath);
                        if (!string.IsNullOrEmpty(destParent)) Directory.CreateDirectory(destParent);
                        entry.ExtractToFile(destPath, true);

                        done++;
                        if (onProgress != null && (done % 6 == 0 || done == totalEntries))
                        {
                            int pct = (int)Math.Min(99, (done * 100L) / Math.Max(1, totalEntries));
                            onProgress(new DownloadProgressInfo
                            {
                                Stage = "extracting",
                                Percent = pct,
                                Detail = string.Format("解压校验中 {0} / {1} ({2}%)", done, totalEntries, pct)
                            });
                        }
                    }
                }

                string stageManifest = Path.Combine(stageDir, "manifest.json");
                if (!File.Exists(stageManifest))
                {
                    throw new InvalidDataException("资源包缺少 manifest.json（请确认这是 HakimiPet 清晰度资源包 ZIP）。");
                }

                int actionCount;
                int sheetCount;
                int missingCount;
                string detectedTier = InspectManifestFile(stageDir, stageManifest, out actionCount, out sheetCount, out missingCount);
                if (actionCount == 0 || missingCount > 0)
                {
                    throw new InvalidDataException(string.Format(
                        "资源包校验未通过：动作 {0} 个，分片 {1} 个，缺失 {2} 个。", actionCount, sheetCount, missingCount));
                }

                log(string.Format("[OK] 资源包校验通过：档位 {0} · {1} 个动作 · {2} 张雪碧图分片", detectedTier.ToUpperInvariant(), actionCount, sheetCount));

                if (onProgress != null)
                {
                    onProgress(new DownloadProgressInfo
                    {
                        Stage = "applying",
                        Percent = 99,
                        Detail = "正在安全切换 assets-optimized 目录..."
                    });
                }

                if (cleanOldTiers || !Directory.Exists(optDir))
                {
                    // Atomic whole-directory swap with rollback
                    bool movedOld = false;
                    if (Directory.Exists(optDir))
                    {
                        Directory.Move(optDir, backupDir);
                        movedOld = true;
                    }
                    try
                    {
                        Directory.Move(stageDir, optDir);
                    }
                    catch
                    {
                        if (movedOld && !Directory.Exists(optDir) && Directory.Exists(backupDir))
                        {
                            try { Directory.Move(backupDir, optDir); } catch { }
                        }
                        throw;
                    }
                    if (movedOld)
                    {
                        log("正在清理旧清晰度缓存目录...");
                        SafeDeleteDir(backupDir);
                    }
                }
                else
                {
                    // Preserve other existing tier folders (safe for multi-tier / dev workspace)
                    foreach (string sub in Directory.GetDirectories(stageDir))
                    {
                        string name = Path.GetFileName(sub);
                        string dstSub = Path.Combine(optDir, name);
                        string subBak = Path.Combine(optDir, name + ".__bak_" + token);
                        bool movedSub = false;
                        if (Directory.Exists(dstSub))
                        {
                            Directory.Move(dstSub, subBak);
                            movedSub = true;
                        }
                        try
                        {
                            Directory.Move(sub, dstSub);
                        }
                        catch
                        {
                            if (movedSub && !Directory.Exists(dstSub) && Directory.Exists(subBak))
                            {
                                try { Directory.Move(subBak, dstSub); } catch { }
                            }
                            throw;
                        }
                        if (movedSub) SafeDeleteDir(subBak);
                    }

                    string liveManifest = Path.Combine(optDir, "manifest.json");
                    string prevManifest = Path.Combine(optDir, "manifest.prev.json");
                    if (File.Exists(liveManifest))
                    {
                        File.Copy(liveManifest, prevManifest, true);
                    }
                    string tmpManifest = liveManifest + ".tmp_" + token;
                    File.Copy(stageManifest, tmpManifest, true);
                    if (File.Exists(liveManifest)) File.Delete(liveManifest);
                    File.Move(tmpManifest, liveManifest);

                    SafeDeleteDir(stageDir);
                    log("[OK] 已保留其他已存在清晰度目录，并备份原清单至 manifest.prev.json");
                }

                if (onProgress != null)
                {
                    onProgress(new DownloadProgressInfo
                    {
                        Stage = "done",
                        Percent = 100,
                        Detail = string.Format("已完成！当前清晰度：{0}（{1} 组动作）", detectedTier.ToUpperInvariant(), actionCount)
                    });
                }

                return detectedTier;
            }
            finally
            {
                SafeDeleteDir(stageDir);
            }
        }

        private static bool DetectAssetsOptimizedWrapper(ZipArchive archive)
        {
            bool hasRootManifest = false;
            bool hasWrappedManifest = false;
            foreach (ZipArchiveEntry entry in archive.Entries)
            {
                string rel = entry.FullName.Replace('\\', '/');
                if (string.Equals(rel, "manifest.json", StringComparison.OrdinalIgnoreCase))
                    hasRootManifest = true;
                if (string.Equals(rel, "assets-optimized/manifest.json", StringComparison.OrdinalIgnoreCase))
                    hasWrappedManifest = true;
            }
            return !hasRootManifest && hasWrappedManifest;
        }

        public static int CountRunningHakimi()
        {
            try
            {
                Process[] procs = Process.GetProcessesByName("HakimiPet");
                int n = procs.Length;
                foreach (var p in procs) { try { p.Dispose(); } catch { } }
                return n;
            }
            catch
            {
                return 0;
            }
        }

        public static void StopRunningHakimi(Action<string> log)
        {
            try
            {
                EventWaitHandle stopEvt;
                if (EventWaitHandle.TryOpenExisting(AgyGuardStopEventName, out stopEvt))
                {
                    using (stopEvt) { stopEvt.Set(); }
                    Thread.Sleep(400);
                }
            }
            catch { }

            Process[] procs = Process.GetProcessesByName("HakimiPet");
            foreach (var p in procs)
            {
                try { if (!p.HasExited && p.MainWindowHandle != IntPtr.Zero) p.CloseMainWindow(); } catch { }
            }
            DateTime end = DateTime.UtcNow.AddMilliseconds(2000);
            while (DateTime.UtcNow < end)
            {
                bool alive = false;
                foreach (var p in procs) { try { if (!p.HasExited) alive = true; } catch { } }
                if (!alive) break;
                Thread.Sleep(120);
            }
            foreach (var p in procs)
            {
                try
                {
                    if (!p.HasExited)
                    {
                        p.Kill();
                        p.WaitForExit(3000);
                    }
                }
                catch { }
                finally { try { p.Dispose(); } catch { } }
            }
            if (procs.Length > 0) log(string.Format("已暂停运行中的 {0} 个 HakimiPet 进程", procs.Length));
        }

        private static string EnsureTrailingSeparator(string path)
        {
            if (string.IsNullOrEmpty(path)) return path;
            char last = path[path.Length - 1];
            if (last == Path.DirectorySeparatorChar || last == Path.AltDirectorySeparatorChar) return path;
            return path + Path.DirectorySeparatorChar;
        }

        private static string BytesToHex(byte[] data)
        {
            var sb = new StringBuilder(data.Length * 2);
            for (int i = 0; i < data.Length; i++) sb.Append(data[i].ToString("x2"));
            return sb.ToString();
        }

        public static void SafeDeleteFile(string path)
        {
            try { if (File.Exists(path)) File.Delete(path); } catch { }
        }

        public static void SafeDeleteDir(string path)
        {
            if (!Directory.Exists(path)) return;
            for (int i = 0; i < 3; i++)
            {
                try { Directory.Delete(path, true); return; }
                catch { Thread.Sleep(250); }
            }
        }

        public static string FormatBytes(long bytes)
        {
            if (bytes < 0) return "未知";
            if (bytes < 1024) return bytes + " B";
            double kb = bytes / 1024.0;
            if (kb < 1024) return string.Format("{0:N1} KB", kb);
            double mb = kb / 1024.0;
            if (mb < 1024) return string.Format("{0:N1} MB", mb);
            double gb = mb / 1024.0;
            return string.Format("{0:N2} GB", gb);
        }

        public static string FormatDuration(double seconds)
        {
            if (seconds < 60) return string.Format("{0:0}秒", Math.Ceiling(seconds));
            int mins = (int)(seconds / 60);
            int secs = (int)(seconds % 60);
            if (mins < 60) return string.Format("{0}分{1:00}秒", mins, secs);
            int hrs = mins / 60;
            return string.Format("{0}小时{1:00}分", hrs, mins % 60);
        }
    }

    internal sealed class AssetSetupForm : Form
    {
        private readonly string _baseDir;
        private readonly string _configPath;
        private AssetSourcesConfig _config;
        private InstalledAssetInfo _installed;
        private string _selectedTier = "native";

        private Label _currentStatusLabel;
        private Label _diskLabel;
        private Panel _devBanner;
        private readonly Dictionary<string, Panel> _tierCards = new Dictionary<string, Panel>();
        private readonly Dictionary<string, RadioButton> _tierRadios = new Dictionary<string, RadioButton>();
        private readonly Dictionary<string, Label> _tierStateLabels = new Dictionary<string, Label>();
        private readonly Dictionary<string, Label> _tierSizeLabels = new Dictionary<string, Label>();

        private TextBox _urlBox;
        private Button _btnSaveUrl;
        private CheckBox _chkCleanOld;
        private ProgressBar _progressBar;
        private Label _progressLabel;
        private TextBox _logBox;

        private Button _btnDownload;
        private Button _btnImportZip;
        private Button _btnRefreshRemote;
        private Button _btnCancel;
        private Button _btnLaunch;
        private Button _btnClose;

        private CancellationTokenSource _cts;
        private bool _isBusy;
        private bool _suppressRadioEvent;

        public AssetSetupForm(string baseDir)
        {
            _baseDir = baseDir;
            _configPath = Path.Combine(baseDir, "asset-sources.json");
            LoadAllState();
            InitializeUi();
            BindStateToUi();
        }

        private void LoadAllState()
        {
            try
            {
                _config = AssetSetupCore.LoadConfig(_configPath);
            }
            catch
            {
                _config = new AssetSourcesConfig();
            }
            _installed = AssetSetupCore.InspectInstalled(_baseDir);
        }

        private void InitializeUi()
        {
            Text = "HakimiPet 清晰度素材下载与配置";
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = true;
            ClientSize = new Size(650, 622);
            BackColor = Color.FromArgb(22, 19, 32);
            ForeColor = Color.FromArgb(241, 236, 255);
            Font = new Font("Microsoft YaHei UI", 9.2f);

            try
            {
                Icon = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location);
            }
            catch { }

            var title = new Label();
            title.Text = "清晰度素材下载与配置";
            title.Font = new Font("Microsoft YaHei UI", 14.5f, FontStyle.Bold);
            title.ForeColor = Color.White;
            title.Location = new Point(22, 16);
            title.AutoSize = true;
            Controls.Add(title);

            _btnRefreshRemote = MakeSecondaryButton("刷新远程配置", 506, 16, 122, 28);
            _btnRefreshRemote.Click += OnRefreshRemoteClick;
            Controls.Add(_btnRefreshRemote);

            _currentStatusLabel = new Label();
            _currentStatusLabel.Location = new Point(24, 49);
            _currentStatusLabel.Size = new Size(430, 18);
            _currentStatusLabel.ForeColor = Color.FromArgb(196, 181, 253);
            _currentStatusLabel.Font = new Font("Microsoft YaHei UI", 8.8f);
            Controls.Add(_currentStatusLabel);

            _diskLabel = new Label();
            _diskLabel.Location = new Point(458, 49);
            _diskLabel.Size = new Size(170, 18);
            _diskLabel.TextAlign = ContentAlignment.MiddleRight;
            _diskLabel.ForeColor = Color.FromArgb(167, 159, 196);
            _diskLabel.Font = new Font("Microsoft YaHei UI", 8.5f);
            Controls.Add(_diskLabel);

            _devBanner = new Panel();
            _devBanner.Location = new Point(22, 74);
            _devBanner.Size = new Size(606, 32);
            _devBanner.BackColor = Color.FromArgb(58, 40, 18);
            _devBanner.Visible = false;
            var devLbl = new Label();
            devLbl.Text = "开发模式保护：检测到源码目录，已默认取消勾选「清理旧清晰度目录」，避免误删本地其他档位素材。";
            devLbl.ForeColor = Color.FromArgb(254, 240, 138);
            devLbl.Font = new Font("Microsoft YaHei UI", 8.3f);
            devLbl.Location = new Point(10, 7);
            devLbl.Size = new Size(586, 18);
            _devBanner.Controls.Add(devLbl);
            Controls.Add(_devBanner);

            int cardTop = _installed.IsDevWorkspace ? 114 : 80;
            int cardW = 194;
            int cardH = 152;
            int gap = 12;

            for (int i = 0; i < AssetSetupCore.TierOrder.Length; i++)
            {
                string key = AssetSetupCore.TierOrder[i];
                TierSource t = _config.Tiers[key];
                int x = 22 + i * (cardW + gap);

                var card = new Panel();
                card.Location = new Point(x, cardTop);
                card.Size = new Size(cardW, cardH);
                card.BackColor = Color.FromArgb(35, 31, 49);
                card.Cursor = Cursors.Hand;
                card.Tag = key;

                string capturedKey = key;
                EventHandler pick = delegate { SelectTier(capturedKey); };
                card.Click += pick;

                var rb = new RadioButton();
                rb.Text = t.Name;
                rb.Font = new Font("Microsoft YaHei UI", 9.0f, FontStyle.Bold);
                rb.ForeColor = Color.White;
                rb.Location = new Point(10, 10);
                rb.Size = new Size(cardW - 18, 24);
                rb.CheckedChanged += delegate
                {
                    if (!_suppressRadioEvent && rb.Checked) SelectTier(capturedKey);
                };
                card.Controls.Add(rb);

                var badge = new Label();
                badge.Text = t.Badge;
                badge.Font = new Font("Microsoft YaHei UI", 7.8f, FontStyle.Bold);
                badge.ForeColor = Color.FromArgb(216, 180, 254);
                badge.BackColor = Color.FromArgb(62, 42, 98);
                badge.Location = new Point(12, 38);
                badge.Size = new Size(106, 19);
                badge.TextAlign = ContentAlignment.MiddleCenter;
                badge.Click += pick;
                card.Controls.Add(badge);

                var sizeLbl = new Label();
                sizeLbl.Font = new Font("Microsoft YaHei UI", 8.2f, FontStyle.Bold);
                sizeLbl.ForeColor = Color.FromArgb(196, 181, 253);
                sizeLbl.Location = new Point(120, 38);
                sizeLbl.Size = new Size(64, 19);
                sizeLbl.TextAlign = ContentAlignment.MiddleRight;
                sizeLbl.Click += pick;
                card.Controls.Add(sizeLbl);

                var desc = new Label();
                desc.Text = t.Description;
                desc.Font = new Font("Microsoft YaHei UI", 8.1f);
                desc.ForeColor = Color.FromArgb(198, 190, 222);
                desc.Location = new Point(12, 66);
                desc.Size = new Size(cardW - 24, 52);
                desc.Click += pick;
                card.Controls.Add(desc);

                var stateLbl = new Label();
                stateLbl.Font = new Font("Microsoft YaHei UI", 7.9f);
                stateLbl.Location = new Point(12, 124);
                stateLbl.Size = new Size(cardW - 24, 18);
                stateLbl.Click += pick;
                card.Controls.Add(stateLbl);

                _tierCards[key] = card;
                _tierRadios[key] = rb;
                _tierStateLabels[key] = stateLbl;
                _tierSizeLabels[key] = sizeLbl;
                Controls.Add(card);
            }

            int y = cardTop + cardH + 16;

            var urlTitle = new Label();
            urlTitle.Text = "所选清晰度直链 URL（支持 GitHub Releases / R2 / 对象存储 / 局域网 HTTP，未配置时也可直接导入本地 ZIP）：";
            urlTitle.Font = new Font("Microsoft YaHei UI", 8.3f);
            urlTitle.ForeColor = Color.FromArgb(182, 171, 212);
            urlTitle.Location = new Point(22, y);
            urlTitle.Size = new Size(606, 18);
            Controls.Add(urlTitle);

            y += 22;
            _urlBox = new TextBox();
            _urlBox.Location = new Point(22, y);
            _urlBox.Size = new Size(504, 26);
            _urlBox.BackColor = Color.FromArgb(17, 15, 25);
            _urlBox.ForeColor = Color.White;
            _urlBox.BorderStyle = BorderStyle.FixedSingle;
            _urlBox.Font = new Font("Consolas", 9.0f);
            Controls.Add(_urlBox);

            _btnSaveUrl = MakeSecondaryButton("保存链接", 534, y - 1, 94, 26);
            _btnSaveUrl.Click += OnSaveUrlClick;
            Controls.Add(_btnSaveUrl);

            y += 34;
            _chkCleanOld = new CheckBox();
            _chkCleanOld.Text = "安装成功后自动清理旧清晰度文件以节省磁盘空间";
            _chkCleanOld.Checked = !_installed.IsDevWorkspace;
            _chkCleanOld.ForeColor = Color.FromArgb(228, 222, 246);
            _chkCleanOld.Location = new Point(22, y);
            _chkCleanOld.Size = new Size(460, 22);
            Controls.Add(_chkCleanOld);

            y += 32;
            _btnDownload = new Button();
            _btnDownload.Text = "在线下载并应用";
            _btnDownload.FlatStyle = FlatStyle.Flat;
            _btnDownload.FlatAppearance.BorderSize = 0;
            _btnDownload.BackColor = Color.FromArgb(147, 51, 234);
            _btnDownload.ForeColor = Color.White;
            _btnDownload.Font = new Font("Microsoft YaHei UI", 9.5f, FontStyle.Bold);
            _btnDownload.Location = new Point(22, y);
            _btnDownload.Size = new Size(188, 36);
            _btnDownload.Click += OnDownloadClick;
            Controls.Add(_btnDownload);

            _btnImportZip = MakeSecondaryButton("导入本地 ZIP 资源包...", 222, y, 190, 36);
            _btnImportZip.Click += OnImportZipClick;
            Controls.Add(_btnImportZip);

            _btnCancel = MakeSecondaryButton("取消任务", 424, y, 96, 36);
            _btnCancel.Enabled = false;
            _btnCancel.Click += delegate
            {
                if (_cts != null)
                {
                    _btnCancel.Enabled = false;
                    AppendLog("正在取消...");
                    try { _cts.Cancel(); } catch { }
                }
            };
            Controls.Add(_btnCancel);

            y += 48;
            _progressLabel = new Label();
            _progressLabel.Text = "就绪：选择清晰度后点击「在线下载并应用」，或直接导入朋友发给你的资源包 ZIP。";
            _progressLabel.Font = new Font("Microsoft YaHei UI", 8.4f);
            _progressLabel.ForeColor = Color.FromArgb(196, 181, 253);
            _progressLabel.Location = new Point(22, y);
            _progressLabel.Size = new Size(606, 18);
            Controls.Add(_progressLabel);

            y += 22;
            _progressBar = new ProgressBar();
            _progressBar.Location = new Point(22, y);
            _progressBar.Size = new Size(606, 16);
            _progressBar.Minimum = 0;
            _progressBar.Maximum = 100;
            _progressBar.Value = 0;
            Controls.Add(_progressBar);

            y += 26;
            _logBox = new TextBox();
            _logBox.Multiline = true;
            _logBox.ReadOnly = true;
            _logBox.ScrollBars = ScrollBars.Vertical;
            _logBox.BorderStyle = BorderStyle.FixedSingle;
            _logBox.BackColor = Color.FromArgb(15, 13, 22);
            _logBox.ForeColor = Color.FromArgb(215, 209, 236);
            _logBox.Font = new Font("Consolas", 8.6f);
            _logBox.Location = new Point(22, y);
            _logBox.Size = new Size(606, 560 - y);
            Controls.Add(_logBox);

            _btnLaunch = new Button();
            _btnLaunch.Text = "立即启动桌宠";
            _btnLaunch.FlatStyle = FlatStyle.Flat;
            _btnLaunch.FlatAppearance.BorderSize = 0;
            _btnLaunch.BackColor = Color.FromArgb(22, 163, 74);
            _btnLaunch.ForeColor = Color.White;
            _btnLaunch.Font = new Font("Microsoft YaHei UI", 9.3f, FontStyle.Bold);
            _btnLaunch.Location = new Point(394, 574);
            _btnLaunch.Size = new Size(134, 34);
            _btnLaunch.Click += OnLaunchClick;
            Controls.Add(_btnLaunch);

            _btnClose = MakeSecondaryButton("关闭", 538, 574, 90, 34);
            _btnClose.Click += delegate { Close(); };
            Controls.Add(_btnClose);
        }

        private Button MakeSecondaryButton(string text, int x, int y, int w, int h)
        {
            var b = new Button();
            b.Text = text;
            b.FlatStyle = FlatStyle.Flat;
            b.FlatAppearance.BorderColor = Color.FromArgb(88, 76, 122);
            b.BackColor = Color.FromArgb(43, 38, 60);
            b.ForeColor = Color.White;
            b.Location = new Point(x, y);
            b.Size = new Size(w, h);
            return b;
        }

        private void BindStateToUi()
        {
            _devBanner.Visible = _installed.IsDevWorkspace;

            if (_installed.Installed)
            {
                _currentStatusLabel.Text = string.Format(
                    "当前已安装：{0}（{1} 组动作 · {2} 张雪碧图）",
                    _installed.ActiveTier.ToUpperInvariant(), _installed.ActionCount, _installed.SheetCount);
                _currentStatusLabel.ForeColor = Color.FromArgb(134, 239, 172);
            }
            else if (_installed.MissingSheets > 0)
            {
                _currentStatusLabel.Text = string.Format(
                    "当前素材不完整：缺失 {0} 张分片，请重新下载或导入", _installed.MissingSheets);
                _currentStatusLabel.ForeColor = Color.FromArgb(253, 186, 116);
            }
            else
            {
                _currentStatusLabel.Text = "当前状态：尚未安装清晰度素材包（请选择下方档位下载或导入 ZIP）";
                _currentStatusLabel.ForeColor = Color.FromArgb(253, 224, 71);
            }

            _diskLabel.Text = "可用空间: " + AssetSetupCore.FormatBytes(_installed.FreeDriveBytes);

            foreach (string key in AssetSetupCore.TierOrder)
            {
                TierSource t = _config.Tiers[key];
                _tierSizeLabels[key].Text = string.Format(CultureInfo.InvariantCulture, "约 {0:0.#} MB", t.SizeMB);

                Label sl = _tierStateLabels[key];
                bool isCurrent = _installed.Installed && string.Equals(_installed.ActiveTier, key, StringComparison.OrdinalIgnoreCase);
                bool hasUrl = AssetSetupCore.IsValidHttpUrl(t.Url);
                if (isCurrent)
                {
                    sl.Text = "● 当前正在使用";
                    sl.ForeColor = Color.FromArgb(134, 239, 172);
                }
                else if (hasUrl)
                {
                    sl.Text = "● 已配置直链，可一键下载";
                    sl.ForeColor = Color.FromArgb(196, 181, 253);
                }
                else
                {
                    sl.Text = "○ 未填直链（支持导入 ZIP）";
                    sl.ForeColor = Color.FromArgb(161, 155, 182);
                }
            }

            _btnLaunch.Enabled = !_isBusy && _installed.Installed && !string.IsNullOrEmpty(_installed.PetExePath);
            SelectTier(_selectedTier);
        }

        private void SelectTier(string key)
        {
            if (_isBusy) return;
            _selectedTier = key;
            _suppressRadioEvent = true;
            try
            {
                foreach (string k in AssetSetupCore.TierOrder)
                {
                    bool sel = string.Equals(k, key, StringComparison.OrdinalIgnoreCase);
                    _tierRadios[k].Checked = sel;
                    _tierCards[k].BackColor = sel ? Color.FromArgb(56, 40, 88) : Color.FromArgb(35, 31, 49);
                }
            }
            finally
            {
                _suppressRadioEvent = false;
            }
            _urlBox.Text = _config.Tiers[key].Url ?? "";
        }

        private void AppendLog(string line)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<string>(AppendLog), line);
                return;
            }
            if (_logBox.TextLength > 0) _logBox.AppendText(Environment.NewLine);
            _logBox.AppendText(string.Format("[{0:HH:mm:ss}] {1}", DateTime.Now, line));
        }

        private void ReportProgress(DownloadProgressInfo p)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action<DownloadProgressInfo>(ReportProgress), p);
                return;
            }
            _progressBar.Value = Math.Max(0, Math.Min(100, p.Percent));
            _progressLabel.Text = p.Detail;
        }

        private void SetBusy(bool busy)
        {
            _isBusy = busy;
            _btnDownload.Enabled = !busy;
            _btnImportZip.Enabled = !busy;
            _btnRefreshRemote.Enabled = !busy;
            _btnSaveUrl.Enabled = !busy;
            _urlBox.Enabled = !busy;
            _chkCleanOld.Enabled = !busy;
            _btnClose.Enabled = !busy;
            _btnCancel.Enabled = busy;
            _btnLaunch.Enabled = !busy && _installed.Installed && !string.IsNullOrEmpty(_installed.PetExePath);
        }

        private void OnSaveUrlClick(object sender, EventArgs e)
        {
            string url = _urlBox.Text.Trim();
            if (!string.IsNullOrEmpty(url) && !AssetSetupCore.IsValidHttpUrl(url))
            {
                MessageBox.Show(this, "链接格式无效，请输入 http:// 或 https:// 开头的直链地址（或留空）。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            _config.Tiers[_selectedTier].Url = url;
            _config.UpdatedAt = DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture);
            try
            {
                AssetSetupCore.SaveConfig(_configPath, _config);
                AppendLog(string.Format("[OK] 已保存 {0} 档位直链到 asset-sources.json", _selectedTier.ToUpperInvariant()));
                BindStateToUi();
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "保存失败：" + ex.Message, "错误", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private void OnRefreshRemoteClick(object sender, EventArgs e)
        {
            string inputUrl = PromptInput(
                "刷新远程配置",
                "请输入远程 asset-sources.json 的直链 URL（例如 GitHub Raw / 对象存储地址）：",
                _config.ConfigUrl ?? "");
            if (inputUrl == null) return;
            inputUrl = inputUrl.Trim();
            if (!AssetSetupCore.IsValidHttpUrl(inputUrl))
            {
                MessageBox.Show(this, "请输入有效的 http:// 或 https:// 网址。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            SetBusy(true);
            _cts = new CancellationTokenSource();
            var ct = _cts.Token;
            AppendLog("正在拉取远程配置: " + inputUrl);

            var t = new Thread(delegate()
            {
                try
                {
                    string json = AssetSetupCore.FetchText(inputUrl, ct);
                    AssetSetupCore.MergeConfigJson(_config, json);
                    if (string.IsNullOrWhiteSpace(_config.ConfigUrl)) _config.ConfigUrl = inputUrl;
                    AssetSetupCore.SaveConfig(_configPath, _config);
                    AppendLog("[OK] 远程配置已更新并写入 asset-sources.json");
                }
                catch (Exception ex)
                {
                    AppendLog("[失败] 拉取远程配置失败: " + ex.Message);
                    BeginInvoke(new Action(delegate()
                    {
                        MessageBox.Show(this, "拉取远程配置失败：\r\n" + ex.Message, "错误", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }));
                }
                finally
                {
                    BeginInvoke(new Action(delegate()
                    {
                        if (_cts != null) { _cts.Dispose(); _cts = null; }
                        SetBusy(false);
                        BindStateToUi();
                    }));
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        private bool ConfirmStopRunningIfNeeded()
        {
            int running = AssetSetupCore.CountRunningHakimi();
            if (running <= 0) return true;
            DialogResult r = MessageBox.Show(
                this,
                string.Format("检测到有 {0} 个 HakimiPet 进程正在运行，切换素材前需要先暂停桌宠。\r\n\r\n是否自动关闭后继续？", running),
                "需要先暂停桌宠",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question);
            return r == DialogResult.Yes;
        }

        private void OnDownloadClick(object sender, EventArgs e)
        {
            string url = _urlBox.Text.Trim();
            if (!AssetSetupCore.IsValidHttpUrl(url))
            {
                MessageBox.Show(
                    this,
                    "当前档位尚未配置下载直链。\r\n\r\n你可以：\r\n1. 在输入框粘贴作者提供的 http/https 直链后再点下载；\r\n2. 点击右上角「刷新远程配置」拉取在线配置；\r\n3. 点击「导入本地 ZIP 资源包」直接导入网盘/QQ 收到的压缩包。",
                    "未配置下载链接",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information);
                return;
            }

            TierSource tier = _config.Tiers[_selectedTier];
            long needBytes = (long)(tier.SizeMB * 1024 * 1024 * 2.1);
            if (_installed.FreeDriveBytes > 0 && _installed.FreeDriveBytes < needBytes)
            {
                DialogResult low = MessageBox.Show(
                    this,
                    string.Format("当前磁盘可用空间为 {0}，下载并解压约需 {1} 临时空间，可能会空间不足。\r\n\r\n仍要继续吗？",
                        AssetSetupCore.FormatBytes(_installed.FreeDriveBytes),
                        AssetSetupCore.FormatBytes(needBytes)),
                    "磁盘空间提醒",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Warning);
                if (low != DialogResult.Yes) return;
            }

            if (!ConfirmStopRunningIfNeeded()) return;

            // Only verify config sha256 if URL matches the configured tier URL
            string expectedSha = string.Equals(url, (tier.Url ?? "").Trim(), StringComparison.OrdinalIgnoreCase)
                ? tier.Sha256
                : "";
            bool cleanOld = _chkCleanOld.Checked;
            string tierKey = _selectedTier;

            SetBusy(true);
            _progressBar.Value = 0;
            _cts = new CancellationTokenSource();
            var ct = _cts.Token;
            string partPath = Path.Combine(_baseDir, string.Format("assets-optimized.__dl_{0}_{1}.zip.part", tierKey, Guid.NewGuid().ToString("N").Substring(0, 6)));

            var worker = new Thread(delegate()
            {
                try
                {
                    AssetSetupCore.DownloadFileWithSha256(url, partPath, expectedSha, ReportProgress, AppendLog, ct);
                    AssetSetupCore.StopRunningHakimi(AppendLog);
                    string applied = AssetSetupCore.ExtractAndApplyZip(partPath, _baseDir, cleanOld, ReportProgress, AppendLog, ct);
                    AssetSetupCore.SafeDeleteFile(partPath);

                    BeginInvoke(new Action(delegate()
                    {
                        _installed = AssetSetupCore.InspectInstalled(_baseDir);
                        AppendLog(string.Format("==== 全部完成！当前清晰度已切换为 {0} ====", applied.ToUpperInvariant()));
                    }));
                }
                catch (OperationCanceledException)
                {
                    AssetSetupCore.SafeDeleteFile(partPath);
                    AppendLog("[已取消] 下载任务已中止，临时文件已清理。");
                    ReportProgress(new DownloadProgressInfo { Stage = "idle", Percent = 0, Detail = "任务已取消" });
                }
                catch (Exception ex)
                {
                    AssetSetupCore.SafeDeleteFile(partPath);
                    AppendLog("[失败] " + ex.Message);
                    ReportProgress(new DownloadProgressInfo { Stage = "error", Percent = 0, Detail = "失败: " + ex.Message });
                    BeginInvoke(new Action(delegate()
                    {
                        MessageBox.Show(this, "下载或安装失败：\r\n" + ex.Message, "安装失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }));
                }
                finally
                {
                    BeginInvoke(new Action(delegate()
                    {
                        if (_cts != null) { _cts.Dispose(); _cts = null; }
                        SetBusy(false);
                        BindStateToUi();
                    }));
                }
            });
            worker.IsBackground = true;
            worker.Start();
        }

        private void OnImportZipClick(object sender, EventArgs e)
        {
            string zipPath;
            using (var ofd = new OpenFileDialog())
            {
                ofd.Title = "选择 HakimiPet 清晰度素材包 (.zip)";
                ofd.Filter = "ZIP 资源包 (*.zip)|*.zip|所有文件 (*.*)|*.*";
                if (ofd.ShowDialog(this) != DialogResult.OK) return;
                zipPath = ofd.FileName;
            }

            if (!ConfirmStopRunningIfNeeded()) return;

            bool cleanOld = _chkCleanOld.Checked;
            SetBusy(true);
            _progressBar.Value = 0;
            _cts = new CancellationTokenSource();
            var ct = _cts.Token;
            AppendLog("准备导入本地资源包: " + zipPath);

            var worker = new Thread(delegate()
            {
                try
                {
                    AssetSetupCore.StopRunningHakimi(AppendLog);
                    string applied = AssetSetupCore.ExtractAndApplyZip(zipPath, _baseDir, cleanOld, ReportProgress, AppendLog, ct);
                    BeginInvoke(new Action(delegate()
                    {
                        _installed = AssetSetupCore.InspectInstalled(_baseDir);
                        AppendLog(string.Format("==== 导入成功！当前清晰度：{0} ====", applied.ToUpperInvariant()));
                    }));
                }
                catch (OperationCanceledException)
                {
                    AppendLog("[已取消] 导入已中止。");
                    ReportProgress(new DownloadProgressInfo { Stage = "idle", Percent = 0, Detail = "已取消" });
                }
                catch (Exception ex)
                {
                    AppendLog("[失败] " + ex.Message);
                    ReportProgress(new DownloadProgressInfo { Stage = "error", Percent = 0, Detail = "导入失败: " + ex.Message });
                    BeginInvoke(new Action(delegate()
                    {
                        MessageBox.Show(this, "导入失败：\r\n" + ex.Message, "导入失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }));
                }
                finally
                {
                    BeginInvoke(new Action(delegate()
                    {
                        if (_cts != null) { _cts.Dispose(); _cts = null; }
                        SetBusy(false);
                        BindStateToUi();
                    }));
                }
            });
            worker.IsBackground = true;
            worker.Start();
        }

        private void OnLaunchClick(object sender, EventArgs e)
        {
            if (string.IsNullOrEmpty(_installed.PetExePath) || !File.Exists(_installed.PetExePath))
            {
                MessageBox.Show(this, "未找到 HakimiPet.exe。", "提示", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            try
            {
                var psi = new ProcessStartInfo();
                psi.FileName = _installed.PetExePath;
                psi.WorkingDirectory = _baseDir;
                psi.UseShellExecute = true;
                Process.Start(psi);
                Close();
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "启动失败：" + ex.Message, "错误", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private string PromptInput(string title, string prompt, string defaultVal)
        {
            using (var dlg = new Form())
            {
                dlg.Text = title;
                dlg.StartPosition = FormStartPosition.CenterParent;
                dlg.FormBorderStyle = FormBorderStyle.FixedDialog;
                dlg.MaximizeBox = false;
                dlg.MinimizeBox = false;
                dlg.ClientSize = new Size(480, 134);
                dlg.BackColor = Color.FromArgb(28, 24, 40);
                dlg.ForeColor = Color.White;
                dlg.Font = new Font("Microsoft YaHei UI", 9.0f);

                var lbl = new Label();
                lbl.Text = prompt;
                lbl.Location = new Point(16, 14);
                lbl.Size = new Size(448, 34);
                dlg.Controls.Add(lbl);

                var tb = new TextBox();
                tb.Text = defaultVal;
                tb.Location = new Point(16, 52);
                tb.Size = new Size(448, 25);
                tb.BackColor = Color.FromArgb(16, 14, 24);
                tb.ForeColor = Color.White;
                tb.BorderStyle = BorderStyle.FixedSingle;
                dlg.Controls.Add(tb);

                var ok = new Button();
                ok.Text = "确定";
                ok.DialogResult = DialogResult.OK;
                ok.FlatStyle = FlatStyle.Flat;
                ok.FlatAppearance.BorderSize = 0;
                ok.BackColor = Color.FromArgb(147, 51, 234);
                ok.ForeColor = Color.White;
                ok.Location = new Point(296, 88);
                ok.Size = new Size(80, 30);
                dlg.Controls.Add(ok);

                var cancel = new Button();
                cancel.Text = "取消";
                cancel.DialogResult = DialogResult.Cancel;
                cancel.FlatStyle = FlatStyle.Flat;
                cancel.BackColor = Color.FromArgb(46, 40, 64);
                cancel.ForeColor = Color.White;
                cancel.Location = new Point(384, 88);
                cancel.Size = new Size(80, 30);
                dlg.Controls.Add(cancel);

                dlg.AcceptButton = ok;
                dlg.CancelButton = cancel;
                return dlg.ShowDialog(this) == DialogResult.OK ? tb.Text : null;
            }
        }
    }

    internal static class AssetSetupProgram
    {
        [STAThread]
        private static int Main(string[] args)
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string applyZip = null;
            string downloadUrl = null;
            string verifySha = null;
            string outFile = null;
            bool isInspect = false;
            bool keepOld = false;
            bool stopRunning = false;

            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (string.Equals(a, "--inspect", StringComparison.OrdinalIgnoreCase)) isInspect = true;
                else if (string.Equals(a, "--keep-old", StringComparison.OrdinalIgnoreCase)) keepOld = true;
                else if (string.Equals(a, "--stop-running", StringComparison.OrdinalIgnoreCase)) stopRunning = true;
                else if (string.Equals(a, "--dir", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) baseDir = args[++i];
                else if (string.Equals(a, "--apply-zip", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) applyZip = args[++i];
                else if (string.Equals(a, "--download-url", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) downloadUrl = args[++i];
                else if (string.Equals(a, "--verify-sha256", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) verifySha = args[++i];
                else if (string.Equals(a, "--out", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length) outFile = args[++i];
            }

            baseDir = AssetSetupCore.NormalizeDir(baseDir);

            if (isInspect || !string.IsNullOrEmpty(applyZip) || !string.IsNullOrEmpty(downloadUrl))
            {
                var logBuf = new StringBuilder();
                Action<string> writeLog = delegate(string line) { logBuf.AppendLine(line); };
                int exitCode = 0;
                try
                {
                    if (isInspect)
                    {
                        InstalledAssetInfo info = AssetSetupCore.InspectInstalled(baseDir);
                        logBuf.AppendFormat("baseDir={0}\r\ninstalled={1}\r\nactiveTier={2}\r\nactions={3}\r\nsheets={4}\r\nmissing={5}\r\nisDev={6}\r\npresentTiers={7}\r\n",
                            baseDir, info.Installed, info.ActiveTier, info.ActionCount, info.SheetCount, info.MissingSheets,
                            info.IsDevWorkspace, string.Join(",", info.PresentTierDirs.ToArray()));
                    }
                    else if (!string.IsNullOrEmpty(applyZip))
                    {
                        if (!string.IsNullOrEmpty(verifySha))
                        {
                            string actual = AssetSetupCore.ComputeFileSha256(applyZip, CancellationToken.None);
                            if (!string.Equals(actual, verifySha.Trim(), StringComparison.OrdinalIgnoreCase))
                            {
                                throw new InvalidDataException("SHA-256 mismatch: expected=" + verifySha + " actual=" + actual);
                            }
                            writeLog("[OK] SHA-256 verified: " + actual);
                        }
                        if (stopRunning) AssetSetupCore.StopRunningHakimi(writeLog);
                        string tier = AssetSetupCore.ExtractAndApplyZip(applyZip, baseDir, !keepOld, null, writeLog, CancellationToken.None);
                        writeLog("APPLIED_TIER=" + tier);
                    }
                    else if (!string.IsNullOrEmpty(downloadUrl))
                    {
                        string part = Path.Combine(baseDir, "assets-optimized.__cli_" + Guid.NewGuid().ToString("N").Substring(0, 6) + ".zip.part");
                        try
                        {
                            AssetSetupCore.DownloadFileWithSha256(downloadUrl, part, verifySha, null, writeLog, CancellationToken.None);
                            if (stopRunning) AssetSetupCore.StopRunningHakimi(writeLog);
                            string tier = AssetSetupCore.ExtractAndApplyZip(part, baseDir, !keepOld, null, writeLog, CancellationToken.None);
                            writeLog("APPLIED_TIER=" + tier);
                        }
                        finally
                        {
                            AssetSetupCore.SafeDeleteFile(part);
                        }
                    }
                }
                catch (Exception ex)
                {
                    exitCode = 1;
                    writeLog("ERROR=" + ex.Message);
                }

                string text = logBuf.ToString();
                if (!string.IsNullOrEmpty(outFile))
                {
                    File.WriteAllText(outFile, text, new UTF8Encoding(false));
                }
                else
                {
                    Console.Write(text);
                }
                return exitCode;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new AssetSetupForm(baseDir));
            return 0;
        }
    }
}
