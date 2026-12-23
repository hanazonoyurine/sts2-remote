using System.Runtime.InteropServices;
using Godot;
using MegaCrit.Sts2.Core.Logging;
using Sts2Remote.Game;

namespace Sts2Remote.Core;

/// <summary>
/// Hides/restores the Godot game window through the Win32 window handle while keeping
/// the process alive and the HTTP API available. Also owns the optional global hotkey.
/// </summary>
internal static class WindowVisibilityService
{
    private const string LogTag = "[STS2Remote]";
    private const int SwHide = 0;
    private const int SwShow = 5;
    private const int SwRestore = 9;
    private const uint ModAlt = 0x0001;
    private const uint ModControl = 0x0002;
    private const uint ModNoRepeat = 0x4000;
    private const uint VkH = 0x48;
    private const uint WmHotkey = 0x0312;
    private const uint WmQuit = 0x0012;
    private const int HotkeyId = 0x5354;
    private const string HotkeyText = "Ctrl+Alt+H";

    private static readonly object Gate = new();
    private static IntPtr _hwnd;
    private static bool _hidden;
    private static bool _mutedByHide;
    private static Thread? _hotkeyThread;
    private static uint _hotkeyThreadId;

    public static bool IsHidden
    {
        get
        {
            lock (Gate)
            {
                return _hidden;
            }
        }
    }

    public static string HotkeyDisplay => HotkeyText;

    public static Dictionary<string, object?> BuildPayload()
    {
        bool hidden;
        bool muted;
        lock (Gate)
        {
            hidden = _hidden;
            muted = _mutedByHide;
        }

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["visible"] = !hidden,
            ["hidden"] = hidden,
            ["hotkey"] = HotkeyText,
            ["audio_muted"] = muted
        };
    }

    public static bool Hide()
    {
        if (OperatingSystem.IsWindows())
        {
            return HideWindows();
        }
        if (IsHidden)
        {
            return false;
        }
        throw new InvalidOperationException("Window hiding is only implemented on Windows.");
    }

    public static bool Show()
    {
        if (OperatingSystem.IsWindows())
        {
            return ShowWindows();
        }
        if (!IsHidden)
        {
            return false;
        }
        throw new InvalidOperationException("Window showing is only implemented on Windows.");
    }

    public static bool Toggle()
    {
        return IsHidden ? Show() : Hide();
    }

    private static bool HideWindows()
    {
        // Called on the Godot main thread from ActionService or the hotkey dispatcher.
        lock (Gate)
        {
            if (_hidden)
            {
                return false;
            }

            var hwnd = ResolveWindowHandle();
            if (hwnd == IntPtr.Zero)
            {
                throw new InvalidOperationException("Could not resolve the game window handle.");
            }

            MuteForHideIfNeeded();
            ShowWindow(hwnd, SwHide);
            if (IsWindowVisible(hwnd))
            {
                RestoreAudioIfNeeded();
                throw new InvalidOperationException("ShowWindow(SW_HIDE) did not hide the game window.");
            }

            _hwnd = hwnd;
            _hidden = true;
            Log.Info($"{LogTag} game window hidden; restore with {HotkeyText} or show_game_window.");
            return true;
        }
    }

    private static bool ShowWindows()
    {
        lock (Gate)
        {
            if (!_hidden)
            {
                return false;
            }

            var hwnd = _hwnd;
            if (hwnd == IntPtr.Zero || !IsWindow(hwnd))
            {
                hwnd = ResolveWindowHandle();
            }
            if (hwnd == IntPtr.Zero)
            {
                throw new InvalidOperationException("Could not resolve the game window handle.");
            }

            ShowWindow(hwnd, SwShow);
            if (IsIconic(hwnd))
            {
                ShowWindow(hwnd, SwRestore);
            }
            if (!IsWindowVisible(hwnd))
            {
                throw new InvalidOperationException("ShowWindow(SW_SHOW) did not restore the game window.");
            }

            try
            {
                SetForegroundWindow(hwnd);
            }
            catch
            {
                // Bringing the window to the foreground is best-effort.
            }

            RestoreAudioIfNeeded();
            _hwnd = hwnd;
            _hidden = false;
            Log.Info($"{LogTag} game window restored.");
            return true;
        }
    }

    private static IntPtr ResolveWindowHandle()
    {
        if (_hwnd != IntPtr.Zero && IsWindow(_hwnd))
        {
            return _hwnd;
        }

        try
        {
            var raw = DisplayServer.WindowGetNativeHandle(DisplayServer.HandleType.WindowHandle, 0);
            if (raw != 0)
            {
                _hwnd = new IntPtr(raw);
            }
        }
        catch (Exception ex)
        {
            Log.Warn($"{LogTag} failed to read native window handle: {ex.Message}");
        }

        return _hwnd;
    }

    private static void MuteForHideIfNeeded()
    {
        try
        {
            var master = AudioServer.GetBusIndex("Master");
            if (master >= 0 && !AudioServer.IsBusMute(master))
            {
                AudioServer.SetBusMute(master, true);
                _mutedByHide = true;
            }
        }
        catch (Exception ex)
        {
            Log.Warn($"{LogTag} failed to mute audio while hiding: {ex.Message}");
        }
    }

    private static void RestoreAudioIfNeeded()
    {
        if (!_mutedByHide)
        {
            return;
        }

        try
        {
            var master = AudioServer.GetBusIndex("Master");
            if (master >= 0)
            {
                AudioServer.SetBusMute(master, false);
            }
        }
        catch (Exception ex)
        {
            Log.Warn($"{LogTag} failed to restore audio: {ex.Message}");
        }
        finally
        {
            _mutedByHide = false;
        }
    }

    public static void StartHotkeyListener()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        lock (Gate)
        {
            if (_hotkeyThread is { IsAlive: true })
            {
                return;
            }

            _hotkeyThread = new Thread(HotkeyThreadMain)
            {
                IsBackground = true,
                Name = "STS2RemoteHotkey"
            };
            _hotkeyThread.Start();
        }
    }

    public static void StopHotkeyListener()
    {
        Thread? thread;
        uint threadId;
        lock (Gate)
        {
            thread = _hotkeyThread;
            threadId = _hotkeyThreadId;
            _hotkeyThread = null;
            _hotkeyThreadId = 0;
        }

        if (thread is { IsAlive: true } && threadId != 0)
        {
            PostThreadMessage(threadId, WmQuit, IntPtr.Zero, IntPtr.Zero);
            if (thread != Thread.CurrentThread)
            {
                thread.Join(500);
            }
        }
    }

    private static void HotkeyThreadMain()
    {
        var threadId = GetCurrentThreadId();
        lock (Gate)
        {
            _hotkeyThreadId = threadId;
        }

        PeekMessage(out _, IntPtr.Zero, 0, 0, 0);
        if (!RegisterHotKey(IntPtr.Zero, HotkeyId, ModControl | ModAlt | ModNoRepeat, VkH))
        {
            var error = Marshal.GetLastWin32Error();
            Log.Warn($"{LogTag} could not register global hotkey {HotkeyText} (Win32 error {error}); window actions remain available through the API.");
            return;
        }

        try
        {
            while (true)
            {
                var result = GetMessage(out var msg, IntPtr.Zero, 0, 0);
                if (result <= 0)
                {
                    break;
                }
                if (msg.Message != WmHotkey || msg.WParam != new IntPtr(HotkeyId))
                {
                    continue;
                }

                try
                {
                    GameThread.RunAsync(
                        () =>
                        {
                            Toggle();
                            return true;
                        },
                        TimeSpan.FromSeconds(3),
                        "toggle_game_window").GetAwaiter().GetResult();
                }
                catch (Exception ex)
                {
                    Log.Warn($"{LogTag} hotkey {HotkeyText} toggle failed: {ex.Message}");
                }
            }
        }
        finally
        {
            UnregisterHotKey(IntPtr.Zero, HotkeyId);
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Msg
    {
        public IntPtr Hwnd;
        public uint Message;
        public IntPtr WParam;
        public IntPtr LParam;
        public uint Time;
        public int PtX;
        public int PtY;
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    private static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll")]
    private static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    [DllImport("user32.dll")]
    private static extern bool PeekMessage(out Msg lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);

    [DllImport("user32.dll")]
    private static extern int GetMessage(out Msg lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

    [DllImport("user32.dll")]
    private static extern bool PostThreadMessage(uint idThread, uint msg, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();
}