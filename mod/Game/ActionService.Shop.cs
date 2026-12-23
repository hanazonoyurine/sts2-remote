using MegaCrit.Sts2.Core.Entities.Merchant;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Nodes.Rooms;
using MegaCrit.Sts2.Core.Nodes.Screens.CardSelection;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Nodes.Screens.Shops;
using MegaCrit.Sts2.Core.Runs;

namespace Sts2Remote.Game;

internal static partial class ActionService
{
    private static async Task<ActionOutcome> ExecuteOpenShopInventoryAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        if (!GameStateReader.CanOpenShopInventory(currentScreen) || currentScreen is not NMerchantRoom room)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "open_shop_inventory",
                screen = GameStateReader.ResolveScreen(currentScreen)
            });
        }

        room.OpenInventory();
        var stable = await WaitForConditionAsync(
            () => GameStateReader.GetShopInventoryScreen(ActiveScreenContext.Instance.GetCurrentScreen())?.IsOpen == true,
            TimeSpan.FromSeconds(5));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> ExecuteCloseShopInventoryAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        if (currentScreen is not NMerchantInventory inventoryScreen || !inventoryScreen.IsOpen)
        {
            throw new ApiException(409, "invalid_action", "Action is not available in the current state.", new
            {
                action = "close_shop_inventory",
                screen = GameStateReader.ResolveScreen(currentScreen)
            });
        }

        inventoryScreen.Close();
        var stable = await WaitForConditionAsync(
            () => GameStateReader.GetShopInventoryScreen(ActiveScreenContext.Instance.GetCurrentScreen())?.IsOpen != true,
            TimeSpan.FromSeconds(5));
        return stable ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static void RequireShopInventory(MerchantInventory? inventory, string actionName, string screen)
    {
        if (inventory == null)
        {
            throw new ApiException(503, "state_unavailable", "Shop inventory is unavailable.", new
            {
                action = actionName,
                screen
            }, retryable: true);
        }
    }

    
    private static async Task<ActionOutcome> ExecuteBuyCardAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        RequireIndex(request, "buy_card");
        if (currentScreen is not NMerchantInventory)
        {
            throw new ApiException(409, "invalid_action", "The shop shelf is not open.", new { action = "buy_card", screen });
        }

        var inventory = GameStateReader.GetLocalShopInventory(currentScreen);
        RequireShopInventory(inventory, "buy_card", screen);
        var entries = inventory!.CardEntries.ToList();
        var index = request.OptionIndex!.Value;
        if (index < 0 || index >= entries.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "buy_card",
                option_index = index,
                option_count = entries.Count
            });
        }

        var entry = entries[index];
        if (!entry.IsStocked || !entry.EnoughGold)
        {
            throw new ApiException(409, "invalid_target", "The selected card cannot be purchased.", new
            {
                action = "buy_card",
                option_index = index
            });
        }

        var player = inventory.Player;
        var previousGold = player.Gold;
        var previousCardId = entry.CreationResult?.Card.Id.Entry;
        var task = RunManager.Instance.MerchantSynchronizer.PurchaseLocalEntry(entry);
        return await WaitForPurchaseAsync(
            "buy_card",
            task,
            () => player.Gold != previousGold || !entry.IsStocked || entry.CreationResult?.Card.Id.Entry != previousCardId,
            index);
    }

    private static async Task<ActionOutcome> ExecuteBuyRelicAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        RequireIndex(request, "buy_relic");
        if (currentScreen is not NMerchantInventory)
        {
            throw new ApiException(409, "invalid_action", "The shop shelf is not open.", new { action = "buy_relic", screen });
        }

        var inventory = GameStateReader.GetLocalShopInventory(currentScreen);
        RequireShopInventory(inventory, "buy_relic", screen);
        var entries = inventory!.RelicEntries.ToList();
        var index = request.OptionIndex!.Value;
        if (index < 0 || index >= entries.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "buy_relic",
                option_index = index,
                option_count = entries.Count
            });
        }

        var entry = entries[index];
        if (!entry.IsStocked || !entry.EnoughGold)
        {
            throw new ApiException(409, "invalid_target", "The selected relic cannot be purchased.", new
            {
                action = "buy_relic",
                option_index = index
            });
        }

        var player = inventory.Player;
        var previousGold = player.Gold;
        var previousRelicId = entry.Model?.Id.Entry;
        var task = RunManager.Instance.MerchantSynchronizer.PurchaseLocalEntry(entry);
        return await WaitForPurchaseAsync(
            "buy_relic",
            task,
            () => player.Gold != previousGold || !entry.IsStocked || entry.Model?.Id.Entry != previousRelicId,
            index);
    }

    private static async Task<ActionOutcome> ExecuteBuyPotionAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        RequireIndex(request, "buy_potion");
        if (currentScreen is not NMerchantInventory)
        {
            throw new ApiException(409, "invalid_action", "The shop shelf is not open.", new { action = "buy_potion", screen });
        }

        var inventory = GameStateReader.GetLocalShopInventory(currentScreen);
        RequireShopInventory(inventory, "buy_potion", screen);
        var entries = inventory!.PotionEntries.ToList();
        var index = request.OptionIndex!.Value;
        if (index < 0 || index >= entries.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "buy_potion",
                option_index = index,
                option_count = entries.Count
            });
        }

        var entry = entries[index];
        var player = inventory.Player;
        var hasFreeSlot = player.PotionSlots.Any(slot => slot == null);
        if (!entry.IsStocked || !entry.EnoughGold || !hasFreeSlot)
        {
            throw new ApiException(409, "invalid_target", "The selected potion cannot be purchased.", new
            {
                action = "buy_potion",
                option_index = index,
                potion_slots_full = !hasFreeSlot
            });
        }

        var previousGold = player.Gold;
        var previousPotionId = entry.Model?.Id.Entry;
        var task = RunManager.Instance.MerchantSynchronizer.PurchaseLocalEntry(entry);
        return await WaitForPurchaseAsync(
            "buy_potion",
            task,
            () => player.Gold != previousGold || !entry.IsStocked || entry.Model?.Id.Entry != previousPotionId,
            index);
    }

    private static async Task<ActionOutcome> ExecuteBuyBlitzEntryAsync(ActionRequest request)
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        RequireIndex(request, "buy_blitz_entry");
        if (currentScreen is not NMerchantInventory)
        {
            throw new ApiException(409, "invalid_action", "The shop shelf is not open.", new { action = "buy_blitz_entry", screen });
        }

        var inventory = GameStateReader.GetLocalShopInventory(currentScreen);
        RequireShopInventory(inventory, "buy_blitz_entry", screen);
        if (!inventory!.IsBlitzShop)
        {
            throw new ApiException(409, "invalid_action", "This merchant does not offer Blitz choices.", new { action = "buy_blitz_entry", screen });
        }

        var entries = inventory.BlitzEntries.ToList();
        var index = request.OptionIndex!.Value;
        if (index < 0 || index >= entries.Count)
        {
            throw new ApiException(409, "invalid_target", "option_index is out of range.", new
            {
                action = "buy_blitz_entry",
                option_index = index,
                option_count = entries.Count
            });
        }

        var entry = entries[index];
        if (!entry.IsStocked)
        {
            throw new ApiException(409, "invalid_target", "The selected Blitz entry is not available.", new
            {
                action = "buy_blitz_entry",
                option_index = index
            });
        }

        var task = RunManager.Instance.MerchantSynchronizer.PurchaseLocalEntry(entry);
        return await WaitForPurchaseAsync(
            "buy_blitz_entry",
            task,
            () =>
            {
                var nowScreen = ActiveScreenContext.Instance.GetCurrentScreen();
                return !entry.IsStocked || nowScreen is NCardGridSelectionScreen || nowScreen is not NMerchantInventory;
            },
            index);
    }

    private static async Task<ActionOutcome> ExecuteRemoveCardAtShopAsync()
    {
        var currentScreen = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = GameStateReader.ResolveScreen(currentScreen);
        if (currentScreen is not NMerchantInventory)
        {
            throw new ApiException(409, "invalid_action", "The shop shelf is not open.", new { action = "remove_card_at_shop", screen });
        }

        var inventory = GameStateReader.GetLocalShopInventory(currentScreen);
        RequireShopInventory(inventory, "remove_card_at_shop", screen);
        var entry = inventory!.CardRemovalEntry;
        if (entry == null)
        {
            throw new ApiException(409, "invalid_action", "This merchant has no card removal service.", new { action = "remove_card_at_shop", screen });
        }
        if (!entry.IsStocked || !entry.EnoughGold)
        {
            throw new ApiException(409, "invalid_target", "Card removal cannot be purchased.", new { action = "remove_card_at_shop", screen });
        }

        var purchaseTask = RunManager.Instance.MerchantSynchronizer.PurchaseLocalEntry(entry);
        var reachedSelection = await WaitForConditionAsync(
            () =>
            {
                var nowScreen = ActiveScreenContext.Instance.GetCurrentScreen();
                return nowScreen is NCardGridSelectionScreen || nowScreen is not NMerchantInventory || !entry.IsStocked;
            },
            TimeSpan.FromSeconds(4));

        if (purchaseTask.IsCompleted)
        {
            if (purchaseTask.IsFaulted)
            {
                throw new ApiException(409, "invalid_action", $"Card removal failed: {purchaseTask.Exception?.GetBaseException().Message}", new
                {
                    action = "remove_card_at_shop",
                    screen
                });
            }
            if (purchaseTask.IsCanceled || !purchaseTask.Result)
            {
                if (!reachedSelection)
                {
                    throw new ApiException(409, "invalid_action", "Card removal could not be started.", new
                    {
                        action = "remove_card_at_shop",
                        screen
                    });
                }
            }
        }
        else
        {
            ObserveBackgroundTask(purchaseTask, "remove_card_at_shop");
        }

        return reachedSelection ? ActionOutcome.Completed() : ActionOutcome.Pending();
    }

    private static async Task<ActionOutcome> WaitForPurchaseAsync(
        string actionName,
        Task<bool> purchaseTask,
        Func<bool> transitioned,
        int optionIndex)
    {
        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(4);
        while (DateTime.UtcNow < deadline)
        {
            if (purchaseTask.IsCompleted)
            {
                break;
            }

            if (transitioned())
            {
                ObserveBackgroundTask(purchaseTask, actionName);
                return ActionOutcome.Completed();
            }

            await Core.GameThread.WaitForFrameAsync();
        }

        if (purchaseTask.IsCompleted)
        {
            if (purchaseTask.IsFaulted)
            {
                throw new ApiException(409, "invalid_action", $"{actionName} failed: {purchaseTask.Exception?.GetBaseException().Message}", new
                {
                    action = actionName,
                    option_index = optionIndex
                });
            }
            if (purchaseTask.IsCanceled || !purchaseTask.Result)
            {
                throw new ApiException(409, "invalid_action", "The purchase was rejected in the current state.", new
                {
                    action = actionName,
                    option_index = optionIndex
                });
            }

            return transitioned() ? ActionOutcome.Completed() : ActionOutcome.Completed();
        }

        ObserveBackgroundTask(purchaseTask, actionName);
        return ActionOutcome.Pending();
    }
}