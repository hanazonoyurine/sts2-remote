using System.Reflection;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Entities.Creatures;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Localization.DynamicVars;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.ValueProps;

namespace Sts2Remote.Game;

/// <summary>
/// 为手牌补充逐敌人的实际伤害预览（combat.hand[].vs）。
/// 数值来自游戏自身的 UpdateDynamicVarPreview（已计入力量、虚弱、目标易伤、增伤/上限等），
/// 段数只在能确定时给出；无法确定段数或牌不可出时不猜测。
/// </summary>
internal static class TargetDamagePreview
{
    // 段数在出牌时按条件或消耗动态计算、但预览里看不出来的牌。宁可留空，也不显示错误数值。
    private static readonly HashSet<string> ComputedHitCards = new(StringComparer.Ordinal)
    {
        "Dismantle", "Eradicate", "FiendFire", "FlakCannon", "HeavenlyDrill",
        "MadScience", "RepeatShot", "Skewer", "Spite", "WahBlast", "Whirlwind"
    };

    private static readonly Type? ArrowCommands = typeof(CardModel).Assembly.GetType("MegaCrit.Sts2.Core.Commands.ArrowCmd");
    private static readonly Func<Player, int>? ReadArrowCount = BindArrowCount();
    private static readonly CardTag? ShootTag = Enum.TryParse<CardTag>("Shoot", out var shootTag) ? shootTag : null;

    public static void Populate(
        IReadOnlyList<CardModel> liveHand,
        Dictionary<string, object?>[] handPayloads,
        IReadOnlyList<Creature> enemies)
    {
        foreach (var payload in handPayloads)
        {
            payload["vs"] = null;
            try
            {
                if (!(payload.TryGetValue("playable", out var playable) && playable is true))
                {
                    continue;
                }

                var index = payload.TryGetValue("index", out var indexObj) && indexObj is int i ? i : -1;
                var card = index >= 0 && index < liveHand.Count ? liveHand[index] : null;
                if (card == null)
                {
                    continue;
                }

                var requiresTarget = payload.TryGetValue("requires_target", out var requiresObj) && requiresObj is true;
                var validTargets = payload.TryGetValue("valid_target_indices", out var targetsObj)
                    && targetsObj is IEnumerable<int> targetList
                    ? targetList.ToArray()
                    : Array.Empty<int>();
                var vs = BuildForCard(card, requiresTarget, validTargets, enemies);
                if (vs.Count > 0)
                {
                    payload["vs"] = vs.ToArray();
                }
            }
            catch
            {
                payload["vs"] = null;
            }
        }
    }

    private static List<Dictionary<string, object?>> BuildForCard(
        CardModel card,
        bool requiresTarget,
        int[] validTargets,
        IReadOnlyList<Creature> enemies)
    {
        var result = new List<Dictionary<string, object?>>();
        if (!card.DynamicVars.ContainsKey("Damage") && !card.DynamicVars.ContainsKey("CalculatedDamage"))
        {
            return result;
        }

        // 随机目标/自身目标/AoE 之外的牌不声称对每个敌人有确定总伤。
        if (card.TargetType is not (TargetType.AnyEnemy or TargetType.AllEnemies))
        {
            return result;
        }

        IEnumerable<int> candidates = requiresTarget
            ? validTargets
            : Enumerable.Range(0, enemies.Count);
        foreach (var index in candidates)
        {
            if (index < 0 || index >= enemies.Count)
            {
                continue;
            }

            var enemy = enemies[index];
            if (!enemy.IsAlive || !enemy.IsHittable)
            {
                continue;
            }

            try
            {
                var preview = card.DynamicVars.Clone(card);
                card.UpdateDynamicVarPreview(CardPreviewMode.Normal, enemy, preview);

                decimal perHitValue;
                ValueProp props;
                if (preview.TryGetValue("CalculatedDamage", out var calculated) && calculated is CalculatedDamageVar calculatedDamage)
                {
                    perHitValue = calculatedDamage.PreviewValue;
                    props = calculatedDamage.Props;
                }
                else if (preview.TryGetValue("Damage", out var plain) && plain is DamageVar damageVar)
                {
                    perHitValue = damageVar.PreviewValue;
                    props = damageVar.Props;
                }
                else
                {
                    continue;
                }

                var perHit = Math.Max(0, (int)perHitValue);
                var hits = ReadHitCount(card, preview);
                var replayCount = Math.Max(0, card.GetEnchantedReplayCount());
                if (hits is { } known && replayCount > 0)
                {
                    if (ShootsArrow(card))
                    {
                        // 每次重放都要消耗新的箭，箭多于一支时后续出牌可能改变数值，不猜测。
                        hits = AvailableArrows(card.Owner) == 1 ? known : null;
                    }
                    else
                    {
                        hits = known * (1 + replayCount);
                    }
                }

                if (hits is { } hitCount)
                {
                    var total = Math.Max(0, perHit * hitCount);
                    var ignoresBlock = props.HasFlag(ValueProp.Unblockable);
                    var afterBlock = ignoresBlock ? total : Math.Max(0, total - Math.Max(0, enemy.Block));
                    result.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                    {
                        ["enemy"] = index,
                        ["per_hit"] = perHit,
                        ["hits"] = hitCount,
                        ["damage"] = total,
                        ["after_block"] = afterBlock,
                        ["kills"] = enemy.IsAlive && afterBlock >= enemy.CurrentHp
                    });
                }
                else
                {
                    result.Add(new Dictionary<string, object?>(StringComparer.Ordinal)
                    {
                        ["enemy"] = index,
                        ["per_hit"] = perHit,
                        ["hits"] = null,
                        ["damage"] = null,
                        ["after_block"] = null,
                        ["kills"] = null
                    });
                }
            }
            catch
            {
                // 单格读取失败就省略该格，不猜测。
            }
        }

        return result;
    }

    private static int? ReadHitCount(CardModel card, DynamicVarSet preview)
    {
        if (preview.TryGetValue("CalculatedHits", out var calculatedHits) && calculatedHits != null)
        {
            return Math.Max(0, (int)calculatedHits.PreviewValue);
        }

        if (ComputedHitCards.Contains(card.GetType().Name))
        {
            return null;
        }

        if (card.EnergyCost.CostsX || card.HasStarCostX)
        {
            return null;
        }

        if (card.Type == CardType.Attack && preview.TryGetValue("HitCount", out var hitCount) && hitCount != null)
        {
            return Math.Max(0, (int)hitCount.PreviewValue);
        }

        // 当前游戏的固定段数攻击均声明 HitCountVar；其余有伤害变量的牌默认单段
        //（动态多段牌已列在 ComputedHitCards 中排除）。
        return 1;
    }

    private static bool ShootsArrow(CardModel card) => ShootTag is { } tag && card.Tags.Contains(tag);

    private static int AvailableArrows(Player? player) => player != null && ReadArrowCount != null ? ReadArrowCount(player) : 0;

    private static Func<Player, int>? BindArrowCount()
    {
        try
        {
            var method = ArrowCommands?.GetMethod(
                "GetAvailableArrowCount",
                BindingFlags.Public | BindingFlags.Static,
                null,
                new[] { typeof(Player) },
                null);
            return method == null ? null : (Func<Player, int>)Delegate.CreateDelegate(typeof(Func<Player, int>), method);
        }
        catch
        {
            return null;
        }
    }
}