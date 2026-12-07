using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace HakimiPet.Host.Services;

public sealed class ChatMessageRecord
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..10];

    [JsonPropertyName("role")]
    public string Role { get; set; } = "user"; // "user" | "assistant"

    [JsonPropertyName("content")]
    public string Content { get; set; } = "";

    [JsonPropertyName("reasoning")]
    public string? Reasoning { get; set; }

    [JsonPropertyName("model")]
    public string? Model { get; set; }

    [JsonPropertyName("tokens")]
    public int? Tokens { get; set; }

    [JsonPropertyName("timestampMs")]
    public long TimestampMs { get; set; } = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
}

public sealed class ChatStoreData
{
    [JsonPropertyName("messages")]
    public List<ChatMessageRecord> Messages { get; set; } = new();

    [JsonPropertyName("todayDay")]
    public string TodayDay { get; set; } = DateTime.Now.ToString("yyyy-MM-dd");

    [JsonPropertyName("todayCalls")]
    public int TodayCalls { get; set; }

    [JsonPropertyName("todayTokens")]
    public long TodayTokens { get; set; }
}

public sealed class AiChatService : IDisposable
{
    private static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = true };

    private readonly HttpClient _http;
    private readonly string _historyPath;
    private readonly object _sync = new();

    private ChatStoreData _store;
    private CancellationTokenSource? _activeCts;

    public AiChatService(string historyPath)
    {
        _historyPath = historyPath;
        _http = new HttpClient
        {
            Timeout = TimeSpan.FromMinutes(4),
        };
        _store = LoadStore(historyPath);
    }

    public ChatStoreData GetStoreSnapshot()
    {
        lock (_sync)
        {
            RollDayIfNeededLocked();
            return new ChatStoreData
            {
                TodayDay = _store.TodayDay,
                TodayCalls = _store.TodayCalls,
                TodayTokens = _store.TodayTokens,
                Messages = _store.Messages.ToList(),
            };
        }
    }

    public void ClearHistory()
    {
        CancelActive();
        lock (_sync)
        {
            _store.Messages.Clear();
            SaveStoreLocked();
        }
    }

    public void CancelActive()
    {
        CancellationTokenSource? cts;
        lock (_sync)
        {
            cts = _activeCts;
            _activeCts = null;
        }
        try { cts?.Cancel(); } catch { }
        try { cts?.Dispose(); } catch { }
    }

    public async Task<(bool Ok, string Message, long LatencyMs)> TestConnectionAsync(PetSettings settings)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        var provider = (settings.AiProvider ?? "openai").Trim().ToLowerInvariant();
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            if (provider == "ollama")
            {
                var baseUrl = string.IsNullOrWhiteSpace(settings.AiBaseUrl)
                    ? "http://127.0.0.1:11434"
                    : settings.AiBaseUrl.Trim().TrimEnd('/');
                using var resp = await _http.GetAsync($"{baseUrl}/api/tags", cts.Token);
                sw.Stop();
                if (!resp.IsSuccessStatusCode)
                    return (false, $"HTTP {(int)resp.StatusCode} {resp.ReasonPhrase}", sw.ElapsedMilliseconds);
                var body = await resp.Content.ReadAsStringAsync(cts.Token);
                using var doc = JsonDocument.Parse(body);
                var count = doc.RootElement.TryGetProperty("models", out var m) && m.ValueKind == JsonValueKind.Array
                    ? m.GetArrayLength()
                    : 0;
                return (true, $"Ollama 连接成功（发现 {count} 个本地模型）", sw.ElapsedMilliseconds);
            }

            if (provider == "gemini")
            {
                if (string.IsNullOrWhiteSpace(settings.AiApiKey))
                    return (false, "请先填写 Gemini API Key", 0);
                var baseUrl = string.IsNullOrWhiteSpace(settings.AiBaseUrl)
                    ? "https://generativelanguage.googleapis.com/v1beta"
                    : settings.AiBaseUrl.Trim().TrimEnd('/');
                var model = string.IsNullOrWhiteSpace(settings.AiModel) ? "gemini-2.5-flash" : settings.AiModel.Trim();
                var url = $"{baseUrl}/models/{Uri.EscapeDataString(model)}?key={Uri.EscapeDataString(settings.AiApiKey.Trim())}";
                using var resp = await _http.GetAsync(url, cts.Token);
                sw.Stop();
                if (!resp.IsSuccessStatusCode)
                {
                    var err = await SafeReadShortErrorAsync(resp);
                    return (false, $"HTTP {(int)resp.StatusCode}: {err}", sw.ElapsedMilliseconds);
                }
                return (true, $"Gemini 模型 {model} 连通正常", sw.ElapsedMilliseconds);
            }

            // OpenAI-compatible
            if (string.IsNullOrWhiteSpace(settings.AiApiKey))
                return (false, "请先填写 API Key", 0);
            var oaiBase = string.IsNullOrWhiteSpace(settings.AiBaseUrl)
                ? "https://api.openai.com/v1"
                : settings.AiBaseUrl.Trim().TrimEnd('/');
            var req = new HttpRequestMessage(HttpMethod.Post, BuildOpenAiCompletionsUrl(oaiBase));
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", settings.AiApiKey.Trim());
            var payload = new
            {
                model = string.IsNullOrWhiteSpace(settings.AiModel) ? "gpt-4o-mini" : settings.AiModel.Trim(),
                messages = new[] { new { role = "user", content = "ping" } },
                max_tokens = 8,
                stream = false,
            };
            req.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");
            using var oaiResp = await _http.SendAsync(req, cts.Token);
            sw.Stop();
            if (!oaiResp.IsSuccessStatusCode)
            {
                var err = await SafeReadShortErrorAsync(oaiResp);
                return (false, $"HTTP {(int)oaiResp.StatusCode}: {err}", sw.ElapsedMilliseconds);
            }
            return (true, $"接口响应正常（{settings.AiModel}）", sw.ElapsedMilliseconds);
        }
        catch (Exception ex)
        {
            sw.Stop();
            return (false, ex.Message, sw.ElapsedMilliseconds);
        }
    }

    /// <summary>
    /// Lightweight single-turn non-streaming generation for ambient scenario chatter / roasts.
    /// Does not modify main chat history; returns null if AI is unconfigured or request fails.
    /// </summary>
    public async Task<string?> GenerateAmbientLineAsync(PetSettings settings, string systemPrompt, string scenePrompt)
    {
        var provider = (settings.AiProvider ?? "openai").Trim().ToLowerInvariant();
        if (provider != "ollama" && string.IsNullOrWhiteSpace(settings.AiApiKey))
            return null;

        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(12));
            string? raw = null;

            if (provider == "ollama")
            {
                var baseUrl = string.IsNullOrWhiteSpace(settings.AiBaseUrl)
                    ? "http://127.0.0.1:11434"
                    : settings.AiBaseUrl.Trim().TrimEnd('/');
                var model = string.IsNullOrWhiteSpace(settings.AiModel) ? "qwen2.5:7b" : settings.AiModel.Trim();
                var payload = new
                {
                    model,
                    stream = false,
                    options = new { temperature = Math.Clamp(settings.AiTemperature, 0.2, 1.2), num_predict = 96 },
                    messages = new object[]
                    {
                        new { role = "system", content = systemPrompt },
                        new { role = "user", content = scenePrompt },
                    },
                };
                using var req = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/api/chat")
                {
                    Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"),
                };
                using var resp = await _http.SendAsync(req, cts.Token);
                if (!resp.IsSuccessStatusCode) return null;
                using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(cts.Token));
                if (doc.RootElement.TryGetProperty("message", out var msg) &&
                    msg.TryGetProperty("content", out var content) &&
                    content.ValueKind == JsonValueKind.String)
                {
                    raw = content.GetString();
                }
            }
            else if (provider == "gemini")
            {
                var baseUrl = string.IsNullOrWhiteSpace(settings.AiBaseUrl)
                    ? "https://generativelanguage.googleapis.com/v1beta"
                    : settings.AiBaseUrl.Trim().TrimEnd('/');
                var model = string.IsNullOrWhiteSpace(settings.AiModel) ? "gemini-2.5-flash" : settings.AiModel.Trim();
                var url = $"{baseUrl}/models/{Uri.EscapeDataString(model)}:generateContent?key={Uri.EscapeDataString(settings.AiApiKey.Trim())}";
                var payload = new
                {
                    systemInstruction = new { parts = new[] { new { text = systemPrompt } } },
                    contents = new[] { new { role = "user", parts = new[] { new { text = scenePrompt } } } },
                    generationConfig = new
                    {
                        temperature = Math.Clamp(settings.AiTemperature, 0.2, 1.3),
                        maxOutputTokens = 96,
                    },
                };
                using var req = new HttpRequestMessage(HttpMethod.Post, url)
                {
                    Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"),
                };
                using var resp = await _http.SendAsync(req, cts.Token);
                if (!resp.IsSuccessStatusCode) return null;
                using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(cts.Token));
                if (doc.RootElement.TryGetProperty("candidates", out var cands) &&
                    cands.ValueKind == JsonValueKind.Array &&
                    cands.GetArrayLength() > 0 &&
                    cands[0].TryGetProperty("content", out var content) &&
                    content.TryGetProperty("parts", out var parts) &&
                    parts.ValueKind == JsonValueKind.Array)
                {
                    var sb = new StringBuilder();
                    foreach (var p in parts.EnumerateArray())
                    {
                        if (p.TryGetProperty("text", out var t) && t.ValueKind == JsonValueKind.String)
                            sb.Append(t.GetString());
                    }
                    raw = sb.ToString();
                }
            }
            else
            {
                var baseUrl = string.IsNullOrWhiteSpace(settings.AiBaseUrl)
                    ? "https://api.openai.com/v1"
                    : settings.AiBaseUrl.Trim().TrimEnd('/');
                var model = string.IsNullOrWhiteSpace(settings.AiModel) ? "gpt-4o-mini" : settings.AiModel.Trim();
                var payload = new
                {
                    model,
                    stream = false,
                    temperature = Math.Clamp(settings.AiTemperature, 0.2, 1.3),
                    max_tokens = 96,
                    messages = new object[]
                    {
                        new { role = "system", content = systemPrompt },
                        new { role = "user", content = scenePrompt },
                    },
                };
                using var req = new HttpRequestMessage(HttpMethod.Post, BuildOpenAiCompletionsUrl(baseUrl))
                {
                    Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"),
                };
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", settings.AiApiKey.Trim());
                using var resp = await _http.SendAsync(req, cts.Token);
                if (!resp.IsSuccessStatusCode) return null;
                using var doc = JsonDocument.Parse(await resp.Content.ReadAsStringAsync(cts.Token));
                if (doc.RootElement.TryGetProperty("choices", out var choices) &&
                    choices.ValueKind == JsonValueKind.Array &&
                    choices.GetArrayLength() > 0 &&
                    choices[0].TryGetProperty("message", out var msg) &&
                    msg.TryGetProperty("content", out var content) &&
                    content.ValueKind == JsonValueKind.String)
                {
                    raw = content.GetString();
                }
            }

            if (string.IsNullOrWhiteSpace(raw)) return null;
            var cleaned = raw.Replace("\r", "").Replace("\n", " ").Trim().Trim('"', '“', '”', '「', '」', '\'');
            if (cleaned.Length == 0) return null;
            return cleaned.Length > 68 ? cleaned[..68] + "…" : cleaned;
        }
        catch
        {
            return null;
        }
    }

    public async Task StreamChatAsync(
        PetSettings settings,
        string userText,
        string systemPrompt,
        Action<string, string?> onPhase, // ("thinking"|"writing"|"eating_token"|"celebrate"|"error", previewBubble?)
        Action<string, string, string> onDelta, // (assistantMsgId, contentDelta, reasoningDelta)
        Action<ChatMessageRecord, ChatStoreData> onComplete,
        Action<string, string> onError) // (assistantMsgId, errorMessage)
    {
        CancelActive();
        var cts = new CancellationTokenSource();
        lock (_sync) _activeCts = cts;

        var userMsg = new ChatMessageRecord
        {
            Role = "user",
            Content = userText,
            TimestampMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
        };

        List<ChatMessageRecord> contextWindow;
        lock (_sync)
        {
            RollDayIfNeededLocked();
            _store.Messages.Add(userMsg);
            if (_store.Messages.Count > 60) _store.Messages.RemoveRange(0, _store.Messages.Count - 60);
            contextWindow = _store.Messages.TakeLast(20).ToList();
            SaveStoreLocked();
        }

        var assistantMsg = new ChatMessageRecord
        {
            Role = "assistant",
            Content = "",
            Reasoning = "",
            Model = settings.AiModel,
            TimestampMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
        };

        var contentSb = new StringBuilder();
        var reasoningSb = new StringBuilder();
        var totalTokens = 0;
        var enteredWriting = false;

        try
        {
            onPhase("thinking", null);

            var provider = (settings.AiProvider ?? "openai").Trim().ToLowerInvariant();
            if (provider == "gemini")
            {
                totalTokens = await StreamGeminiAsync(
                    settings,
                    systemPrompt,
                    contextWindow,
                    (cDelta, rDelta) =>
                    {
                        if (!string.IsNullOrEmpty(rDelta)) reasoningSb.Append(rDelta);
                        if (!string.IsNullOrEmpty(cDelta))
                        {
                            contentSb.Append(cDelta);
                            if (!enteredWriting)
                            {
                                enteredWriting = true;
                                onPhase("writing", null);
                            }
                        }
                        onDelta(assistantMsg.Id, cDelta, rDelta);
                    },
                    cts.Token);
            }
            else if (provider == "ollama")
            {
                totalTokens = await StreamOllamaAsync(
                    settings,
                    systemPrompt,
                    contextWindow,
                    (cDelta, rDelta) =>
                    {
                        if (!string.IsNullOrEmpty(rDelta)) reasoningSb.Append(rDelta);
                        if (!string.IsNullOrEmpty(cDelta))
                        {
                            contentSb.Append(cDelta);
                            if (!enteredWriting)
                            {
                                enteredWriting = true;
                                onPhase("writing", null);
                            }
                        }
                        onDelta(assistantMsg.Id, cDelta, rDelta);
                    },
                    cts.Token);
            }
            else
            {
                totalTokens = await StreamOpenAiAsync(
                    settings,
                    systemPrompt,
                    contextWindow,
                    (cDelta, rDelta) =>
                    {
                        if (!string.IsNullOrEmpty(rDelta)) reasoningSb.Append(rDelta);
                        if (!string.IsNullOrEmpty(cDelta))
                        {
                            contentSb.Append(cDelta);
                            if (!enteredWriting)
                            {
                                enteredWriting = true;
                                onPhase(contentSb.Length > 900 ? "eating_token" : "writing", null);
                            }
                        }
                        onDelta(assistantMsg.Id, cDelta, rDelta);
                    },
                    cts.Token);
            }

            assistantMsg.Content = contentSb.ToString();
            assistantMsg.Reasoning = reasoningSb.Length > 0 ? reasoningSb.ToString() : null;
            if (totalTokens <= 0)
            {
                // Rough fallback estimate (~1.8 chars per token for mixed zh/en)
                totalTokens = Math.Max(1, (userText.Length + assistantMsg.Content.Length + reasoningSb.Length) / 2);
            }
            assistantMsg.Tokens = totalTokens;

            ChatStoreData snap;
            lock (_sync)
            {
                RollDayIfNeededLocked();
                _store.Messages.Add(assistantMsg);
                _store.TodayCalls++;
                _store.TodayTokens += totalTokens;
                SaveStoreLocked();
                snap = GetStoreSnapshot();
            }

            var shortPreview = BuildBubblePreview(assistantMsg.Content);
            onPhase("celebrate", shortPreview);
            onComplete(assistantMsg, snap);
        }
        catch (OperationCanceledException)
        {
            if (contentSb.Length > 0)
            {
                assistantMsg.Content = contentSb + "\n\n*(已中止生成)*";
                assistantMsg.Reasoning = reasoningSb.Length > 0 ? reasoningSb.ToString() : null;
                ChatStoreData snap;
                lock (_sync)
                {
                    _store.Messages.Add(assistantMsg);
                    SaveStoreLocked();
                    snap = GetStoreSnapshot();
                }
                onPhase("idle", null);
                onComplete(assistantMsg, snap);
            }
            else
            {
                onPhase("idle", null);
                onError(assistantMsg.Id, "已取消生成");
            }
        }
        catch (Exception ex)
        {
            onPhase("error", null);
            onError(assistantMsg.Id, ex.Message);
        }
        finally
        {
            lock (_sync)
            {
                if (ReferenceEquals(_activeCts, cts)) _activeCts = null;
            }
            cts.Dispose();
        }
    }

    private async Task<int> StreamOpenAiAsync(
        PetSettings settings,
        string systemPrompt,
        List<ChatMessageRecord> messages,
        Action<string, string> onChunk,
        CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(settings.AiApiKey))
            throw new InvalidOperationException("尚未配置 API Key，请先在「设置」页填写 OpenAI / DeepSeek 兼容密钥。");

        var baseUrl = string.IsNullOrWhiteSpace(settings.AiBaseUrl)
            ? "https://api.openai.com/v1"
            : settings.AiBaseUrl.Trim().TrimEnd('/');
        var model = string.IsNullOrWhiteSpace(settings.AiModel) ? "gpt-4o-mini" : settings.AiModel.Trim();

        var wireMessages = new List<object>();
        if (!string.IsNullOrWhiteSpace(systemPrompt))
        {
            wireMessages.Add(new { role = "system", content = systemPrompt });
        }
        foreach (var m in messages)
        {
            wireMessages.Add(new { role = m.Role, content = m.Content });
        }

        var bodyObj = new Dictionary<string, object>
        {
            ["model"] = model,
            ["messages"] = wireMessages,
            ["stream"] = true,
            ["temperature"] = Math.Clamp(settings.AiTemperature, 0.0, 2.0),
        };

        using var req = new HttpRequestMessage(HttpMethod.Post, BuildOpenAiCompletionsUrl(baseUrl));
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", settings.AiApiKey.Trim());
        req.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("text/event-stream"));
        req.Content = new StringContent(JsonSerializer.Serialize(bodyObj), Encoding.UTF8, "application/json");

        using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        if (!resp.IsSuccessStatusCode)
        {
            var err = await SafeReadShortErrorAsync(resp);
            throw new InvalidOperationException($"请求失败 (HTTP {(int)resp.StatusCode}): {err}");
        }

        var totalTokens = 0;
        await using var stream = await resp.Content.ReadAsStreamAsync(ct);
        using var reader = new StreamReader(stream, Encoding.UTF8);

        while (!ct.IsCancellationRequested)
        {
            var line = await reader.ReadLineAsync(ct);
            if (line == null) break;
            if (!line.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) continue;
            var data = line[5..].Trim();
            if (data == "[DONE]" || data.Length == 0) continue;

            try
            {
                using var doc = JsonDocument.Parse(data);
                var root = doc.RootElement;
                if (root.TryGetProperty("usage", out var usage) && usage.ValueKind == JsonValueKind.Object)
                {
                    if (usage.TryGetProperty("total_tokens", out var tt) && tt.TryGetInt32(out var t))
                        totalTokens = t;
                }

                if (root.TryGetProperty("choices", out var choices) &&
                    choices.ValueKind == JsonValueKind.Array &&
                    choices.GetArrayLength() > 0)
                {
                    var ch = choices[0];
                    if (ch.TryGetProperty("delta", out var delta) && delta.ValueKind == JsonValueKind.Object)
                    {
                        var content = delta.TryGetProperty("content", out var c) && c.ValueKind == JsonValueKind.String
                            ? c.GetString() ?? ""
                            : "";
                        var reasoning = delta.TryGetProperty("reasoning_content", out var r) && r.ValueKind == JsonValueKind.String
                            ? r.GetString() ?? ""
                            : "";
                        if (content.Length > 0 || reasoning.Length > 0)
                        {
                            onChunk(content, reasoning);
                        }
                    }
                }
            }
            catch { /* skip keepalive/non-json */ }
        }

        return totalTokens;
    }

    private async Task<int> StreamGeminiAsync(
        PetSettings settings,
        string systemPrompt,
        List<ChatMessageRecord> messages,
        Action<string, string> onChunk,
        CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(settings.AiApiKey))
            throw new InvalidOperationException("尚未配置 Gemini API Key，请先在「设置」页填写。");

        var baseUrl = string.IsNullOrWhiteSpace(settings.AiBaseUrl)
            ? "https://generativelanguage.googleapis.com/v1beta"
            : settings.AiBaseUrl.Trim().TrimEnd('/');
        var model = string.IsNullOrWhiteSpace(settings.AiModel) ? "gemini-2.5-flash" : settings.AiModel.Trim();

        var contents = messages.Select(m => new
        {
            role = m.Role == "assistant" ? "model" : "user",
            parts = new[] { new { text = m.Content } },
        }).ToList();

        var payload = new Dictionary<string, object>
        {
            ["contents"] = contents,
            ["generationConfig"] = new { temperature = Math.Clamp(settings.AiTemperature, 0.0, 2.0) },
        };
        if (!string.IsNullOrWhiteSpace(systemPrompt))
        {
            payload["systemInstruction"] = new { parts = new[] { new { text = systemPrompt } } };
        }

        var url = $"{baseUrl}/models/{Uri.EscapeDataString(model)}:streamGenerateContent?alt=sse&key={Uri.EscapeDataString(settings.AiApiKey.Trim())}";
        using var req = new HttpRequestMessage(HttpMethod.Post, url)
        {
            Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"),
        };

        using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        if (!resp.IsSuccessStatusCode)
        {
            var err = await SafeReadShortErrorAsync(resp);
            throw new InvalidOperationException($"Gemini 请求失败 (HTTP {(int)resp.StatusCode}): {err}");
        }

        var totalTokens = 0;
        await using var stream = await resp.Content.ReadAsStreamAsync(ct);
        using var reader = new StreamReader(stream, Encoding.UTF8);

        while (!ct.IsCancellationRequested)
        {
            var line = await reader.ReadLineAsync(ct);
            if (line == null) break;
            if (!line.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) continue;
            var data = line[5..].Trim();
            if (data.Length == 0) continue;

            try
            {
                using var doc = JsonDocument.Parse(data);
                var root = doc.RootElement;
                if (root.TryGetProperty("usageMetadata", out var um) &&
                    um.TryGetProperty("totalTokenCount", out var ttc) &&
                    ttc.TryGetInt32(out var t))
                {
                    totalTokens = t;
                }

                if (root.TryGetProperty("candidates", out var cands) &&
                    cands.ValueKind == JsonValueKind.Array &&
                    cands.GetArrayLength() > 0)
                {
                    var cand = cands[0];
                    if (cand.TryGetProperty("content", out var cont) &&
                        cont.TryGetProperty("parts", out var parts) &&
                        parts.ValueKind == JsonValueKind.Array)
                    {
                        foreach (var part in parts.EnumerateArray())
                        {
                            var text = part.TryGetProperty("text", out var tEl) && tEl.ValueKind == JsonValueKind.String
                                ? tEl.GetString() ?? ""
                                : "";
                            if (text.Length == 0) continue;
                            var isThought = part.TryGetProperty("thought", out var th) && th.ValueKind == JsonValueKind.True;
                            onChunk(isThought ? "" : text, isThought ? text : "");
                        }
                    }
                }
            }
            catch { /* ignore malformed chunk */ }
        }

        return totalTokens;
    }

    private async Task<int> StreamOllamaAsync(
        PetSettings settings,
        string systemPrompt,
        List<ChatMessageRecord> messages,
        Action<string, string> onChunk,
        CancellationToken ct)
    {
        var baseUrl = string.IsNullOrWhiteSpace(settings.AiBaseUrl)
            ? "http://127.0.0.1:11434"
            : settings.AiBaseUrl.Trim().TrimEnd('/');
        var model = string.IsNullOrWhiteSpace(settings.AiModel) ? "qwen2.5:7b" : settings.AiModel.Trim();

        var wireMessages = new List<object>();
        if (!string.IsNullOrWhiteSpace(systemPrompt))
        {
            wireMessages.Add(new { role = "system", content = systemPrompt });
        }
        foreach (var m in messages)
        {
            wireMessages.Add(new { role = m.Role, content = m.Content });
        }

        var payload = new
        {
            model,
            messages = wireMessages,
            stream = true,
            options = new { temperature = Math.Clamp(settings.AiTemperature, 0.0, 2.0) },
        };

        using var req = new HttpRequestMessage(HttpMethod.Post, $"{baseUrl}/api/chat")
        {
            Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json"),
        };

        using var resp = await _http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        if (!resp.IsSuccessStatusCode)
        {
            var err = await SafeReadShortErrorAsync(resp);
            throw new InvalidOperationException($"Ollama 请求失败 (HTTP {(int)resp.StatusCode}): {err}");
        }

        var totalTokens = 0;
        await using var stream = await resp.Content.ReadAsStreamAsync(ct);
        using var reader = new StreamReader(stream, Encoding.UTF8);

        while (!ct.IsCancellationRequested)
        {
            var line = await reader.ReadLineAsync(ct);
            if (line == null) break;
            if (string.IsNullOrWhiteSpace(line)) continue;

            try
            {
                using var doc = JsonDocument.Parse(line);
                var root = doc.RootElement;
                if (root.TryGetProperty("message", out var msg) && msg.ValueKind == JsonValueKind.Object)
                {
                    var content = msg.TryGetProperty("content", out var c) && c.ValueKind == JsonValueKind.String
                        ? c.GetString() ?? ""
                        : "";
                    var thinking = msg.TryGetProperty("thinking", out var th) && th.ValueKind == JsonValueKind.String
                        ? th.GetString() ?? ""
                        : "";
                    if (content.Length > 0 || thinking.Length > 0)
                    {
                        onChunk(content, thinking);
                    }
                }
                if (root.TryGetProperty("done", out var done) && done.ValueKind == JsonValueKind.True)
                {
                    var promptEval = root.TryGetProperty("prompt_eval_count", out var pe) && pe.TryGetInt32(out var a) ? a : 0;
                    var eval = root.TryGetProperty("eval_count", out var ev) && ev.TryGetInt32(out var b) ? b : 0;
                    totalTokens = promptEval + eval;
                }
            }
            catch { /* ignore */ }
        }

        return totalTokens;
    }

    private static string BuildOpenAiCompletionsUrl(string baseUrl)
    {
        if (baseUrl.EndsWith("/chat/completions", StringComparison.OrdinalIgnoreCase)) return baseUrl;
        return $"{baseUrl}/chat/completions";
    }

    private static async Task<string> SafeReadShortErrorAsync(HttpResponseMessage resp)
    {
        try
        {
            var txt = await resp.Content.ReadAsStringAsync();
            if (string.IsNullOrWhiteSpace(txt)) return resp.ReasonPhrase ?? "Unknown error";
            return txt.Length > 260 ? txt[..260] + "…" : txt;
        }
        catch
        {
            return resp.ReasonPhrase ?? "Error";
        }
    }

    private static string? BuildBubblePreview(string content)
    {
        var clean = content.Replace("\r", "").Replace("\n", " ").Trim();
        if (clean.Length == 0) return null;
        return clean.Length > 52 ? clean[..52] + "…" : clean;
    }

    private void RollDayIfNeededLocked()
    {
        var today = DateTime.Now.ToString("yyyy-MM-dd");
        if (_store.TodayDay != today)
        {
            _store.TodayDay = today;
            _store.TodayCalls = 0;
            _store.TodayTokens = 0;
        }
    }

    private static ChatStoreData LoadStore(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                var loaded = JsonSerializer.Deserialize<ChatStoreData>(File.ReadAllText(path));
                if (loaded != null) return loaded;
            }
        }
        catch { /* fallback */ }
        return new ChatStoreData();
    }

    private void SaveStoreLocked()
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(_historyPath)!);
            File.WriteAllText(_historyPath, JsonSerializer.Serialize(_store, JsonOpts));
        }
        catch { /* ignore */ }
    }

    public void Dispose()
    {
        CancelActive();
        _http.Dispose();
    }
}
