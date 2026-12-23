using System.Reflection;
using Godot;
using MegaCrit.Sts2.Core.Events.Custom.CrystalSphereEvent;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Nodes.Events;
using MegaCrit.Sts2.Core.Nodes.Events.Custom.CrystalSphere;
using MegaCrit.Sts2.Core.Nodes.GodotExtensions;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.CardSelection;
using MegaCrit.Sts2.Core.Nodes.Screens.MainMenu;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;

namespace Sts2Remote.Game;

internal static partial class GameStateReader
{
    private static readonly HashSet<string> KnownCapstonePageTypes = new(StringComparer.Ordinal)
    {
        "NPauseMenu",
        "NSettingsScreen",
        "NCompendiumSubmenu",
        "NCardLibrary",
        "NRelicCollection",
        "NPotionLab",
        "NBestiary",
        "NStatsScreen",
        "NRunHistory"
    };

    private static FieldInfo? CrystalSphereEntityField =>
        typeof(NCrystalSphereScreen).GetField("_entity", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);

    public static bool CanPlayCrystalSphere(IScreenContext? currentScreen)
    {
        var minigame = GetCrystalSphereMinigame(currentScreen);
        return minigame is { IsFinished: false };
    }

    public static bool CanChooseCapstoneOption(IScreenContext? currentScreen)
    {
        return GetCapstoneButtons(currentScreen).Count > 0;
    }

    public static bool CanChooseBundle(IScreenContext? currentScreen)
    {
        return GetBundleOptions(currentScreen).Count > 0;
    }

    public static bool CanConfirmBundle(IScreenContext? currentScreen)
    {
        return GetBundleConfirmButtons(currentScreen).Count > 0;
    }

    public static CrystalSphereMinigame? GetCrystalSphereMinigame(IScreenContext? currentScreen)
    {
        if (currentScreen is not NCrystalSphereScreen crystalSphereScreen)
        {
            return null;
        }

        try
        {
            return CrystalSphereEntityField?.GetValue(crystalSphereScreen) as CrystalSphereMinigame;
        }
        catch
        {
            return null;
        }
    }

    public static bool TrySetCrystalSphereTool(IScreenContext? currentScreen, CrystalSphereMinigame.CrystalSphereToolType tool)
    {
        var minigame = GetCrystalSphereMinigame(currentScreen);
        if (minigame == null || minigame.IsFinished)
        {
            return false;
        }

        minigame.SetTool(tool);

        if (currentScreen is not NCrystalSphereScreen crystalSphereScreen)
        {
            return true;
        }

        try
        {
            var bigButton = crystalSphereScreen.GetNodeOrNull<NDivinationButton>("%BigDivinationButton");
            var smallButton = crystalSphereScreen.GetNodeOrNull<NDivinationButton>("%SmallDivinationButton");
            if (bigButton != null && GodotObject.IsInstanceValid(bigButton))
            {
                bigButton.SetActive(tool == CrystalSphereMinigame.CrystalSphereToolType.Big);
            }
            if (smallButton != null && GodotObject.IsInstanceValid(smallButton))
            {
                smallButton.SetActive(tool == CrystalSphereMinigame.CrystalSphereToolType.Small);
            }
        }
        catch
        {
            // The model tool is authoritative; the visual toggle is best effort.
        }

        return true;
    }

    public static Dictionary<string, object?>? BuildCrystalSpherePayload(IScreenContext? currentScreen)
    {
        var minigame = GetCrystalSphereMinigame(currentScreen);
        if (minigame == null)
        {
            return null;
        }

        try
        {
            var grid = minigame.GridSize;
            var cells = minigame.cells;
            var hiddenCells = new List<int[]>();
            var items = new List<object>();

            for (var x = 0; x < grid.X; x++)
            {
                for (var y = 0; y < grid.Y; y++)
                {
                    if (cells[x, y].IsHidden)
                    {
                        hiddenCells.Add(new[] { x, y });
                    }
                }
            }

            foreach (var item in minigame.Items)
            {
                var occupied = new List<CrystalSphereCell>();
                for (var x = 0; x < grid.X; x++)
                {
                    for (var y = 0; y < grid.Y; y++)
                    {
                        if (ReferenceEquals(cells[x, y].Item, item))
                        {
                            occupied.Add(cells[x, y]);
                        }
                    }
                }

                if (occupied.Count == 0)
                {
                    continue;
                }

                var revealed = occupied.All(c => !c.IsHidden);
                items.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["kind"] = revealed ? item.GetType().Name.Replace("CrystalSphere", string.Empty) : null,
                    ["is_good"] = revealed ? TryRead<bool?>(() => item.IsGood, null) : null,
                    ["x"] = occupied.Min(c => c.X),
                    ["y"] = occupied.Min(c => c.Y),
                    ["width"] = TryRead(() => item.Size.X, 0),
                    ["height"] = TryRead(() => item.Size.Y, 0),
                    ["revealed"] = revealed,
                    ["cells"] = occupied.Select(c => new[] { c.X, c.Y }).ToArray(),
                    ["hidden_cells"] = occupied.Where(c => c.IsHidden).Select(c => new[] { c.X, c.Y }).ToArray()
                });
            }

            return new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["divinations_left"] = minigame.DivinationCount,
                ["tool"] = minigame.CrystalSphereTool.ToString().ToLowerInvariant(),
                ["is_finished"] = minigame.IsFinished,
                ["grid_width"] = grid.X,
                ["grid_height"] = grid.Y,
                ["hidden_cells"] = hiddenCells.ToArray(),
                ["items"] = items.ToArray()
            };
        }
        catch
        {
            return null;
        }
    }

    public static IReadOnlyList<Control> GetBundleOptions(IScreenContext? currentScreen)
    {
        if (currentScreen is not NChooseABundleSelectionScreen bundleScreen)
        {
            return Array.Empty<Control>();
        }

        return FindDescendants<Control>((Node)bundleScreen)
            .Where(n => GodotObject.IsInstanceValid(n) &&
                        n.IsVisibleInTree() &&
                        n.GetType().Name == "NCardBundle")
            .ToArray();
    }

    public static IReadOnlyList<NButton> GetBundleConfirmButtons(IScreenContext? currentScreen)
    {
        if (currentScreen is not NChooseABundleSelectionScreen bundleScreen)
        {
            return Array.Empty<NButton>();
        }

        return FindDescendants<NButton>((Node)bundleScreen)
            .Where(b => GodotObject.IsInstanceValid(b) &&
                        b.IsVisibleInTree() &&
                        b.IsEnabled &&
                        (b.GetType().Name == "NConfirmButton" || b.Name == "Confirm"))
            .ToArray();
    }

    public static object[]? BuildBundlePayload(IScreenContext? currentScreen)
    {
        if (currentScreen is not NChooseABundleSelectionScreen)
        {
            return null;
        }

        var bundleNodes = GetBundleOptions(currentScreen);
        if (bundleNodes.Count == 0)
        {
            return null;
        }

        return bundleNodes.Select((bundleNode, bundleIndex) => (object)new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["index"] = bundleIndex,
            ["cards"] = FindDescendants<Node>((Node)bundleNode)
                .Where(n => GodotObject.IsInstanceValid(n) && n.GetType().Name == "NCard")
                .Select(n => TryRead(() => n.GetType().GetProperty("Model")?.GetValue(n) as CardModel, null))
                .Where(card => card != null)
                .Select((card, cardIndex) => BuildBundleCardPayload(card!, cardIndex))
                .ToArray()
        }).ToArray();
    }

    private static Dictionary<string, object?> BuildBundleCardPayload(CardModel card, int index)
    {
        var payload = CardPayloads.Build(card);
        payload["index"] = index;
        return payload;
    }

    public static bool IsKnownCapstoneContainerPage(object? page)
    {
        return page != null && KnownCapstonePageTypes.Contains(page.GetType().Name);
    }

    public static bool IsCapstonePageOverlay(IScreenContext? currentScreen)
    {
        return currentScreen is NCapstoneSubmenuStack container &&
               IsKnownCapstoneContainerPage(container.Stack?.Peek());
    }

    public static NSubmenu? GetClosableCapstonePage(IScreenContext? currentScreen)
    {
        if (currentScreen is not NCapstoneSubmenuStack container)
        {
            return null;
        }

        var page = container.Stack?.Peek();
        if (page == null || !IsKnownCapstoneContainerPage(page) || page.GetType().Name == "NPauseMenu")
        {
            return null;
        }

        return page is NSubmenu submenu && GodotObject.IsInstanceValid(submenu) && submenu.IsVisibleInTree()
            ? submenu
            : null;
    }

    public static IReadOnlyList<NButton> GetCapstoneButtons(IScreenContext? currentScreen)
    {
        if (currentScreen is not NCapstoneSubmenuStack capstoneScreen)
        {
            return Array.Empty<NButton>();
        }

        if (IsKnownCapstoneContainerPage(capstoneScreen.Stack?.Peek()))
        {
            return Array.Empty<NButton>();
        }

        return FindDescendants<NButton>((Node)capstoneScreen)
            .Where(b => GodotObject.IsInstanceValid(b) && b.IsVisibleInTree() && b.IsEnabled)
            .ToArray();
    }

    public static Dictionary<string, object?>? BuildCapstonePayload(IScreenContext? currentScreen)
    {
        var buttons = GetCapstoneButtons(currentScreen);
        if (buttons.Count == 0)
        {
            return null;
        }

        var options = buttons.Select((button, index) => (object)new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["i"] = index,
            ["index"] = index,
            ["line"] = GetButtonLabel(button) ?? $"option {index}"
        }).ToArray();

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["options"] = options
        };
    }
}