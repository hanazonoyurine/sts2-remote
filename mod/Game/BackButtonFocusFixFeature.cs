using System.Reflection;
using System.Reflection.Emit;
using Godot;
using HarmonyLib;
using MegaCrit.Sts2.Core.Logging;
using MegaCrit.Sts2.Core.Nodes.CommonUi;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;

namespace Sts2Remote.Game;

/// <summary>
/// 修正游戏 <see cref="NBackButton"/> 的两个输入恢复 bug：
/// 1. 原 <see cref="NBackButton.OnUnfocus"/> 把悬停结束后的 scale 补间目标写成了
///    <c>_hoverScale</c>(1.05)，导致返回键首次悬停放大后永远停留在放大状态；
///    这里用 Harmony transpiler 把该处字段加载替换为 <c>_downScale</c>(Vector2.One)，
///    其余 0.5s Expo Out 补间和描边淡出保持原样。
/// 2. 原 <c>OnPress</c> 会把 <c>_buttonImage.Modulate</c> 压暗并隐藏描边，但
///    <c>OnUnfocus</c> 只恢复缩放和描边；按住鼠标拖出按钮区域后松开时，由于
///    <c>MouseReleased</c> 不再发给按钮，<c>_isPressed</c> 和压暗状态会一直残留。
///    这里在 OnUnfocus 之后补回白色横幅并清掉按下状态，使移出即取消点击并恢复外观。
/// </summary>
internal static class BackButtonFocusFixFeature
{
    private const string LogPrefix = "[STS2Remote.BackButtonFix]";
    private const string HarmonyId = "sts2remote.backbuttonfocusfix";

    private static int _initialized;
    private static FieldInfo? _buttonImageField;
    private static FieldInfo? _isPressedField;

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
                Log.Warn($"{LogPrefix} NBackButton.OnUnfocus not found; hover/press restore fix unavailable.");
                return;
            }

            _buttonImageField = AccessTools.Field(typeof(NBackButton), "_buttonImage");
            _isPressedField = AccessTools.Field(typeof(NClickableControl), "_isPressed");
            if (_buttonImageField == null)
            {
                Log.Warn($"{LogPrefix} _buttonImage field not found; press visual restore disabled.");
            }
            if (_isPressedField == null)
            {
                Log.Warn($"{LogPrefix} _isPressed field not found; press state reset disabled.");
            }

            var harmony = new Harmony(HarmonyId);
            harmony.Patch(
                original,
                transpiler: new HarmonyMethod(typeof(BackButtonFocusFixFeature), nameof(Transpiler)),
                postfix: new HarmonyMethod(typeof(BackButtonFocusFixFeature), nameof(OnUnfocusPostfix)));
            Log.Info($"{LogPrefix} Patched NBackButton.OnUnfocus (scale + press restore)");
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

    private static void OnUnfocusPostfix(NBackButton __instance)
    {
        if (__instance == null)
        {
            return;
        }

        try
        {
            if (_buttonImageField?.GetValue(__instance) is Control buttonImage)
            {
                buttonImage.Modulate = Colors.White;
            }
            if (_isPressedField != null)
            {
                _isPressedField.SetValue(__instance, false);
            }
        }
        catch (Exception ex)
        {
            Log.Warn($"{LogPrefix} OnUnfocus postfix failed: {ex.Message}");
        }
    }
}