using System.Reflection;
using System.Reflection.Emit;
using Godot;
using HarmonyLib;
using MegaCrit.Sts2.Core.Logging;
using MegaCrit.Sts2.Core.Nodes.CommonUi;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;

namespace Sts2Remote.Game;

/// <summary>
/// 修正游戏 <see cref="NBackButton"/> 的输入恢复 bug：
/// 1. 原 <see cref="NBackButton.OnUnfocus"/> 把悬停结束后的 scale 补间目标写成了
///    <c>_hoverScale</c>(1.05)，导致返回键首次悬停放大后永远停留在放大状态；
///    这里用 Harmony transpiler 把该处字段加载替换为 <c>_downScale</c>(Vector2.One)，
///    其余 0.5s Expo Out 补间和描边淡出保持原样。
/// 2. 原 <c>OnPress</c> 会把 <c>_buttonImage.Modulate</c> 压暗并隐藏描边，但
///    <c>OnUnfocus</c> 只恢复缩放和描边；按住鼠标拖出按钮区域后松开时，由于
///    <c>MouseReleased</c> 不再发给按钮，<c>_isPressed</c> 和压暗状态会一直残留。
///    这里在 OnUnfocus 后先恢复白色横幅与回缩视觉，但保留 <c>_isPressed</c>：
///    若左键仍按住并移回按钮，OnFocus 前缀会跳过悬停态、重新播放按下视觉，
///    使松开时仍能正常触发返回；若已在区域外松开再移回，则清掉残留的按下状态。
/// </summary>
internal static class BackButtonFocusFixFeature
{
    private const string LogPrefix = "[STS2Remote.BackButtonFix]";
    private const string HarmonyId = "sts2remote.backbuttonfocusfix";

    private static int _initialized;
    private static FieldInfo? _buttonImageField;
    private static FieldInfo? _outlineField;
    private static FieldInfo? _hoverTweenField;
    private static FieldInfo? _downColorField;
    private static FieldInfo? _outlineTransparentColorField;
    private static FieldInfo? _downScaleField;
    private static FieldInfo? _isPressedField;
    private static FieldInfo? _isHoveredField;

    public static void Initialize()
    {
        if (Interlocked.Exchange(ref _initialized, 1) != 0)
        {
            return;
        }

        try
        {
            var onUnfocus = AccessTools.Method(typeof(NBackButton), "OnUnfocus");
            if (onUnfocus == null)
            {
                Log.Warn($"{LogPrefix} NBackButton.OnUnfocus not found; hover/press restore fix unavailable.");
                return;
            }

            _buttonImageField = AccessTools.Field(typeof(NBackButton), "_buttonImage");
            _outlineField = AccessTools.Field(typeof(NBackButton), "_outline");
            _hoverTweenField = AccessTools.Field(typeof(NBackButton), "_hoverTween");
            _downColorField = AccessTools.Field(typeof(NBackButton), "_downColor");
            _outlineTransparentColorField = AccessTools.Field(typeof(NBackButton), "_outlineTransparentColor");
            _downScaleField = AccessTools.Field(typeof(NBackButton), "_downScale");
            _isPressedField = AccessTools.Field(typeof(NClickableControl), "_isPressed");
            _isHoveredField = AccessTools.Field(typeof(NClickableControl), "_isHovered");

            if (_buttonImageField == null)
            {
                Log.Warn($"{LogPrefix} _buttonImage field not found; press visual restore disabled.");
            }
            if (_isPressedField == null)
            {
                Log.Warn($"{LogPrefix} _isPressed field not found; press state tracking disabled.");
            }

            var harmony = new Harmony(HarmonyId);
            harmony.Patch(
                onUnfocus,
                transpiler: new HarmonyMethod(typeof(BackButtonFocusFixFeature), nameof(Transpiler)),
                postfix: new HarmonyMethod(typeof(BackButtonFocusFixFeature), nameof(OnUnfocusPostfix)));

            var onFocus = AccessTools.Method(typeof(NBackButton), "OnFocus");
            if (onFocus != null)
            {
                harmony.Patch(
                    onFocus,
                    prefix: new HarmonyMethod(typeof(BackButtonFocusFixFeature), nameof(OnFocusPrefix)));
                Log.Info($"{LogPrefix} Patched NBackButton.OnUnfocus + OnFocus (scale + press drag restore)");
            }
            else
            {
                Log.Warn($"{LogPrefix} NBackButton.OnFocus not found; drag-back pressed visual unavailable.");
                Log.Info($"{LogPrefix} Patched NBackButton.OnUnfocus (scale + press release restore)");
            }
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
            RestoreUnpressedVisual(__instance);
        }
        catch (Exception ex)
        {
            Log.Warn($"{LogPrefix} OnUnfocus postfix failed: {ex.Message}");
        }
    }

    /// <summary>
    /// 左键按住拖出按钮后移回：跳过原版悬停放大与悬停音效，恢复按下视觉并保留
    /// <c>_isPressed</c>，这样在按钮内松开仍会触发一次正常点击。
    /// 若鼠标已在区域外松开后移回，则清掉残留的按下状态，按普通悬停处理。
    /// </summary>
    private static bool OnFocusPrefix(NBackButton __instance)
    {
        if (__instance == null || _isPressedField == null || _isHoveredField == null)
        {
            return true;
        }

        try
        {
            if (_isPressedField.GetValue(__instance) is not true)
            {
                return true;
            }
            if (_isHoveredField.GetValue(__instance) is not true)
            {
                return true;
            }

            if (!Input.IsMouseButtonPressed(MouseButton.Left))
            {
                _isPressedField.SetValue(__instance, false);
                RestoreUnpressedVisual(__instance);
                return true;
            }

            ApplyPressedVisual(__instance);
            return false;
        }
        catch (Exception ex)
        {
            Log.Warn($"{LogPrefix} OnFocus prefix failed: {ex.Message}");
            return true;
        }
    }

    private static void RestoreUnpressedVisual(NBackButton instance)
    {
        if (_buttonImageField?.GetValue(instance) is Control buttonImage)
        {
            buttonImage.Modulate = Colors.White;
        }
    }

    private static void ApplyPressedVisual(NBackButton instance)
    {
        if (_hoverTweenField?.GetValue(instance) is Tween hoverTween)
        {
            hoverTween.Kill();
        }

        var tween = instance.CreateTween().SetParallel();
        _hoverTweenField?.SetValue(instance, tween);

        var downScale = _downScaleField?.GetValue(null) is Vector2 scale ? scale : Vector2.One;
        tween.TweenProperty(instance, "scale", downScale, 0.25)
            .SetTrans(Tween.TransitionType.Expo)
            .SetEase(Tween.EaseType.Out);

        if (_buttonImageField?.GetValue(instance) is Control buttonImage)
        {
            var downColor = _downColorField?.GetValue(instance) is Color color ? color : Colors.Gray;
            tween.TweenProperty(buttonImage, "modulate", downColor, 0.25)
                .SetTrans(Tween.TransitionType.Cubic)
                .SetEase(Tween.EaseType.Out);
        }

        if (_outlineField?.GetValue(instance) is Control outline)
        {
            var transparent = _outlineTransparentColorField?.GetValue(instance) is Color color ? color : Colors.Transparent;
            tween.TweenProperty(outline, "modulate", transparent, 0.25)
                .SetTrans(Tween.TransitionType.Cubic)
                .SetEase(Tween.EaseType.Out);
        }
    }
}