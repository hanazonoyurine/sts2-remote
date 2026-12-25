using MegaCrit.Sts2.Core.Logging;
using MegaCrit.Sts2.Core.Modding;
using Sts2Remote.Core;
using Sts2Remote.Game;
using Sts2Remote.Http;

namespace Sts2Remote;

[ModInitializer(nameof(Initialize))]
public static class ModEntry
{
    private const string LogTag = "[STS2Remote]";
    private static int _hooked;

    public static void Initialize()
    {
        try
        {
            Log.Info($"{LogTag} initializing v{ModInfo.Version}");
            RegisterLifecycleHooks();
            GameThread.Capture();
            BackButtonFocusFixFeature.Initialize();
            TransitionSignal.Initialize();
            QuickReloadFeature.Initialize();
            WindowVisibilityService.StartHotkeyListener();

            if (ApiServer.Instance.Start())
            {
                Log.Info($"{LogTag} listening on http://127.0.0.1:{ModInfo.DefaultPort}/");
            }
            else
            {
                Log.Warn($"{LogTag} local API did not start; see earlier log lines");
            }
        }
        catch (Exception ex)
        {
            Log.Error($"{LogTag} initialization failed: {ex}");
        }
    }

    private static void RegisterLifecycleHooks()
    {
        if (Interlocked.Exchange(ref _hooked, 1) != 0)
        {
            return;
        }

        AppDomain.CurrentDomain.ProcessExit += (_, _) => Shutdown();
        AppDomain.CurrentDomain.DomainUnload += (_, _) => Shutdown();
    }

    private static void Shutdown()
    {
        try
        {
            WindowVisibilityService.StopHotkeyListener();
            ApiServer.Instance.Stop();
        }
        catch (Exception ex)
        {
            Log.Warn($"{LogTag} shutdown warning: {ex.Message}");
        }
    }
}