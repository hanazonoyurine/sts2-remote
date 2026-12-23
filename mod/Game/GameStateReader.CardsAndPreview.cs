using System.Collections;
using Godot;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Nodes.Cards;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.CardSelection;
using MegaCrit.Sts2.Core.Nodes.Screens.InspectScreens;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;

namespace Sts2Remote.Game;

internal static partial class GameStateReader
{
    public static bool CanChooseRewardAlternative(IScreenContext? currentScreen)
    {
        return GetCardRewardAlternativeButtons(currentScreen).Any(button => button.IsEnabled);
    }

    public static IReadOnlyList<NCardRewardAlternativeButton> GetCardRewardAlternativeButtons(IScreenContext? currentScreen)
    {
        if (currentScreen is not NCardRewardSelectionScreen cardRewardScreen)
        {
            return Array.Empty<NCardRewardAlternativeButton>();
        }

        return FindDescendants<NCardRewardAlternativeButton>((Node)cardRewardScreen)
            .Where(node => GodotObject.IsInstanceValid(node) && node.IsVisibleInTree())
            .OrderBy(node => node.GlobalPosition.Y)
            .ThenBy(node => node.GlobalPosition.X)
            .ToArray();
    }

    public static bool IsClosableCardViewer(IScreenContext? screen)
    {
        return screen is NCardsViewScreen or NCardPileScreen;
    }

    public static bool CanCloseCardsView(IScreenContext? currentScreen)
    {
        if (currentScreen is NInspectCardScreen inspectCard)
        {
            return GodotObject.IsInstanceValid(inspectCard) && inspectCard.IsVisibleInTree();
        }

        if (currentScreen is NInspectRelicScreen inspectRelic)
        {
            return GodotObject.IsInstanceValid(inspectRelic) && inspectRelic.IsVisibleInTree();
        }

        return GetCardsViewBackButton(currentScreen) != null;
    }

    public static NButton? GetCardsViewBackButton(IScreenContext? currentScreen)
    {
        if (currentScreen is not Node screenNode || !IsClosableCardViewer(currentScreen))
        {
            return null;
        }

        var backButton = screenNode.GetNodeOrNull<NButton>("BackButton");
        return IsUsableButton(backButton) ? backButton : null;
    }

    public static CardModel[] GetViewerCards(IScreenContext? currentScreen)
    {
        if (currentScreen is NCardPileScreen pileScreen)
        {
            if (TryReadMember(pileScreen, "_grid") is NCardGrid grid && grid.SortedCards.Count > 0)
            {
                return grid.SortedCards.ToArray();
            }
            return TryRead(() => pileScreen.Pile?.Cards.ToArray() ?? Array.Empty<CardModel>(), Array.Empty<CardModel>());
        }

        if (currentScreen is NCardsViewScreen cardsViewScreen)
        {
            if (TryReadMember(cardsViewScreen, "_cards") is IEnumerable<CardModel> cards)
            {
                var list = cards.ToArray();
                if (list.Length > 0)
                {
                    return list;
                }
            }
            if (TryReadMember(cardsViewScreen, "_grid") is NCardGrid grid && grid.SortedCards.Count > 0)
            {
                return grid.SortedCards.ToArray();
            }
        }

        return Array.Empty<CardModel>();
    }

    public static bool CanCancelPreview(IScreenContext? currentScreen)
    {
        return GetPreviewCancelButton(currentScreen) != null;
    }

    public static NButton? GetPreviewCancelButton(IScreenContext? currentScreen)
    {
        return currentScreen switch
        {
            NChooseABundleSelectionScreen bundleScreen =>
                TryGetVisiblePreviewCancelButton(bundleScreen, "_bundlePreviewContainer", "_previewCancelButton", "%BundlePreviewContainer"),
            NDeckUpgradeSelectScreen upgradeScreen =>
                TryGetVisiblePreviewCancelButton(upgradeScreen, "_upgradeSinglePreviewContainer", "_singlePreviewCancelButton")
                ?? TryGetVisiblePreviewCancelButton(upgradeScreen, "_upgradeMultiPreviewContainer", "_multiPreviewCancelButton"),
            NDeckEnchantSelectScreen enchantScreen =>
                TryGetVisiblePreviewCancelButton(enchantScreen, "_enchantSinglePreviewContainer", "_singlePreviewCancelButton")
                ?? TryGetVisiblePreviewCancelButton(enchantScreen, "_enchantMultiPreviewContainer", "_multiPreviewCancelButton"),
            NDeckCardSelectScreen or NDeckTransformSelectScreen =>
                TryGetVisiblePreviewCancelButton(currentScreen, "_previewContainer", "_previewCancelButton"),
            _ => null
        };
    }

    private static NButton? TryGetVisiblePreviewCancelButton(
        object screenObject,
        string containerField,
        string cancelField,
        string? containerPath = null)
    {
        var container = TryReadMember(screenObject, containerField) as Control;
        if (container == null && containerPath != null)
        {
            container = (screenObject as Node)?.GetNodeOrNull<Control>(containerPath);
        }
        if (container == null || !GodotObject.IsInstanceValid(container) || !container.IsVisibleInTree())
        {
            return null;
        }

        var button = TryReadMember(screenObject, cancelField) as NButton
            ?? container.GetNodeOrNull<NButton>("Cancel")
            ?? container.GetNodeOrNull<NButton>("%PreviewCancel");
        return IsUsableButton(button) ? button : null;
    }
}