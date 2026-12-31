using System.Text.Json;
using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Context;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Entities.Creatures;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Entities.Potions;
using MegaCrit.Sts2.Core.Logging;
using MegaCrit.Sts2.Core.Map;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Models.Relics;
using MegaCrit.Sts2.Core.Nodes.Events.Custom.CrystalSphere;
using MegaCrit.Sts2.Core.Nodes.Screens;
using MegaCrit.Sts2.Core.Nodes.Screens.CardSelection;
using MegaCrit.Sts2.Core.Nodes.Screens.InspectScreens;
using MegaCrit.Sts2.Core.Nodes.Screens.Map;
using MegaCrit.Sts2.Core.Nodes.Screens.ScreenContext;
using MegaCrit.Sts2.Core.Nodes.Screens.Timeline;
using MegaCrit.Sts2.Core.Nodes.Screens.Timeline.UnlockScreens;
using MegaCrit.Sts2.Core.Runs;
using MegaCrit.Sts2.Core.Saves;
using Sts2Remote.Core;
using Sts2Remote.Game;

namespace Sts2Remote.Game;

internal static partial class GameStateReader
{
    private static readonly HashSet<string> LoggedScreenTypes = new(StringComparer.Ordinal);
    private static readonly object ScreenLogLock = new();
    private static string? _gameVersion;

    public static Dictionary<string, object?> BuildState(bool compact)
    {
        var screenContext = ActiveScreenContext.Instance.GetCurrentScreen();
        var screen = ResolveScreen(screenContext);
        var runState = RunManager.Instance.DebugOnlyGetState();
        var combatState = CombatManager.Instance.DebugOnlyGetState();
        var inCombat = CombatManager.Instance.IsInProgress;

        var profileId = TryRead(() => SaveManager.Instance.CurrentProfileId, 0);
        var runId = runState == null
            ? "run_unknown"
            : TryRead(() => runState.Rng.StringSeed, "run_unknown");

        var run = BuildRun(runState, screenContext, combatState);
        var map = BuildMap(runState, screen == "MAP");
        var shop = BuildShopPayload(screenContext);
        var combat = BuildCombatPayload(screenContext, combatState, inCombat);
        var rest = BuildRestPayload(screenContext, runState);
        var eventPayload = BuildEventPayload(screenContext);
        var reward = BuildRewardPayload(screenContext);
        var selection = BuildSelectionPayload(screenContext);
        var relicSelection = BuildRelicSelectionPayload(screenContext);
        var chest = BuildChestPayload(screenContext);
        var modal = BuildModalPayload();
        var gameOver = BuildGameOverPayload(screenContext, runState);
        var savedRun = BuildSavedRunPayload(screenContext);
        var singleplayerMenu = BuildSingleplayerMenuPayload(screenContext);
        var characterSelect = BuildCharacterSelectPayload(screenContext);
        var timeline = BuildTimelinePayload(screenContext);
        var unlock = BuildUnlockPayload(screenContext);
        var crystalSphere = BuildCrystalSpherePayload(screenContext);
        var bundles = BuildBundlePayload(screenContext);
        var capstone = BuildCapstonePayload(screenContext);
        var pauseMenu = BuildPauseMenuPayload();
        var actionDescriptors = BuildActionDescriptors(screenContext, screen, runState, combatState, inCombat, shop, rest, eventPayload, reward, selection, relicSelection, chest);
        var actionNames = actionDescriptors
            .Select(descriptor => TryRead(() => descriptor["name"]?.ToString(), null))
            .Where(name => !string.IsNullOrWhiteSpace(name))
            .ToArray();
        var turn = combatState == null ? (object?)null : TryRead(() => combatState.RoundNumber, 0);

        var view = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["version"] = 1,
            ["native_profile_id"] = profileId,
            ["run_id"] = runId,
            ["fade_in_seq"] = TransitionSignal.FadeInSeq,
            ["screen"] = screen,
            ["session"] = new Dictionary<string, object?>
            {
                ["mode"] = "singleplayer",
                ["phase"] = runState == null ? "menu" : "run",
                ["control_scope"] = "local_player"
            },
            ["in_combat"] = inCombat,
            ["turn"] = turn,
            ["actions"] = actionDescriptors,
            ["action_names"] = actionNames,
            ["combat"] = combat,
            ["run"] = run,
            ["map"] = map,
            ["shop"] = shop,
            ["selection"] = selection,
            ["relic_selection"] = relicSelection,
            ["character_select"] = characterSelect,
            ["timeline"] = timeline,
            ["singleplayer_menu"] = singleplayerMenu,
            ["saved_run"] = savedRun,
            ["unlock"] = unlock,
            ["chest"] = chest,
            ["event"] = eventPayload,
            ["crystal_sphere"] = crystalSphere,
            ["rest"] = rest,
            ["reward"] = reward,
            ["bundles"] = bundles,
            ["capstone"] = capstone,
            ["pause_menu"] = pauseMenu,
            ["modal"] = modal,
            ["game_over"] = gameOver,
            ["window"] = WindowVisibilityService.BuildPayload(),
            ["multiplayer"] = null,
            ["multiplayer_lobby"] = null
        };

        if (compact)
        {
            return view;
        }

        var full = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["state_version"] = 1
        };
        foreach (var pair in view)
        {
            if (pair.Key == "version")
            {
                continue;
            }
            full[pair.Key] = pair.Value;
        }
        full["view"] = view; // keep compatibility with web clients that read state.view
        return full;
    }

    public static Dictionary<string, object?> BuildHealth()
    {
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["service"] = "sts2-remote-api",
            ["api_version"] = ModInfo.ApiVersion,
            ["mod_version"] = ModInfo.Version,
            ["game_version"] = GetGameVersion(),
            ["status"] = "ready",
            ["api_host"] = "127.0.0.1",
            ["api_port"] = ModInfo.DefaultPort,
            ["process_id"] = Environment.ProcessId,
            ["capabilities"] = new[] { "health", "state", "actions", "snapshot", "action", "events", "resources", "data", "save", "game" }
        };
    }

    private static Dictionary<string, object?>? BuildRun(RunState? runState, IScreenContext? screenContext, CombatState? combatState)
    {
        if (runState == null)
        {
            return null;
        }

        var player = LocalContext.GetMe((IPlayerCollection)runState);
        if (player == null)
        {
            return null;
        }

        var characterId = TryRead(() => player.Character.Id.Entry, "");
        var characterName = TryRead(() => player.Character.Title.GetFormattedText(), "");
        var currentHp = TryRead(() => player.Creature.CurrentHp, 0);
        var maxHp = TryRead(() => player.Creature.MaxHp, 0);

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["card_rarity_odds_value"] = TryRead(() => player.PlayerOdds.CardRarity.CurrentValue, 0f),
            ["card_shop_removals_used"] = TryRead(() => player.ExtraFields.CardShopRemovalsUsed, 0),
            ["character_id"] = characterId,
            ["character"] = characterName,
            ["character_name"] = characterName,
            ["ascension"] = TryRead(() => runState.AscensionLevel, 0),
            ["ascension_effects"] = Array.Empty<object>(),
            ["game_mode"] = TryRead(() => runState.GameMode.ToString().ToLowerInvariant(), null),
            ["dominion_id"] = null,
            ["is_custom_game"] = false,
            ["is_rotating_character"] = false,
            ["floor"] = TryRead(() => runState.TotalFloor, 0),
            ["current_hp"] = currentHp,
            ["max_hp"] = maxHp,
            ["hp"] = $"{currentHp}/{maxHp}",
            ["gold"] = TryRead(() => player.Gold, 0),
            ["max_energy"] = TryRead(() => player.MaxEnergy, 0),
            ["base_orb_slots"] = TryRead(() => player.BaseOrbSlotCount, 0),
            ["act_id"] = TryRead(() => runState.CurrentActIndex.ToString(), null),
            ["boss_id"] = TryRead(() => runState.Act?.BossEncounter?.Id.Entry, null),
            ["second_boss_id"] = TryRead(() => runState.Act?.SecondBossEncounter?.Id.Entry, null),
            ["boss_ids"] = BuildBossIds(runState),
            ["deck"] = BuildDeck(player),
            ["relics"] = BuildRelics(player),
            ["players"] = BuildPlayers(runState, player),
            ["potions"] = BuildPotions(player, screenContext, combatState),
            ["piles"] = null
        };
    }

    private static string[] BuildBossIds(RunState runState)
    {
        try
        {
            var ids = new List<string>();
            var first = runState.Act?.BossEncounter?.Id.Entry;
            if (!string.IsNullOrEmpty(first))
            {
                ids.Add(first);
            }
            var second = runState.Act?.SecondBossEncounter?.Id.Entry;
            if (!string.IsNullOrEmpty(second) && !string.Equals(second, first, StringComparison.OrdinalIgnoreCase))
            {
                ids.Add(second);
            }
            return ids.ToArray();
        }
        catch
        {
            return Array.Empty<string>();
        }
    }

    private static object[] BuildDeck(Player player)
    {
        try
        {
            var cards = player.Deck.Cards;
            var result = new object[cards.Count];
            for (var i = 0; i < cards.Count; i++)
            {
                var payload = CardPayloads.Build(cards[i]);
                payload["index"] = i;
                result[i] = payload;
            }
            return result;
        }
        catch (Exception ex)
        {
            Log.Warn($"[{ModInfo.Id}] failed to read deck: {ex.Message}");
            return Array.Empty<object>();
        }
    }

    private static object[] BuildRelics(Player player)
    {
        try
        {
            var relics = new List<object>();
            var index = 0;
            foreach (var relic in player.Relics)
            {
                relics.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["index"] = index++,
                    ["relic_id"] = TryRead(() => relic.Id.Entry, ""),
                    ["name"] = TryRead(() => relic.Title.GetFormattedText(), ""),
                    ["description"] = TryRead(() => relic.DynamicDescription?.GetRawText(), null),
                    ["stack"] = TryRead(() => relic.ShowCounter ? relic.DisplayAmount : (int?)null, null),
                    ["is_melted"] = TryRead(() => relic.IsMelted, false),
                    ["is_used_up"] = TryRead(() => relic.IsUsedUp, false),
                    ["status"] = TryRead(() => relic.Status.ToString().ToLowerInvariant(), "normal")
                });
            }
            return relics.ToArray();
        }
        catch (Exception ex)
        {
            Log.Warn($"[{ModInfo.Id}] failed to read relics: {ex.Message}");
            return Array.Empty<object>();
        }
    }

    private static object[] BuildPotions(Player player, IScreenContext? screenContext, CombatState? combatState)
    {
        try
        {
            var potions = new List<object>();
            var index = 0;
            foreach (var potion in player.PotionSlots)
            {
                var requiresTarget = potion != null && PotionRequiresTarget(combatState, potion);
                potions.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["index"] = index++,
                    ["potion_id"] = potion?.Id.Entry,
                    ["name"] = potion?.Title.GetFormattedText(),
                    ["description"] = potion == null ? null : TryRead(() => potion.DynamicDescription?.GetRawText(), null),
                    ["rarity"] = potion?.Rarity.ToString(),
                    ["occupied"] = potion != null,
                    ["usage"] = potion?.Usage.ToString(),
                    ["target_type"] = potion?.TargetType.ToString(),
                    ["is_queued"] = TryRead(() => potion != null && potion.IsQueued, false),
                    ["requires_target"] = requiresTarget,
                    ["target_index_space"] = potion == null ? null : GetPotionTargetIndexSpace(combatState, potion),
                    ["valid_target_indices"] = potion == null ? Array.Empty<int>() : GetPotionTargetIndices(combatState, potion),
                    ["can_use"] = IsPotionUsable(screenContext, combatState, player, potion),
                    ["can_discard"] = TryRead(() => screenContext is not MegaCrit.Sts2.Core.Nodes.Screens.CardSelection.NCardRewardSelectionScreen, true)
                        && IsPotionDiscardable(player, potion)
                });
            }
            return potions.ToArray();
        }
        catch (Exception ex)
        {
            Log.Warn($"[{ModInfo.Id}] failed to read potions: {ex.Message}");
            return Array.Empty<object>();
        }
    }

    private static bool IsPotionDiscardable(Player player, PotionModel? potion)
    {
        if (potion == null)
        {
            return false;
        }
        return TryRead(() => !potion.IsQueued && !potion.Owner.Creature.IsDead && player.CanUseOrRemovePotions, false);
    }

    private static bool PotionRequiresExplicitPlayerSelection(CombatState? combatState, PotionModel potion)
    {
        if (combatState == null || !TryRead(() => CombatManager.Instance.IsInProgress, false))
        {
            return false;
        }
        return TryRead(() => potion.Owner.RunState.Players.Count > 1 && combatState.PlayerCreatures.Count(creature => creature.IsAlive) > 1, false);
    }

    private static bool PotionRequiresTarget(CombatState? combatState, PotionModel potion)
    {
        return potion.TargetType switch
        {
            TargetType.AnyEnemy => true,
            TargetType.AnyPlayer => PotionRequiresExplicitPlayerSelection(combatState, potion),
            TargetType.AnyAlly => combatState != null && GetTargetablePlayerIndices(combatState, potion.Owner, allowSelf: false).Length > 0,
            _ => false
        };
    }

    private static bool IsPotionTargetSupported(CombatState? combatState, PotionModel potion)
    {
        return potion.TargetType switch
        {
            TargetType.AnyEnemy => GetTargetableEnemyIndices(combatState).Length > 0,
            TargetType.AnyPlayer => PotionRequiresExplicitPlayerSelection(combatState, potion)
                ? GetTargetablePlayerIndices(combatState, potion.Owner, allowSelf: true).Length > 0
                : true,
            TargetType.AnyAlly => GetTargetablePlayerIndices(combatState, potion.Owner, allowSelf: false).Length > 0,
            _ => true
        };
    }

    private static string? GetPotionTargetIndexSpace(CombatState? combatState, PotionModel potion)
    {
        return potion.TargetType switch
        {
            TargetType.AnyEnemy => "enemies",
            TargetType.AnyPlayer when PotionRequiresExplicitPlayerSelection(combatState, potion) => "players",
            TargetType.AnyAlly => "players",
            _ => null
        };
    }

    private static int[] GetPotionTargetIndices(CombatState? combatState, PotionModel potion)
    {
        if (combatState == null)
        {
            return Array.Empty<int>();
        }
        return potion.TargetType switch
        {
            TargetType.AnyEnemy => GetTargetableEnemyIndices(combatState),
            TargetType.AnyPlayer when PotionRequiresExplicitPlayerSelection(combatState, potion) => GetTargetablePlayerIndices(combatState, potion.Owner, allowSelf: true),
            TargetType.AnyAlly => GetTargetablePlayerIndices(combatState, potion.Owner, allowSelf: false),
            _ => Array.Empty<int>()
        };
    }

    private static bool IsPotionUsable(IScreenContext? screenContext, CombatState? combatState, Player player, PotionModel? potion)
    {
        if (!IsPotionDiscardable(player, potion) || potion == null)
        {
            return false;
        }
        if (!TryRead(() => potion.PassesCustomUsabilityCheck, false) || !IsPotionTargetSupported(combatState, potion))
        {
            return false;
        }
        return potion.Usage switch
        {
            PotionUsage.AnyTime => true,
            PotionUsage.CombatOnly => ComputeCombatActionsUsable(screenContext, combatState, GetLocalPlayer(combatState) ?? player, out _),
            _ => false
        };
    }

    private static object[] BuildPlayers(RunState runState, Player localPlayer)
    {
        try
        {
            var players = new List<object>();
            foreach (var player in runState.Players)
            {
                players.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["player_id"] = player.NetId.ToString(),
                    ["slot_index"] = runState.GetPlayerSlotIndex(player),
                    ["is_local"] = player.NetId == localPlayer.NetId,
                    ["character_id"] = TryRead(() => player.Character.Id.Entry, ""),
                    ["character_name"] = TryRead(() => player.Character.Title.GetFormattedText(), ""),
                    ["current_hp"] = TryRead(() => player.Creature.CurrentHp, 0),
                    ["max_hp"] = TryRead(() => player.Creature.MaxHp, 0),
                    ["gold"] = TryRead(() => player.Gold, 0),
                    ["relics"] = Array.Empty<object>()
                });
            }
            return players.ToArray();
        }
        catch
        {
            return Array.Empty<object>();
        }
    }

    private static Dictionary<string, object?>? BuildMap(RunState? runState, bool isOpen)
    {
        if (runState == null || runState.Map == null ||
            runState.Map.StartingMapPoint == null || runState.Map.BossMapPoint == null)
        {
            return null;
        }

        try
        {
            var map = runState.Map;
            var currentCoord = runState.CurrentMapCoord;
            var visited = new HashSet<MapCoord>(runState.VisitedMapCoords);

            var pointsByCoord = new Dictionary<MapCoord, MapPoint>();
            void AddPoint(MapPoint? point)
            {
                if (point != null) pointsByCoord[point.coord] = point;
            }
            foreach (var point in map.GetAllMapPoints()) AddPoint(point);
            AddPoint(map.StartingMapPoint);
            AddPoint(map.BossMapPoint);
            AddPoint(map.SecondBossMapPoint);

            var availableCoords = new HashSet<MapCoord>();
            if (isOpen)
            {
                var origin = currentCoord.HasValue && pointsByCoord.TryGetValue(currentCoord.Value, out var currentPoint)
                    ? currentPoint
                    : map.StartingMapPoint;
                if (origin != null)
                {
                    foreach (var child in origin.Children)
                    {
                        if (child != null && !visited.Contains(child.coord))
                        {
                            availableCoords.Add(child.coord);
                        }
                    }
                }
            }

            var nodes = new List<object>();
            foreach (var point in pointsByCoord.Values.OrderBy(p => p.coord.row).ThenBy(p => p.coord.col))
            {
                var isAvailable = availableCoords.Contains(point.coord);
                var isVisited = visited.Contains(point.coord);
                var isCurrent = currentCoord.HasValue && currentCoord.Value == point.coord;
                var state = isAvailable
                    ? "Travelable"
                    : (isVisited || isCurrent ? "Traveled" : "Untravelable");

                nodes.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["row"] = point.coord.row,
                    ["col"] = point.coord.col,
                    ["node_type"] = TryRead(() => point.PointType.ToString(), ""),
                    ["state"] = state,
                    ["visited"] = isVisited,
                    ["is_current"] = isCurrent,
                    ["is_available"] = isAvailable,
                    ["is_start"] = point.coord == map.StartingMapPoint.coord,
                    ["is_boss"] = point.coord == map.BossMapPoint.coord,
                    ["is_second_boss"] = map.SecondBossMapPoint != null && point.coord == map.SecondBossMapPoint.coord,
                    ["parents"] = point.parents
                        .Where(parent => parent != null)
                        .OrderBy(parent => parent.coord.row)
                        .ThenBy(parent => parent.coord.col)
                        .Select(parent => CoordDict(parent.coord))
                        .ToArray(),
                    ["children"] = point.Children
                        .Where(child => child != null)
                        .OrderBy(child => child.coord.row)
                        .ThenBy(child => child.coord.col)
                        .Select(child => CoordDict(child.coord))
                        .ToArray()
                });
            }

            var availableNodes = nodes
                .OfType<Dictionary<string, object?>>()
                .Where(node => (bool)node["is_available"]!)
                .OrderBy(node => (int)node["row"]!)
                .ThenBy(node => (int)node["col"]!)
                .Select((node, index) => new Dictionary<string, object?>(StringComparer.Ordinal)
                {
                    ["index"] = index,
                    ["row"] = node["row"],
                    ["col"] = node["col"],
                    ["node_type"] = node["node_type"],
                    ["state"] = node["state"],
                    ["vote_count"] = 0,
                    ["has_local_vote"] = false,
                    ["voted_player_ids"] = Array.Empty<string>()
                })
                .ToArray();

            return new Dictionary<string, object?>(StringComparer.Ordinal)
            {
                ["is_open"] = isOpen,
                ["current_node"] = currentCoord.HasValue ? CoordDict(currentCoord.Value) : null,
                ["is_travel_enabled"] = isOpen && availableNodes.Length > 0,
                ["is_traveling"] = TryRead(() => NMapScreen.Instance != null && NMapScreen.Instance.IsTraveling, false),
                ["map_generation_count"] = TryRead(() => RunManager.Instance.MapSelectionSynchronizer.MapGenerationCount, 0),
                ["rows"] = TryRead(() => map.GetRowCount(), 0),
                ["cols"] = TryRead(() => map.GetColumnCount(), 0),
                ["starting_node"] = CoordDict(map.StartingMapPoint.coord),
                ["boss_node"] = CoordDict(map.BossMapPoint.coord),
                ["second_boss_node"] = map.SecondBossMapPoint != null ? CoordDict(map.SecondBossMapPoint.coord) : null,
                ["traveled_color"] = TryRead(() => "#" + runState.Act.MapTraveledColor.ToHtml(false), "#28231D"),
                ["untraveled_color"] = TryRead(() => "#" + runState.Act.MapUntraveledColor.ToHtml(false), "#877256"),
                ["bg_color"] = TryRead(() => "#" + runState.Act.MapBgColor.ToHtml(false), "#A78A67"),
                ["visited_path"] = TryRead(() => runState.VisitedMapCoords.Select(CoordDict).ToArray(), Array.Empty<object>()),
                ["nodes"] = nodes.ToArray(),
                ["available_nodes"] = availableNodes,
                ["local_vote"] = null,
                ["player_votes"] = Array.Empty<object>()
            };
        }
        catch (Exception ex)
        {
            Log.Warn($"[{ModInfo.Id}] failed to read map: {ex.Message}");
            return null;
        }
    }

    private static Dictionary<string, object?>? BuildShopStub(string screen)
    {
        if (screen != "SHOP")
        {
            return null;
        }

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["is_open"] = false,
            ["can_open"] = false,
            ["can_close"] = false,
            ["cards"] = Array.Empty<object>(),
            ["relics"] = Array.Empty<object>(),
            ["potions"] = Array.Empty<object>(),
            ["card_removal"] = null,
            ["is_blitz"] = false,
            ["blitz_choices_remaining"] = null,
            ["blitz_entries"] = Array.Empty<object>()
        };
    }

    private static Dictionary<string, object?>? BuildCombatStub(string screen, bool inCombat)
    {
        if (screen != "COMBAT" && !inCombat)
        {
            return null;
        }

        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["action_readiness"] = new Dictionary<string, object?>
            {
                ["can_use_combat_actions"] = false,
                ["reason"] = "read-only-mvp"
            },
            ["player"] = new Dictionary<string, object?>(),
            ["players"] = Array.Empty<object>(),
            ["hand"] = Array.Empty<object>(),
            ["enemies"] = Array.Empty<object>(),
            ["end_turn_will_kill_player"] = false,
            ["lethal_risks"] = Array.Empty<object>()
        };
    }

    private static Dictionary<string, object?> CoordDict(MapCoord coord) => new(StringComparer.Ordinal)
    {
        ["row"] = coord.row,
        ["col"] = coord.col
    };

    public static string ResolveCurrentScreen() => ResolveScreen(ActiveScreenContext.Instance.GetCurrentScreen());

    public static string ResolveScreen(IScreenContext? screenContext)
    {
        if (GetOpenModal() != null)
        {
            return "MODAL";
        }

        if (screenContext == null)
        {
            return "UNKNOWN";
        }

        if (IsPauseMenuOpen(screenContext))
        {
            return "PAUSE_MENU";
        }

        var typeName = screenContext.GetType().Name;
        if (screenContext is NUnlockScreen)
        {
            return "UNLOCK";
        }
        if (screenContext is NChooseABundleSelectionScreen)
        {
            return "BUNDLE_SELECTION";
        }
        if (screenContext is NCardsViewScreen)
        {
            return "CARDS_VIEW";
        }
        if (screenContext is NCardPileScreen)
        {
            return "CARD_PILE";
        }
        if (screenContext is NCardGridSelectionScreen)
        {
            return "CARD_SELECTION";
        }
        if (screenContext is NInspectCardScreen)
        {
            return "CARD_INSPECT";
        }
        if (screenContext is NInspectRelicScreen)
        {
            return "RELIC_INSPECT";
        }
        switch (typeName)
        {
            case "NMainMenu":
            case "NSubmenu":
            case "NLogoAnimation":
                return "MAIN_MENU";
            case "NSingleplayerSubmenu":
                return "SINGLEPLAYER_MENU";
            case "NCharacterSelectScreen":
            case "NCustomRunScreen":
                return "CHARACTER_SELECT";
            case "NBlitzScreen":
            case "NDreadScreen":
                return "CHARACTER_SELECT";
            case "NMapScreen":
            case "NMapRoom":
                return "MAP";
            case "NCombatRoom":
                return "COMBAT";
            case "NMerchantRoom":
            case "NMerchantInventory":
            case "NBlitzMerchantRoom":
                return "SHOP";
            case "NRestSiteRoom":
                return "REST";
            case "NEventRoom":
                return "EVENT";
            case "NRewardsScreen":
            case "NCardRewardSelectionScreen":
                return "REWARD";
            case "NChooseARelicSelection":
                return "RELIC_SELECTION";
            case "NTreasureRoom":
                return "CHEST";
            case "NGameOverScreen":
                return "GAME_OVER";
            case "NUnlockScreen":
                return "UNLOCK";
            case "NCrystalSphereScreen":
                return "CRYSTAL_SPHERE";
            case "NTimelineScreen":
                return "TIMELINE";
            case "NCapstoneSubmenuStack":
                return "CAPSTONE_SELECTION";
            case "NCardsViewScreen":
                return "CARDS_VIEW";
            default:
                if (typeName.Contains("Deck", StringComparison.Ordinal) ||
                    typeName.Contains("CardSelection", StringComparison.Ordinal) ||
                    typeName.Contains("CardGridSelection", StringComparison.Ordinal))
                {
                    return "CARD_SELECTION";
                }

                lock (ScreenLogLock)
                {
                    if (LoggedScreenTypes.Add(typeName))
                    {
                        Log.Warn($"[{ModInfo.Id}] unhandled screen type: {screenContext.GetType().FullName}");
                    }
                }
                return "UNKNOWN";
        }
    }

    private static T TryRead<T>(Func<T> read, T fallback)
    {
        try
        {
            var value = read();
            return value == null ? fallback : value;
        }
        catch
        {
            return fallback;
        }
    }

    private static string GetGameVersion()
    {
        if (_gameVersion != null)
        {
            return _gameVersion;
        }

        try
        {
            var assemblyDir = Path.GetDirectoryName(typeof(RunManager).Assembly.Location);
            if (!string.IsNullOrEmpty(assemblyDir))
            {
                var releaseInfoPath = Path.GetFullPath(Path.Combine(assemblyDir, "..", "release_info.json"));
                if (File.Exists(releaseInfoPath))
                {
                    using var document = JsonDocument.Parse(File.ReadAllText(releaseInfoPath));
                    if (document.RootElement.TryGetProperty("version", out var version) &&
                        version.ValueKind == JsonValueKind.String)
                    {
                        _gameVersion = version.GetString();
                        return _gameVersion ?? "unknown";
                    }
                }
            }
        }
        catch
        {
            // Keep health endpoint usable even if release_info.json is unavailable.
        }

        _gameVersion = "unknown";
        return _gameVersion;
    }
}