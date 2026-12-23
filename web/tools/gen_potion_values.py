r"""从《杀戮尖塔 2》反编译源码生成药水描述的静态数值表。

用法：
  python tools/gen_potion_values.py <反编译源码目录> <输出 JS 文件>
例如：
  python tools/gen_potion_values.py C:\Temp\sts2_potion_src public\potion-values.js
"""
import glob
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gen_relic_values import FIELD_DEFAULTS, NAME_MAP, parse_new_calls, parse_number, snake, split_top_args


def parse_potion_values(source_dir):
    potion_dir = os.path.join(source_dir, "MegaCrit.Sts2.Core.Models.Potions")
    values = {}

    for file_path in sorted(glob.glob(os.path.join(potion_dir, "*.cs"))):
        class_name = os.path.basename(file_path)[:-3]
        potion_id = snake(class_name)
        text = open(file_path, encoding="utf-8").read()
        match = re.search(r"CanonicalVars\s*=>\s*(.*?);", text, re.S)
        if not match:
            continue

        variables = {}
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
                value = parse_number(args[1]) if len(args) > 1 else None
            elif ctor == "StringVar":
                name = args[0].strip('"')
                value = args[1].strip('"') if len(args) > 1 else ""
            elif ctor == "BoolVar":
                name = args[0].strip('"')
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
            variables[name] = value

        values[potion_id] = variables

    return values


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    source_dir = sys.argv[1]
    output_path = sys.argv[2]

    values = parse_potion_values(source_dir)
    lines = [
        "/* 由 tools/gen_potion_values.py 生成，数据来自游戏 DLL 反编译的药水类。",
        "   用于补齐药水描述里的静态占位符。 */",
        "window.POTION_VALUES = {",
    ]
    keys = sorted(values)
    for index, potion_id in enumerate(keys):
        suffix = "," if index < len(keys) - 1 else ""
        payload = json.dumps(values[potion_id], ensure_ascii=False, separators=(",", ":"))
        lines.append(f'  {json.dumps(potion_id)}: {payload}{suffix}')
    lines.append("};")
    with open(output_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print(f"药水数值 {len(values)} 个 -> {output_path}")


if __name__ == "__main__":
    main()