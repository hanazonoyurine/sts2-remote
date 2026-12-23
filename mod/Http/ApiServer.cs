using System.Net;
using System.Text;
using System.Text.Json;
using MegaCrit.Sts2.Core.Logging;
using Sts2Remote.Core;
using Sts2Remote.Game;

namespace Sts2Remote.Http;

internal sealed class ApiServer
{
    private const string LogTag = "[STS2Remote]";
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

            if (!string.Equals(request.HttpMethod, "GET", StringComparison.OrdinalIgnoreCase))
            {
                response.AddHeader("Allow", "GET");
                await WriteErrorAsync(response, 405, "method_not_allowed", "Only GET is available in the read-only MVP.").ConfigureAwait(false);
                return;
            }

            var path = (request.Url?.AbsolutePath ?? "/").TrimEnd('/');
            if (path.Length == 0)
            {
                path = "/";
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
                        TimeSpan.FromSeconds(5),
                        compact ? "state?view=compact" : "state").ConfigureAwait(false);
                    await WriteOkAsync(response, state).ConfigureAwait(false);
                    return;
                }
                case "/actions":
                {
                    await WriteOkAsync(response, new Dictionary<string, object?>
                    {
                        ["available"] = Array.Empty<string>(),
                        ["descriptors"] = Array.Empty<object>()
                    }).ConfigureAwait(false);
                    return;
                }
                default:
                {
                    await WriteErrorAsync(response, 404, "not_found", $"No route for {path}").ConfigureAwait(false);
                    return;
                }
            }
        }
        catch (TimeoutException ex)
        {
            await WriteErrorAsync(response, 504, "game_thread_timeout", ex.Message).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            // shutting down
        }
        catch (Exception ex)
        {
            Log.Warn($"{LogTag} request failed: {ex.Message}");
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

    private static async Task WriteErrorAsync(HttpListenerResponse response, int statusCode, string error, string message)
    {
        var payload = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["ok"] = false,
            ["request_id"] = Guid.NewGuid().ToString("N"),
            ["error"] = error,
            ["message"] = message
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
}