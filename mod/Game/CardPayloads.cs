using System.Text.RegularExpressions;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Models;

namespace Sts2Remote.Game;

internal static class CardPayloads
{
    private static readonly Regex LineBreakRegex = new(@"\s*[\r\n]+\s*", RegexOptions.Compiled);

    public static Dictionary<string, object?> Build(CardModel card)
    {
        var raw = RawRulesText(card);
        return new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["card_id"] = Try(() => card.Id.Entry, ""),
            ["name"] = Try(() => card.Title, ""),
            ["upgraded"] = Try(() => card.IsUpgraded, false),
            ["card_type"] = Try(() => card.Type.ToString(), ""),
            ["rarity"] = Try(() => card.Rarity.ToString(), ""),
            ["costs_x"] = Try(() => card.EnergyCost.CostsX, false),
            ["star_costs_x"] = Try(() => card.HasStarCostX, false),
            ["energy_cost"] = Try(() => card.EnergyCost.GetWithModifiers(CostModifiers.All), 0),
            ["star_cost"] = Try(() => Math.Max(0, card.GetStarCostWithModifiers()), 0),
            ["rules_text"] = raw,
            ["resolved_rules_text"] = ResolvedRulesText(card, raw),
            ["dynamic_values"] = Array.Empty<object>()
        };
    }

    public static string RawRulesText(CardModel? card)
    {
        if (card == null)
        {
            return string.Empty;
        }

        try
        {
            return ToSingleLine(card.Description?.GetRawText() ?? string.Empty);
        }
        catch
        {
            return string.Empty;
        }
    }

    public static string ResolvedRulesText(CardModel? card, string? rawFallback = null)
    {
        if (card == null)
        {
            return rawFallback ?? string.Empty;
        }

        try
        {
            card.UpdateDynamicVarPreview(CardPreviewMode.Normal, card.CurrentTarget, card.DynamicVars);
            var text = card.GetDescriptionForPile(card.Pile?.Type ?? PileType.None, card.CurrentTarget);
            if (!string.IsNullOrWhiteSpace(text))
            {
                return ToSingleLine(text);
            }
        }
        catch
        {
            // fall back to raw text below
        }

        return ToSingleLine(rawFallback ?? RawRulesText(card));
    }

    private static string ToSingleLine(string? value)
    {
        if (string.IsNullOrEmpty(value))
        {
            return string.Empty;
        }
        return LineBreakRegex.Replace(value, " ").Trim();
    }

    private static T Try<T>(Func<T> read, T fallback)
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
}