using System.Collections.Concurrent;
using Godot;
using MegaCrit.Sts2.Core.Nodes;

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
        _ownerThreadId = System.Environment.CurrentManagedThreadId;
    }

    public static bool IsReady => _context != null || _ownerThreadId != 0;

    public static Task<T> RunAsync<T>(Func<T> action, TimeSpan timeout, string operation)
    {
        ArgumentNullException.ThrowIfNull(action);

        if (_context == null)
        {
            return Task.FromException<T>(new InvalidOperationException("Game thread context has not been captured."));
        }

        if (System.Environment.CurrentManagedThreadId == _ownerThreadId)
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

    public static Task<T> RunTaskAsync<T>(Func<Task<T>> action, TimeSpan startTimeout, string operation)
    {
        ArgumentNullException.ThrowIfNull(action);

        if (_context == null)
        {
            return Task.FromException<T>(new InvalidOperationException("Game thread context has not been captured."));
        }

        if (System.Environment.CurrentManagedThreadId == _ownerThreadId)
        {
            return action();
        }

        var completion = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        var started = 0;

        _context.Post(_ =>
        {
            if (Interlocked.Exchange(ref started, 1) != 0)
            {
                return;
            }

            _ = RunTaskCoreAsync(action, completion);
        }, null);

        return AwaitTaskWithStartTimeoutAsync(completion.Task, startTimeout, operation);
    }

    public static async Task RunTaskAsync(Func<Task> action, TimeSpan startTimeout, string operation)
    {
        await RunTaskAsync(async () =>
        {
            await action();
            return true;
        }, startTimeout, operation).ConfigureAwait(false);
    }

    private static async Task RunTaskCoreAsync<T>(Func<Task<T>> action, TaskCompletionSource<T> completion)
    {
        try
        {
            var result = await action();
            completion.TrySetResult(result);
        }
        catch (Exception ex)
        {
            completion.TrySetException(ex);
        }
    }

    private static async Task<T> AwaitTaskWithStartTimeoutAsync<T>(Task<T> task, TimeSpan timeout, string operation)
    {
        if (task.IsCompleted)
        {
            return await task.ConfigureAwait(false);
        }

        var delay = Task.Delay(timeout);
        var finished = await Task.WhenAny(task, delay).ConfigureAwait(false);
        if (finished != task)
        {
            throw new TimeoutException($"Game thread did not start '{operation}' within {timeout.TotalMilliseconds:0} ms.");
        }

        return await task.ConfigureAwait(false);
    }

    public static async Task WaitForFrameAsync()
    {
        var game = NGame.Instance;
        if (game == null || !GodotObject.IsInstanceValid(game))
        {
            await Task.Delay(16);
            return;
        }

        var tree = game.GetTree();
        if (tree == null || !GodotObject.IsInstanceValid(tree))
        {
            await Task.Delay(16);
            return;
        }

        var frame = WaitForProcessFrame(game, tree);
        var completed = await Task.WhenAny(frame, Task.Delay(50));
        if (completed == frame)
        {
            await frame;
        }
    }

    private static async Task WaitForProcessFrame(NGame game, SceneTree tree)
    {
        await game.ToSignal(tree, SceneTree.SignalName.ProcessFrame);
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
