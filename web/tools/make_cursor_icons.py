#!/usr/bin/env python3
"""从 ui_atlas 裁出原版鼠标光标贴图到 public/icons/cursors（本地基准）。

用法：
  STS2_GAME_DIR="D:/SteamLibrary/steamapps/common/Slay the Spire 2" python make_cursor_icons.py
"""
import os  # noqa: F401 - 保持与其它工具脚本一致的环境变量依赖提示
import re
import sys
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
PUBLIC_ICONS = HERE.parent / "public" / "icons"
OUT = PUBLIC_ICONS / "cursors"
sys.path.insert(0, str(HERE))
import extract_pck as ep  # noqa: E402

CURSORS = ("default", "tilted", "inspect", "quill", "quill_tilted", "eraser", "eraser_tilted")
REGION_RE = re.compile(r"region = Rect2\(([-\d.]+), ([-\d.]+), ([-\d.]+), ([-\d.]+)\)")
PAGE_RE = re.compile(r'path="res://([^"]+\.png)"')
CTEX_RE = re.compile(r'path(?:\.[a-z0-9_]+)?="res://([^"]+\.ctex)"')


def resolve_ctex(png_path: str) -> str:
    imp = png_path + ".import"
    txt = ep.read_entry(imp).decode("utf-8", "replace")
    m = CTEX_RE.search(txt)
    if not m:
        raise SystemExit(f"无法解析 ctex: {png_path}")
    return m.group(1)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    pages = {}
    for name in CURSORS:
        tres = f"images/atlases/ui_atlas.sprites/cursor_{name}.tres"
        txt = ep.read_entry(tres).decode("utf-8", "replace")
        m = REGION_RE.search(txt)
        pm = PAGE_RE.search(txt)
        if not (m and pm):
            raise SystemExit(f"无法解析图集区域: {tres}")
        page_path = pm.group(1)
        if page_path not in pages:
            pages[page_path] = ep.ctex_png_bytes(resolve_ctex(page_path)).convert("RGBA")
        x, y, w, h = (int(float(v)) for v in m.groups())
        region = pages[page_path].crop((x, y, x + w, y + h))
        dest = OUT / f"{name}.png"
        region.save(dest)
        print(f"{name}: {region.size[0]}x{region.size[1]} -> {dest.relative_to(HERE.parent)}")


if __name__ == "__main__":
    main()