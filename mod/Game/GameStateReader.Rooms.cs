using System.Collections;
using System.Reflection;
using Godot;
using MegaCrit.Sts2.Core.CardSelection;
using MegaCrit.Sts2.Core.Context;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Logging;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Nodes;
using MegaCrit.Sts2.Core.Nodes.Cards.Holders;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;
using MegaCrit.Sts2.Core.Nodes.CommonUi;
using MegaCrit.Sts2.Core.Nodes.Relics;
using MegaCrit.Sts2.Core.Nodes.Rewards;
using MegaCrit.Sts2.Core.Nodes.Rooms;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.CardSelection;
using MegaCrit.Sts2.Core.Nodes.Screens.GameOverScreen;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Runs;
using MegaCrit.Sts2.Core.Saves;
using Sts2Remote.Core;

namespace Sts2Remote.Game;

internal static partial class GameStateReader
{
    private static Dictionary<string, object?>? BuildEventPayload(IScreenContext? currentScreen)
    {
        if (currentScreen is not NEventRoom)
        {
            return null;
        }

        try
        {
            var eventModel = RunManager.Instance.EventSynchronizer.GetLocalEvent();
            if (eventModel == null)
            {
                return null;
            }

            var options = new List<object>();
            if (eventModel.IsFinished)
            {
                options.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["index"] = 0,
                    ["text_key"] = "PROCEED",
                    ["title"] = "Proceed",
                    ["description"] = "",
                    ["is_locked"] = false,
                    ["is_proceed"] = true
                });
            }
            else
            {
                var currentOptions = eventModel.CurrentOptions;
                for (var i = 0; i < currentOptions.Count; i++)
                {
                    var opt = currentOptions[i];
                    var index = i;
                    options.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                    {
                        ["index"] = index,
                        ["text_key"] = TryRead(() => opt.TextKey, ""),
                        ["title"] = TryRead(() => FormatEventLoc(eventModel, opt.Title), ""),
                        ["description"] = TryRead(() => FormatEventLoc(eventModel, opt.Description), ""),
                        ["is_locked"] = TryRead(() => opt.IsLocked, false),
                        ["is_proceed"] = TryRead(() => opt.IsProceed, false),
                        ["has_relic_preview"] = TryRead(() => opt.Relic != null, false)
                    });
                }
            }

            return new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["event_id"] = TryRead(() => eventModel.Id?.Entry, "unknown"),
                ["title"] = TryRead(() => eventModel.Title?.GetFormattedText(), ""),
                ["description"] = TryRead(() => eventModel.Description?.GetFormattedText(), ""),
                ["is_finished"] = TryRead(() => eventModel.IsFinished, false),
                ["options"] = options.ToArray()
            };
        }
        catch (Exception ex)
        {
            Log.Warn($"[{ModInfo.Id}] failed to build event payload: {ex.Message}");
            return null;
        }
    }

    private static string FormatEventLoc(MegaCrit.Sts2.Core.Models.EventModel eventModel, MegaCrit.Sts2.Core.Localization.LocString? locString)
    {
        if (locString == null)
        {
            return string.Empty;
        }
        eventModel.DynamicVars.AddTo(locString);
        return locString.GetFormattedText();
    }

    private static Dictionary<string, object?>? BuildRestPayload(IScreenContext? currentScreen, RunState? runState)
    {
        if (currentScreen is not NRestSiteRoom)
        {
            return null;
        }

        try
        {
            var options = RunManager.Instance.RestSiteSynchronizer.GetLocalOptions();
            var localPlayer = runState == null ? null : LocalContext.GetMe((IPlayerCollection)runState);
            if (options == null)
            {
                return new Dictionary<string, object?> { ["options"] = Array.Empty<object>() };
            }

            var payloads = new List<object>();
            for (var index = 0; index < options.Count; index++)
            {
                var opt = options[index];
                var requiresTarget = runState != null && localPlayer != null &&
                    string.Equals(opt.OptionId, "MEND", StringComparison.OrdinalIgnoreCase) &&
                    GetRestOptionTargetIndices(runState, localPlayer, allowSelf: false).Length > 0;
                var validTargets = requiresTarget
                    ? GetRestOptionTargetIndices(runState, localPlayer, allowSelf: false)
                    : Array.Empty<int>();
                payloads.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["index"] = index,
                    ["option_id"] = TryRead(() => opt.OptionId, "unknown"),
                    ["title"] = TryRead(() => opt.Title.GetFormattedText(), ""),
                    ["description"] = TryRead(() => opt.Description.GetFormattedText(), ""),
                    ["is_enabled"] = TryRead(() => opt.IsEnabled, false),
                    ["requires_target"] = requiresTarget,
                    ["target_index_space"] = requiresTarget ? "run.players" : null,
                    ["valid_target_indices"] = validTargets
                });
            }

            return new Dictionary<string, object?> { ["options"] = payloads.ToArray() };
        }
        catch
        {
            return null;
        }
    }

    public static int[] GetRestOptionTargetIndices(RunState? runState, Player? localPlayer, bool allowSelf)
    {
        if (runState == null || localPlayer == null)
        {
            return Array.Empty<int>();
        }
        return runState.Players
            .OrderBy(runState.GetPlayerSlotIndex)
            .Select((player, index) => new { player, index })
            .Where(item => item.player.Creature.IsAlive && (allowSelf || item.player.NetId != localPlayer.NetId))
            .Select(item => item.index)
            .ToArray();
    }

    private static Dictionary<string, object?>? BuildRewardPayload(IScreenContext? currentScreen)
    {
        if (currentScreen is NRewardsScreen)
        {
            var rewardButtons = FindDescendants<NRewardButton>((Node)currentScreen)
                .Where(node => GodotObject.IsInstanceValid(node))
                .OrderBy(node => node.GlobalPosition.Y)
                .ThenBy(node => node.GlobalPosition.X)
                .ToArray();
            var proceedButton = FindDescendants<NProceedButton>((Node)currentScreen)
                .FirstOrDefault(node => GodotObject.IsInstanceValid(node));
            var rewards = rewardButtons.Select((button, index) =>
            {
                var reward = button.Reward;
                var isPotion = reward is MegaCrit.Sts2.Core.Rewards.PotionReward;
                var claimable = TryRead(() => button.IsEnabled, false) && (!isPotion || TryRead(() => LocalPlayerHasOpenPotionSlot(), false));
                return (object)new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["index"] = index,
                    ["reward_type"] = TryRead(() => reward?.GetType().Name.Replace("Reward", "").ToLowerInvariant(), "unknown"),
                    ["description"] = TryRead(() => reward?.Description.GetFormattedText() ?? "", ""),
                    ["claimable"] = claimable
                };
            }).ToArray();
            return new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["pending_card_choice"] = false,
                ["can_proceed"] = TryRead(() => proceedButton?.IsEnabled ?? false, false),
                ["rewards"] = rewards,
                ["card_options"] = Array.Empty<object>()
            };
        }

        if (currentScreen is NCardRewardSelectionScreen cardRewardScreen)
        {
            var holders = FindDescendants<NCardHolder>((Node)cardRewardScreen)
                .Where(node => GodotObject.IsInstanceValid(node) && node.IsVisibleInTree() && node.CardModel != null)
                .OrderBy(node => node.GlobalPosition.Y)
                .ThenBy(node => node.GlobalPosition.X)
                .ToArray();
            var alternatives = GetCardRewardAlternativeButtons(currentScreen)
                .Select((button, index) => (object)new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["index"] = index,
                    ["label"] = TryRead(() => button.GetNodeOrNull<MegaCrit.Sts2.addons.mega_text.MegaLabel>("Label")?.Text ?? button.Name, ""),
                    ["enabled"] = TryRead(() => button.IsEnabled, false)
                })
                .ToArray();
            var cardOptions = holders.Select((holder, index) =>
            {
                var card = holder.CardModel!;
                var payload = CardPayloads.Build(card);
                payload["index"] = index;
                return (object)payload;
            }).ToArray();
            return new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["pending_card_choice"] = true,
                ["can_proceed"] = false,
                ["rewards"] = Array.Empty<object>(),
                ["card_options"] = cardOptions,
                ["alternatives"] = alternatives
            };
        }

        return null;
    }

    private static bool LocalPlayerHasOpenPotionSlot()
    {
        var runState = RunManager.Instance.DebugOnlyGetState();
        var player = runState == null ? null : LocalContext.GetMe((IPlayerCollection)runState);
        return player?.HasOpenPotionSlots ?? false;
    }

    private static Dictionary<string, object?>? BuildSelectionPayload(IScreenContext? currentScreen)
    {
        if (currentScreen == null)
        {
            return null;
        }

        if (currentScreen is not NCardGridSelectionScreen &&
            currentScreen is not NChooseACardSelectionScreen &&
            currentScreen is not NCardsViewScreen &&
            currentScreen is not NCardPileScreen)
        {
            return null;
        }

        var cards = GetSelectionCards(currentScreen);
        if (cards.Length == 0)
        {
            return null;
        }
        var isViewer = currentScreen is NCardsViewScreen or NCardPileScreen;
        CardSelectorPrefs prefs = default;
        var selectedCount = 0;
        var selectedSet = new HashSet<CardModel>();
        var hasGridMetadata = !isViewer && TryGetCardGridSelectionMetadata(currentScreen, out prefs, out selectedCount, out selectedSet);

        var payload = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["kind"] = currentScreen switch
            {
                NDeckUpgradeSelectScreen => "deck_upgrade_select",
                NDeckTransformSelectScreen => "deck_transform_select",
                NDeckEnchantSelectScreen => "deck_enchant_select",
                NChooseACardSelectionScreen => "choose_card_select",
                NCardPileScreen => "card_pile",
                NCardsViewScreen => "cards_view",
                _ => "deck_card_select"
            },
            ["prompt"] = GetDeckSelectionPrompt(currentScreen) ?? string.Empty,
            ["min_select"] = hasGridMetadata ? prefs.MinSelect : (isViewer ? 0 : 1),
            ["max_select"] = hasGridMetadata ? prefs.MaxSelect : (isViewer ? 0 : 1),
            ["selected_count"] = hasGridMetadata ? selectedCount : 0,
            ["requires_confirmation"] = hasGridMetadata && prefs.RequireManualConfirmation,
            ["can_confirm"] = CanConfirmSelection(currentScreen),
            ["can_skip"] = CanSkipSelection(currentScreen),
            ["can_cancel"] = CanCancelSelection(currentScreen),
            ["can_cancel_preview"] = CanCancelPreview(currentScreen),
            ["cards"] = cards.Select((card, index) =>
            {
                var cardPayload = CardPayloads.Build(card);
                cardPayload["index"] = index;
                cardPayload["selected"] = hasGridMetadata && selectedSet.Contains(card);
                return (object)cardPayload;
            }).ToArray()
        };
        return payload;
    }

    
    public static CardModel[] GetSelectionCards(IScreenContext? currentScreen)
    {
        if (currentScreen is not Node node)
        {
            return Array.Empty<CardModel>();
        }
        if (currentScreen is NCardsViewScreen or NCardPileScreen)
        {
            return GetViewerCards(currentScreen);
        }
        return FindDescendants<NCardHolder>(node)
            .Where(holder => GodotObject.IsInstanceValid(holder) && holder.IsVisibleInTree() && holder.CardModel != null)
            .OrderBy(holder => holder.GlobalPosition.Y)
            .ThenBy(holder => holder.GlobalPosition.X)
            .Select(holder => holder.CardModel!)
            .ToArray();
    }

    public static int GetSelectedSelectionCount(IScreenContext? currentScreen)
    {
        return TryGetCardGridSelectionMetadata(currentScreen!, out _, out var count, out _) ? count : 0;
    }

    public static int GetSelectionMaxSelect(IScreenContext? currentScreen)
    {
        return TryGetCardGridSelectionMetadata(currentScreen!, out var prefs, out _, out _) ? prefs.MaxSelect : 0;
    }

    public static bool HasSelectionPreviewOpen(IScreenContext? currentScreen)
    {
        var preview = GetSelectionPreviewContainer(currentScreen);
        return preview != null && GodotObject.IsInstanceValid(preview) && preview.Visible;
    }

    public static Control? GetSelectionPreviewContainer(IScreenContext? currentScreen)
    {
        if (currentScreen is not NCardGridSelectionScreen gridScreen)
        {
            return null;
        }
        return TryReadMember(gridScreen, "_previewContainer") as Control
            ?? gridScreen.GetNodeOrNull<Control>("%PreviewContainer");
    }

    public static NButton? GetSelectionPreviewConfirmButton(IScreenContext? currentScreen)
    {
        if (currentScreen is not NCardGridSelectionScreen gridScreen)
        {
            return null;
        }
        var container = GetSelectionPreviewContainer(gridScreen);
        return TryReadMember(gridScreen, "_previewConfirmButton") as NButton
            ?? container?.GetNodeOrNull<NConfirmButton>("Confirm")
            ?? gridScreen.GetNodeOrNull<NConfirmButton>("%PreviewConfirm");
    }

    public static NButton? GetSelectionConfirmButton(IScreenContext? currentScreen)
    {
        if (currentScreen is not NCardGridSelectionScreen gridScreen)
        {
            return null;
        }
        return TryReadMember(gridScreen, "_confirmButton") as NButton
            ?? gridScreen.GetNodeOrNull<NConfirmButton>("%Confirm")
            ?? gridScreen.GetNodeOrNull<NButton>("Confirm");
    }

    public static NButton? GetSelectionCloseButton(IScreenContext? currentScreen)
    {
        if (currentScreen is not NCardGridSelectionScreen gridScreen)
        {
            return null;
        }
        return TryReadMember(gridScreen, "_closeButton") as NButton
            ?? gridScreen.GetNodeOrNull<NButton>("%Close")
            ?? gridScreen.GetNodeOrNull<NButton>("Close");
    }

    public static Dictionary<string, object?>? BuildChestPayloadPublic(IScreenContext? currentScreen) =>
        BuildChestPayload(currentScreen);

    public static IReadOnlyList<NRewardButton> GetRewardButtonsPublic(NRewardsScreen screen)
    {
        return FindDescendants<NRewardButton>(screen)
            .Where(node => GodotObject.IsInstanceValid(node))
            .OrderBy(node => node.GlobalPosition.Y)
            .ThenBy(node => node.GlobalPosition.X)
            .ToArray();
    }

    public static bool IsRewardButtonClaimablePublic(NRewardButton button)
    {
        var isPotion = button.Reward is MegaCrit.Sts2.Core.Rewards.PotionReward;
        return TryRead(() => button.IsEnabled, false) && (!isPotion || LocalPlayerHasOpenPotionSlot());
    }

    public static IReadOnlyList<NCardHolder> GetCardRewardHoldersPublic(NCardRewardSelectionScreen screen)
    {
        return FindDescendants<NCardHolder>(screen)
            .Where(node => GodotObject.IsInstanceValid(node) && node.IsVisibleInTree() && node.CardModel != null)
            .OrderBy(node => node.GlobalPosition.Y)
            .ThenBy(node => node.GlobalPosition.X)
            .ToArray();
    }

    public static NCardRewardAlternativeButton? FindCardRewardSkipButton(NCardRewardSelectionScreen screen)
    {
        var buttons = FindDescendants<NCardRewardAlternativeButton>(screen)
            .Where(node => GodotObject.IsInstanceValid(node) && node.IsVisibleInTree() && node.IsEnabled)
            .ToArray();
        if (buttons.Length == 0)
        {
            return null;
        }
        var container = TryReadMember(screen, "_rewardAlternativesContainer") as Control ?? screen.GetNodeOrNull<Control>("UI/RewardAlternatives");
        var extras = TryReadMember(screen, "_extraOptions") as IEnumerable;
        if (container != null && extras != null)
        {
            var ordered = container.GetChildren().OfType<NCardRewardAlternativeButton>().ToList();
            var extraList = new List<object?>();
            foreach (var extra in extras)
            {
                extraList.Add(extra);
            }
            foreach (var button in buttons)
            {
                var index = ordered.IndexOf(button);
                if (index < 0 || index >= extraList.Count)
                {
                    continue;
                }
                var optionId = extraList[index]?.GetType().GetProperty("OptionId")?.GetValue(extraList[index]) as string;
                if (string.Equals(optionId, "Skip", StringComparison.OrdinalIgnoreCase))
                {
                    return button;
                }
            }
        }
        return buttons.FirstOrDefault(button =>
        {
            var label = button.GetNodeOrNull<MegaCrit.Sts2.addons.mega_text.MegaLabel>("Label")?.Text ?? "";
            return label.Contains("Skip", StringComparison.OrdinalIgnoreCase) || label.Contains("跳过");
        });
    }

    public static NCardHolder? FindSelectionHolder(IScreenContext? currentScreen, CardModel card)
    {
        if (currentScreen is not Node node)
        {
            return null;
        }
        var visible = FindDescendants<NCardHolder>(node)
            .FirstOrDefault(holder => GodotObject.IsInstanceValid(holder) && holder.IsVisibleInTree() && ReferenceEquals(holder.CardModel, card));
        if (visible != null)
        {
            return visible;
        }
        return FindDescendants<NCardHolder>(node)
            .FirstOrDefault(holder => GodotObject.IsInstanceValid(holder) && ReferenceEquals(holder.CardModel, card));
    }

    private static bool TryGetCardGridSelectionMetadata(
        IScreenContext currentScreen,
        out CardSelectorPrefs prefs,
        out int selectedCount,
        out HashSet<CardModel> selectedCards)
    {
        prefs = default;
        selectedCount = 0;
        selectedCards = new HashSet<CardModel>();
        if (currentScreen is not NCardGridSelectionScreen)
        {
            return false;
        }
        var prefsValue = TryReadMember(currentScreen, "_prefs");
        if (prefsValue is not CardSelectorPrefs typedPrefs)
        {
            return false;
        }
        prefs = typedPrefs;
        if (TryReadMember(currentScreen, "_selectedCards") is IEnumerable selected)
        {
            foreach (var item in selected)
            {
                if (item is CardModel card)
                {
                    selectedCards.Add(card);
                    selectedCount++;
                }
            }
        }
        return true;
    }

    private static object? TryReadMember(object instance, string name)
    {
        try
        {
            var type = instance.GetType();
            var field = type.GetField(name, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
            if (field != null)
            {
                return field.GetValue(instance);
            }
            var property = type.GetProperty(name, BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);
            return property?.GetValue(instance);
        }
        catch
        {
            return null;
        }
    }

    public static string? GetDeckSelectionPrompt(IScreenContext currentScreen)
    {
        if (currentScreen is NCardsViewScreen)
        {
            return null;
        }
        if (currentScreen is Node node)
        {
            var label = node.GetNodeOrNull<MegaCrit.Sts2.addons.mega_text.MegaRichTextLabel>("%BottomLabel");
            if (label != null)
            {
                return label.Text;
            }
            if (currentScreen is NChooseACardSelectionScreen)
            {
                var banner = node.GetNodeOrNull<NCommonBanner>("Banner");
                return banner?.label?.Text;
            }
        }
        return null;
    }

    public static bool CanConfirmSelection(IScreenContext? currentScreen)
    {
        if (currentScreen is not NCardGridSelectionScreen)
        {
            return false;
        }
        var confirm = GetSelectionConfirmButton(currentScreen);
        if (confirm != null && GodotObject.IsInstanceValid(confirm) && confirm.IsVisibleInTree() && confirm.IsEnabled)
        {
            return true;
        }
        var preview = GetSelectionPreviewContainer(currentScreen);
        var previewConfirm = GetSelectionPreviewConfirmButton(currentScreen);
        return preview?.Visible == true && previewConfirm != null && GodotObject.IsInstanceValid(previewConfirm) && previewConfirm.IsEnabled;
    }

    public static bool CanSkipSelection(IScreenContext? currentScreen)
    {
        var button = currentScreen switch
        {
            NChooseARelicSelection relicScreen => relicScreen.GetNodeOrNull<NButton>("SkipButton"),
            NChooseACardSelectionScreen chooseCardScreen => chooseCardScreen.GetNodeOrNull<NButton>("SkipButton"),
            _ => null
        };
        return button != null && GodotObject.IsInstanceValid(button) && button.IsVisibleInTree() && button.IsEnabled;
    }

    public static bool CanCancelSelection(IScreenContext? currentScreen)
    {
        var close = GetSelectionCloseButton(currentScreen);
        return close != null && GodotObject.IsInstanceValid(close) && close.IsVisibleInTree() && close.IsEnabled;
    }

    private static Dictionary<string, object?>? BuildRelicSelectionPayload(IScreenContext? currentScreen)
    {
        if (currentScreen is not NChooseARelicSelection relicScreen)
        {
            return null;
        }
        try
        {
            var relicRow = relicScreen.GetNodeOrNull<Control>("RelicRow");
            if (relicRow == null)
            {
                return null;
            }
            var holders = relicRow.GetChildren().OfType<NRelicBasicHolder>()
                .Where(holder => GodotObject.IsInstanceValid(holder) && holder.IsVisibleInTree())
                .ToArray();
            if (holders.Length == 0)
            {
                return null;
            }
            return new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["prompt"] = TryRead(() => relicScreen.GetNodeOrNull<NCommonBanner>("Banner")?.label?.Text ?? "", ""),
                ["can_skip"] = CanSkipSelection(currentScreen),
                ["relics"] = holders.Select((holder, index) =>
                {
                    var relic = holder.Relic.Model;
                    return (object)new Dictionary<string, object?>(StringComparer.Ordinal)
                    {
                        ["index"] = index,
                        ["relic_id"] = TryRead(() => relic.Id.Entry, ""),
                        ["name"] = TryRead(() => relic.Title.GetFormattedText(), ""),
                        ["rarity"] = TryRead(() => relic.Rarity.ToString(), ""),
                        ["description"] = TryRead(() => relic.DynamicDescription?.GetRawText() ?? "", "")
                    };
                }).ToArray()
            };
        }
        catch
        {
            return null;
        }
    }

    private static Dictionary<string, object?>? BuildChestPayload(IScreenContext? currentScreen)
    {
        if (currentScreen is NTreasureRoom treasureRoom)
        {
            var chestButton = treasureRoom.GetNodeOrNull<NButton>("%Chest");
            var isOpened = chestButton == null || !GodotObject.IsInstanceValid(chestButton) || !chestButton.IsEnabled;
            var hasRelicBeenClaimed = FindDescendants<NProceedButton>((Node)treasureRoom).Any(node => GodotObject.IsInstanceValid(node));
            var relics = TryRead(() => RunManager.Instance.TreasureRoomRelicSynchronizer.CurrentRelics, null);
            var options = relics == null
                ? Array.Empty<object>()
                : relics.Select((relic, index) => (object)new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["index"] = index,
                    ["relic_id"] = TryRead(() => relic.Id.Entry, ""),
                    ["name"] = TryRead(() => relic.Title.GetFormattedText(), ""),
                    ["rarity"] = TryRead(() => relic.Rarity.ToString(), "")
                }).ToArray();
            return new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["is_opened"] = isOpened,
                ["has_relic_been_claimed"] = hasRelicBeenClaimed,
                ["relic_options"] = options
            };
        }
        return null;
    }

    public static IScreenContext? GetOpenModal()
    {
        return NModalContainer.Instance?.OpenModal;
    }

    public static NButton? GetModalConfirmButton()
    {
        return FindModalButton(isConfirm: true);
    }

    public static NButton? GetModalCancelButton()
    {
        return FindModalButton(isConfirm: false);
    }

    private static NButton? FindModalButton(bool isConfirm)
    {
        if (GetOpenModal() is not Node modalNode)
        {
            return null;
        }

        if (modalNode is NVerticalPopup verticalPopup)
        {
            var typedButton = isConfirm ? verticalPopup.YesButton : verticalPopup.NoButton;
            if (IsUsableModalButton(typedButton))
            {
                return typedButton;
            }
        }

        var paths = isConfirm
            ? new[] { "VerticalPopup/YesButton", "YesButton", "%YesButton", "ConfirmButton", "%ConfirmButton", "%Confirm", "%AcknowledgeButton", "OkButton", "%OkButton", "OKButton" }
            : new[] { "VerticalPopup/NoButton", "NoButton", "%NoButton", "CancelButton", "%CancelButton", "%BackButton", "BackButton" };
        foreach (var path in paths)
        {
            var button = modalNode.GetNodeOrNull<NButton>(path);
            if (IsUsableModalButton(button))
            {
                return button;
            }
        }

        var usableButtons = FindDescendants<NButton>(modalNode).Where(IsUsableModalButton).ToArray();
        if (isConfirm)
        {
            var namedConfirm = usableButtons.FirstOrDefault(button =>
                ModalButtonNameContains(button, "Yes", "Confirm", "Acknowledge", "Ok", "Okay", "Continue", "Accept", "RightArrow"));
            if (namedConfirm != null)
            {
                return namedConfirm;
            }
            if (usableButtons.Length == 1 &&
                !ModalButtonNameContains(usableButtons[0], "No", "Cancel", "Back", "Dismiss", "Close"))
            {
                return usableButtons[0];
            }
        }
        else
        {
            var namedDismiss = usableButtons.FirstOrDefault(button =>
                ModalButtonNameContains(button, "No", "Cancel", "Back", "Dismiss", "Close"));
            if (namedDismiss != null)
            {
                return namedDismiss;
            }
        }

        return null;
    }

    private static bool IsUsableModalButton(NButton? button)
    {
        return button != null &&
               GodotObject.IsInstanceValid(button) &&
               button.IsEnabled &&
               button.IsVisibleInTree();
    }

    private static bool ModalButtonNameContains(NButton button, params string[] tokens)
    {
        var name = button.Name.ToString();
        return tokens.Any(token => name.Contains(token, StringComparison.OrdinalIgnoreCase));
    }

    private static string? GetButtonLabel(NButton? button)
    {
        if (button == null)
        {
            return null;
        }

        return TryRead<string?>(() => button.GetNodeOrNull<Label>("Label")?.Text, null)
               ?? TryRead<string?>(() => FindDescendants<Label>(button).FirstOrDefault(label => GodotObject.IsInstanceValid(label) && !string.IsNullOrWhiteSpace(label.Text))?.Text, null)
               ?? button.Name.ToString();
    }

    private static Dictionary<string, object?>? BuildModalPayload()
    {
        var modal = GetOpenModal();
        if (modal == null)
        {
            return null;
        }

        var confirmButton = GetModalConfirmButton();
        var cancelButton = GetModalCancelButton();
        string? title = null;
        string? body = null;
        if (modal is Node modalNode)
        {
            var popup = modalNode.GetNodeOrNull<Node>("VerticalPopup") ?? modalNode;
            title = TryRead<string?>(() => popup.GetNodeOrNull<Label>("Header")?.Text, null);
            body = TryRead<string?>(() =>
            {
                var description = popup.GetNodeOrNull<RichTextLabel>("Description");
                if (description == null)
                {
                    return null;
                }
                var parsed = description.GetParsedText();
                return string.IsNullOrWhiteSpace(parsed) ? description.Text : parsed;
            }, null);
        }
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["type_name"] = modal.GetType().Name,
            ["underlying_screen"] = null,
            ["can_confirm"] = confirmButton != null,
            ["can_dismiss"] = cancelButton != null,
            ["confirm_label"] = GetButtonLabel(confirmButton),
            ["dismiss_label"] = GetButtonLabel(cancelButton),
            ["title"] = title,
            ["body"] = body != null ? body.Replace("\r\n", " ").Replace('\n', ' ') : null
        };
    }

    private static Dictionary<string, object?>? BuildGameOverPayload(IScreenContext? currentScreen, RunState? runState)
    {
        if (currentScreen is not NGameOverScreen)
        {
            return null;
        }

        var player = runState == null ? null : TryRead(() => LocalContext.GetMe((IPlayerCollection)runState), null);
        var continueButton = GetGameOverContinueButton(currentScreen);
        var mainMenuButton = GetGameOverMainMenuButton(currentScreen);
        var canReturnToMainMenu = IsGameOverButtonReady(mainMenuButton);
        var canContinue = IsGameOverButtonReady(continueButton) && !canReturnToMainMenu;
        var phase = canReturnToMainMenu
            ? "summary_ready"
            : canContinue
                ? "intro"
                : "summary_animating";
        var isVictory = TryRead<bool>(() => RunManager.Instance.History?.Win ?? false, false) ||
                        TryRead<bool>(() => runState?.CurrentRoom?.IsVictoryRoom ?? false, false);

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["is_game_over"] = true,
            ["is_victory"] = isVictory,
            ["victory"] = isVictory,
            ["floor"] = runState?.TotalFloor,
            ["character_id"] = TryRead(() => player?.Character.Id.Entry, null),
            ["phase"] = phase,
            ["can_continue"] = canContinue,
            ["can_return_to_main_menu"] = canReturnToMainMenu,
            ["showing_summary"] = TryRead(() => mainMenuButton?.Visible == true, false),
            ["waiting_for_other_players"] = IsWaitingForOtherPlayers(currentScreen),
            ["save_status"] = canReturnToMainMenu ? "verified" : "pending",
            ["save_verified"] = canReturnToMainMenu,
            ["save_error"] = null
        };
    }

    public static NGameOverContinueButton? GetGameOverContinueButton(IScreenContext? currentScreen)
    {
        return (currentScreen as NGameOverScreen)?.GetNodeOrNull<NGameOverContinueButton>("%ContinueButton");
    }

    public static NReturnToMainMenuButton? GetGameOverMainMenuButton(IScreenContext? currentScreen)
    {
        return (currentScreen as NGameOverScreen)?.GetNodeOrNull<NReturnToMainMenuButton>("%MainMenuButton");
    }

    public static bool IsGameOverButtonReady(NButton? button)
    {
        return button != null &&
               GodotObject.IsInstanceValid(button) &&
               button.IsVisibleInTree() &&
               button.IsEnabled;
    }

    public static bool CanReturnToMainMenu(IScreenContext? currentScreen)
    {
        return IsGameOverButtonReady(GetGameOverMainMenuButton(currentScreen));
    }

    public static bool CanContinueGameOver(IScreenContext? currentScreen)
    {
        return IsGameOverButtonReady(GetGameOverContinueButton(currentScreen)) &&
               !CanReturnToMainMenu(currentScreen);
    }

    public static bool IsGameOverSummaryStarted(IScreenContext? currentScreen)
    {
        if (currentScreen is not NGameOverScreen gameOver)
        {
            return false;
        }
        if (TryRead(() => GetGameOverMainMenuButton(gameOver)?.Visible == true, false))
        {
            return true;
        }
        return TryRead(() =>
        {
            var field = typeof(NGameOverScreen).GetField(
                "_isAnimatingSummary",
                BindingFlags.Instance | BindingFlags.NonPublic);
            return field?.GetValue(gameOver) is true;
        }, false);
    }

    public static CanvasItem? GetWaitingForOtherPlayersOverlay(IScreenContext? currentScreen)
    {
        if (currentScreen is not NGameOverScreen gameOver)
        {
            return null;
        }
        foreach (var path in new[] { "%WaitingForOtherPlayers", "WaitingForOtherPlayers" })
        {
            var node = gameOver.GetNodeOrNull<CanvasItem>(path);
            if (node != null)
            {
                return node;
            }
        }
        return FindDescendants<CanvasItem>(gameOver).FirstOrDefault(node =>
            GodotObject.IsInstanceValid(node) &&
            node.Name.ToString().Contains("WaitingForOtherPlayers", StringComparison.OrdinalIgnoreCase));
    }

    public static bool IsWaitingForOtherPlayers(IScreenContext? currentScreen)
    {
        var overlay = GetWaitingForOtherPlayersOverlay(currentScreen);
        return overlay != null && overlay.IsVisibleInTree();
    }

    public static bool HideWaitingForOtherPlayers(IScreenContext? currentScreen)
    {
        if (currentScreen is not NGameOverScreen gameOver)
        {
            return false;
        }
        var hidden = false;
        var overlay = GetWaitingForOtherPlayersOverlay(gameOver);
        if (overlay != null && overlay.Visible)
        {
            overlay.Visible = false;
            hidden = true;
        }
        return hidden || !IsWaitingForOtherPlayers(gameOver);
    }

    private static IEnumerable<T> FindDescendants<T>(Node root) where T : Node
    {
        foreach (var child in root.GetChildren())
        {
            if (child is T match)
            {
                yield return match;
            }
            foreach (var nested in FindDescendants<T>(child))
            {
                yield return nested;
            }
        }
    }
}