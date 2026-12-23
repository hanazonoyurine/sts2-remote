using System.Collections.Concurrent;

namespace Sts2Remote.Core;

/// <summary>
/// Marshals reads of the game state back onto Godot's main thread. The game's state
/// collections are not safe to walk from HTTP worker threads, so every read is posted
/// to the synchronization context captured during mod initialization.
/// </summary>
internal static class GameThread
{
    private static SynchronizationContext? _context;
    private static int _ownerThreadId;
    private static readonly ConcurrentQueue<string> PendingFailures = new();

    public static void Capture()
    {
        _context = SynchronizationContext.Current;
        _ownerThreadId = Environment.CurrentManagedThreadId;
    }

    public static bool IsReady => _context != null || _ownerThreadId != 0;

    public static Task<T> RunAsync<T>(Func<T> action, TimeSpan timeout, string operation)
    {
        ArgumentNullException.ThrowIfNull(action);

        if (_context == null)
        {
            return Task.FromException<T>(new InvalidOperationException("Game thread context has not been captured."));
        }

        if (Environment.CurrentManagedThreadId == _ownerThreadId)
        {
            try
            {
                return Task.FromResult(action());
            }
            catch (Exception ex)
            {
                return Task.FromException<T>(ex);
            }
        }

        var completion = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);

        _context.Post(_ =>
        {
            try
            {
                completion.TrySetResult(action());
            }
            catch (Exception ex)
            {
                completion.TrySetException(ex);
            }
        }, null);

        return AwaitWithTimeoutAsync(completion.Task, timeout, operation);
    }

    private static async Task<T> AwaitWithTimeoutAsync<T>(Task<T> task, TimeSpan timeout, string operation)
    {
        if (task.IsCompleted)
        {
            return await task.ConfigureAwait(false);
        }

        var delay = Task.Delay(timeout);
        var finished = await Task.WhenAny(task, delay).ConfigureAwait(false);
        if (finished != task)
        {
            throw new TimeoutException($"Game thread did not complete '{operation}' within {timeout.TotalMilliseconds:0} ms.");
        }

        return await task.ConfigureAwait(false);
    }
}