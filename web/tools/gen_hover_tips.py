r"""从《杀戮尖塔 2》反编译源码生成「预声明提示列表」静态表。

对应游戏里 RelicModel / CardModel / PotionModel / PowerModel / EnchantmentModel /
AfflictionModel 的完整 HoverTips：
  - 自身 ExtraHoverTips（HoverTipFactory 各工厂方法）
  - CardModel 基类自动追加项（energyIcons / OrbEvokeType / GainsBlock /
    CanonicalKeywords 及 Ethereal→Exhaust / 升级增删关键词）
动态无法静态解析的模型输出到 MODEL_HOVER_TIPS_DYNAMIC，由前端回退到描述扫描。

用法：
  python tools/gen_hover_tips.py <反编译源码目录> <输出 JS 文件>
例如：
  python tools/gen_hover_tips.py C:\Temp\sts2_src public\model-hover-tips.js
"""

import glob
import json
import os
import re
import sys

CATEGORIES = [
    ("relic", "Relics", "relics"),
    ("card", "Cards", "cards"),
    ("potion", "Potions", "potions"),
    ("power", "Powers", "powers"),
    ("enchantment", "Enchantments", "enchantments"),
    ("affliction", "Afflictions", "afflictions"),
]

# 模型文件类名 -> 本地化表 key（默认 SNAKE_CASE，少数例外会按本地化表校验）
NAME_MAP = {}

# 解析工厂方法调用。顺序与源码出现顺序一致，用 finditer 按位置排序。
RE_FACTORY = re.compile(
    r"HoverTipFactory\s*\.\s*(?P<method>[A-Za-z_][A-Za-z0-9_]*)\s*"
    r"(?:<\s*(?P<type>[A-Za-z_][A-Za-z0-9_.]*)\s*>\s*)?"
    r"\((?P<args>[^()]*)\)"
)


def snake(name):
    return re.sub(
        r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", "_", name
    ).upper()


def has_loc_title(model_id, loc_keys):
    if model_id + ".title" in loc_keys:
        return True
    prefix = model_id + ".title."
    return any(k.startswith(prefix) for k in loc_keys)


def class_to_id(class_name, loc_keys):
    override = NAME_MAP.get(class_name)
    if override:
        return override
    candidate = snake(class_name)
    if has_loc_title(candidate, loc_keys):
        return candidate
    return candidate


def read_loc(path):
    try:
        return json.load(open(path, encoding="utf-8"))
    except Exception:
        return {}


def extract_extra_hover_tips_body(text):
    """取出 ExtraHoverTips 属性表达式或 getter 块。"""
    m = re.search(r"ExtraHoverTips\b", text)
    if not m:
        return None
    i = m.end()
    n = len(text)

    def skip_ws(k):
        while k < n and text[k] in " \t\r\n":
            k += 1
        return k

    i = skip_ws(i)
    if text.startswith("=>", i):
        start = i + 2
        depth = 0
        in_str = False
        esc = False
        j = start
        while j < n:
            ch = text[j]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
            else:
                if ch == '"':
                    in_str = True
                elif ch in "([{":
                    depth += 1
                elif ch in ")]}":
                    depth -= 1
                elif ch == ";" and depth <= 0:
                    return text[start:j]
            j += 1
        return text[start:]

    if i < n and text[i] == "{":
        depth = 0
        in_str = False
        esc = False
        j = i
        while j < n:
            ch = text[j]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == '"':
                    in_str = False
            else:
                if ch == '"':
                    in_str = True
                elif ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        return text[i:j + 1]
            j += 1
    return ""


def method_body(text, name):
    m = re.search(r"\b" + name + r"\s*\(", text)
    if not m:
        return ""
    i = text.find("{", m.end())
    if i < 0:
        return ""
    depth = 0
    in_str = False
    esc = False
    j = i
    while j < len(text):
        c = text[j]
        if in_str:
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                in_str = False
        else:
            if c == '"':
                in_str = True
            elif c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0:
                    return text[i:j + 1]
        j += 1
    return ""


def parse_amount(arg, default=None):
    arg = (arg or "").strip()
    if not arg or arg == "null":
        return default
    m = re.match(r"^(-?\d+)$", arg)
    if m:
        return int(m.group(1))
    return default


def parse_body(body):
    events = []
    for m in RE_FACTORY.finditer(body):
        method = m.group("method")
        typ = m.group("type")
        args = (m.group("args") or "").strip()
        item = None
        if method in ("FromPower", "FromPowerWithPowerHoverTips") and typ:
            item = {"kind": "power", "id": snake(typ)}
            amt = parse_amount(args)
            if amt is not None:
                item["amount"] = amt
            if method == "FromPowerWithPowerHoverTips":
                item["withTips"] = 1
        elif method in ("FromCard", "FromCardWithCardHoverTips") and typ:
            item = {"kind": "card", "id": snake(typ)}
            if re.search(r"(?:\bupgrade\s*:\s*true|\btrue\b)", args):
                item["upgrade"] = 1
            if method == "FromCardWithCardHoverTips":
                item["withTips"] = 1
                ex = [snake(x) for x in re.findall(r"CardKeyword\s*\.\s*([A-Za-z0-9_]+)", args)]
                if ex:
                    item["exclude"] = ex
        elif method == "FromEnchantment" and typ:
            item = {"kind": "enchantment", "id": snake(typ)}
            amt = parse_amount(args, 1)
            if amt != 1:
                item["amount"] = amt
        elif method == "FromAffliction" and typ:
            item = {"kind": "affliction", "id": snake(typ)}
            amt = parse_amount(args, 1)
            if amt != 1:
                item["amount"] = amt
        elif method == "FromPotion" and typ:
            item = {"kind": "potion", "id": snake(typ)}
        elif method == "FromOrb" and typ:
            item = {"kind": "orb", "id": snake(typ)}
        elif method in ("FromRelic", "FromRelicExcludingItself") and typ:
            item = {"kind": "relic", "id": snake(typ), "withTips": 1}
            if method == "FromRelicExcludingItself":
                item["withSelf"] = 0
        elif method == "FromKeyword" and args:
            km = re.search(r"CardKeyword\s*\.\s*([A-Za-z0-9_]+)", args)
            if km:
                item = {"kind": "keyword", "id": snake(km.group(1))}
        elif method == "Static" and args:
            sm = re.search(r"StaticHoverTip\s*\.\s*([A-Za-z0-9_]+)", args)
            if sm and sm.group(1) != "None":
                item = {"kind": "static", "id": snake(sm.group(1))}
        elif method == "ForEnergy":
            item = {"kind": "static", "id": "ENERGY"}
        elif method == "ForArrow":
            item = {"kind": "static", "id": "ARROW"}
        elif method == "FromForge":
            events.append((m.start(), {"kind": "static", "id": "FORGE"}))
            item = {"kind": "card", "id": "SOVEREIGN_BLADE", "withTips": 1}
        if item:
            events.append((m.start(), item))

    # 基类里复用的快捷属性（如 ArrowHoverTip / EnergyHoverTip）
    for tok, item in (("ArrowHoverTip", {"kind": "static", "id": "ARROW"}),
                      ("EnergyHoverTip", {"kind": "static", "id": "ENERGY"})):
        for tm in re.finditer(r"\b" + tok + r"\b", body):
            events.append((tm.start(), item))

    # StunIntent.GetStaticHoverTip()
    for sm in re.finditer(r"StunIntent\s*\.\s*GetStaticHoverTip\s*\(", body):
        events.append((sm.start(), {"kind": "static", "id": "STUN"}))

    events.sort(key=lambda x: x[0])
    tips = [item for _, item in events]

    if not tips:
        # 少数动态构造（例如 ModelDb.Card<Wither>() 后包装）的兜底
        for cm in re.finditer(r"ModelDb\s*\.\s*(Card|Power|Relic)\s*<\s*([A-Za-z0-9_]+)\s*>\s*\(\s*\)(\.\s*HoverTips)?", body):
            kind = {"Card": "card", "Power": "power", "Relic": "relic"}[cm.group(1)]
            item = {"kind": kind, "id": snake(cm.group(2))}
            if cm.group(3):
                item["withTips"] = 1
            tips.append(item)
    return tips


def body_is_dynamic(body, tips):
    """判断 ExtraHoverTips 是否依赖运行时字段/变量，无法静态固定。"""
    s = " ".join(body.split())
    if re.search(r"\b_extraHoverTips\b", s):
        return True
    if re.search(r"\bTinkerTime\b|\bStolenCard\b|\bOriginModel\b|\bSandpitPower\b|GetSandpitEnemy", s):
        return True
    # HoverTipFactory.FromX(变量) 而不是泛型 <Type>
    if re.search(r"HoverTipFactory\s*\.\s*From(?:Card|Power|Relic|Potion|Orb|Enchantment|Affliction)\s*\(\s*[A-Za-z_]", s):
        return True
    if re.search(r"[A-Za-z_][A-Za-z0-9_]*\s*\.\s*HoverTips\b", s):
        return True
    if re.search(r"\bif\s*\(", s) and not tips:
        return True
    return False


def card_auto_base(text, loc, model_id):
    """CardModel.HoverTips 基类自动追加项（按游戏源码顺序）。"""
    tips = []
    desc_raw = loc.get(model_id + ".description", "")
    if isinstance(desc_raw, str) and ":energyIcons(" in desc_raw:
        tips.append({"kind": "static", "id": "ENERGY"})
    om = re.search(r"\bOrbEvokeType\s*=>\s*OrbEvokeType\.([A-Za-z0-9_]+)", text)
    if om and om.group(1) != "None":
        tips.append({"kind": "static", "id": "EVOKE"})
    gm = re.search(r"\bGainsBlock\s*=>\s*([^;]+);", text)
    if gm and gm.group(1).strip() != "false":
        tips.append({"kind": "static", "id": "BLOCK"})

    kwm = re.search(r"\bCanonicalKeywords\s*=>\s*([^;]+);", text)
    canonical = []
    if kwm:
        for k in re.findall(r"CardKeyword\s*\.\s*([A-Za-z0-9_]+)", kwm.group(1)):
            if k != "None" and k not in canonical:
                canonical.append(k)
    up = method_body(text, "OnUpgrade")
    added = re.findall(r"AddKeyword\s*\(\s*CardKeyword\s*\.\s*([A-Za-z0-9_]+)", up)
    removed = re.findall(r"RemoveKeyword\s*\(\s*CardKeyword\s*\.\s*([A-Za-z0-9_]+)", up)

    def add_kw(name, when=None):
        item = {"kind": "keyword", "id": snake(name)}
        if when:
            item["when"] = when
        tips.append(item)
        if name == "Ethereal":
            ex = {"kind": "keyword", "id": "EXHAUST"}
            if when:
                ex["when"] = when
            tips.append(ex)

    for name in canonical:
        add_kw(name, "base" if name in removed else None)
    for name in added:
        if name != "None" and name not in canonical:
            add_kw(name, "up")
    return tips


def dedupe_tips(tips):
    seen = set()
    uniq = []
    for t in tips:
        key = (
            t["kind"], t["id"], t.get("withTips", 0), t.get("withSelf", 1),
            t.get("amount", 1), t.get("when", ""), t.get("upgrade", 0),
            tuple(t.get("exclude", ())),
        )
        if key in seen:
            continue
        seen.add(key)
        uniq.append(t)
    return uniq


def parse_model_pairs(text, prop, kind):
    """解析字典初始化里 ModelDb.<kind><A>().Id, ModelDb.<kind><B>() 的映射对。"""
    m = re.search(r"\b" + prop + r"\b", text)
    if not m:
        return []
    seg = text[m.end():]
    end = seg.find("};")
    if end >= 0:
        seg = seg[:end]
    pat = (
        r"ModelDb\s*\.\s*" + kind + r"\s*<\s*([A-Za-z0-9_]+)\s*>\s*\(\s*\)"
        r"(?:\s*\.\s*Id)?\s*,\s*"
        r"ModelDb\s*\.\s*" + kind + r"\s*<\s*([A-Za-z0-9_]+)\s*>\s*\(\s*\)"
    )
    pairs = []
    for a, b in re.findall(pat, seg):
        pair = [snake(a), snake(b)]
        if pair not in pairs:
            pairs.append(pair)
    return pairs


def parse_mad_science_rule(source_dir, loc_card):
    rule = {
        "type": "mad_science",
        "riders": {},
        "energy": ":energyIcons(" in str(loc_card.get("MAD_SCIENCE.description", "")),
        "blockType": "",
        "upgradeKeywords": [],
    }
    card_text = open(
        os.path.join(source_dir, "MegaCrit.Sts2.Core.Models.Cards", "MadScience.cs"),
        encoding="utf-8",
    ).read()
    gm = re.search(r"\bGainsBlock\s*=>\s*([^;]+);", card_text)
    if gm:
        tm = re.search(r"CardType\s*\.\s*([A-Za-z0-9_]+)", gm.group(1))
        if tm:
            rule["blockType"] = tm.group(1)
    up = method_body(card_text, "OnUpgrade")
    rule["upgradeKeywords"] = [
        snake(x) for x in re.findall(r"AddKeyword\s*\(\s*CardKeyword\s*\.\s*([A-Za-z0-9_]+)", up)
        if x != "None"
    ]
    tt_path = os.path.join(source_dir, "MegaCrit.Sts2.Core.Models.Events", "TinkerTime.cs")
    if os.path.exists(tt_path):
        tt_text = open(tt_path, encoding="utf-8").read()
        body = method_body(tt_text, "GetRiderHoverTips")
        if body:
            parts = re.split(r"RiderEffect\s*\.\s*([A-Za-z0-9_]+)\s*=>", body)
            for i in range(1, len(parts), 2):
                rider = parts[i]
                chunk = parts[i + 1]
                powers = [
                    snake(x) for x in re.findall(
                        r"HoverTipFactory\s*\.\s*FromPower\s*<\s*([A-Za-z0-9_]+)\s*>", chunk
                    )
                ]
                if powers:
                    rule["riders"][rider] = powers
    return rule


def special_dynamic_model(class_name, text, source_dir, loc_card):
    """返回 (是否已处理, 预声明表覆盖项, 动态规则)。

    这些模型的 ExtraHoverTips 依赖运行时存档/局面字段，无法静态展开；
    按反编译源码生成前端动态规则（以及必要的 canonical 静态表）。
    """
    if class_name == "ArchaicTooth":
        pairs = parse_model_pairs(text, "TranscendenceUpgrades", "Card")
        return True, [], {"type": "archaic_tooth", "pairs": pairs}
    if class_name == "DustyTome":
        arch_path = os.path.join(source_dir, "MegaCrit.Sts2.Core.Models.Relics", "ArchaicTooth.cs")
        exclude = []
        if os.path.exists(arch_path):
            arch_text = open(arch_path, encoding="utf-8").read()
            exclude = [b for _, b in parse_model_pairs(arch_text, "TranscendenceUpgrades", "Card")]
        return True, [], {"type": "dusty_tome", "exclude": exclude}
    if class_name == "TouchOfOrobas":
        pairs = parse_model_pairs(text, "RefinementUpgrades", "Relic")
        return True, [], {"type": "touch_of_orobas", "pairs": pairs}
    if class_name == "Fasten":
        m = re.search(r"ModelDb\s*\.\s*Card\s*<\s*([A-Za-z0-9_]+)\s*>\s*\(\s*\)", text)
        fallback = snake(m.group(1)) if m else "DEFEND_IRONCLAD"
        return True, [], {"type": "fasten", "fallback": fallback}
    if class_name == "FranticEscape":
        m = re.search(r"FromPower\s*<\s*([A-Za-z0-9_]+)\s*>", text)
        pid = snake(m.group(1)) if m else "SANDPIT_POWER"
        return True, [{"kind": "power", "id": pid}], None
    if class_name == "MadScience":
        return True, [], parse_mad_science_rule(source_dir, loc_card)
    if class_name == "SwipePower":
        # StolenCard 未通过 Mod 状态接口暴露；无运行时数据时与 StolenCard == null 一致不显示提示。
        return True, [], {"type": "stolen_card"}
    if class_name == "WitheringPresencePower":
        m = re.search(r"ModelDb\s*\.\s*Card\s*<\s*([A-Za-z0-9_]+)\s*>\s*\(\s*\)", text)
        card_id = snake(m.group(1)) if m else "WITHER"
        return True, [], {"type": "withering_presence", "card": card_id}
    return False, None, None


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 1
    source_dir = sys.argv[1]
    out_path = sys.argv[2]
    locale_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "locales", "zhs")

    locs = {
        "relic": read_loc(os.path.join(locale_dir, "relics.json")),
        "card": read_loc(os.path.join(locale_dir, "cards.json")),
        "potion": read_loc(os.path.join(locale_dir, "potions.json")),
        "power": read_loc(os.path.join(locale_dir, "powers.json")),
        "enchantment": read_loc(os.path.join(locale_dir, "enchantments.json")),
        "affliction": read_loc(os.path.join(locale_dir, "afflictions.json")),
    }
    loc_keys = {k: set(v.keys()) for k, v in locs.items()}

    result = {}
    dynamic = {}
    dynamic_rules = {}
    stats = {}
    missing = []
    for kind, folder, _ in CATEGORIES:
        table = {}
        dyn_list = []
        rule_table = {}
        filled = 0
        for file_path in sorted(glob.glob(os.path.join(source_dir, "MegaCrit.Sts2.Core.Models." + folder, "*.cs"))):
            class_name = os.path.basename(file_path)[:-3]
            if class_name.startswith("Mock"):
                continue
            model_id = class_to_id(class_name, loc_keys[kind])
            if not has_loc_title(model_id, loc_keys[kind]):
                missing.append((kind, class_name, model_id))
                continue
            text = open(file_path, encoding="utf-8").read()
            handled, override_tips, rule = special_dynamic_model(class_name, text, source_dir, locs["card"])
            if handled:
                tips = override_tips
                if rule:
                    rule_table[model_id] = rule
                tips = dedupe_tips(tips)
                table[model_id] = tips
                if tips:
                    filled += 1
                continue
            body = extract_extra_hover_tips_body(text)
            tips = parse_body(body) if body is not None else []
            is_dyn = body is not None and body_is_dynamic(body, tips)
            if is_dyn:
                dyn_list.append(model_id)
            if kind == "card":
                tips = tips + card_auto_base(text, locs["card"], model_id)
            tips = dedupe_tips(tips)
            table[model_id] = tips
            if tips:
                filled += 1
        result[kind] = table
        dynamic[kind] = dyn_list
        dynamic_rules[kind] = rule_table
        stats[kind] = (len(table), filled, len(dyn_list))

    js = "/* 由 tools/gen_hover_tips.py 从游戏反编译源码生成；对应各模型完整 HoverTips 的预声明提示列表。 */\n"
    js += "window.MODEL_HOVER_TIPS = " + json.dumps(result, ensure_ascii=False, separators=(",", ":")) + ";\n"
    js += "window.MODEL_HOVER_TIPS_DYNAMIC = " + json.dumps(dynamic, ensure_ascii=False, separators=(",", ":")) + ";\n"
    js += "window.MODEL_DYNAMIC_RULES = " + json.dumps(dynamic_rules, ensure_ascii=False, separators=(",", ":")) + ";\n"
    open(out_path, "w", encoding="utf-8").write(js)
    print("generated", out_path, stats, "bytes", len(js.encode("utf-8")))
    print("dynamic:", dynamic)
    print("dynamic_rules:", {k: list(v.keys()) for k, v in dynamic_rules.items()})
    if missing:
        print("missing locale title:", missing[:20], "total", len(missing))
    return 0


if __name__ == "__main__":
    sys.exit(main())