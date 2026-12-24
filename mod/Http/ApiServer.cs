using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using MegaCrit.Sts2.Core.Logging;
using MegaCrit.Sts2.Core.Nodes;
using Sts2Remote.Core;
using Sts2Remote.Game;

namespace Sts2Remote.Http;

internal sealed class ApiServer
{
    private const string LogTag = "[STS2Remote]";
    private const int MaxActionBodyBytes = 64 * 1024;
    public static ApiServer Instance { get; } = new();

    private readonly object _gate = new();
    private HttpListener? _listener;
    private CancellationTokenSource? _cts;
    private Task? _loopTask;
    private int _port = ModInfo.DefaultPort;
    private bool _running;

    private ApiServer()
    {
    }

    public bool IsListening
    {
        get
        {
            lock (_gate)
            {
                return _running;
            }
        }
    }

    public bool Start()
    {
        lock (_gate)
        {
            if (_running)
            {
                return true;
            }

            try
            {
                _port = ResolvePort();
                _listener = new HttpListener();
                _listener.Prefixes.Add($"http://127.0.0.1:{_port}/");
                _listener.Start();
                _cts = new CancellationTokenSource();
                _running = true;
                _loopTask = Task.Run(() => ListenLoopAsync(_listener, _cts.Token));
                return true;
            }
            catch (Exception ex)
            {
                Log.Warn($"{LogTag} failed to bind 127.0.0.1:{_port}: {ex.Message}");
                SafeStopLocked();
                return false;
            }
        }
    }

    public void Stop()
    {
        lock (_gate)
        {
            SafeStopLocked();
        }
    }

    private void SafeStopLocked()
    {
        _running = false;
        try
        {
            EventStreamService.Instance.Shutdown();
        }
        catch
        {
            // ignore
        }
        try
        {
            _cts?.Cancel();
        }
        catch
        {
            // ignore
        }
        try
        {
            _listener?.Stop();
            _listener?.Close();
        }
        catch
        {
            // ignore
        }
        _listener = null;
        _cts?.Dispose();
        _cts = null;
        _loopTask = null;
    }

    private static int ResolvePort()
    {
        var raw = Environment.GetEnvironmentVariable("STS2_REMOTE_PORT");
        return int.TryParse(raw, out var port) && port > 0 && port <= 65535
            ? port
            : ModInfo.DefaultPort;
    }

    private async Task ListenLoopAsync(HttpListener listener, CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            HttpListenerContext context;
            try
            {
                context = await listener.GetContextAsync().ConfigureAwait(false);
            }
            catch (ObjectDisposedException)
            {
                break;
            }
            catch (HttpListenerException)
            {
                if (cancellationToken.IsCancellationRequested)
                {
                    break;
                }
                continue;
            }
            catch (Exception ex)
            {
                if (!cancellationToken.IsCancellationRequested)
                {
                    Log.Warn($"{LogTag} listener accept error: {ex.Message}");
                    await Task.Delay(150, cancellationToken).ConfigureAwait(false);
                }
                continue;
            }

            _ = Task.Run(() => HandleRequestAsync(context, cancellationToken), cancellationToken);
        }
    }

    private async Task HandleRequestAsync(HttpListenerContext context, CancellationToken cancellationToken)
    {
        var request = context.Request;
        var response = context.Response;

        try
        {
            var rejection = CheckLocalRequest(request);
            if (rejection != null)
            {
                await WriteErrorAsync(response, 403, "untrusted_request", rejection).ConfigureAwait(false);
                return;
            }

            var method = request.HttpMethod ?? string.Empty;
            var path = (request.Url?.AbsolutePath ?? "/").TrimEnd('/');
            if (path.Length == 0)
            {
                path = "/";
            }

            if (string.Equals(method, "POST", StringComparison.OrdinalIgnoreCase))
            {
                if (path == "/action")
                {
                    await HandleActionAsync(request, response).ConfigureAwait(false);
                    return;
                }
                if (path == "/game/launch")
                {
                    await WriteOkAsync(response, new Dictionary<string, object?>
                    {
                        ["status"] = "already_running",
                        ["running"] = true,
                        ["api_ready"] = true
                    }).ConfigureAwait(false);
                    return;
                }
                if (path == "/game/close")
                {
                    await HandleGameCloseAsync(response).ConfigureAwait(false);
                    return;
                }
                response.AddHeader("Allow", "GET");
                await WriteErrorAsync(response, 405, "method_not_allowed", $"POST is not supported for {path}.").ConfigureAwait(false);
                return;
            }

            if (!string.Equals(method, "GET", StringComparison.OrdinalIgnoreCase))
            {
                response.AddHeader("Allow", "GET, POST");
                await WriteErrorAsync(response, 405, "method_not_allowed", "Only GET and POST /action are supported.").ConfigureAwait(false);
                return;
            }

            switch (path)
            {
                case "/health":
                {
                    var health = await GameThread.RunAsync(
                        GameStateReader.BuildHealth,
                        TimeSpan.FromSeconds(2),
                        "health").ConfigureAwait(false);
                    await WriteOkAsync(response, health).ConfigureAwait(false);
                    return;
                }
                case "/state":
                {
                    var compact = string.Equals(request.QueryString["view"], "compact", StringComparison.OrdinalIgnoreCase);
                    var state = await GameThread.RunAsync(
                        () => GameStateReader.BuildState(compact),
                        TimeSpan.FromSeconds(10),
                        compact ? "state?view=compact" : "state").ConfigureAwait(false);
                    await WriteOkAsync(response, state).ConfigureAwait(false);
                    return;
                }
                case "/snapshot":
                {
                    var snapshot = await GameThread.RunAsync(
                        () =>
                        {
                            var state = GameStateReader.BuildState(true);
                            var actions = GameStateReader.BuildActionDescriptorList();
                            return new Dictionary<string, object?>(StringComparer.Ordinal)
                            {
                                ["state"] = state,
                                ["actions"] = actions
                            };
                        },
                        TimeSpan.FromSeconds(10),
                        "snapshot").ConfigureAwait(false);
                    await WriteOkAsync(response, snapshot).ConfigureAwait(false);
                    return;
                }
                case "/game/status":
                {
                    var health = await GameThread.RunAsync(
                        GameStateReader.BuildHealth,
                        TimeSpan.FromSeconds(2),
                        "game/status").ConfigureAwait(false);
                    health["running"] = true;
                    health["api_ready"] = true;
                    health["status"] = "running";
                    await WriteOkAsync(response, health).ConfigureAwait(false);
                    return;
                }
                case "/save":
                {
                    var paths = request.QueryString.GetValues("path") ?? Array.Empty<string>();
                    var values = await GameThread.RunAsync(
                        () => SaveQueryService.Query(paths),
                        TimeSpan.FromSeconds(5),
                        "save").ConfigureAwait(false);
                    await WriteOkAsync(response, values).ConfigureAwait(false);
                    return;
                }
                case "/events/stream":
                {
                    await HandleEventsStreamAsync(request, response, cancellationToken).ConfigureAwait(false);
                    return;
                }
                case "/data":
                {
                    await WriteOkAsync(response, new Dictionary<string, object?>(StringComparer.Ordinal)
                    {
                        ["collections"] = DataExportService.CollectionNames
                    }).ConfigureAwait(false);
                    return;
                }
                case "/resources/manifest":
                {
                    var manifest = await ResourceService.Instance.GetManifestAsync().ConfigureAwait(false);
                    await WriteOkAsync(response, manifest).ConfigureAwait(false);
                    return;
                }
                case "/resources/asset":
                {
                    var key = request.QueryString["key"] ?? string.Empty;
                    var (bytes, cacheHit) = await ResourceService.Instance.GetAssetAsync(key, cancellationToken).ConfigureAwait(false);
                    response.Headers["X-Sts2-Cache"] = cacheHit ? "hit" : "miss";
                    response.Headers["Cache-Control"] = "public, max-age=31536000, immutable";
                    await WriteBytesAsync(response, 200, "image/webp", bytes).ConfigureAwait(false);
                    return;
                }
                case "/resources/spine/manifest":
                {
                    var manifest = await ResourceService.Instance.GetSpineManifestAsync().ConfigureAwait(false);
                    await WriteOkAsync(response, manifest).ConfigureAwait(false);
                    return;
                }
                case "/resources/spine/bundle":
                {
                    var key = request.QueryString["key"] ?? string.Empty;
                    var bundle = await ResourceService.Instance.GetSpineBundleAsync(key, cancellationToken).ConfigureAwait(false);
                    await WriteOkAsync(response, bundle).ConfigureAwait(false);
                    return;
                }
                case "/actions":
                {
                    var payload = await GameThread.RunAsync(
                        () =>
                        {
                            var actions = GameStateReader.BuildActionDescriptorList();
                            var names = actions
                                .Select(action => action.TryGetValue("name", out var name) ? name?.ToString() : null)
                                .Where(name => !string.IsNullOrWhiteSpace(name))
                                .ToArray();
                            var screen = GameStateReader.ResolveCurrentScreen();
                            return new Dictionary<string, object?>(StringComparer.Ordinal)
                            {
                                ["screen"] = screen,
                                ["actions"] = actions,
                                ["descriptors"] = actions,
                                ["available"] = names
                            };
                        },
                        TimeSpan.FromSeconds(10),
                        "actions").ConfigureAwait(false);
                    await WriteOkAsync(response, payload).ConfigureAwait(false);
                    return;
                }
                default:
                {
                    if (path.StartsWith("/data/", StringComparison.Ordinal))
                    {
                        var collection = path["/data/".Length..];
                        if (collection.Length > 0 && !collection.Contains('/'))
                        {
                            var normalized = collection.ToLowerInvariant();
                            var etag = BuildDataEtag(normalized);
                            if (string.Equals(request.Headers["If-None-Match"], etag, StringComparison.Ordinal))
                            {
                                response.StatusCode = 304;
                                response.Headers["ETag"] = etag;
                                response.Headers["Cache-Control"] = "private, max-age=300";
                                response.ContentLength64 = 0;
                                return;
                            }

                            var data = await GameThread.RunAsync(
                                () => DataExportService.GetCollection(normalized),
                                TimeSpan.FromSeconds(20),
                                $"data/{normalized}").ConfigureAwait(false);
                            response.Headers["ETag"] = etag;
                            response.Headers["Cache-Control"] = "private, max-age=300";
                            await WriteOkAsync(response, data).ConfigureAwait(false);
                            return;
                        }
                    }
                    await WriteErrorAsync(response, 404, "not_found", $"No route for {path}").ConfigureAwait(false);
                    return;
                }
            }
        }
        catch (ApiException ex)
        {
            await WriteErrorAsync(response, ex.StatusCode, ex.Code, ex.Message, ex.Details, ex.Retryable).ConfigureAwait(false);
        }
        catch (TimeoutException ex)
        {
            await WriteErrorAsync(response, 504, "game_thread_timeout", ex.Message, null, true).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            // shutting down
        }
        catch (Exception ex)
        {
            Log.Warn($"{LogTag} request failed: {ex.GetType().Name}: {ex.Message}");
            await WriteErrorAsync(response, 500, "internal_error", ex.Message).ConfigureAwait(false);
        }
        finally
        {
            try
            {
                response.Close();
            }
            catch
            {
                // ignore
            }
        }
    }

    private static string BuildDataEtag(string collection)
    {
        var seed = $"{ModInfo.Version}|{DataExportService.LocalizationVersion}|{collection}";
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(seed));
        return "\"" + Convert.ToHexString(hash.AsSpan(0, 8)).ToLowerInvariant() + "\"";
    }

    private static async Task HandleEventsStreamAsync(
        HttpListenerRequest request,
        HttpListenerResponse response,
        CancellationToken cancellationToken)
    {
        response.StatusCode = 200;
        response.ContentType = "text/event-stream; charset=utf-8";
        response.SendChunked = true;
        response.KeepAlive = true;
        response.Headers["Cache-Control"] = "no-cache";
        response.Headers["X-Accel-Buffering"] = "no";

        var rawLastEventId = request.Headers["Last-Event-ID"] ?? request.QueryString["since"];
        long? lastEventId = long.TryParse(rawLastEventId?.Trim(), out var parsedId) && parsedId > 0
            ? parsedId
            : null;
        var subscriber = EventStreamService.Instance.Subscribe(lastEventId);
        using var heartbeat = new System.Threading.Timer(
            _ =>
            {
                try
                {
                    subscriber.TryEnqueue(": heartbeat\n\n");
                }
                catch
                {
                    // connection is already closing
                }
            },
            null,
            TimeSpan.FromSeconds(15),
            TimeSpan.FromSeconds(15));
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, subscriber.AbortToken);
        try
        {
            await WriteSseChunkAsync(response, ": stream opened\n\n", linked.Token).ConfigureAwait(false);
            await foreach (var frame in subscriber.Reader.ReadAllAsync(linked.Token).ConfigureAwait(false))
            {
                await WriteSseChunkAsync(response, frame, linked.Token).ConfigureAwait(false);
            }
        }
        catch (OperationCanceledException)
        {
            // client disconnected or server stopping
        }
        catch (Exception ex) when (ex is IOException or HttpListenerException or ObjectDisposedException)
        {
            // client disconnected
        }
        finally
        {
            heartbeat.Dispose();
            EventStreamService.Instance.Unsubscribe(subscriber);
        }
    }

    private static async Task WriteSseChunkAsync(HttpListenerResponse response, string text, CancellationToken cancellationToken)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        await response.OutputStream.WriteAsync(bytes.AsMemory(), cancellationToken).ConfigureAwait(false);
        await response.OutputStream.FlushAsync(cancellationToken).ConfigureAwait(false);
    }

    private static async Task WriteBytesAsync(HttpListenerResponse response, int statusCode, string contentType, byte[] bytes)
    {
        response.StatusCode = statusCode;
        response.ContentType = contentType;
        response.ContentLength64 = bytes.Length;
        await response.OutputStream.WriteAsync(bytes).ConfigureAwait(false);
        await response.OutputStream.FlushAsync().ConfigureAwait(false);
    }

    private static async Task HandleGameCloseAsync(HttpListenerResponse response)
    {
        await WriteOkAsync(response, new Dictionary<string, object?>
        {
            ["status"] = "closed",
            ["forced"] = false
        }).ConfigureAwait(false);
        _ = Task.Run(async () =>
        {
            try
            {
                await Task.Delay(300).ConfigureAwait(false);
                await GameThread.RunAsync(
                    () =>
                    {
                        var game = NGame.Instance;
                        game?.GetTree()?.Quit();
                        return true;
                    },
                    TimeSpan.FromSeconds(2),
                    "game/close").ConfigureAwait(false);
            }
            catch
            {
                // The HTTP response has already been sent; a failed quit leaves the game running.
            }
        });
    }

    private static async Task HandleActionAsync(HttpListenerRequest request, HttpListenerResponse response)
    {
        if (request.ContentLength64 > MaxActionBodyBytes)
        {
            await WriteErrorAsync(response, 413, "payload_too_large", "Action request body is too large.").ConfigureAwait(false);
            return;
        }

        string body;
        using (var reader = new StreamReader(request.InputStream, Encoding.UTF8))
        {
            var buffer = new char[MaxActionBodyBytes + 1];
            var read = 0;
            int chunk;
            while ((chunk = await reader.ReadAsync(buffer, read, buffer.Length - read).ConfigureAwait(false)) > 0)
            {
                read += chunk;
                if (read > MaxActionBodyBytes)
                {
                    await WriteErrorAsync(response, 413, "payload_too_large", "Action request body is too large.").ConfigureAwait(false);
                    return;
                }
            }
            body = new string(buffer, 0, read);
        }

        ActionRequest? actionRequest;
        try
        {
            actionRequest = JsonSerializer.Deserialize<ActionRequest>(body, ActionJsonOptions);
        }
        catch (JsonException ex)
        {
            await WriteErrorAsync(response, 400, "invalid_request", $"Invalid JSON body: {ex.Message}").ConfigureAwait(false);
            return;
        }

        if (actionRequest == null || string.IsNullOrWhiteSpace(actionRequest.Action))
        {
            await WriteErrorAsync(response, 400, "invalid_request", "action is required.").ConfigureAwait(false);
            return;
        }

        var result = await ActionService.ExecuteAsync(actionRequest).ConfigureAwait(false);
        await WriteOkAsync(response, result).ConfigureAwait(false);
    }

    private string? CheckLocalRequest(HttpListenerRequest request)
    {
        // Node's same-origin gateway removes Origin and rewrites Host before forwarding.
        // Direct browser cross-origin calls are rejected; the raw mod port stays loopback-only.
        var origin = request.Headers["Origin"];
        if (!string.IsNullOrWhiteSpace(origin))
        {
            return "Origin header is not allowed on the local API.";
        }

        var fetchSite = request.Headers["Sec-Fetch-Site"];
        if (!string.IsNullOrWhiteSpace(fetchSite) &&
            !string.Equals(fetchSite, "none", StringComparison.OrdinalIgnoreCase) &&
            !string.Equals(fetchSite, "same-origin", StringComparison.OrdinalIgnoreCase))
        {
            return "Cross-site browser requests are not allowed.";
        }

        var host = request.Headers["Host"] ?? string.Empty;
        var normalized = host.Trim().ToLowerInvariant();
        var expected = new[]
        {
            $"127.0.0.1:{_port}",
            $"localhost:{_port}",
            $"[::1]:{_port}"
        };
        if (!expected.Contains(normalized, StringComparer.Ordinal))
        {
            return "Host header must target the loopback API address.";
        }

        return null;
    }

    private static async Task WriteOkAsync(HttpListenerResponse response, object? data)
    {
        var payload = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["ok"] = true,
            ["request_id"] = Guid.NewGuid().ToString("N"),
            ["data"] = data
        };
        await WriteJsonAsync(response, 200, payload).ConfigureAwait(false);
    }

    private static async Task WriteErrorAsync(
        HttpListenerResponse response,
        int statusCode,
        string code,
        string message,
        object? details = null,
        bool retryable = false)
    {
        var error = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["code"] = code,
            ["message"] = message
        };
        if (details != null)
        {
            error["details"] = details;
        }
        if (retryable)
        {
            error["retryable"] = true;
        }
        var payload = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["ok"] = false,
            ["request_id"] = Guid.NewGuid().ToString("N"),
            ["error"] = error
        };
        await WriteJsonAsync(response, statusCode, payload).ConfigureAwait(false);
    }

    private static async Task WriteJsonAsync(HttpListenerResponse response, int statusCode, object? payload)
    {
        var json = JsonSerializer.Serialize(payload, JsonOptions);
        var bytes = Encoding.UTF8.GetBytes(json);
        response.StatusCode = statusCode;
        response.ContentType = "application/json; charset=utf-8";
        response.ContentEncoding = Encoding.UTF8;
        response.ContentLength64 = bytes.Length;
        await response.OutputStream.WriteAsync(bytes).ConfigureAwait(false);
        await response.OutputStream.FlushAsync().ConfigureAwait(false);
    }

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = false,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping
    };

    private static readonly JsonSerializerOptions ActionJsonOptions = new()
    {
        PropertyNameCaseInsensitive = true,
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower
    };
}