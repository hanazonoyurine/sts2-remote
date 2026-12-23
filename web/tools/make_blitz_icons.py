#!/usr/bin/env python3
"""快速模式（Blitz）商店选项图标：给小图标模式准备图标。

游戏原版每个 BlitzMerchantEntryType 有一张 800×800 的原画 packed/blitz/entry_<snake>.png
（已导出成 public/assets/resources/images/packed/blitz/*.webp，键见 assets/resources.json）。
这里把它们缩成 96px PNG 放到 public/icons/blitz/，之后跑 sync_icons.py 生成带哈希的
assets/icons/*.webp + Mod 的 Data/assets.json 清单，图标模式即可通过 iconUrl('blitz/entry_xxx') 使用。

用法：
  python make_blitz_icons.py
"""
from __future__ import annotations

import json
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
MANIFEST = PUBLIC / "assets" / "resources.json"
OUT_DIR = PUBLIC / "icons" / "blitz"
SIZE = 96  # 图标模式里 .sg-icon 是 32px，96px 够 2x/3x 屏


def main() -> None:
    data = json.loads(MANIFEST.read_text(encoding="utf-8"))
    files: dict[str, str] = data.get("files", {})
    keys = sorted(k for k in files if k.startswith("images/packed/blitz/entry_"))
    if not keys:
        raise SystemExit("resources.json 里没有 images/packed/blitz/entry_* 条目")
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for key in keys:
        name = key.rsplit("/", 1)[-1]  # entry_card_upgrade
        src = PUBLIC / files[key]
        with Image.open(src) as im:
            rgba = im.convert("RGBA")
        rgba.thumbnail((SIZE, SIZE), Image.LANCZOS)
        canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
        canvas.paste(rgba, ((SIZE - rgba.width) // 2, (SIZE - rgba.height) // 2), rgba)
        dest = OUT_DIR / f"{name}.png"
        canvas.save(dest, "PNG", optimize=True)
        print(f"{key} -> icons/blitz/{name}.png ({dest.stat().st_size / 1024:.1f} KB)")
    print(f"done: {len(keys)} icons -> {OUT_DIR}")


if __name__ == "__main__":
    main()