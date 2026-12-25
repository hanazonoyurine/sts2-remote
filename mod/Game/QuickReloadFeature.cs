using System.Threading;
using Godot;
using HarmonyLib;
using MegaCrit.Sts2.addons.mega_text;
using MegaCrit.Sts2.Core.Logging;
using MegaCrit.Sts2.Core.Multiplayer;
using MegaCrit.Sts2.Core.Multiplayer.Game;
using MegaCrit.Sts2.Core.Nodes;
using MegaCrit.Sts2.Core.Nodes.Audio;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;
using MegaCrit.Sts2.Core.Nodes.Screens.PauseMenu;
using MegaCrit.Sts2.Core.Runs;
using MegaCrit.Sts2.Core.Saves;

namespace Sts2Remote.Game;

internal readonly record struct QuickReloadResult(bool Ok, bool Busy, string Message);

/// <summary>
/// 快速 SL：在暂停菜单（继续 / 设置 / 百科大全 / 放弃 / 保存并退出 所在界面）末尾追加一个
/// 「快速 SL」按钮，点击后直接重新读取 current_run.save 并把对局恢复到存档时的状态
/// （等价于 Save &amp; Quit 后从主菜单 Continue，但不用回主菜单）。
///
/// 实现方式：
/// 1. Harmony postfix 挂在 <see cref="NPauseMenu._Ready"/> 上，对局中复制「保存并退出」按钮
///    （NPauseMenuButton，不带原按钮的信号连接）追加到 %ButtonContainer 末尾，并重排焦点导航。
/// 2. 点击后按主菜单 Continue 的同一套流程读档：
///    等自动存档落盘 → LoadRunSave → RunState.FromSerializable → FadeOut →
///    RunManager.CleanUp（只清内存，不再写档）→ SetUpSavedSingleplayer →
///    ReactionContainer.InitializeNetworking → NGame.LoadRun → FadeIn。
/// 只对单人局开放（多人局不注入按钮）。
/// </summary>
internal static class QuickReloadFeature
{
    private const string LogPrefix = "[STS2Remote.QuickReload]";
    private const string HarmonyId = "sts2remote.quicksl";

    private const string ButtonName = "QuickReload";
    private const string ButtonText = "快速 SL";

    private static int _reloading;

    public static void Initialize()
    {
        try
        {
            var original = AccessTools.Method(typeof(NPauseMenu), "_Ready");
            if (original == null)
            {
                Log.Warn($"{LogPrefix} NPauseMenu._Ready not found; quick SL button unavailable.");
                return;
            }

            var harmony = new Harmony(HarmonyId);
            harmony.Patch(original, postfix: new HarmonyMethod(typeof(QuickReloadFeature), nameof(OnPauseMenuReady)));
            Log.Info($"{LogPrefix} Patched NPauseMenu._Ready");
        }
        catch (Exception ex)
        {
            Log.Error($"{LogPrefix} Initialize failed: {ex}");
        }
    }

    private static void OnPauseMenuReady(NPauseMenu __instance)
    {
        try
        {
            Inject(__instance);
        }
        catch (Exception ex)
        {
            Log.Error($"{LogPrefix} Inject failed: {ex}");
        }
    }

    private static void Inject(NPauseMenu menu)
    {
        var run = RunManager.Instance;
        if (run == null || !run.IsInProgress || run.HasRunEnded)
        {
            return;
        }

        if (run.NetService == null || run.NetService.Type != NetGameType.Singleplayer)
        {
            return;
        }

        var container = menu.GetNodeOrNull<Control>("%ButtonContainer");
        if (container == null)
        {
            Log.Warn($"{LogPrefix} Pause menu %ButtonContainer not found; quick SL button unavailable.");
            return;
        }

        if (container.HasNode(ButtonName))
        {
            return;
        }

        var template = container.GetNodeOrNull<NPauseMenuButton>("SaveAndQuit");
        if (template == null)
        {
            Log.Warn($"{LogPrefix} SaveAndQuit button template not found; quick SL button unavailable.");
            return;
        }

        // 复制「保存并退出」按钮，但不复制信号连接（默认 flags=15 含 DuplicateFlags.Signals=1，
        // 否则复制品也会连到原按钮的 OnSaveAndQuitButtonPressed）。保留 Groups|Scripts|UseInstantiation = 14。
        if (template.Duplicate(14) is not NPauseMenuButton button)
        {
            Log.Warn($"{LogPrefix} Cloned quick SL button lost NPauseMenuButton script.");
            return;
        }

        button.Name = ButtonName;
        button.Visible = true;
        ClearUniqueNames(button);
        container.AddChild(button); // 入树即触发 NPauseMenuButton._Ready

        if (button.GetNodeOrNull<MegaLabel>("Label") is { } buttonLabel)
        {
            buttonLabel.SetTextAutoSize(ButtonText);
        }

        button.Connect(NClickableControl.SignalName.Released, Callable.From<NButton>(OnReloadPressed));

        // NPauseMenu._Ready 按固定 6 个按钮排过焦点导航；新增按钮后按可见按钮重新排一遍
        // （单人局里 Disconnect 是隐藏的，不参与导航）。
        var chain = new List<Control>();
        foreach (var child in container.GetChildren())
        {
            if (child is NPauseMenuButton visibleButton && visibleButton.Visible)
            {
                chain.Add(visibleButton);
            }
        }

        for (int i = 0; i < chain.Count; i++)
        {
            var current = chain[i];
            current.FocusNeighborLeft = current.GetPath();
            current.FocusNeighborRight = current.GetPath();
            current.FocusNeighborTop = (i > 0 ? chain[i - 1] : chain[^1]).GetPath();
            current.FocusNeighborBottom = (i < chain.Count - 1 ? chain[i + 1] : chain[0]).GetPath();
        }

        Log.Info($"{LogPrefix} Quick SL button injected into pause menu.");
    }

    private static void ClearUniqueNames(Node root)
    {
        var stack = new Stack<Node>();
        stack.Push(root);
        while (stack.Count > 0)
        {
            var node = stack.Pop();
            node.UniqueNameInOwner = false;
            foreach (var child in node.GetChildren())
            {
                stack.Push(child);
            }
        }
    }

    private static void OnReloadPressed(NButton button)
    {
        if (Interlocked.CompareExchange(ref _reloading, 1, 0) != 0)
        {
            return;
        }

        try
        {
            button.Disable();
        }
        catch (Exception ex)
        {
            Log.Warn($"{LogPrefix} Failed to disable button: {ex.Message}");
        }

        _ = ReloadAsync(button);
    }

    private static async Task ReloadAsync(NButton button)
    {
        try
        {
            await QuickReloadCoreAsync("pause menu button");
        }
        finally
        {
            Interlocked.Exchange(ref _reloading, 0);
            try
            {
                if (GodotObject.IsInstanceValid(button) && button.IsInsideTree() && !button.IsEnabled)
                {
                    button.Enable();
                }
            }
            catch (Exception ex)
            {
                Log.Warn($"{LogPrefix} Failed to re-enable button: {ex.Message}");
            }
        }
    }

    /// <summary>
    /// API entry point for the web quick-load button: runs the same in-place reload as the pause
    /// menu's 「快速 SL」 button.
    /// </summary>
    internal static async Task<QuickReloadResult> TryQuickReloadAsync(string source)
    {
        if (Interlocked.CompareExchange(ref _reloading, 1, 0) != 0)
        {
            return new QuickReloadResult(false, true, "A quick SL reload is already running.");
        }

        try
        {
            Log.Info($"{LogPrefix} Quick SL requested via {source}.");
            return await QuickReloadCoreAsync(source);
        }
        finally
        {
            Interlocked.Exchange(ref _reloading, 0);
        }
    }

    private static async Task<QuickReloadResult> QuickReloadCoreAsync(string source)
    {
        var run = RunManager.Instance;
        var game = NGame.Instance;
        try
        {
            if (run == null || !run.IsInProgress || game == null)
            {
                Log.Warn($"{LogPrefix} Not in a run; ignoring quick SL request from {source}.");
                return new QuickReloadResult(false, false, "Not in a run.");
            }

            // 1) 等可能还在进行的自动存档任务落盘，保证读到的就是最新存档。
            var save = SaveManager.Instance;
            var pendingSave = save.CurrentRunSaveTask;
            if (pendingSave != null)
            {
                try
                {
                    await pendingSave;
                }
                catch (Exception ex)
                {
                    Log.Warn($"{LogPrefix} Pending run save task failed: {ex.Message}");
                }
            }

            // 2) 读档并反序列化（先做完再动当前对局，失败就原样返回）。
            ReadSaveResult<SerializableRun> read = save.LoadRunSave();
            if (!read.Success || read.SaveData == null)
            {
                var readError = $"Cannot read run save (status={read.Status}, error={read.ErrorMessage}).";
                Log.Error($"{LogPrefix} Quick SL aborted: {readError}");
                return new QuickReloadResult(false, false, readError);
            }

            SerializableRun saved = read.SaveData;
            RunState newState = RunState.FromSerializable(saved);
            Log.Info($"{LogPrefix} Quick SL: reloading run (reloads -> {saved.NumReloads + 1}, preFinishedRoom={saved.PreFinishedRoom != null}).");

            // 3) 角色专用黑屏过渡（与主菜单 Continue 相同：传当前角色的 CharacterSelectTransitionPath）。
            var transitionPath = newState.Players.FirstOrDefault()?.Character?.CharacterSelectTransitionPath;
            if (!string.IsNullOrEmpty(transitionPath))
            {
                await game.Transition.FadeOut(0.8f, transitionPath);
            }
            else
            {
                await game.Transition.FadeOut(0.8f);
            }

            // 4) 只清内存里的对局状态；CleanUp 内部 ShouldSave=false，不会再覆盖存档。
            NRunMusicController.Instance?.StopMusic();
            run.CleanUp();
            run.IsPaused = false;

            // 5) 与主菜单 Continue 完全一致的读档流程。
            await run.SetUpSavedSingleplayer(newState, saved);
            game.ReactionContainer.InitializeNetworking(new NetSingleplayerGameService());
            await game.LoadRun(newState, saved.PreFinishedRoom);
            await game.Transition.FadeIn();

            Log.Info($"{LogPrefix} Quick SL complete.");
            return new QuickReloadResult(true, false, "Action completed.");
        }
        catch (Exception ex)
        {
            Log.Error($"{LogPrefix} Quick SL failed: {ex}");
            try
            {
                var fallbackGame = NGame.Instance;
                if (fallbackGame != null && fallbackGame.Transition.InTransition)
                {
                    await fallbackGame.Transition.FadeIn();
                }
            }
            catch (Exception fadeEx)
            {
                Log.Warn($"{LogPrefix} Failed to fade back in after error: {fadeEx.Message}");
            }

            return new QuickReloadResult(false, false, $"Quick SL failed: {ex.Message}");
        }
    }
}