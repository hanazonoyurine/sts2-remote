using MegaCrit.Sts2.Core.Entities.Merchant;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Nodes.Rooms;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Nodes.Screens.Shops;
using MegaCrit.Sts2.Core.Runs;

namespace Sts2Remote.Game;

internal static partial class GameStateReader
{
    internal static MerchantInventory? GetLocalShopInventory(IScreenContext? currentScreen)
    {
        try
        {
            if (currentScreen is NMerchantInventory inventoryScreen)
            {
                return inventoryScreen.Inventory;
            }

            if (currentScreen is NMerchantRoom room && room.Inventory != null)
            {
                return room.Inventory.Inventory;
            }

            var roomInstance = NMerchantRoom.Instance;
            if (roomInstance?.Inventory != null)
            {
                return roomInstance.Inventory.Inventory;
            }

            return RunManager.Instance.MerchantSynchronizer.GetLocalInventory();
        }
        catch
        {
            return null;
        }
    }

    internal static NMerchantInventory? GetShopInventoryScreen(IScreenContext? currentScreen)
    {
        if (currentScreen is NMerchantInventory inventoryScreen)
        {
            return inventoryScreen;
        }

        if (currentScreen is NMerchantRoom room)
        {
            return room.Inventory;
        }

        return NMerchantRoom.Instance?.Inventory;
    }

    internal static bool IsShopInventoryOpen(IScreenContext? currentScreen)
    {
        return GetShopInventoryScreen(currentScreen)?.IsOpen == true;
    }

    internal static bool CanOpenShopInventory(IScreenContext? currentScreen)
    {
        if (currentScreen is not NMerchantRoom room || room.Inventory?.IsOpen == true)
        {
            return false;
        }

        return room.Inventory != null;
    }

    private static Dictionary<string, object?>? BuildShopPayload(IScreenContext? currentScreen)
    {
        var screen = ResolveScreen(currentScreen);
        if (screen != "SHOP")
        {
            return null;
        }

        var inventory = GetLocalShopInventory(currentScreen);
        var inventoryScreen = GetShopInventoryScreen(currentScreen);
        if (inventory == null)
        {
            return null;
        }

        try
        {
            var cards = new List<object>();
            foreach (var entry in inventory.CharacterCardEntries)
            {
                cards.Add(BuildShopCard(entry, cards.Count, "character"));
            }
            foreach (var entry in inventory.ColorlessCardEntries)
            {
                cards.Add(BuildShopCard(entry, cards.Count, "colorless"));
            }

            var relics = inventory.RelicEntries
                .Select((entry, index) => BuildShopRelic(entry, index))
                .ToArray();
            var potions = inventory.PotionEntries
                .Select((entry, index) => BuildShopPotion(entry, index, inventory.Player))
                .ToArray();
            var blitz = inventory.IsBlitzShop
                ? inventory.BlitzEntries.Select((entry, index) => BuildShopBlitzEntry(entry, index)).ToArray()
                : Array.Empty<object>();

            var isOpen = inventoryScreen?.IsOpen == true;
            return new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["is_open"] = isOpen,
                ["can_open"] = !isOpen && currentScreen is NMerchantRoom,
                ["can_close"] = isOpen && currentScreen is NMerchantInventory,
                ["cards"] = cards.ToArray(),
                ["relics"] = relics,
                ["potions"] = potions,
                ["card_removal"] = BuildShopCardRemoval(inventory.CardRemovalEntry),
                ["is_blitz"] = inventory.IsBlitzShop,
                ["blitz_choices_remaining"] = inventory.IsBlitzShop ? inventory.BlitzChoicesRemaining : null,
                ["blitz_entries"] = blitz
            };
        }
        catch
        {
            return null;
        }
    }

    private static Dictionary<string, object?> BuildShopCard(MerchantCardEntry entry, int index, string category)
    {
        var card = entry.CreationResult?.Card;
        Dictionary<string, object?> payload;
        if (card != null)
        {
            payload = CardPayloads.Build(card);
        }
        else
        {
            payload = new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["card_id"] = "",
                ["name"] = "",
                ["upgraded"] = false,
                ["card_type"] = "",
                ["rarity"] = "",
                ["costs_x"] = false,
                ["star_costs_x"] = false,
                ["energy_cost"] = 0,
                ["star_cost"] = 0,
                ["rules_text"] = "",
                ["resolved_rules_text"] = "",
                ["dynamic_values"] = Array.Empty<object>()
            };
        }

        payload["index"] = index;
        payload["category"] = category;
        payload["price"] = entry.IsStocked ? entry.Cost : 0;
        payload["on_sale"] = entry.IsOnSale;
        payload["is_stocked"] = entry.IsStocked;
        payload["enough_gold"] = entry.IsStocked && entry.EnoughGold;
        return payload;
    }

    private static Dictionary<string, object?> BuildShopRelic(MerchantRelicEntry entry, int index)
    {
        var relic = entry.Model;
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["index"] = index,
            ["relic_id"] = relic?.Id.Entry ?? string.Empty,
            ["name"] = relic?.Title.GetFormattedText() ?? string.Empty,
            ["rarity"] = relic?.Rarity.ToString() ?? string.Empty,
            ["price"] = entry.IsStocked ? entry.Cost : 0,
            ["is_stocked"] = entry.IsStocked,
            ["enough_gold"] = entry.IsStocked && entry.EnoughGold
        };
    }

    private static Dictionary<string, object?> BuildShopPotion(MerchantPotionEntry entry, int index, Player? player)
    {
        var potion = entry.Model;
        var hasFreeSlot = player?.PotionSlots.Any(slot => slot == null) == true;
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["index"] = index,
            ["potion_id"] = potion?.Id.Entry,
            ["name"] = potion?.Title.GetFormattedText(),
            ["rarity"] = potion?.Rarity.ToString(),
            ["usage"] = potion?.Usage.ToString(),
            ["price"] = entry.IsStocked ? entry.Cost : 0,
            ["is_stocked"] = entry.IsStocked,
            ["enough_gold"] = entry.IsStocked && entry.EnoughGold && hasFreeSlot
        };
    }

    private static Dictionary<string, object?> BuildShopCardRemoval(MerchantCardRemovalEntry? entry)
    {
        if (entry == null)
        {
            return new Dictionary<string, object?>
            {
                ["price"] = 0,
                ["available"] = false,
                ["used"] = true,
                ["enough_gold"] = false
            };
        }

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["price"] = entry.IsStocked ? entry.Cost : 0,
            ["available"] = entry.IsStocked,
            ["used"] = entry.Used,
            ["enough_gold"] = entry.IsStocked && entry.EnoughGold
        };
    }

    private static Dictionary<string, object?> BuildShopBlitzEntry(BlitzMerchantEntry entry, int index)
    {
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["index"] = index,
            ["entry_type"] = entry.MerchantEntryType.ToString(),
            ["name"] = TryRead(() => entry.Title.GetFormattedText(), ""),
            ["description"] = TryRead(() => entry.Description.GetFormattedText(), ""),
            ["status"] = entry.Status.ToString().ToLowerInvariant(),
            ["is_stocked"] = entry.IsStocked,
            ["is_cursed"] = entry.IsCursed,
            ["is_rare"] = entry.IsRare
        };
    }
}