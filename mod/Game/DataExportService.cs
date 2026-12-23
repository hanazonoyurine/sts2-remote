using System.Collections;
using System.Reflection;
using System.Text.RegularExpressions;
using MegaCrit.Sts2.Core.CardSelection;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Helpers;
using MegaCrit.Sts2.Core.Localization;
using MegaCrit.Sts2.Core.Localization.DynamicVars;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Rooms;

namespace Sts2Remote.Game;

/// <summary>
/// Read-only metadata collections consumed by the web client. Models are read from
/// the running game so IDs, localized names and descriptions always match the version
/// that is actually loaded.
/// </summary>
internal static partial class DataExportService
{
    public static readonly string[] CollectionNames =
    {
        "cards", "relics", "monsters", "potions", "events", "powers", "characters",
        "localization", "ancient-dialogues", "relic-values", "potion-values", "hover-tips", "assets"
    };

    private static readonly Regex MarkupRegex = new(@"\[[^\]]*\]", RegexOptions.Compiled);
    private static readonly Regex WhitespaceRegex = new(@"\s+", RegexOptions.Compiled);
    private static readonly BindingFlags CanonicalVarsFlags =
        BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
    private static readonly MethodInfo? UpgradeMethod = ResolveUpgradeMethod();

    private static readonly object CacheGate = new();
    private static readonly Dictionary<string, object> Cache = new(StringComparer.Ordinal);

    public static object GetCollection(string collection)
    {
        var name = collection.Trim().ToLowerInvariant();
        if (!CollectionNames.Contains(name, StringComparer.Ordinal))
        {
            throw new ApiException(404, "collection_not_found", $"Unknown data collection: {collection}", new { collection });
        }

        if (name is "localization" or "ancient-dialogues")
        {
            // These collections follow LocManager state (language, overrides) and must not be pinned forever.
            return BuildCollection(name);
        }

        lock (CacheGate)
        {
            if (Cache.TryGetValue(name, out var cached))
            {
                return cached;
            }

            var payload = BuildCollection(name);
            Cache[name] = payload;
            return payload;
        }
    }

    internal static string LocalizationVersion
    {
        get
        {
            var manager = LocManager.Instance;
            return string.IsNullOrWhiteSpace(manager?.Language) ? "eng" : manager!.Language;
        }
    }

    private static object BuildCollection(string name)
    {
        return name switch
        {
            "cards" => ExportCards(),
            "relics" => ExportRelics(),
            "monsters" => ExportMonsters(),
            "potions" => ExportPotions(),
            "events" => ExportEvents(),
            "powers" => ExportPowers(),
            "characters" => ExportCharacters(),
            "localization" => ExportLocalization(),
            "ancient-dialogues" => ExportAncientDialogues(),
            "relic-values" => ExportRelicValues(),
            "potion-values" => ExportPotionValues(),
            "hover-tips" => ExportHoverTips(),
            "assets" => ExportAssets(),
            _ => throw new ApiException(404, "collection_not_found", $"Unknown data collection: {name}", new { collection = name })
        };
    }

    private static object ExportCards()
    {
        return ModelDb.AllCards
            .OrderBy(card => card.Id.Entry, StringComparer.Ordinal)
            .Select(card =>
            {
                var dynamicValues = BuildCardDynamicValues(card, detachedCopy: false);
                return new
                {
                    id = card.Id.Entry,
                    name = card.Title,
                    description = ResolveCardRulesText(card),
                    description_raw = RawCardRulesText(card),
                    type = card.Type.ToString(),
                    rarity = card.Rarity.ToString(),
                    target = card.TargetType.ToString(),
                    cost = card.EnergyCost.Canonical,
                    is_x_cost = card.EnergyCost.CostsX,
                    star_cost = card.CanonicalStarCost >= 0 ? (int?)card.CanonicalStarCost : null,
                    is_x_star_cost = card.HasStarCostX,
                    color = CardColor(card),
                    damage = FindDynamicValue(dynamicValues, "damage"),
                    block = FindDynamicValue(dynamicValues, "block"),
                    keywords = card.Keywords.Select(keyword => keyword.ToString()).OrderBy(value => value, StringComparer.Ordinal).ToArray(),
                    tags = card.Tags.Select(tag => tag.ToString()).OrderBy(value => value, StringComparer.Ordinal).ToArray(),
                    vars = dynamicValues.Select(value => new
                    {
                        name = value.Name,
                        base_value = value.BaseValue,
                        current_value = value.CurrentValue,
                        enchanted_value = value.EnchantedValue,
                        is_modified = value.IsModified,
                        was_just_upgraded = value.WasJustUpgraded
                    }).ToArray(),
                    upgrade = BuildCardUpgrade(card)
                };
            })
            .ToArray();
    }

    private static object ExportRelics()
    {
        return ModelDb.AllRelics
            .OrderBy(relic => relic.Id.Entry, StringComparer.Ordinal)
            .Select(relic => new
            {
                id = relic.Id.Entry,
                name = LocText(relic.Title),
                description = RawDescription(() => relic.DynamicDescription),
                rarity = relic.Rarity.ToString(),
                pool = relic.Pool.Id.Entry.ToLowerInvariant(),
                is_melted = relic.IsMelted
            })
            .ToArray();
    }

    private static object ExportPotions()
    {
        return ModelDb.AllPotions
            .OrderBy(potion => potion.Id.Entry, StringComparer.Ordinal)
            .Select(potion => new
            {
                id = potion.Id.Entry,
                name = LocText(potion.Title),
                description = RawDescription(() => potion.DynamicDescription),
                rarity = potion.Rarity.ToString(),
                pool = potion.Pool.Id.Entry.ToLowerInvariant(),
                usage = potion.Usage.ToString(),
                target_type = potion.TargetType.ToString()
            })
            .ToArray();
    }

    private static object ExportEvents()
    {
        return ModelDb.AllEvents
            .OrderBy(eventModel => eventModel.Id.Entry, StringComparer.Ordinal)
            .Select(eventModel => new
            {
                id = eventModel.Id.Entry,
                name = LocText(eventModel.Title),
                type = eventModel is AncientEventModel ? "Ancient" : "Event",
                act = EventAct(eventModel),
                description = LocText(eventModel.InitialDescription),
                options = BuildEventOptions(eventModel)
            })
            .ToArray();
    }

    private static object ExportPowers()
    {
        return ModelDb.AllPowers
            .OrderBy(power => power.Id.Entry, StringComparer.Ordinal)
            .Select(power => new
            {
                id = power.Id.Entry,
                name = LocText(power.Title),
                description = LocText(power.Description),
                type = power.Type.ToString(),
                stack_type = power.StackType.ToString(),
                allow_negative = power.AllowNegative
            })
            .ToArray();
    }

    private static object ExportCharacters()
    {
        return ModelDb.AllCharacters
            .OrderBy(character => character.Id.Entry, StringComparer.Ordinal)
            .Select(character => new
            {
                id = character.Id.Entry,
                name = LocText(character.Title),
                description = TryLoc("characters", character.Id.Entry + ".description"),
                starting_hp = character.StartingHp,
                starting_gold = character.StartingGold,
                max_energy = character.MaxEnergy,
                orb_slots = character.BaseOrbSlotCount,
                arrow_slots = ResolveArrowSlots(character),
                gender = character.Gender.ToString(),
                color = character.CardPool.Title.ToLowerInvariant(),
                starting_deck = character.StartingDeck.Select(card => card.Id.Entry).ToArray(),
                starting_relics = character.StartingRelics.Select(relic => relic.Id.Entry).ToArray(),
                starting_potions = character.StartingPotions.Select(potion => potion.Id.Entry).ToArray()
            })
            .ToArray();
    }

    private static object ExportMonsters()
    {
        return ModelDb.Monsters
            .OrderBy(monster => monster.Id.Entry, StringComparer.Ordinal)
            .Select(monster => new
            {
                id = monster.Id.Entry,
                name = LocText(monster.Title),
                type = MonsterType(monster),
                min_hp = monster.MinInitialHp,
                max_hp = monster.MaxInitialHp,
                moves = BuildMonsterMoves(monster),
                damage_values = (object?)null,
                block_values = (object?)null
            })
            .ToArray();
    }

    private static object ExportRelicValues()
    {
        var values = new SortedDictionary<string, SortedDictionary<string, object>>(StringComparer.Ordinal);
        var energyPrefix = new SortedDictionary<string, string>(StringComparer.Ordinal);
        foreach (var relic in ModelDb.AllRelics.OrderBy(relic => relic.Id.Entry, StringComparer.Ordinal))
        {
            var id = relic.Id.Entry;
            values[id] = ReadCanonicalVars(relic);
            try
            {
                var prefix = EnergyIconHelper.GetPrefix(relic);
                if (!string.IsNullOrWhiteSpace(prefix) && !string.Equals(prefix, "colorless", StringComparison.OrdinalIgnoreCase))
                {
                    energyPrefix[id] = prefix;
                }
            }
            catch
            {
                // Some non-pool relics do not define an energy prefix.
            }
        }

        var dynamicVars = new SortedDictionary<string, object>(StringComparer.Ordinal)
        {
            ["EMBER_TEA"] = new Dictionary<string, object> { ["Combats"] = new { kind = "displayAmount" } },
            ["PAELS_CLAW"] = new Dictionary<string, object>
            {
                ["EnchantmentName"] = new { kind = "enchantment", id = "GOOPY" }
            },
            ["PAELS_GROWTH"] = new Dictionary<string, object>
            {
                ["EnchantmentName"] = new { kind = "enchantment", id = "CLONE" }
            },
            ["PAELS_TOOTH"] = new Dictionary<string, object>
            {
                ["CardTitles"] = new { kind = "paelsToothCardTitles" }
            },
            ["ROYAL_STAMP"] = new Dictionary<string, object>
            {
                ["Enchantment"] = new { kind = "enchantment", id = "ROYALLY_APPROVED" }
            },
            ["SEA_GLASS"] = new Dictionary<string, object>
            {
                ["Character"] = new { kind = "seaGlassCharacter" }
            },
            ["WINGED_BOOTS"] = new Dictionary<string, object> { ["Rooms"] = new { kind = "displayAmount" } },
            ["WONGOS_MYSTERY_TICKET"] = new Dictionary<string, object>
            {
                ["RemainingCombats"] = new { kind = "displayAmount" }
            },
            ["WUPPY"] = new Dictionary<string, object>
            {
                ["CurrentHp"] = new { kind = "displayAmount" },
                ["MaxHp"] = new { kind = "wuppyMaxHp" }
            }
        };

        return new
        {
            values,
            energy_prefix = energyPrefix,
            dynamic_vars = dynamicVars
        };
    }

    private static object ExportPotionValues()
    {
        var values = new SortedDictionary<string, SortedDictionary<string, object>>(StringComparer.Ordinal);
        foreach (var potion in ModelDb.AllPotions.OrderBy(potion => potion.Id.Entry, StringComparer.Ordinal))
        {
            values[potion.Id.Entry] = ReadCanonicalVars(potion);
        }

        return new { values };
    }

    private static string CardColor(CardModel card)
    {
        return card.Pool.IsColorless ? "colorless" : card.Pool.Title.ToLowerInvariant();
    }

    private static string EventAct(EventModel eventModel)
    {
        var act = ModelDb.Acts.FirstOrDefault(candidate => candidate.AllEvents.Contains(eventModel));
        return act == null ? "Shared" : LocText(act.Title) ?? "Shared";
    }

    private static string MonsterType(MonsterModel monster)
    {
        var roomType = ModelDb.AllEncounters
            .Where(encounter => encounter.AllPossibleMonsters.Contains(monster))
            .Select(encounter => encounter.RoomType)
            .OrderByDescending(value => value)
            .FirstOrDefault();
        return roomType switch
        {
            RoomType.Boss => "Boss",
            RoomType.Elite => "Elite",
            RoomType.Monster => "Normal",
            _ => "Unknown"
        };
    }

    private static object[] BuildMonsterMoves(MonsterModel monster)
    {
        try
        {
            var locBase = monster.Title?.LocEntryKey is { } titleKey && titleKey.EndsWith(".name", StringComparison.Ordinal)
                ? titleKey[..^".name".Length]
                : monster.Id.Entry;
            var prefix = locBase + ".moves.";
            var entries = new List<object>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var locString in LocManager.Instance.GetTable("monsters").GetLocStringsWithPrefix(locBase + ".moves"))
            {
                var key = locString.LocEntryKey;
                if (string.IsNullOrEmpty(key)
                    || !key.StartsWith(prefix, StringComparison.Ordinal)
                    || !key.EndsWith(".title", StringComparison.Ordinal))
                {
                    continue;
                }

                var suffix = key[prefix.Length..];
                var separator = suffix.IndexOf('.');
                var moveId = separator >= 0 ? suffix[..separator] : suffix;
                if (string.IsNullOrEmpty(moveId) || !seen.Add(moveId))
                {
                    continue;
                }

                entries.Add(new
                {
                    id = moveId,
                    name = LocText(locString) ?? string.Empty
                });
            }
            return entries.ToArray();
        }
        catch
        {
            return Array.Empty<object>();
        }
    }

    private static object? BuildCardUpgrade(CardModel card)
    {
        try
        {
            if (card.CurrentUpgradeLevel >= card.MaxUpgradeLevel)
            {
                return null;
            }
            if (UpgradeMethod == null)
            {
                return new { status = "unavailable", reason = "upgrade_preview_failed" };
            }

            var upgraded = ModelDb.GetById<CardModel>(card.Id).ToMutable();
            for (var level = 0; level <= card.CurrentUpgradeLevel; level++)
            {
                if (UpgradeMethod.GetParameters().Length == 1)
                {
                    UpgradeMethod.Invoke(upgraded, new object[] { false });
                }
                else
                {
                    UpgradeMethod.Invoke(upgraded, null);
                }
            }
            upgraded.FinalizeUpgradeInternal();
            var vars = BuildCardDynamicValues(upgraded, detachedCopy: true);
            return new
            {
                status = "available",
                description = NormalizeCardRulesText(upgraded.GetDescriptionForPile(PileType.None)),
                cost = upgraded.EnergyCost.GetWithModifiers(CostModifiers.All),
                star_cost = Math.Max(0, upgraded.GetStarCostWithModifiers()),
                upgrade_level = upgraded.CurrentUpgradeLevel,
                vars = vars.Select(value => new
                {
                    name = value.Name,
                    base_value = value.BaseValue,
                    current_value = value.CurrentValue
                }).ToArray()
            };
        }
        catch
        {
            return new { status = "unavailable", reason = "upgrade_preview_failed" };
        }
    }

    private static CardDynamicValueInfo[] BuildCardDynamicValues(CardModel? card, bool detachedCopy)
    {
        if (card == null)
        {
            return Array.Empty<CardDynamicValueInfo>();
        }

        try
        {
            var vars = detachedCopy ? card.DynamicVars : card.DynamicVars.Clone(card);
            card.UpdateDynamicVarPreview(CardPreviewMode.Normal, card.CurrentTarget, vars);
            return vars.Values
                .Select(dynamicVar => new CardDynamicValueInfo(
                    dynamicVar.Name,
                    (int)dynamicVar.BaseValue,
                    (int)dynamicVar.PreviewValue,
                    (int)dynamicVar.EnchantedValue,
                    (int)dynamicVar.PreviewValue != (int)dynamicVar.BaseValue
                        || (int)dynamicVar.EnchantedValue != (int)dynamicVar.BaseValue,
                    dynamicVar.WasJustUpgraded))
                .OrderBy(value => value.Name, StringComparer.Ordinal)
                .ToArray();
        }
        catch when (!detachedCopy)
        {
            return Array.Empty<CardDynamicValueInfo>();
        }
    }

    private static int? FindDynamicValue(CardDynamicValueInfo[] values, string name)
    {
        foreach (var value in values)
        {
            if (string.Equals(value.Name, name, StringComparison.OrdinalIgnoreCase))
            {
                return value.CurrentValue;
            }
        }
        return null;
    }

    private static string ResolveCardRulesText(CardModel? card)
    {
        if (card == null)
        {
            return string.Empty;
        }

        try
        {
            card.UpdateDynamicVarPreview(CardPreviewMode.Normal, card.CurrentTarget, card.DynamicVars);
            var resolved = card.GetDescriptionForPile(card.Pile?.Type ?? PileType.None, card.CurrentTarget);
            if (!string.IsNullOrWhiteSpace(resolved))
            {
                return NormalizeCardRulesText(resolved);
            }
        }
        catch
        {
            // Fall back to the raw template below.
        }

        return RawCardRulesText(card);
    }

    private static string RawCardRulesText(CardModel? card)
    {
        if (card == null)
        {
            return string.Empty;
        }

        try
        {
            var raw = card.Description?.GetRawText();
            return string.IsNullOrWhiteSpace(raw) ? string.Empty : NormalizeCardRulesText(raw);
        }
        catch
        {
            return string.Empty;
        }
    }

    private static string NormalizeCardRulesText(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return string.Empty;
        }

        var normalized = MarkupRegex.Replace(value, string.Empty);
        return WhitespaceRegex.Replace(normalized, " ").Trim();
    }

    private static string? RawDescription(Func<LocString?> read)
    {
        try
        {
            var text = read()?.GetRawText();
            return string.IsNullOrWhiteSpace(text) ? null : text;
        }
        catch
        {
            return null;
        }
    }

    private static object[] BuildEventOptions(EventModel eventModel)
    {
        try
        {
            var prefix = $"{eventModel.Id.Entry}.pages.INITIAL.options.";
            var result = new List<object>();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            foreach (var locString in eventModel.GameInfoOptions)
            {
                var key = locString.LocEntryKey;
                if (key.EndsWith(".title", StringComparison.Ordinal))
                {
                    key = key[..^".title".Length];
                }
                else if (key.EndsWith(".description", StringComparison.Ordinal))
                {
                    key = key[..^".description".Length];
                }

                if (!key.StartsWith(prefix, StringComparison.Ordinal))
                {
                    continue;
                }

                var optionId = key[prefix.Length..];
                var dot = optionId.IndexOf('.');
                if (dot >= 0)
                {
                    optionId = optionId[..dot];
                }

                if (string.IsNullOrEmpty(optionId) || !seen.Add(optionId))
                {
                    continue;
                }

                result.Add(new
                {
                    id = optionId,
                    title = LocText(eventModel.GetOptionTitle(key)) ?? string.Empty,
                    description = LocText(eventModel.GetOptionDescription(key)) ?? string.Empty
                });
            }
            return result.ToArray();
        }
        catch
        {
            return Array.Empty<object>();
        }
    }

    private static int ResolveArrowSlots(CharacterModel character)
    {
        foreach (var name in new[] { "BaseArrowSlotCount", "ArrowSlotCount", "StartingArrowSlots" })
        {
            try
            {
                var property = character.GetType().GetProperty(name, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                if (property?.GetValue(character) is int count)
                {
                    return count;
                }

                var field = character.GetType().GetField(name, BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                if (field?.GetValue(character) is int fieldCount)
                {
                    return fieldCount;
                }
            }
            catch
            {
                // try the next candidate
            }
        }

        return string.Equals(character.Id.Entry, "FOOL", StringComparison.OrdinalIgnoreCase) ? 1 : 0;
    }

    private static SortedDictionary<string, object> ReadCanonicalVars(AbstractModel model)
    {
        var result = new SortedDictionary<string, object>(StringComparer.Ordinal);
        try
        {
            PropertyInfo? property = null;
            for (var type = model.GetType(); type != null && property == null; type = type.BaseType)
            {
                property = type.GetProperty("CanonicalVars", CanonicalVarsFlags);
            }

            if (property?.GetValue(model) is not IEnumerable vars)
            {
                return result;
            }

            foreach (var item in vars)
            {
                if (item is not DynamicVar dynamicVar || string.IsNullOrEmpty(dynamicVar.Name))
                {
                    continue;
                }

                result[dynamicVar.Name] = ConvertDynamicVar(dynamicVar);
            }
        }
        catch
        {
            // Keep the rest of the collection usable if one model cannot be inspected.
        }

        return result;
    }

    private static object ConvertDynamicVar(DynamicVar dynamicVar)
    {
        if (dynamicVar is StringVar stringVar)
        {
            return stringVar.StringValue ?? string.Empty;
        }
        if (dynamicVar is BoolVar)
        {
            return 0;
        }

        var value = dynamicVar.BaseValue;
        if (decimal.Truncate(value) == value && value >= long.MinValue && value <= long.MaxValue)
        {
            return (long)value;
        }
        return (double)value;
    }

    private static MethodInfo? ResolveUpgradeMethod()
    {
        try
        {
            var withFlag = typeof(CardModel).GetMethod(
                "UpgradeInternal",
                BindingFlags.Public | BindingFlags.Instance,
                binder: null,
                types: new[] { typeof(bool) },
                modifiers: null);
            if (withFlag != null && withFlag.ReturnType == typeof(void))
            {
                return withFlag;
            }

            var noArgs = typeof(CardModel).GetMethod(
                "UpgradeInternal",
                BindingFlags.Public | BindingFlags.Instance,
                binder: null,
                types: Type.EmptyTypes,
                modifiers: null);
            return noArgs != null && noArgs.ReturnType == typeof(void) ? noArgs : null;
        }
        catch
        {
            return null;
        }
    }

    private static string? LocText(LocString? locString)
    {
        try
        {
            return locString != null && locString.Exists() ? locString.GetFormattedText() : null;
        }
        catch
        {
            return null;
        }
    }

    private static string? TryLoc(string table, string key)
    {
        try
        {
            return LocString.GetIfExists(table, key)?.GetFormattedText();
        }
        catch
        {
            return null;
        }
    }

    private readonly record struct CardDynamicValueInfo(
        string Name,
        int BaseValue,
        int CurrentValue,
        int EnchantedValue,
        bool IsModified,
        bool WasJustUpgraded);
}