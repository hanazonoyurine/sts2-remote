using System.Threading;
using HarmonyLib;
using MegaCrit.Sts2.Core.Logging;
using MegaCrit.Sts2.Core.Nodes;

namespace Sts2Remote.Game;

/// <summary>
/// 记录游戏每次开始 FadeIn 的序号，并通过 /state 暴露给网页端。
/// 读档（主菜单继续、快速 SL 等）都会在 LoadRun 完成后调用 NTransition.FadeIn，
/// 网页端据此在画面刚就绪时立即揭幕，而不用等动作接口把整段过场和稳定判定都等完。
/// </summary>
internal static class TransitionSignal
{
    private const string LogPrefix = "[STS2Remote.TransitionSignal]";
    private const string HarmonyId = "sts2remote.transitionsignal";
    private static long _fadeInSeq;

    public static long FadeInSeq => Interlocked.Read(ref _fadeInSeq);

    public static void Initialize()
    {
        try
        {
            var fadeIn = AccessTools.Method(typeof(NTransition), nameof(NTransition.FadeIn));
            if (fadeIn == null)
            {
                Log.Warn($"{LogPrefix} NTransition.FadeIn not found; fade_in_seq will stay 0.");
                return;
            }

            var harmony = new Harmony(HarmonyId);
            harmony.Patch(fadeIn, prefix: new HarmonyMethod(typeof(TransitionSignal), nameof(OnFadeIn)));
            Log.Info($"{LogPrefix} Patched NTransition.FadeIn");
        }
        catch (Exception ex)
        {
            Log.Error($"{LogPrefix} Initialize failed: {ex}");
        }
    }

    private static void OnFadeIn()
    {
        Interlocked.Increment(ref _fadeInSeq);
    }
}