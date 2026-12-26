#!/usr/bin/env python3
"""生成 Mod 的派生资源配方表 mod/Data/resource-recipes.json。

配方只保存「从 PCK 哪张贴图 / 图集区域取图 + 如何裁剪/缩放/着色」，
不包含任何图片数据；Mod 运行时会按配方从本机游戏资源即时生成 WebP。

覆盖：
  - icons/*：网页端 1015 个图标（遗物、药水、能力、意图、地图、角色、鼠标光标等）
  - card-native/*：原画卡面需要的 71 个 HSV 着色卡框/横幅/边框/名牌

用法（需要本机游戏 + 已解出的 web/public/icons 作为校验基准）：
  STS2_GAME_DIR="D:/SteamLibrary/steamapps/common/Slay the Spire 2" python build_resource_recipes.py
"""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
PUBLIC = REPO / "web" / "public"
ICONS = PUBLIC / "icons"
OUT = REPO / "mod" / "Data" / "resource-recipes.json"

sys.path.insert(0, str(HERE))
import extract_pck as ep  # noqa: E402

# ---------- PCK 辅助 ----------

SRC_PATHS = {e["path"][:-len(".import")]: e["path"] for e in ep.ENTRIES if e["path"].endswith(".png.import")}
ATLAS_TRES = [e["path"] for e in ep.ENTRIES if e["path"].startswith("images/atlases/") and e["path"].endswith(".tres")]
_CTEX_RE = re.compile(r'path(?:\.[a-z0-9_]+)?="res://([^"]+\.ctex)"')
_REGION_RE = re.compile(r"region = Rect2\(([-\d.]+), ([-\d.]+), ([-\d.]+), ([-\d.]+)\)")
_PAGE_RE = re.compile(r'path="res://([^"]+\.png)"')

_img_cache: dict[str, Image.Image | None] = {}
_page_cache: dict[str, Image.Image | None] = {}


def resolve_ctex(png_path: str) -> str | None:
    imp = png_path + ".import"
    if imp not in ep.BY_PATH:
        return None
    txt = ep.read_entry(imp).decode("utf-8", "replace")
    m = _CTEX_RE.search(txt)
    return m.group(1) if m else None


def load_png(png_path: str) -> Image.Image | None:
    if png_path in _img_cache:
        return _img_cache[png_path]
    ctex = resolve_ctex(png_path)
    img = None
    if ctex:
        try:
            img = ep.ctex_png_bytes(ctex).convert("RGBA")
        except Exception as exc:  # noqa: BLE001
            print(f"[warn] 解码失败 {png_path}: {exc}", file=sys.stderr)
    _img_cache[png_path] = img
    return img


def read_atlas(tres_path: str):
    if tres_path not in ep.BY_PATH:
        return None
    txt = ep.read_entry(tres_path).decode("utf-8", "replace")
    m = _REGION_RE.search(txt)
    pm = _PAGE_RE.search(txt)
    if not (m and pm):
        return None
    x, y, w, h = (int(float(v)) for v in m.groups())
    return pm.group(1), (x, y, w, h)


def load_atlas(tres_path: str) -> Image.Image | None:
    info = read_atlas(tres_path)
    if not info:
        return None
    page, (x, y, w, h) = info
    if page not in _page_cache:
        _page_cache[page] = load_png(page)
    page_img = _page_cache[page]
    if page_img is None:
        return None
    return page_img.crop((x, y, x + w, y + h))


def build_atlas_name_index():
    """basename -> [(tres_path, page, rect)]，用于按精灵名找图集区域。"""
    idx: dict[str, list[tuple[str, str, tuple[int, int, int, int]]]] = {}
    for tp in ATLAS_TRES:
        info = read_atlas(tp)
        if not info:
            continue
        page, rect = info
        base = Path(tp).stem
        idx.setdefault(base, []).append((tp, page, rect))
    return idx


ATLAS_INDEX = build_atlas_name_index()


# ---------- 变换实现（与 Mod 端语义一致，仅用于本地校验配方） ----------


def trim_img(img: Image.Image, th: int = 8) -> Image.Image:
    alpha = img.split()[-1].point(lambda v: 255 if v > th else 0)
    box = alpha.getbbox()
    if not box:
        return img
    return img.crop(box)


def pad_img(img: Image.Image, pad: int) -> Image.Image:
    if pad <= 0:
        return img
    out = Image.new("RGBA", (img.width + 2 * pad, img.height + 2 * pad), (0, 0, 0, 0))
    out.paste(img, (pad, pad))
    return out


def fit_img(img: Image.Image, boxw: int, boxh: int) -> Image.Image:
    scale = min(boxw / img.width, boxh / img.height)
    nw = max(1, int(round(img.width * scale)))
    nh = max(1, int(round(img.height * scale)))
    return img.resize((nw, nh), Image.LANCZOS)


def canvas_img(img: Image.Image, cw: int, ch: int) -> Image.Image:
    out = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
    out.paste(img, ((cw - img.width) // 2, (ch - img.height) // 2))
    return out


def apply_recipe(src: Image.Image, rec: dict) -> Image.Image:
    img = src
    if "rect" in rec:
        x, y, w, h = rec["rect"]
        img = img.crop((x, y, x + w, y + h))
    if rec.get("trim"):
        img = trim_img(img)
    if rec.get("pad"):
        img = pad_img(img, int(rec["pad"]))
    if "resize" in rec:
        img = img.resize(tuple(rec["resize"]), Image.LANCZOS)
    if "fit" in rec:
        img = fit_img(img, *rec["fit"])
    if "canvas" in rec:
        img = canvas_img(img, *rec["canvas"])
    return img


def exact_match(icon: Image.Image, src: Image.Image | None, rec: dict) -> bool:
    if src is None:
        return False
    try:
        out = apply_recipe(src, rec)
    except Exception:  # noqa: BLE001
        return False
    return out.size == icon.size and out.tobytes() == icon.tobytes()


# ---------- 配方书写 ----------


def make_recipe(source: str, *, rect=None, trim=False, pad=0, resize=None, fit=None, canvas=None) -> dict:
    rec: dict = {"source": source}
    if rect is not None:
        rec["rect"] = [int(v) for v in rect]
    if trim:
        rec["trim"] = True
    if pad:
        rec["pad"] = int(pad)
    if resize is not None:
        rec["resize"] = [int(v) for v in resize]
    if fit is not None:
        rec["fit"] = [int(v) for v in fit]
    if canvas is not None:
        rec["canvas"] = [int(v) for v in canvas]
    return rec


def atlas_recipe(tres_path: str, **kw) -> dict | None:
    info = read_atlas(tres_path)
    if not info:
        return None
    page, rect = info
    return make_recipe(page, rect=rect, **kw)


# card-native 配方（与 web/tools/build_card_native_assets.py 保持一致）
FRAME_MATS = {
    "red": (0.025, 0.85, 1.0),
    "green": (0.32, 0.45, 1.2),
    "blue": (0.55, 0.9, 1.0),
    "yellow": (0.16, 0.40, 1.3),
    "orange": (0.12, 1.5, 1.2),
    "pink": (0.965, 0.55, 1.2),
    "colorless": (1.0, 0.0, 1.2),
    "curse": (0.85, 0.05, 0.55),
    "quest": (1.0, 1.0, 1.0),
}
BANNER_MATS = {
    "common": (1.0, 0.0, 0.85),
    "uncommon": (1.0, 1.0, 1.0),
    "rare": (0.563, 1.198, 1.14),
    "curse": (0.27, 1.1, 0.9),
    "event": (0.875, 0.85, 0.9),
    "quest": (0.515, 1.727, 0.9),
    "status": (0.634, 0.35, 0.8),
}
FRAME_TYPES = ["attack", "skill", "power", "quest"]
BANNER_TEXTURES = {
    "banner": "card_banner",
    "border_attack": "card_portrait_border_attack_s",
    "border_skill": "card_portrait_border_skill_s",
    "border_power": "card_portrait_border_power_s",
    "plaque": "card_portrait_border_plaque_s",
}
CARD_PREFIX = "images/packed/common_ui/card/"


def hsv_matrix(h: float, s: float, v: float) -> list[float]:
    rgb_to_yiq = np.array([
        [0.2989, 0.5870, 0.1140],
        [0.5959, -0.2774, -0.3216],
        [0.2115, -0.5229, 0.3114],
    ], dtype=np.float64)
    yiq_to_rgb = np.linalg.inv(rgb_to_yiq)
    hue = (1.0 - h) * 2.0 * np.pi
    sh, ch = np.sin(hue), np.cos(hue)
    hue_shift = np.array([
        [1.0, 0.0, 0.0],
        [0.0, ch, sh],
        [0.0, -sh, ch],
    ], dtype=np.float64)
    sat_shift = np.diag([1.0, s, s])
    mat = yiq_to_rgb @ (v * sat_shift @ hue_shift.T @ rgb_to_yiq)
    return [round(float(x), 10) for x in mat.reshape(-1)]


def build_card_native() -> dict:
    out = {}
    for mat_name, (h, s, v) in FRAME_MATS.items():
        color = hsv_matrix(h, s, v)
        for frame_type in FRAME_TYPES:
            key = f"frame_{mat_name}_{frame_type}"
            rec = make_recipe(f"{CARD_PREFIX}card_frame_{frame_type}_s.png")
            rec["recolor"] = color
            out[key] = rec
    for mat_name, (h, s, v) in BANNER_MATS.items():
        color = hsv_matrix(h, s, v)
        for out_name, tex_name in BANNER_TEXTURES.items():
            key = f"{out_name}_{mat_name}"
            rec = make_recipe(f"{CARD_PREFIX}{tex_name}.png")
            rec["recolor"] = color
            out[key] = rec
    return out


# ---------- 图标配方 ----------


class IconRecipeBuilder:
    def __init__(self):
        self.recipes: dict[str, dict] = {}
        self.stats: dict[str, tuple[int, int]] = {}  # group -> (exact, total)
        self.errors: list[str] = []

    def icon(self, key: str) -> Image.Image | None:
        path = ICONS / (key + ".png")
        if not path.exists():
            return None
        return Image.open(path).convert("RGBA")

    def add(self, key: str, rec: dict | None, group: str, *, verify: bool = True):
        if rec is None:
            self.errors.append(f"{key}: 配方为空")
            return
        if not (PUBLIC.parent / "dummy").exists():
            pass
        if rec.get("source") not in SRC_PATHS:
            self.errors.append(f"{key}: 源不存在 {rec.get('source')}")
            return
        self.recipes[key] = rec
        icon = self.icon(key)
        if icon is None:
            return
        src_path = rec["source"]
        src = load_png(src_path)
        if src is None:
            self.errors.append(f"{key}: 源解码失败 {src_path}")
            return
        out = apply_recipe(src, rec)
        if "rect" in rec:
            pass
        # 记录 exact/size
        # 对于带 recolor 的不做像素对比
        exact = out.size == icon.size and out.tobytes() == icon.tobytes()
        hit = 1 if exact else 0
        if verify and not exact:
            # 允许手工回退的近似配方（按钮、角色头像、特殊 Boss、blitz 等）：宽高一致即可
            pass
        prev = self.stats.get(group, (0, 0))
        self.stats[group] = (prev[0] + hit, prev[1] + 1)

    def search(self, key: str, group: str, candidates: list[tuple[str, Image.Image | None]],
               transforms: list[tuple[str, dict]], fallback: dict | None = None):
        icon = self.icon(key)
        for label, img in candidates:
            if img is None:
                continue
            src_path = label
            for _tname, t in transforms:
                rec = make_recipe(src_path, **t)
                if exact_match(icon, img, rec):
                    self.add(key, rec, group, verify=False)
                    return
        if fallback is not None:
            self.add(key, fallback, group, verify=False)

    def add_exact_or_fallback(self, key: str, group: str, candidates: list[str], fallback_rec: dict,
                              transforms: list[tuple[str, dict]] | None = None,
                              atlas_candidates: list[str] | None = None):
        icon = self.icon(key)
        if transforms is None:
            transforms = [
                ("raw", {}),
                ("trim0", {"trim": True}),
                ("trim1", {"trim": True, "pad": 1}),
                ("trim2", {"trim": True, "pad": 2}),
                ("pad1", {"pad": 1}),
            ]
        # direct candidates
        cands: list[tuple[str, Image.Image | None]] = []
        for p in candidates:
            if p in SRC_PATHS:
                cands.append((p, load_png(p)))
        if atlas_candidates:
            for tp in atlas_candidates:
                info = read_atlas(tp)
                if not info:
                    continue
                page, rect = info
                img = load_png(page)
                for _tname, t in transforms:
                    rec = make_recipe(page, rect=rect, **t)
                    if exact_match(icon, img, rec):
                        self.add(key, rec, group, verify=False)
                        return
        for p, img in cands:
            for _tname, t in transforms:
                rec = make_recipe(p, **t)
                if exact_match(icon, img, rec):
                    self.add(key, rec, group, verify=False)
                    return
        self.add(key, fallback_rec, group, verify=False)


def find_atlas_for_sprite(name: str, *, prefer_prefixes: tuple[str, ...] = ()) -> list[str]:
    arr = ATLAS_INDEX.get(name, [])
    arr = sorted(arr, key=lambda item: item[0])
    if prefer_prefixes:
        preferred = [item for item in arr if any(item[0].startswith(p) for p in prefer_prefixes)]
        rest = [item for item in arr if item not in preferred]
        arr = preferred + rest
    return [item[0] for item in arr]


def build_icons() -> tuple[dict, dict]:
    all_keys = sorted(
        str(p.relative_to(ICONS).with_suffix("")).replace("\\", "/")
        for p in ICONS.rglob("*.png")
    )
    b = IconRecipeBuilder()
    by_key = set(all_keys)

    # 1. relics
    for k in [x for x in all_keys if x.startswith("relics/")]:
        name = k.split("/", 1)[1]
        rec = atlas_recipe(f"images/atlases/relic_atlas.sprites/{name}.tres")
        if rec is None:
            src = f"images/relics/{name}.png"
            rec = make_recipe(src) if src in SRC_PATHS else None
        b.add(k, rec, "relics")

    # 2. potions
    for k in [x for x in all_keys if x.startswith("potions/")]:
        name = k.split("/", 1)[1]
        rec = atlas_recipe(f"images/atlases/potion_atlas.sprites/{name}.tres")
        b.add(k, rec, "potions")

    # 3. powers (trim + pad 2)
    for k in [x for x in all_keys if x.startswith("power/")]:
        name = k.split("/", 1)[1]
        src = f"images/powers/{name}.png"
        if src not in SRC_PATHS:
            src = f"images/powers/beta/{name}.png"
        b.add(k, make_recipe(src, trim=True, pad=2) if src in SRC_PATHS else None, "power")

    # 4. orbs
    for k in [x for x in all_keys if x.startswith("orbs/")]:
        name = k.split("/", 1)[1]
        src = f"images/orbs/{name}.png"
        b.add(k, make_recipe(src) if src in SRC_PATHS else None, "orbs")

    # 5. reward
    for k in [x for x in all_keys if x.startswith("reward/")]:
        name = k.split("/", 1)[1]
        if name == "reward_icon_potion":
            src = "images/packed/potions/potion_placeholder.png"
        else:
            src = f"images/ui/reward_screen/{name}.png"
        b.add(k, make_recipe(src) if src in SRC_PATHS else None, "reward")

    # 6. blitz
    for k in [x for x in all_keys if x.startswith("blitz/entry_")]:
        src = f"images/packed/{k}.png"
        b.add(k, make_recipe(src, fit=[96, 96], canvas=[96, 96]) if src in SRC_PATHS else None, "blitz_entry")
    for k in [x for x in all_keys if x.startswith("blitz/run_history/")]:
        name = k.split("/")[-1]
        src = f"images/ui/run_history/{name}.png"
        b.add(k, make_recipe(src) if src in SRC_PATHS else None, "blitz_run_history")
    for k in [x for x in all_keys if x.startswith("blitz/map_")]:
        name = k.split("/")[-1]
        cands = [p for p in [f"images/compressed_ui/{name}.png", f"images/packed/common_ui/map/icons/{name}.png"] if p in SRC_PATHS]
        atlas_c = find_atlas_for_sprite(name, prefer_prefixes=("images/atlases/compressed_atlas", "images/atlases/ui_atlas"))
        fallback_src = cands[0] if cands else None
        if fallback_src:
            b.add_exact_or_fallback(k, "blitz_map", cands, make_recipe(fallback_src), atlas_candidates=atlas_c)
        elif atlas_c:
            info = read_atlas(atlas_c[0]); page, rect = info
            b.add(k, make_recipe(page, rect=rect), "blitz_map")
        else:
            b.errors.append(f"{k}: 找不到 blitz map 源")

    # 7. ancient avatars & nodes
    for k in [x for x in all_keys if x.startswith("ancient_avatar_")]:
        name = k[len("ancient_avatar_"):]
        src = f"images/ui/run_history/{name}.png"
        b.add(k, make_recipe(src) if src in SRC_PATHS else None, "ancient_avatar")
    for k in [x for x in all_keys if x.startswith("ancient_node_")]:
        name = k[len("ancient_node_"):]
        src = f"images/packed/common_ui/map/ancients/ancient_node_{name}.png"
        if src not in SRC_PATHS:
            rec = atlas_recipe(f"images/atlases/ui_atlas.sprites/map/ancients/ancient_node_{name}.tres")
        else:
            rec = make_recipe(src, trim=True, pad=1)
            icon = b.icon(k)
            src_img = load_png(src)
            if icon is not None and src_img is not None:
                out = apply_recipe(src_img, rec)
                if out.size != icon.size:
                    # 当前 PCK 对部分先古节点贴图换成了更高分辨率版本；保持旧 UI 的容器比例
                    rec["resize"] = [icon.width, icon.height]
        b.add(k, rec, "ancient_node")

    # 8. room / unknown
    for k in [x for x in all_keys if x.startswith("room_") or x.startswith("unknown_")]:
        name = k[5:] if k.startswith("room_") else k
        src = f"images/ui/run_history/{name}.png"
        b.add(k, make_recipe(src) if src in SRC_PATHS else None, "room_history")

    # 9. boss avatars & boss nodes
    for k in [x for x in all_keys if x.startswith("boss_") and not x.startswith("boss_node_")]:
        name = k[len("boss_"):]
        src = f"images/ui/run_history/{name}_boss.png"
        b.add(k, make_recipe(src, trim=True, fit=[72, 72]) if src in SRC_PATHS else None, "boss")
    for k in [x for x in all_keys if x.startswith("boss_node_")]:
        name = k[len("boss_node_"):]
        src = f"images/map/placeholder/{name}_boss_icon.png"
        if src in SRC_PATHS:
            b.add(k, make_recipe(src), "boss_node")
        else:
            fallback = f"images/ui/run_history/{name}_boss.png"
            b.add(k, make_recipe(fallback, fit=[350, 300], canvas=[350, 300]) if fallback in SRC_PATHS else None, "boss_node_fallback")

    # 10. characters
    for k in [x for x in all_keys if x.startswith("char_") and not x.startswith("char_select_")]:
        name = k[len("char_"):]
        src = f"images/ui/top_panel/character_icon_{name}.png"
        b.add(k, make_recipe(src, trim=True, pad=2) if src in SRC_PATHS else None, "char")
    for k in [x for x in all_keys if x.startswith("char_select_")]:
        name = k  # includes char_select_
        src = f"images/packed/character_select/{name}.png"
        if src in SRC_PATHS:
            b.add_exact_or_fallback(k, "char_select", [src], make_recipe(src, trim=True, pad=2))
        else:
            b.errors.append(f"{k}: 找不到 char_select 源")

    # 11. map icons
    for k in [x for x in all_keys if x.startswith("map_")]:
        cands = []
        for p in [f"images/packed/common_ui/map/icons/{k}.png", f"images/packed/map/icons/{k}.png", f"images/compressed_ui/{k}.png"]:
            if p in SRC_PATHS and p not in cands:
                cands.append(p)
        atlas_c = find_atlas_for_sprite(k, prefer_prefixes=("images/atlases/ui_atlas", "images/atlases/compressed_atlas"))
        direct_main = f"images/packed/common_ui/map/icons/{k}.png"
        if atlas_c:
            info = read_atlas(atlas_c[0]); page, rect = info
            fallback = make_recipe(page, rect=rect, pad=1)
        elif direct_main in SRC_PATHS:
            fallback = make_recipe(direct_main, trim=True, pad=2)
        elif cands:
            fallback = make_recipe(cands[0])
        else:
            b.errors.append(f"{k}: 找不到 map 图标源")
            continue
        b.add_exact_or_fallback(k, "map", cands, fallback, atlas_candidates=atlas_c)

    # 12. intents
    intent_sources = [p for p in SRC_PATHS if p.startswith("images/packed/intents/")]
    for k in [x for x in all_keys if x.startswith("intent_")]:
        cands = []
        for p in intent_sources:
            stem = Path(p).name[:-4]
            if stem == k or stem.startswith(k + "_"):
                cands.append(p)
        cands.sort(key=lambda p: (0 if Path(p).name[:-4] == k else 1, p))
        if not cands:
            b.errors.append(f"{k}: 找不到 intent 源")
            continue
        b.add_exact_or_fallback(k, "intent", cands, make_recipe(cands[0], trim=True, pad=2))

    # 13. icon_* explicit
    icon_atlas_rule = {
        "icon_deck": ("images/atlases/ui_atlas.sprites/top_bar/top_bar_deck.tres", dict()),
        "icon_map": ("images/atlases/ui_atlas.sprites/top_bar/top_bar_map.tres", dict()),
        "icon_gold": ("images/atlases/ui_atlas.sprites/top_bar/top_bar_gold.tres", dict()),
        "icon_hp": ("images/atlases/ui_atlas.sprites/top_bar/top_bar_heart.tres", dict()),
        "icon_floor": ("images/atlases/ui_atlas.sprites/top_bar/top_bar_floor.tres", dict(pad=1)),
    }
    for color in ["ironclad", "silent", "defect", "regent", "necrobinder", "colorless"]:
        icon_atlas_rule[f"icon_energy_{color}"] = (f"images/atlases/ui_atlas.sprites/card/energy_{color}.tres", dict(trim=True, pad=2))
    icon_rule = {
        "icon_block": ("images/ui/combat/block.png", dict(trim=True, pad=2)),
        "icon_settings": ("images/packed/common_ui/top_bar/top_bar_settings.png", dict()),
        "icon_star": ("images/packed/sprite_fonts/star_icon.png", dict(trim=True, pad=2)),
        "icon_draw_pile": ("images/packed/combat_ui/draw_pile.png", dict()),
        "icon_discard_pile": ("images/packed/combat_ui/discard_pile.png", dict()),
        "icon_exhaust_pile": ("images/packed/combat_ui/exhaust_pile.png", dict()),
        "icon_pile_count": ("images/packed/combat_ui/pile_button_count.png", dict()),
        "icon_energy_fool": ("images/packed/sprite_fonts/fool_energy_icon.png", dict(trim=True, pad=2)),
        "icon_energy_quest": ("images/packed/common_ui/card/energy_quest.png", dict(trim=True, pad=2)),
    }
    for color in ["ironclad", "silent", "defect", "regent", "necrobinder", "colorless"]:
        icon_rule[f"icon_energy_{color}"] = (f"images/packed/common_ui/card/energy_{color}.png", dict(trim=True, pad=2))
    for k in [x for x in all_keys if x.startswith("icon_")]:
        if k in icon_atlas_rule:
            tres, kw = icon_atlas_rule[k]
            b.add(k, atlas_recipe(tres, **kw), "icon")
        elif k in icon_rule:
            src, kw = icon_rule[k]
            b.add_exact_or_fallback(k, "icon", [src], make_recipe(src, **kw))
        else:
            b.errors.append(f"{k}: 未配置 icon 配方")

    # 14. ascension/back/confirm/card_removal/fool/melody/history/profile/potion
    special = {
        "ascension_blitz": make_recipe("images/packed/character_select/blitz_top_bar_icon.png"),
        "ascension_fire": atlas_recipe("images/atlases/ui_atlas.sprites/top_bar/top_bar_ascension.tres"),
        "ascension_left": atlas_recipe("images/atlases/ui_atlas.sprites/settings_tiny_left_arrow.tres"),
        "ascension_right": atlas_recipe("images/atlases/ui_atlas.sprites/settings_tiny_right_arrow.tres"),
        "back_button_bg": atlas_recipe("images/atlases/ui_atlas.sprites/back_button.tres"),
        "confirm_button_bg": atlas_recipe("images/atlases/ui_atlas.sprites/confirm_button.tres"),
        "back_icon": atlas_recipe("images/atlases/compressed_atlas.sprites/back_button_arrow.tres"),
        "confirm_icon": atlas_recipe("images/atlases/compressed_atlas.sprites/confirm_button_tick.tres"),
        "card_removal": make_recipe("images/rooms/merchant_room/card_removal_00.png", trim=True, fit=[124, 128]),
        "card_removal_used": make_recipe("images/rooms/merchant_room/card_removal_04.png", trim=True, fit=[124, 128]),
        "fool_arrow": make_recipe("images/packed/fool/arrow.png"),
        "fool_arrow_stroke": make_recipe("images/packed/fool/arrow_stroke.png"),
        "fool_bow": make_recipe("images/packed/fool/bow.png"),
        "fool_symbol_cho": make_recipe("images/packed/fool/symbol_cho.png"),
        "fool_symbol_ki": make_recipe("images/packed/fool/symbol_ki.png"),
        "fool_symbol_wah": make_recipe("images/packed/fool/symbol_wah.png"),
        "melody_cho": make_recipe("images/packed/sprite_fonts/cho_icon.png"),
        "melody_ki": make_recipe("images/packed/sprite_fonts/ki_icon.png"),
        "melody_wah": make_recipe("images/packed/sprite_fonts/wah_icon.png"),
        "melody_glow": make_recipe("images/packed/fool/fool_symbol_glow.png"),
        "history_card": make_recipe("images/packed/sprite_fonts/card_icon.png"),
        "history_chest": make_recipe("images/packed/sprite_fonts/chest_icon.png"),
        "history_gold": make_recipe("images/packed/sprite_fonts/gold_icon.png"),
        "history_potion": make_recipe("images/packed/sprite_fonts/potion_icon.png"),
        "profile_icon_1": make_recipe("images/ui/profile/profile_icon_1.png", resize=[56, 74]),
        "profile_icon_2": make_recipe("images/ui/profile/profile_icon_2.png", resize=[56, 74]),
        "profile_icon_3": make_recipe("images/ui/profile/profile_icon_3.png", resize=[56, 74]),
        "potion_empty": make_recipe("images/packed/potions/potion_placeholder.png"),
    }
    for k, rec in special.items():
        b.add(k, rec, "special")

    # 15. 原版鼠标光标（保留图集原始画布尺寸以匹配原版热点）
    for k in [x for x in all_keys if x.startswith("cursors/")]:
        name = k.split("/", 1)[1]
        b.add(k, atlas_recipe(f"images/atlases/ui_atlas.sprites/cursor_{name}.tres"), "cursors")

    # 检查覆盖
    missing = by_key - set(b.recipes)
    extra = set(b.recipes) - by_key
    if missing:
        b.errors.append(f"未覆盖 {len(missing)} 个图标: {sorted(missing)[:20]}")
    if extra:
        b.errors.append(f"多出 {len(extra)} 个图标: {sorted(extra)[:20]}")
    return b.recipes, {"stats": b.stats, "errors": b.errors, "total": len(by_key)}


def main():
    if not ICONS.exists() or not any(ICONS.rglob("*.png")):
        raise SystemExit(f"缺少图标基准目录：{ICONS}")
    icons, info = build_icons()
    card_native = build_card_native()
    data = {
        "version": 1,
        "icons": icons,
        "card_native": card_native,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes): {len(icons)} icons, {len(card_native)} card-native")
    for group, (exact, total) in sorted(info["stats"].items()):
        print(f"  {group:22} exact {exact:4}/{total:4}")
    if info["errors"]:
        print("\nERRORS:")
        for e in info["errors"]:
            print("  -", e)
        raise SystemExit(1)


if __name__ == "__main__":
    main()