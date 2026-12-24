using System.Reflection.Emit;
using HarmonyLib;
using MegaCrit.Sts2.Core.Logging;
using MegaCrit.Sts2.Core.Nodes.CommonUi;

namespace Sts2Remote.Game;

/// <summary>
/// 修正游戏 <see cref="NBackButton.OnUnfocus"/> 的缩放目标 bug：
/// 原实现悬停结束时把 scale 补间目标写成了 <c>_hoverScale</c>(1.05)，
/// 导致返回键首次悬停放大后永远停留在放大状态、移出/再次悬停都没有回缩动画。
/// 这里用 Harmony transpiler 把 OnUnfocus 内的 <c>_hoverScale</c> 字段加载替换为
/// <c>_downScale</c>(Vector2.One)，其余 0.5s Expo Out 补间和描边淡出保持原样。
/// </summary>
internal static class BackButtonFocusFixFeature
{
    private const string LogPrefix = "[STS2Remote.BackButtonFix]";
    private const string HarmonyId = "sts2remote.backbuttonfocusfix";

    private static int _initialized;

    public static void Initialize()
    {
        if (Interlocked.Exchange(ref _initialized, 1) != 0)
        {
            return;
        }

        try
        {
            var original = AccessTools.Method(typeof(NBackButton), "OnUnfocus");
            if (original == null)
            {
                Log.Warn($"{LogPrefix} NBackButton.OnUnfocus not found; hover shrink fix unavailable.");
                return;
            }

            var harmony = new Harmony(HarmonyId);
            harmony.Patch(original, transpiler: new HarmonyMethod(typeof(BackButtonFocusFixFeature), nameof(Transpiler)));
            Log.Info($"{LogPrefix} Patched NBackButton.OnUnfocus");
        }
        catch (Exception ex)
        {
            Log.Error($"{LogPrefix} Initialize failed: {ex}");
        }
    }

    private static IEnumerable<CodeInstruction> Transpiler(IEnumerable<CodeInstruction> instructions)
    {
        var hoverScale = AccessTools.Field(typeof(NBackButton), "_hoverScale");
        var downScale = AccessTools.Field(typeof(NBackButton), "_downScale");
        if (hoverScale == null || downScale == null)
        {
            Log.Warn($"{LogPrefix} _hoverScale/_downScale fields not found; OnUnfocus left unchanged.");
            return instructions;
        }

        var result = new List<CodeInstruction>();
        var replaced = false;
        foreach (var instruction in instructions)
        {
            if ((instruction.opcode == OpCodes.Ldsfld || instruction.opcode == OpCodes.Ldsflda)
                && Equals(instruction.operand, hoverScale))
            {
                result.Add(new CodeInstruction(OpCodes.Ldsfld, downScale).WithLabels(instruction.labels).WithBlocks(instruction.blocks));
                replaced = true;
                continue;
            }

            result.Add(instruction);
        }

        if (!replaced)
        {
            Log.Warn($"{LogPrefix} OnUnfocus did not reference _hoverScale; patch emitted no change.");
        }

        return result;
    }
}