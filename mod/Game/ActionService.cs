using System.Text.Json;
using MegaCrit.Sts2.Core.Logging;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
    private const int IdempotencyCapacity = 32;
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static readonly object CacheGate = new();
    private static readonly Dictionary<string, IdempotentEntry> IdempotentResponses = new(StringComparer.Ordinal);
    private static readonly Queue<string> IdempotentOrder = new();

    private sealed record IdempotentEntry(string Action, string ResponseJson);
    private static long _lastActivityTicksUtc;

    public static bool HasRecentActivity(TimeSpan window)
    {
        var ticks = Interlocked.Read(ref _lastActivityTicksUtc);
        if (ticks == 0)
        {
            return false;
        }
        return DateTime.UtcNow - new DateTime(ticks, DateTimeKind.Utc) < window;
    }

    private static void TouchActivity()
    {
        Interlocked.Exchange(ref _lastActivityTicksUtc, DateTime.UtcNow.Ticks);
    }

    public static async Task<Dictionary<string, object?>> ExecuteAsync(ActionRequest request)
    {
        var actionName = request.Action?.Trim();
        if (string.IsNullOrWhiteSpace(actionName))
        {
            throw new ApiException(400, "invalid_request", "action is required.");
        }

        var requestId = string.IsNullOrWhiteSpace(request.ClientRequestId) ? null : request.ClientRequestId.Trim();
        if (requestId != null && TryGetCached(requestId, actionName, out var cached))
        {
            return cached;
        }

        if (!await Gate.WaitAsync(TimeSpan.FromSeconds(20)).ConfigureAwait(false))
        {
            throw new ApiException(409, "busy", "Another action is still running.", new { action = actionName }, retryable: true);
        }

        try
        {
            if (requestId != null && TryGetCached(requestId, actionName, out cached))
            {
                return cached;
            }

            var response = await GameThread.RunTaskAsync(
                () => ExecuteOnGameThreadAsync(request, actionName, requestId),
                TimeSpan.FromSeconds(10),
                actionName).ConfigureAwait(false);

            if (requestId != null)
            {
                Remember(requestId, actionName, response);
            }

            return response;
        }
        finally
        {
            Gate.Release();
        }
    }

    private static async Task<Dictionary<string, object?>> ExecuteOnGameThreadAsync(
        ActionRequest request,
        string actionName,
        string? requestId)
    {
        // 这里必须保留 Godot 同步上下文：DispatchAsync 内部有异步等待（如结束回合的 600ms、
        // 转场/发牌等待），若使用 ConfigureAwait(false)，后续 BuildState 会落到 ThreadPool。
        // 状态构建里会遍历卡牌并调用 LocManager.SmartFormat / 卡牌预览与节点读取，
        // 这些对象不是线程安全的，和游戏主线程并发会导致 SmartFormat 状态损坏，
        // 进而在敌人回合清手牌等 UI 更新时抛异常并终止战斗回合循环。
        var outcome = await DispatchAsync(actionName, request);
        // 双保险：即使以后某个动作内部意外脱离了主线程，状态构建也强制回到游戏主线程执行。
        var state = await GameThread.RunAsync(
            () => GameStateReader.BuildState(false),
            TimeSpan.FromSeconds(5),
            "build-state");
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["action"] = actionName,
            ["status"] = outcome.Status,
            ["stable"] = outcome.Stable,
            ["message"] = outcome.Message,
            ["client_request_id"] = requestId,
            ["state"] = state
        };
    }

    private static Task<ActionOutcome> DispatchAsync(string actionName, ActionRequest request)
    {
        return actionName switch
        {
            "open_shop_inventory" => ExecuteOpenShopInventoryAsync(),
            "open_pause_menu" => ExecuteOpenPauseMenuAsync(),
            "close_pause_menu" => ExecuteClosePauseMenuAsync(),
            "close_shop_inventory" => ExecuteCloseShopInventoryAsync(),
            "buy_card" => ExecuteBuyCardAsync(request),
            "buy_relic" => ExecuteBuyRelicAsync(request),
            "buy_potion" => ExecuteBuyPotionAsync(request),
            "buy_blitz_entry" => ExecuteBuyBlitzEntryAsync(request),
            "remove_card_at_shop" => ExecuteRemoveCardAtShopAsync(),
            "proceed" => ExecuteProceedAsync(),
            "save_and_quit" => ExecuteSaveAndQuitAsync(),
            "quick_sl" => ExecuteQuickSlAsync(request),
            "hide_game_window" => ExecuteSetGameWindowHiddenAsync(true),
            "show_game_window" => ExecuteSetGameWindowHiddenAsync(false),
            "toggle_game_window" => ExecuteToggleGameWindowAsync(),
            "continue_run" => ExecuteContinueRunAsync(request),
            "abandon_run" => ExecuteAbandonRunAsync(),
            "open_singleplayer_menu" => ExecuteOpenSingleplayerMenuAsync(),
            "choose_singleplayer_mode" => ExecuteChooseSingleplayerModeAsync(request),
            "open_character_select" => ExecuteOpenCharacterSelectAsync(request),
            "select_character" => ExecuteSelectCharacterAsync(request),
            "embark" => ExecuteEmbarkAsync(),
            "unready" => ExecuteUnreadyAsync(),
            "increase_ascension" => ExecuteIncreaseAscensionAsync(),
            "decrease_ascension" => ExecuteDecreaseAscensionAsync(),
            "close_main_menu_submenu" => ExecuteCloseMainMenuSubmenuAsync(),
            "open_timeline" => ExecuteOpenTimelineAsync(),
            "choose_timeline_epoch" => ExecuteChooseTimelineEpochAsync(request),
            "confirm_timeline_overlay" => ExecuteConfirmTimelineOverlayAsync(),
            "confirm_unlock" => ExecuteConfirmUnlockAsync(),
            "crystal_set_tool" => ExecuteCrystalSetToolAsync(request),
            "crystal_clear_cell" => ExecuteCrystalClearCellAsync(request),
            "choose_bundle" => ExecuteChooseBundleAsync(request),
            "confirm_bundle" => ExecuteConfirmBundleAsync(),
            "choose_capstone_option" => ExecuteChooseCapstoneOptionAsync(request),
            "switch_profile" => ExecuteSwitchProfileAsync(request),
            "continue_game_over" => ExecuteContinueGameOverAsync(),
            "dismiss_game_over_wait" => ExecuteDismissGameOverWaitAsync(),
            "return_to_main_menu" => ExecuteReturnToMainMenuAsync(),
            "confirm_modal" => ExecuteConfirmModalAsync(),
            "dismiss_modal" => ExecuteDismissModalAsync(),
            "choose_map_node" => ExecuteChooseMapNodeAsync(request),
            "play_card" => ExecutePlayCardAsync(request),
            "end_turn" => ExecuteEndTurnAsync(),
            "use_potion" => ExecuteUsePotionAsync(request),
            "discard_potion" => ExecuteDiscardPotionAsync(request),
            "choose_rest_option" => ExecuteChooseRestOptionAsync(request),
            "choose_event_option" => ExecuteChooseEventOptionAsync(request),
            "claim_reward" => ExecuteClaimRewardAsync(request),
            "choose_reward_card" => ExecuteChooseRewardCardAsync(request),
            "skip_reward_cards" => ExecuteSkipRewardCardsAsync(),
            "skip_rewards" => ExecuteSkipRewardsAsync(),
            "collect_rewards_and_proceed" => ExecuteCollectRewardsAndProceedAsync(),
            "resolve_rewards" => ExecuteResolveRewardsAsync(request),
            "choose_reward_alternative" => ExecuteChooseRewardAlternativeAsync(request),
            "select_deck_card" => ExecuteSelectDeckCardAsync(request),
            "select_hand_card" => ExecuteSelectHandCardAsync(request),
            "confirm_selection" => ExecuteConfirmSelectionAsync(),
            "skip_selection" => ExecuteSkipSelectionAsync(),
            "cancel_selection" => ExecuteCancelSelectionAsync(),
            "cancel_preview" => ExecuteCancelPreviewAsync(),
            "close_cards_view" => ExecuteCloseCardsViewAsync(),
            "undo_end_turn" => ExecuteUndoEndTurnAsync(),
            "open_chest" => ExecuteOpenChestAsync(),
            "choose_treasure_relic" => ExecuteChooseTreasureRelicAsync(request),
            "choose_relic_option" => ExecuteChooseRelicOptionAsync(request),
            _ => Task.FromException<ActionOutcome>(new ApiException(409, "invalid_action", "Action is not supported yet.", new { action = actionName }))
        };
    }

    private static bool TryGetCached(string requestId, string actionName, out Dictionary<string, object?> response)
    {
        lock (CacheGate)
        {
            if (!IdempotentResponses.TryGetValue(requestId, out var entry))
            {
                response = null!;
                return false;
            }

            if (!string.Equals(entry.Action, actionName, StringComparison.Ordinal))
            {
                throw new ApiException(409, "idempotency_conflict", "client_request_id was already used for a different action.", new
                {
                    client_request_id = requestId,
                    original_action = entry.Action,
                    requested_action = actionName
                });
            }

            response = JsonSerializer.Deserialize<Dictionary<string, object?>>(entry.ResponseJson) ?? new Dictionary<string, object?>();
            return true;
        }
    }

    private static void Remember(string requestId, string actionName, Dictionary<string, object?> response)
    {
        lock (CacheGate)
        {
            if (IdempotentResponses.ContainsKey(requestId))
            {
                return;
            }

            IdempotentResponses[requestId] = new IdempotentEntry(actionName, JsonSerializer.Serialize(response));
            IdempotentOrder.Enqueue(requestId);
            while (IdempotentOrder.Count > IdempotencyCapacity && IdempotentOrder.TryDequeue(out var oldest))
            {
                IdempotentResponses.Remove(oldest);
            }
        }
    }

    private static void RequireIndex(ActionRequest request, string actionName)
    {
        if (request.OptionIndex == null)
        {
            throw new ApiException(400, "invalid_request", $"{actionName} requires option_index.", new { action = actionName });
        }
    }

    private static async Task<bool> WaitForConditionAsync(Func<bool> condition, TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < deadline)
        {
            if (condition())
            {
                return true;
            }
            await GameThread.WaitForFrameAsync();
        }
        return condition();
    }

    private static void ObserveBackgroundTask(Task task, string label)
    {
        _ = task.ContinueWith(t =>
        {
            if (t.IsFaulted)
            {
                Log.Warn($"[{ModInfo.Id}] background action '{label}' faulted: {t.Exception?.GetBaseException().Message}");
            }
        }, TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously);
    }
}