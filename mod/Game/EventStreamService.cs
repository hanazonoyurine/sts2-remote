using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using MegaCrit.Sts2.Core.Logging;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

/// <summary>
/// Server-sent event feed for UI clients. One shared poller samples the compact state
/// on the Godot main thread while at least one subscriber is connected, then broadcasts
/// only when the sampled fingerprint changes.
/// </summary>
internal sealed class EventStreamService
{
    public static EventStreamService Instance { get; } = new();

    private const int QueueCapacity = 256;
    private static readonly TimeSpan PollInterval = TimeSpan.FromMilliseconds(350);
    private const string LogTag = "[STS2Remote]";

    private readonly object _gate = new();
    private readonly HashSet<Subscriber> _subscribers = new();
    private CancellationTokenSource? _loopCts;
    private Task? _loopTask;
    private Snapshot? _last;
    private long _eventId;
    private bool _sessionStarted;
    private DateTime _lastErrorLogUtc = DateTime.MinValue;

    private EventStreamService()
    {
    }

    public int SubscriberCount
    {
        get
        {
            lock (_gate)
            {
                return _subscribers.Count;
            }
        }
    }

    public Subscriber Subscribe()
    {
        var subscriber = new Subscriber();
        lock (_gate)
        {
            _subscribers.Add(subscriber);
            if (_last != null && _sessionStarted)
            {
                // A later subscriber in the same active session gets the current snapshot
                // immediately; the poller does not broadcast stream_ready again.
                PublishDirectLocked(subscriber, "stream_ready", _last.ToReadyData());
            }

            if (_loopTask == null || _loopTask.IsCompleted)
            {
                _loopCts = new CancellationTokenSource();
                var token = _loopCts.Token;
                _loopTask = Task.Run(() => PollLoopAsync(token));
            }
        }

        return subscriber;
    }

    public void Unsubscribe(Subscriber subscriber)
    {
        lock (_gate)
        {
            if (!_subscribers.Remove(subscriber))
            {
                return;
            }

            if (_subscribers.Count == 0)
            {
                try
                {
                    _loopCts?.Cancel();
                }
                catch
                {
                    // ignore
                }

                _loopCts?.Dispose();
                _loopCts = null;
                _loopTask = null;
                _last = null;
                _sessionStarted = false;
            }
        }

        subscriber.Dispose();
    }

    public void Shutdown()
    {
        lock (_gate)
        {
            foreach (var subscriber in _subscribers.ToArray())
            {
                subscriber.Abort("server stopping");
            }

            _subscribers.Clear();
            try
            {
                _loopCts?.Cancel();
            }
            catch
            {
                // ignore
            }

            _loopCts?.Dispose();
            _loopCts = null;
            _loopTask = null;
            _last = null;
            _sessionStarted = false;
        }
    }

    private async Task PollLoopAsync(CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            try
            {
                var state = await GameThread.RunAsync(
                    () => GameStateReader.BuildState(true),
                    TimeSpan.FromSeconds(5),
                    "events-sample").ConfigureAwait(false);

                if (token.IsCancellationRequested)
                {
                    break;
                }

                var snapshot = Snapshot.FromState(state);
                lock (_gate)
                {
                    if (_subscribers.Count == 0 || token.IsCancellationRequested)
                    {
                        break;
                    }

                    if (!_sessionStarted)
                    {
                        _sessionStarted = true;
                        _last = snapshot;
                        BroadcastLocked("session_started", new Dictionary<string, object?>
                        {
                            ["run_id"] = snapshot.RunId,
                            ["screen"] = snapshot.Screen
                        });
                        BroadcastLocked("stream_ready", snapshot.ToReadyData());
                    }
                    else if (_last is { } previous)
                    {
                        _last = snapshot;
                        if (!string.Equals(previous.Fingerprint, snapshot.Fingerprint, StringComparison.Ordinal))
                        {
                            PublishDeltaLocked(previous, snapshot);
                        }
                    }
                }
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (Exception ex)
            {
                if (DateTime.UtcNow - _lastErrorLogUtc > TimeSpan.FromSeconds(10))
                {
                    _lastErrorLogUtc = DateTime.UtcNow;
                    Log.Warn($"{LogTag} event sampler error: {ex.GetType().Name}: {ex.Message}");
                }
            }

            try
            {
                await Task.Delay(PollInterval, token).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    private void PublishDeltaLocked(Snapshot previous, Snapshot current)
    {
        var emitted = false;

        if (!string.Equals(previous.Screen, current.Screen, StringComparison.Ordinal))
        {
            BroadcastLocked("screen_changed", new Dictionary<string, object?>
            {
                ["run_id"] = current.RunId,
                ["from"] = previous.Screen,
                ["to"] = current.Screen,
                ["screen"] = current.Screen
            });
            emitted = true;
        }

        if (!previous.InCombat && current.InCombat)
        {
            BroadcastLocked("combat_started", new Dictionary<string, object?>
            {
                ["run_id"] = current.RunId,
                ["turn"] = current.Turn
            });
            emitted = true;
        }
        else if (previous.InCombat && !current.InCombat)
        {
            BroadcastLocked("combat_ended", new Dictionary<string, object?>
            {
                ["run_id"] = current.RunId,
                ["screen"] = current.Screen
            });
            emitted = true;
        }

        if (current.InCombat && !Equals(previous.Turn, current.Turn))
        {
            BroadcastLocked("combat_turn_changed", new Dictionary<string, object?>
            {
                ["run_id"] = current.RunId,
                ["from"] = previous.Turn,
                ["to"] = current.Turn,
                ["turn"] = current.Turn
            });
            emitted = true;
        }

        if (!previous.ActionNames.SequenceEqual(current.ActionNames, StringComparer.Ordinal))
        {
            BroadcastLocked("available_actions_changed", new Dictionary<string, object?>
            {
                ["run_id"] = current.RunId,
                ["screen"] = current.Screen,
                ["actions"] = current.ActionNames,
                ["previous_actions"] = previous.ActionNames
            });
            emitted = true;
        }

        if (!emitted && !string.Equals(previous.Fingerprint, current.Fingerprint, StringComparison.Ordinal))
        {
            var eventType = string.Equals(current.Screen, "EVENT", StringComparison.Ordinal)
                ? "event_state_changed"
                : "state_changed";
            BroadcastLocked(eventType, new Dictionary<string, object?>
            {
                ["run_id"] = current.RunId,
                ["screen"] = current.Screen,
                ["in_combat"] = current.InCombat,
                ["turn"] = current.Turn
            });
            emitted = true;
        }

        if (!emitted && !Equals(previous.Turn, current.Turn))
        {
            // Outside combat there is no combat_turn_changed, but still notify listeners.
            BroadcastLocked("state_changed", new Dictionary<string, object?>
            {
                ["run_id"] = current.RunId,
                ["screen"] = current.Screen
            });
        }
    }

    private void BroadcastLocked(string eventType, Dictionary<string, object?> data)
    {
        if (_subscribers.Count == 0)
        {
            return;
        }

        var id = ++_eventId;
        var envelope = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["event_id"] = id,
            ["type"] = eventType,
            ["timestamp_utc"] = DateTime.UtcNow.ToString("O"),
            ["data"] = data
        };
        var json = JsonSerializer.Serialize(envelope, JsonOptions);
        var frame = $"id: {id}\nevent: {eventType}\ndata: {json}\n\n";
        foreach (var subscriber in _subscribers.ToArray())
        {
            subscriber.TryEnqueue(frame);
        }
    }

    private void PublishDirectLocked(Subscriber subscriber, string eventType, Dictionary<string, object?> data)
    {
        var id = ++_eventId;
        var envelope = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["event_id"] = id,
            ["type"] = eventType,
            ["timestamp_utc"] = DateTime.UtcNow.ToString("O"),
            ["data"] = data
        };
        var json = JsonSerializer.Serialize(envelope, JsonOptions);
        var frame = $"id: {id}\nevent: {eventType}\ndata: {json}\n\n";
        subscriber.TryEnqueue(frame);
    }

    internal sealed class Subscriber : IDisposable
    {
        private readonly Channel<string> _channel;
        private readonly CancellationTokenSource _abortCts = new();

        public Subscriber()
        {
            _channel = Channel.CreateBounded<string>(new BoundedChannelOptions(QueueCapacity)
            {
                SingleReader = true,
                SingleWriter = false,
                FullMode = BoundedChannelFullMode.Wait,
                AllowSynchronousContinuations = false
            });
        }

        public ChannelReader<string> Reader => _channel.Reader;
        public CancellationToken AbortToken => _abortCts.Token;

        public bool TryEnqueue(string frame)
        {
            if (_abortCts.IsCancellationRequested)
            {
                return false;
            }

            if (_channel.Writer.TryWrite(frame))
            {
                return true;
            }

            // Slow client: the bounded queue is full, so close the stream and let the
            // client reconnect and re-align from a fresh snapshot.
            _channel.Writer.TryComplete();
            try
            {
                _abortCts.Cancel();
            }
            catch
            {
                // ignore
            }

            return false;
        }

        public void Abort(string reason)
        {
            _channel.Writer.TryComplete();
            try
            {
                _abortCts.Cancel();
            }
            catch
            {
                // ignore
            }
        }

        public void Dispose()
        {
            _channel.Writer.TryComplete();
            _abortCts.Dispose();
        }
    }

    private sealed record Snapshot(
        string Fingerprint,
        string RunId,
        string Screen,
        bool InCombat,
        object? Turn,
        string[] ActionNames)
    {
        public Dictionary<string, object?> ToReadyData()
        {
            return new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["run_id"] = RunId,
                ["screen"] = Screen,
                ["in_combat"] = InCombat,
                ["turn"] = Turn,
                ["action_window_open"] = ActionNames.Length > 0 && Screen is not ("MAIN_MENU" or "GAME_OVER" or "UNKNOWN"),
                ["actions"] = ActionNames
            };
        }

        public static Snapshot FromState(Dictionary<string, object?> state)
        {
            var screen = state.TryGetValue("screen", out var screenValue) && screenValue is string screenText
                ? screenText
                : "UNKNOWN";
            var inCombat = state.TryGetValue("in_combat", out var combatValue) && combatValue is bool combatBool && combatBool;
            object? turn = state.TryGetValue("turn", out var turnValue) ? turnValue : null;
            var runId = state.TryGetValue("run_id", out var runIdValue) && runIdValue is string runIdText
                ? runIdText
                : "run_unknown";
            var actionNames = state.TryGetValue("action_names", out var namesValue) && namesValue is string[] names
                ? names
                : Array.Empty<string>();

            var canonical = JsonSerializer.Serialize(state, JsonOptions);
            var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(canonical))).ToLowerInvariant();
            return new Snapshot(hash, runId, screen, inCombat, turn, actionNames);
        }
    }

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = false,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping
    };
}