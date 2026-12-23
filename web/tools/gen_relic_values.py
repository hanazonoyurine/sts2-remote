r"""从《杀戮尖塔 2》反编译源码生成遗物描述的静态数值表。

用法：
  python tools/gen_relic_values.py <反编译源码目录> <输出 JS 文件>
例如：
  python tools/gen_relic_values.py C:\Temp\sts2game_src public\relic-values.js
"""

import glob
import json
import os
import re
import sys


NAME_MAP = {
    "BlockVar": "Block",
    "CardsVar": "Cards",
    "DamageVar": "Damage",
    "EnergyVar": "Energy",
    "ForgeVar": "Forge",
    "GoldVar": "Gold",
    "HealVar": "Heal",
    "HitCountVar": "HitCount",
    "HpLossVar": "HpLoss",
    "MaxHpVar": "MaxHp",
    "OstyDamageVar": "OstyDamage",
    "RepeatVar": "Repeat",
    "StarsVar": "Stars",
    "SummonVar": "Summon",
    "ExtraDamageVar": "ExtraDamage",
    "CalculationBaseVar": "CalculationBase",
    "CalculationExtraVar": "CalculationExtra",
}

# 少数 CanonicalVars 直接用运行时字段初始化，默认值取类字段初始值。
FIELD_DEFAULTS = {
    "BoneTea": {"Combats": 1},
    "EmberTea": {"Combats": 5},
    "TeaOfDiscourtesy": {"Combats": 1},
}

# CanonicalVars 之外还会被 C# 运行时改写的变量。
# Mod /api/state 只暴露 ShowCounter 时的 DisplayAmount（relic.stack），
# 这里声明哪些变量应取它；界面预览没有 stack 字段时沿用 CanonicalVars 默认值。
RUNTIME_DYNAMIC_VARS = {
    "EMBER_TEA": {
        "Combats": {"kind": "displayAmount"},
    },
    "WINGED_BOOTS": {
        "Rooms": {"kind": "displayAmount"},
    },
    "WONGOS_MYSTERY_TICKET": {
        "RemainingCombats": {"kind": "displayAmount"},
    },
    "WUPPY": {
        "CurrentHp": {"kind": "displayAmount"},
        "MaxHp": {"kind": "wuppyMaxHp"},
    },
    "PAELS_TOOTH": {
        "CardTitles": {"kind": "paelsToothCardTitles"},
    },
    "SEA_GLASS": {
        "Character": {"kind": "seaGlassCharacter"},
    },
}


def snake(name):
    return re.sub(
        r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", "_", name
    ).upper()


def parse_new_calls(text):
    """提取文本中每个 new Type(...) 调用，支持括号嵌套和字符串。"""
    result = []
    for match in re.finditer(r"new\s+([A-Za-z0-9_<>]+)\s*\(", text):
        typ = match.group(1)
        start = match.end() - 1
        depth = 0
        j = start
        in_str = False
        escaped = False
        while j < len(text):
            ch = text[j]
            if in_str:
                if escaped:
                    escaped = False
                elif ch == "\\":
                    escaped = True
                elif ch == '"':
                    in_str = False
            else:
                if ch == '"':
                    in_str = True
                elif ch == "(":
                    depth += 1
                elif ch == ")":
                    depth -= 1
                    if depth == 0:
                        result.append((typ, text[start + 1 : j]))
                        break
            j += 1
    return result


def split_top_args(text):
    args = []
    depth = 0
    in_str = False
    escaped = False
    last = 0
    for i, ch in enumerate(text):
        if in_str:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_str = False
        else:
            if ch == '"':
                in_str = True
            elif ch in "(<[{":
                depth += 1
            elif ch in ")>]}":
                depth -= 1
            elif ch == "," and depth == 0:
                args.append(text[last:i].strip())
                last = i + 1
    args.append(text[last:].strip())
    return [arg for arg in args if arg]


def parse_number(arg):
    match = re.search(r"-?\d+(?:\.\d+)?", arg)
    if not match:
        return None
    value = float(match.group(0))
    return int(value) if value.is_integer() else value


def parse_field_defaults(text):
    """读取类里 private int _xxx = N; 这类字段初始值。"""
    fields = {}
    for match in re.finditer(
        r"(?:private|protected|public)\s+(?:const\s+)?(?:int|decimal|float|double)\s+(_?[A-Za-z0-9_]+)\s*=\s*(-?\d+(?:\.\d+)?)[mM]?\s*;",
        text,
    ):
        value = float(match.group(2))
        value = int(value) if value.is_integer() else value
        name = match.group(1).lstrip("_")
        fields[name] = value
    return fields


def parse_relic_values(source_dir):
    relic_dir = os.path.join(
        source_dir, "MegaCrit.Sts2.Core.Models.Relics"
    )
    values = {}
    dynamic_vars = {}

    for file_path in sorted(glob.glob(os.path.join(relic_dir, "*.cs"))):
        class_name = os.path.basename(file_path)[:-3]
        relic_id = snake(class_name)
        text = open(file_path, encoding="utf-8").read()
        field_defaults = parse_field_defaults(text)
        match = re.search(r"CanonicalVars\s*=>\s*(.*?);", text, re.S)
        if not match:
            continue

        variables = {}
        dynamic = dict(RUNTIME_DYNAMIC_VARS.get(relic_id, {}))
        for ctor, inner in parse_new_calls(match.group(1)):
            if ctor.startswith("_003C"):
                continue
            args = split_top_args(inner)

            if ctor.startswith("PowerVar<"):
                var_name = re.search(r"<([^>]+)>", ctor).group(1)
                if args and args[0].startswith('"'):
                    name, value_arg = args[0].strip('"'), args[1] if len(args) > 1 else ""
                else:
                    name, value_arg = var_name, args[0] if args else ""
                value = parse_number(value_arg) if value_arg else None
            elif ctor == "DynamicVar":
                name = args[0].strip('"')
                value_arg = args[1] if len(args) > 1 else ""
                value = parse_number(value_arg) if value_arg else None
            elif ctor == "IntVar":
                name = args[0].strip('"')
                value_arg = args[1] if len(args) > 1 else ""
                value = parse_number(value_arg) if value_arg else None
            elif ctor == "StringVar":
                name = args[0].strip('"')
                value_arg = args[1].strip() if len(args) > 1 else ""
                if value_arg.startswith('"'):
                    value = value_arg.strip('"')
                else:
                    value = ""
                    enchantment = re.search(
                        r"ModelDb\.Enchantment<([A-Za-z0-9_]+)>\(\)", value_arg
                    )
                    if enchantment:
                        dynamic[name] = {
                            "kind": "enchantment",
                            "id": snake(enchantment.group(1)),
                        }
            elif ctor == "BoolVar":
                name = args[0].strip('"')
                value_arg = ""
                value = 0
            elif ctor in NAME_MAP:
                default_name = NAME_MAP[ctor]
                if args and args[0].startswith('"'):
                    name, value_arg = args[0].strip('"'), args[1] if len(args) > 1 else ""
                else:
                    name, value_arg = default_name, args[0] if args else ""
                value = parse_number(value_arg) if value_arg else None
            else:
                continue

            if value is None:
                value = FIELD_DEFAULTS.get(class_name, {}).get(name, 0)
                if value == 0:
                    ident = re.match(r"^_?([A-Za-z][A-Za-z0-9_]*)$", value_arg or "")
                    if ident and ident.group(1) in field_defaults:
                        value = field_defaults[ident.group(1)]
            variables[name] = value

        values[relic_id] = variables
        if dynamic:
            dynamic_vars[relic_id] = dynamic

    return values, dynamic_vars


def parse_pool_prefixes(source_dir):
    pool_dir = os.path.join(
        source_dir, "MegaCrit.Sts2.Core.Models.RelicPools"
    )
    prefixes = {}
    for file_path in sorted(glob.glob(os.path.join(pool_dir, "*.cs"))):
        text = open(file_path, encoding="utf-8").read()
        match = re.search(r'EnergyColorName\s*=>\s*"([^"]+)"', text)
        if not match:
            continue
        prefix = match.group(1)
        for class_name in re.findall(r"ModelDb\.Relic<([A-Za-z0-9_]+)>\(\)", text):
            prefixes[snake(class_name)] = prefix
    return {key: value for key, value in prefixes.items() if value != "colorless"}


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    source_dir = sys.argv[1]
    output_path = sys.argv[2]

    values, dynamic_vars = parse_relic_values(source_dir)
    prefixes = parse_pool_prefixes(source_dir)

    lines = [
        "/* 由 tools/gen_relic_values.py 生成，数据来自游戏 DLL 反编译的遗物类。",
        "   静态占位符来自 CanonicalVars；运行时动态变量见 RELIC_DYNAMIC_VARS。 */",
        "window.RELIC_VALUES = {",
    ]
    keys = sorted(values)
    for index, relic_id in enumerate(keys):
        suffix = "," if index < len(keys) - 1 else ""
        payload = json.dumps(values[relic_id], ensure_ascii=False, separators=(",", ":"))
        lines.append(f'  {json.dumps(relic_id)}: {payload}{suffix}')
    lines.append("};")
    lines.append("window.RELIC_ENERGY_PREFIX = {")
    prefix_keys = sorted(prefixes)
    for index, relic_id in enumerate(prefix_keys):
        suffix = "," if index < len(prefix_keys) - 1 else ""
        lines.append(f'  {json.dumps(relic_id)}: {json.dumps(prefixes[relic_id])}{suffix}')
    lines.append("};")
    lines.append("window.RELIC_DYNAMIC_VARS = {")
    dyn_keys = sorted(dynamic_vars)
    for index, relic_id in enumerate(dyn_keys):
        suffix = "," if index < len(dyn_keys) - 1 else ""
        payload = json.dumps(dynamic_vars[relic_id], ensure_ascii=False, separators=(",", ":"))
        lines.append(f'  {json.dumps(relic_id)}: {payload}{suffix}')
    lines.append("};")
    lines.append("")

    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    with open(output_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines))
    print(f"wrote {len(values)} relics to {output_path}")


if __name__ == "__main__":
    main()