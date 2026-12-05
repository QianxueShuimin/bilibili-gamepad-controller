# -*- coding: utf-8 -*-
"""生成 B站手柄助手 的图标（圆角方形 + 双播放三角 = 倍速感）。

用法: python tools/make-icons.py
依赖: Pillow
"""
import os

from PIL import Image, ImageDraw

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")
SIZES = [16, 32, 48, 128]
SCALE = 8  # 先放大绘制再缩小，得到抗锯齿边缘

BRAND_LEFT = (0, 161, 214)    # B 站蓝
BRAND_RIGHT = (251, 114, 153)  # B 站粉


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def make_icon(size):
    s = size * SCALE
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # 对角线渐变背景
    for y in range(s):
        for x in range(0, s):
            t = (x + y) / (2.0 * s - 2)
            draw.point((x, y), fill=lerp(BRAND_LEFT, BRAND_RIGHT, t) + (255,))

    # 圆角遮罩
    mask = Image.new("L", (s, s), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.24), fill=255)
    img.putalpha(mask)

    # 双播放三角（倍速快进符号）
    def triangle(cx, cy, w, h):
        pts = [
            (cx - w / 2, cy - h / 2),
            (cx - w / 2, cy + h / 2),
            (cx + w / 2, cy),
        ]
        return pts

    height = s * 0.46
    width = s * 0.30
    gap = s * 0.045
    y = s * 0.5
    x1 = s * 0.5 - gap / 2 - width
    x2 = s * 0.5 + gap / 2 + width
    draw.polygon(triangle(x1, y, width, height), fill=(255, 255, 255, 255))
    draw.polygon(triangle(x2, y, width, height), fill=(255, 255, 255, 255))

    # 底部一条细白线，暗示手柄/播放进度
    line_h = max(1, int(s * 0.022))
    draw.rounded_rectangle(
        [s * 0.26, s * 0.80, s * 0.74, s * 0.80 + line_h],
        radius=line_h // 2,
        fill=(255, 255, 255, 200),
    )

    return img.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    for size in SIZES:
        path = os.path.join(OUT_DIR, "icon%d.png" % size)
        make_icon(size).save(path, "PNG")
        print("written", path)


if __name__ == "__main__":
    main()
