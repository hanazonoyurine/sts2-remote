#!/usr/bin/env python3
"""结合 PCK 场景/图集元数据与反编译 C#，生成非图标资源的使用位置清单。

输出：public/assets/resources-usage.json
  key 与 public/assets/resources.json 的 files key 一致；
  每个条目包含 category / screens / usages / status，以及图集页的 atlas_sprites。
  usages 类型：
    - scene_node / scene_ref：PCK 场景文件引用（含节点路径和属性名）
    - code：反编译 C# 中直接匹配到的资源路径
    - derived：按代码规则还原的动态路径（如卡牌详情大图、事件图、纪元立绘）
    - atlas_sprite：图集页码对应的精灵切片（单独放在 atlas_sprites 字段）
    - spine_texture：Spine 动画贴图（对应骨架文件与使用场景）
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import sys
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC = ROOT.parent / "public"
ASSETS_DIR = PUBLIC / "assets"
RESOURCES_MANIFEST = ASSETS_DIR / "resources.json"
OUT = ASSETS_DIR / "resources-usage.json"
DECOMPILED = Path(r"D:\workspace\STS2-Agent\build\decompiled")

sys.path.insert(0, str(ROOT))
import extract_pck as ep  # noqa: E402

ATTR_RE = re.compile(r'(\w+)="([^"]*)"')
EXT_RE = re.compile(r"^\[ext_resource\b(.*)\]$")
NODE_RE = re.compile(r"^\[node\b(.*)\]$")
SECTION_RE = re.compile(r"^\[(ext_resource|node|sub_resource|editable|connection|resource)\b")
RES_PATH_RE = re.compile(r'path="res://([^"]+)"')
REGION_RE = re.compile(r"region\s*=\s*Rect2\(([-\d.]+),\s*([-\d.]+),\s*([-\d.]+),\s*([-\d.]+)\)", re.I)
STRING_RE = re.compile(r'\$?"((?:\\.|[^"\\])*)"')
MEMBER_DECL_RE = re.compile(
    r"^\s*(?:\[[^\]]+\]\s*)*"
    r"(?:(?:public|private|protected|internal|static|virtual|override|async|sealed|new|abstract|partial|extern|unsafe)\s+)+"
    r"[\w<>\[\]?,. ]+\s+([A-Za-z_]\w*)\s*\("
)
MEMBER_EXPR_RE = re.compile(r"\b([A-Za-z_]\w*)\s*(?:\([^)]*\))?\s*=>")

SCREEN_PATTERNS = [
    ("InspectCard", "查看卡牌界面"),
    ("CardModel", "卡牌"),
    ("NCard", "卡牌"),
    ("GameOver", "结算界面"),
    ("CrystalSphere", "水晶球事件"),
    ("EventModel", "事件界面"),
    ("NEvent", "事件界面"),
    ("EpochModel", "时间线"),
    ("NEpoch", "时间线"),
    ("Timeline", "时间线"),
    ("LanguageButton", "设置界面"),
    ("Settings", "设置界面"),
    ("Bestiary", "图鉴"),
    ("RunHistory", "历史记录"),
    ("CharacterSelect", "角色选择"),
    ("MainMenu", "主菜单"),
    ("Reward", "奖励界面"),
    ("Shop", "商店"),
    ("Merchant", "商店"),
    ("RestSite", "休息处"),
    ("Map", "地图"),
    ("TopPanel", "顶栏"),
    ("TopBar", "顶栏"),
    ("CharacterModel", "角色"),
    ("Vfx", "特效"),
    ("Combat", "战斗"),
    ("Battle", "战斗"),
    ("AtlasResourceLoader", "资源加载器"),
    ("AtlasManager", "图集管理"),
    ("AssetSets", "预加载资源"),
    ("PreloadManager", "预加载资源"),
    ("Preload", "预加载资源"),
    ("Boot", "启动加载"),
]

SCENE_SCREEN_PATTERNS = [
    ("backgrounds", "房间背景"),
    ("main_menu", "主菜单"),
    ("character_select", "角色选择"),
    ("event", "事件界面"),
    ("rest_site", "休息处"),
    ("shop", "商店"),
    ("merchant", "商店"),
    ("reward", "奖励界面"),
    ("timeline", "时间线"),
    ("map", "地图"),
    ("settings", "设置界面"),
    ("game_over", "结算界面"),
    ("inspect_card", "查看卡牌界面"),
    ("bestiary", "图鉴"),
    ("run_history", "历史记录"),
    ("combat", "战斗"),
    ("battle", "战斗"),
    ("vfx", "特效"),
    ("card", "卡牌"),
    ("ui", "UI"),
    ("animation", "动画"),
    ("creature_visuals", "战斗（怪物/角色视觉）"),
]

ANIM_SCREEN_PATTERNS = [
    ("monsters", "怪物"),
    ("backgrounds", "背景"),
    ("characters", "角色"),
    ("character_select", "角色选择"),
    ("merchant", "商人"),
    ("rest_site", "休息处"),
    ("vfx", "特效"),
    ("map", "地图"),
    ("ui", "UI"),
]


def load_manifest():
    return json.loads(RESOURCES_MANIFEST.read_text(encoding="utf-8"))


def category_of(key: str) -> str:
    if key.startswith("images/packed/card_portraits"):
        return "card_portrait"
    if key.startswith("images/atlases/card_atlas"):
        return "card_atlas"
    if key.startswith("images/events/crystal_sphere"):
        return "crystal_sphere_item"
    if key.startswith("images/events"):
        return "event_art"
    if key.startswith(("images/rooms", "scenes/backgrounds", "animations/backgrounds")):
        return "background"
    if key.startswith(("animations/monsters", "images/monsters")):
        return "monster"
    if key.startswith(("animations/characters", "images/packed/character_select", "animations/character_select")):
        return "character"
    if key.startswith("images/timeline"):
        return "timeline"
    if key.startswith(("images/vfx", "animations/vfx")):
        return "vfx"
    if key.startswith("images/card_overlays"):
        return "card_overlay"
    if key.startswith("images/enchantments"):
        return "enchantment"
    if key.startswith("images/ancients"):
        return "ancient"
    if key.startswith("images/ftue"):
        return "ftue"
    if key.startswith("images/debug"):
        return "debug"
    if key.startswith("animations/merchant"):
        return "merchant"
    if key.startswith(("images/packed/common_ui", "images/ui", "images/compressed_ui", "animations/ui")):
        return "ui"
    if key.startswith("images/packed/"):
        parts = key.split("/")
        return parts[3] if len(parts) > 3 else "packed"
    if key.startswith("animations/"):
        return "animation"
    if key.startswith("images/"):
        return "image"
    return "other"


def infer_screens_from_name(name: str, patterns=SCREEN_PATTERNS):
    out = []
    for token, label in patterns:
        if token.lower() in name.lower() and label not in out:
            out.append(label)
    return out


def scene_screen(scene_path: str):
    return infer_screens_from_name(scene_path, SCENE_SCREEN_PATTERNS) or ["场景"]


def anim_screen(key: str):
    return infer_screens_from_name(key, ANIM_SCREEN_PATTERNS) or ["动画"]


def resolve_resource_key(raw_path: str, keyset):
    """把 res://images/x.png / GetImagePath 的相对路径转成 manifest key。"""
    if not raw_path:
        return None
    p = raw_path.replace("\\", "/")
    if p.startswith("res://"):
        p = p[len("res://") :]
    # 去掉协议/查询串
    p = p.split("?", 1)[0].split("#", 1)[0]
    # 去掉扩展名
    if "." in p.rsplit("/", 1)[-1]:
        p = p.rsplit(".", 1)[0]
    candidates = [p]
    if not p.startswith(("images/", "animations/", "scenes/")):
        candidates.append("images/" + p)
    for cand in candidates:
        if cand in keyset:
            return cand
    return None


def pck_entries_by_prefix(prefix):
    return [e for e in ep.ENTRIES if e["path"].startswith(prefix)]


def parse_atlas_sprites(keyset):
    """解析 images/atlases/*.sprites/*.tres，得到 atlas 页 -> 精灵切片。"""
    page_sprites = defaultdict(list)
    sprite_to_page = {}
    for e in ep.ENTRIES:
        p = e["path"]
        if not (p.endswith(".tres") and ".sprites/" in p and p.startswith("images/atlases/")):
            continue
        txt = ep.read_entry(p).decode("utf-8", "replace")
        m = RES_PATH_RE.search(txt)
        if not m:
            continue
        page_key = resolve_resource_key("res://" + m.group(1), keyset)
        if not page_key:
            continue
        region = [0, 0, 0, 0]
        rm = REGION_RE.search(txt)
        if rm:
            region = [int(float(v)) for v in rm.groups()]
        rel = p[p.index(".sprites/") + len(".sprites/") : -len(".tres")]
        if rel.endswith(".tres"):
            rel = rel[:-5]
        page_sprites[page_key].append(
            {
                "name": rel,
                "region": region,
                **({"beta": True} if "/beta/" in rel else {}),
            }
        )
        sprite_to_page[rel] = (page_key, region)
    for lst in page_sprites.values():
        lst.sort(key=lambda s: s["name"])
    return page_sprites, sprite_to_page


def parse_scenes(keyset, resource_paths):
    """扫描 .tscn：返回 direct image usages、所有 ext_resource 的场景引用索引。"""
    scene_usages = defaultdict(list)   # image key -> [usage]
    resource_scene_refs = defaultdict(list)  # res path (without res://) -> [(scene, node, prop, type)]
    for e in ep.ENTRIES:
        scene_path = e["path"]
        if not (scene_path.startswith("scenes/") and scene_path.endswith(".tscn")):
            continue
        txt = ep.read_entry(scene_path).decode("utf-8", "replace")
        ext = {}  # id -> path
        for line in txt.splitlines():
            m = EXT_RE.match(line)
            if not m:
                continue
            attrs = dict(ATTR_RE.findall(m.group(1)))
            rid, rpath = attrs.get("id"), attrs.get("path")
            if rid and rpath and rpath.startswith("res://"):
                ext[rid] = rpath[len("res://") :]

        # 节点路径解析与属性引用
        current_node = None
        current_type = None
        in_sub = False
        node_used_ext = set()
        prop_re = re.compile(r'^\s*([\w/]+)\s*=\s*.*ExtResource\("([^"]+)"\)')
        sub_re = re.compile(r'^\s*[^=\s]+\s*=\s*.*ExtResource\("([^"]+)"\)')
        for line in txt.splitlines():
            if line.startswith("[ext_resource"):
                continue
            nm = NODE_RE.match(line)
            if nm:
                attrs = dict(ATTR_RE.findall(nm.group(1)))
                name = attrs.get("name", "")
                parent = attrs.get("parent")
                current_type = attrs.get("type") or attrs.get("instance")
                if parent and parent != ".":
                    current_node = f"{parent}/{name}" if name else parent
                else:
                    current_node = name or "."
                in_sub = False
                continue
            if line.startswith("["):
                # sub_resource / editable / connection 等不归属节点
                in_sub = not line.startswith("[node")
                continue
            if in_sub or not current_node:
                continue
            pm = prop_re.match(line)
            if not pm:
                continue
            prop_name, ext_id = pm.group(1), pm.group(2)
            if ext_id not in ext:
                continue
            rpath = ext[ext_id]
            node_used_ext.add(ext_id)
            key = resolve_resource_key(rpath, keyset)
            if key:
                scene_usages[key].append(
                    {
                        "kind": "scene_node",
                        "scene": scene_path,
                        "node": current_node,
                        "node_type": current_type,
                        "property": prop_name,
                        "screens": scene_screen(scene_path),
                    }
                )
            resource_scene_refs[rpath].append((scene_path, current_node, prop_name, current_type))

        # 记录了 ext_resource 但未通过节点属性命中的，至少记 scene_ref
        for ext_id, rpath in ext.items():
            key = resolve_resource_key(rpath, keyset)
            if not key:
                continue
            already = any(
                u["scene"] == scene_path for u in scene_usages.get(key, [])
            )
            if not already:
                scene_usages[key].append(
                    {
                        "kind": "scene_ref",
                        "scene": scene_path,
                        "screens": scene_screen(scene_path),
                    }
                )
            if ext_id not in node_used_ext:
                resource_scene_refs[rpath].append((scene_path, None, None, None))
    return scene_usages, resource_scene_refs


def file_member(line, last_member):
    m = MEMBER_DECL_RE.match(line)
    if m:
        last_member = m.group(1)
    # 表达式体属性/方法：private string InitialPortraitPath => ...
    if "=>" in line:
        m2 = MEMBER_EXPR_RE.search(line[: line.index("=>") + 2])
        if m2:
            last_member = m2.group(1)
    return last_member


def scan_decompiled(keyset, sprite_to_page, scene_usages):
    """扫描反编译 C#，记录直接/动态命名规则。"""
    usages = defaultdict(list)
    seen = set()

    def add(key, rec):
        sig = (key, rec.get("kind"), rec.get("file"), rec.get("method"), rec.get("line"), rec.get("detail"))
        if sig in seen:
            return
        seen.add(sig)
        usages[key].append(rec)

    loader_noise = ("AtlasResourceLoader.cs", "AtlasManager.cs", "AssetSets.cs", "PreloadManager.cs")
    if not DECOMPILED.exists():
        return usages

    for path in sorted(DECOMPILED.rglob("*.cs")):
        rel = path.relative_to(DECOMPILED).as_posix()
        cls = path.stem
        try:
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            continue
        last_member = ""
        noisy_file = any(rel.endswith(n) for n in loader_noise)
        for lineno, line in enumerate(lines, 1):
            last_member = file_member(line, last_member)
            if not any(
                tok in line
                for tok in (
                    '"images/',
                    '"res://images/',
                    '"animations/',
                    '"res://animations/',
                    '"scenes/',
                    '"res://scenes/',
                    '"packed/',
                    '"events/',
                    '"timeline/',
                    '"ui/',
                    '"rooms/',
                    '"vfx/',
                    '"atlases/',
                    "GetImagePath(",
                )
            ):
                continue
            screens = infer_screens_from_name(f"{cls}.{last_member}", SCREEN_PATTERNS) or ["游戏内"]
            for sm in STRING_RE.finditer(line):
                lit = sm.group(1)
                if not lit or len(lit) < 3:
                    continue
                # 1) 精确路径匹配
                key = resolve_resource_key(lit, keyset)
                if key:
                    add(
                        key,
                        {
                            "kind": "code",
                            "file": rel,
                            "class": cls,
                            "method": last_member or None,
                            "line": lineno,
                            "detail": lit,
                            "screens": screens,
                        },
                    )
                    continue
                # 2) .tres 精灵路径 -> 图集页
                if lit.endswith(".tres") and "atlases/" in lit:
                    sp = lit
                    if sp.startswith("res://"):
                        sp = sp[len("res://") :]
                    if sp.startswith("images/"):
                        sp = sp[len("images/") :]
                    sp = sp.replace("atlases/", "", 1)
                    sp = sp.replace(".sprites/", "", 1)[: -len(".tres")]
                    if sp in sprite_to_page:
                        page_key, region = sprite_to_page[sp]
                        if page_key in keyset:
                            add(
                                page_key,
                                {
                                    "kind": "code",
                                    "file": rel,
                                    "class": cls,
                                    "method": last_member or None,
                                    "line": lineno,
                                    "detail": f"{lit} (sprite {sp}, region={region})",
                                    "screens": screens,
                                },
                            )
                        continue
                # 3) 动态/前缀匹配（带插值或目录前缀）
                if noisy_file:
                    continue
                if "{" in lit:
                    prefix = lit.split("{", 1)[0]
                elif lit.endswith(("/", "_")):
                    prefix = lit
                else:
                    continue
                if not prefix:
                    continue
                p = prefix
                if p.startswith("res://"):
                    p = p[len("res://") :]
                if not p.startswith(("images/", "animations/", "scenes/")):
                    p = "images/" + p
                # 避免过于宽泛的目录（如 images/events/、images/ui/）
                if len(p) < 18:
                    continue
                matched = [k for k in keyset if k.startswith(p)]
                # 过宽的目录前缀（如 packed/card_portraits/）会命中上千张，通常只是通用加载器/占位规则，
                # 不逐个资源展开，避免给每张卡牌都打上无关来源。
                if len(matched) > 120:
                    matched = []
                for k in matched:
                    add(
                        k,
                        {
                            "kind": "code",
                            "file": rel,
                            "class": cls,
                            "method": last_member or None,
                            "line": lineno,
                            "detail": lit if lit != p else prefix,
                            "screens": screens,
                        },
                    )
    return usages


def add_derived_rules(keys, usages, screens_map):
    def add(key, rec):
        lst = usages.setdefault(key, [])
        if not any(
            x.get("rule") == rec.get("rule") and x.get("detail") == rec.get("detail")
            for x in lst
        ):
            lst.append(rec)
        for s in rec.get("screens", []):
            if s not in screens_map[key]:
                screens_map[key].append(s)

    for key in keys:
        # 独立卡牌大图（查看卡牌界面）
        if key.startswith("images/packed/card_portraits/"):
            rest = key[len("images/packed/card_portraits/") :]
            add(
                key,
                {
                    "kind": "derived",
                    "rule": "CardModel.BigPortrait",
                    "file": "MegaCrit.Sts2.Core.Models/CardModel.cs",
                    "method": "BigPortrait / PortraitPngPath",
                    "detail": "卡牌详情大图：images/packed/card_portraits/{池}/{卡牌id}.png，由 NInspectCardScreen.SetPortraitTexture 使用",
                    "screens": ["查看卡牌界面"],
                },
            )
        # 卡牌图集页（卡面头像）
        if key.startswith("images/atlases/card_atlas_"):
            add(
                key,
                {
                    "kind": "derived",
                    "rule": "CardModel.Portrait",
                    "file": "MegaCrit.Sts2.Core.Models/CardModel.cs",
                    "method": "Portrait",
                    "detail": "卡牌头像图集：由 CardModel.PortraitPath 指向 card_atlas.sprites/{池}/{id}.tres 裁切显示",
                    "screens": ["卡牌显示"],
                },
            )
        # 事件立绘
        if key.startswith("images/events/"):
            parts = key.split("/")
            if len(parts) == 3:
                event_id = parts[2]
                add(
                    key,
                    {
                        "kind": "derived",
                        "rule": "EventModel.InitialPortraitPath",
                        "file": "MegaCrit.Sts2.Core.Models/EventModel.cs",
                        "method": "InitialPortraitPath / InitialPhobiaModePortraitPath",
                        "detail": f"事件初始立绘：events/{event_id}.png（及 _phobia_mode 变体）",
                        "screens": ["事件界面"],
                    },
                )
        # 纪元立绘
        if key.startswith("images/timeline/epoch_portraits/"):
            add(
                key,
                {
                    "kind": "derived",
                    "rule": "EpochModel.RealPortraitPath",
                    "file": "MegaCrit.Sts2.Core.Models/Timeline/EpochModel.cs",
                    "method": "RealPortraitPath",
                    "detail": "时间线纪元立绘：timeline/epoch_portraits/{纪元id}.png",
                    "screens": ["时间线"],
                },
            )
        # 历史记录/地图房间图标
        if key.startswith("images/ui/run_history/"):
            add(
                key,
                {
                    "kind": "derived",
                    "rule": "ImageHelper.GetRoomIconPath",
                    "file": "MegaCrit.Sts2.Core.Helpers/ImageHelper.cs",
                    "method": "GetRoomIconPath / GetRoomIconOutlinePath",
                    "detail": "房间类型图标：ui/run_history/{类型}.png",
                    "screens": ["历史记录", "地图/房间图标"],
                },
            )


def add_spine_and_animation_rules(keys, resource_scene_refs, usages, screens_map, atlas_sprites):
    # 按目录缓存动画文件
    by_dir = defaultdict(list)
    png_by_dir = defaultdict(list)
    for e in ep.ENTRIES:
        p = e["path"]
        if p.startswith("animations/"):
            d = p.rsplit("/", 1)[0]
            by_dir[d].append(p)
        elif p.startswith("animations/") and p.endswith(".png.import"):
            pass

    for key in keys:
        if not key.startswith("animations/"):
            continue
        d, base = key.rsplit("/", 1)
        siblings = by_dir.get(d, [])
        # 同目录中与贴图同名的骨架/图集/数据文件
        related = []
        for p in siblings:
            if p.endswith((".skel", ".skel.import", ".atlas", ".atlas.import")) or p.endswith("_skel_data.tres"):
                stem = p.rsplit("/", 1)[-1]
                if stem.startswith(base):
                    related.append(p)
        if not related:
            # 兜底：同目录骨架（有些贴图名和骨架名不同）
            related = [p for p in siblings if p.endswith((".skel", ".atlas", "_skel_data.tres"))]
        # 对场景中引用了该动画目录的引用进行关联
        scene_hits = []
        for rpath, refs in resource_scene_refs.items():
            if not rpath.startswith(d + "/"):
                continue
            # 避免把同目录其他贴图算进来：优先匹配同名前缀，若目录只有一个 manifest 贴图则允许全部
            same_dir_anim_keys = [k for k in keys if k.startswith(d + "/")]
            base_name = rpath.rsplit("/", 1)[-1]
            if len(same_dir_anim_keys) == 1 or base_name.startswith(base) or base_name.startswith(base.replace(" ", "_")):
                for scene, node, prop, ntype in refs:
                    scene_hits.append((scene, node, prop, ntype))
        seen_scene = set()
        for scene, node, prop, ntype in scene_hits:
            sig = (scene, node, prop)
            if sig in seen_scene:
                continue
            seen_scene.add(sig)
            rec = {
                "kind": "scene_node" if node else "scene_ref",
                "scene": scene,
                "screens": scene_screen(scene),
            }
            if node:
                rec.update({"node": node, "node_type": ntype, "property": prop})
            usages[key].append(rec)
            for s in rec["screens"]:
                if s not in screens_map[key]:
                    screens_map[key].append(s)

        usages.setdefault(key, []).append(
            {
                "kind": "spine_texture",
                "skeleton": sorted(related),
                "detail": "Spine 动画贴图，实际显示取决于对应骨架所在界面",
                "screens": anim_screen(key),
            }
        )
        for s in anim_screen(key):
            if s not in screens_map[key]:
                screens_map[key].append(s)


def main():
    manifest = load_manifest()
    files = manifest["files"]
    keys = list(files.keys())
    keyset = set(keys)

    atlas_sprites, sprite_to_page = parse_atlas_sprites(keyset)
    scene_usages, resource_scene_refs = parse_scenes(keyset, set())
    code_usages = scan_decompiled(keyset, sprite_to_page, scene_usages)

    usages = defaultdict(list)
    screens_map = defaultdict(list)
    for key in keys:
        for u in scene_usages.get(key, []):
            usages[key].append(u)
            for s in u.get("screens", []):
                if s not in screens_map[key]:
                    screens_map[key].append(s)
        for u in code_usages.get(key, []):
            usages[key].append(u)
            for s in u.get("screens", []):
                if s not in screens_map[key]:
                    screens_map[key].append(s)

    add_derived_rules(keyset, usages, screens_map)
    add_spine_and_animation_rules(keys, resource_scene_refs, usages, screens_map, atlas_sprites)

    out_files = {}
    stats = Counter()
    for key in sorted(keys):
        ulist = usages.get(key, [])
        screens = []
        for s in screens_map.get(key, []):
            if s not in screens:
                screens.append(s)
        entry = {
            "webp": files[key],
            "category": category_of(key),
            "screens": screens,
            "status": "referenced" if (ulist or key in atlas_sprites) else "unreferenced_static",
            "usages": ulist,
        }
        if key in atlas_sprites:
            entry["atlas_sprites"] = atlas_sprites[key]
        out_files[key] = entry
        stats[entry["status"]] += 1
        for u in ulist:
            stats["usage:" + u["kind"]] += 1
        if key in atlas_sprites:
            stats["atlas_sprite"] = stats.get("atlas_sprite", 0) + len(atlas_sprites[key])

    result = {
        "version": "",
        "generated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source_manifest": "assets/resources.json",
        "source_manifest_version": manifest.get("version", ""),
        "count": len(out_files),
        "stats": dict(stats),
        "files": out_files,
    }
    digest = __import__("hashlib").sha256(
        json.dumps(out_files, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")
    ).hexdigest()[:12]
    result["version"] = digest
    text = json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n"
    OUT.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {OUT} ({len(text) / 1024:.1f} KB)")
    print(f"count={len(out_files)} stats={dict(stats)}")
    print("screens:", dict(Counter(s for e in out_files.values() for s in e["screens"]).most_common(25)))


if __name__ == "__main__":
    main()