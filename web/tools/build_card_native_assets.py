"""预烘焙卡面原画模式需要的 HSV 着色卡框 / 横幅 / 插画边框 / 名牌。

游戏里这些素材本身是基础色，运行时用 shaders/hsv.gdshader 按
materials/cards/frames/*.tres 和 materials/cards/banners/*.tres 的
h/s/v 参数换色。浏览器端不重复做像素运算，这里按同一套矩阵公式
离线生成 WebP，输出到 public/assets/card-native/。
"""
from __future__ import annotations

import colorsys
import json
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
SRC_MANIFEST = PUBLIC / "assets" / "resources.json"
OUT_DIR = PUBLIC / "assets" / "card-native"

# materials/cards/frames/*.tres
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
# materials/cards/banners/*.tres (ancient 不用材质，直接使用原图)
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


def hsv_matrix(h: float, s: float, v: float):
    """与 shaders/hsv.gdshader 完全一致的 RGB->YIQ 旋转 + 饱和度/明度缩放。"""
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
    # Godot 里 `col.rgb *= hue_shift` 等价于行向量乘矩阵（即矩阵转置），
    # 和上面的 `RGB_to_YIQ * col.rgb`（列向量左乘）方向相反。
    sat_shift = np.diag([1.0, s, s])
    return yiq_to_rgb @ (v * sat_shift @ hue_shift.T @ rgb_to_yiq)


def recolor(src: Path, dst: Path, h: float, s: float, v: float):
    im = Image.open(src).convert("RGBA")
    arr = np.asarray(im, dtype=np.float64) / 255.0
    rgb = arr[..., :3]
    mat = hsv_matrix(h, s, v)
    out_rgb = rgb @ mat.T
    out = np.clip(out_rgb, 0.0, 1.0)
    out = np.concatenate([out, arr[..., 3:4]], axis=-1)
    Image.fromarray((out * 255.0 + 0.5).astype(np.uint8), "RGBA").save(
        dst, "WEBP", quality=92, method=6
    )


def main():
    files = json.loads(SRC_MANIFEST.read_text(encoding="utf-8"))["files"]
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    made = 0
    for mat_name, (h, s, v) in FRAME_MATS.items():
        for frame_type in FRAME_TYPES:
            key = f"{CARD_PREFIX}card_frame_{frame_type}_s"
            src = PUBLIC / files[key]
            dst = OUT_DIR / f"frame_{mat_name}_{frame_type}.webp"
            recolor(src, dst, h, s, v)
            made += 1
    for mat_name, (h, s, v) in BANNER_MATS.items():
        for out_name, tex_name in BANNER_TEXTURES.items():
            key = f"{CARD_PREFIX}{tex_name}"
            src = PUBLIC / files[key]
            dst = OUT_DIR / f"{out_name}_{mat_name}.webp"
            recolor(src, dst, h, s, v)
            made += 1
    print(f"wrote {made} files -> {OUT_DIR}")


if __name__ == "__main__":
    main()