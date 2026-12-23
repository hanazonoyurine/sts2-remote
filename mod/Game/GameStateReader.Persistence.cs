using Godot;
using MegaCrit.Sts2.Core.Multiplayer.Game;
using MegaCrit.Sts2.Core.Nodes;
using MegaCrit.Sts2.Core.Nodes.Debug.Multiplayer;
using MegaCrit.Sts2.Core.Nodes.Screens.GameOverScreen;
using MegaCrit.Sts2.Core.Nodes.Screens.MainMenu;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Runs;

namespace Sts2Remote.Game;

internal static partial class GameStateReader
{
    public static bool CanSaveAndQuit(IScreenContext? currentScreen, RunState? runState)
    {
        if (currentScreen == null || runState == null)
        {
            return false;
        }

        var game = NGame.Instance;
        if (game == null || !GodotObject.IsInstanceValid(game))
        {
            return false;
        }

        var runManager = RunManager.Instance;
        if (runManager == null || !runManager.IsInProgress || runManager.HasRunEnded)
        {
            return false;
        }

        if (runManager.NetService != null && runManager.NetService.Type.IsMultiplayer())
        {
            return false;
        }

        if (currentScreen is NMainMenu or NGameOverScreen or NMultiplayerTest)
        {
            return false;
        }

        var resolved = ResolveScreen(currentScreen);
        return resolved is not ("MAIN_MENU" or "GAME_OVER" or "UNKNOWN");
    }

    public static bool CanQuickSl(IScreenContext? currentScreen, RunState? runState)
    {
        if (!CanSaveAndQuit(currentScreen, runState))
        {
            return false;
        }

        var runManager = RunManager.Instance;
        return runManager != null
            && runManager.IsInProgress
            && !runManager.HasRunEnded
            && runManager.NetService != null
            && !runManager.NetService.Type.IsMultiplayer();
    }
}