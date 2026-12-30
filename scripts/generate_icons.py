"""Generate crisp, full-bleed opaque PNG icons for Web PWA and iOS (.ipa).

Renders the Cadence calendar emblem directly onto an edge-to-edge dark gradient
square (no pre-rounded border, no white background, no alpha channel) so iOS
Home Screen squircle masks never display a thin white ring.
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
PWA_ICONS = ROOT / "frontend" / "public" / "icons"
IOS_ICONS = ROOT / "ios" / "src-tauri" / "icons" / "ios"

# Exact palette from frontend/public/favicon.svg
BG_TOP_LEFT = (0x1D, 0x26, 0x33)
BG_BOT_RIGHT = (0x0F, 0x14, 0x1B)
ACCENT_TL = (0x6F, 0xA0, 0xFF)
ACCENT_BR = (0x48, 0x78, 0xE0)
CAL_BODY = (0x16, 0x1D, 0x26)
CAL_STROKE = (0x47, 0x55, 0x69)
PIN_COLOR = (0xE6, 0xED, 0xF3)
BAR_BLUE = (0x5B, 0x8D, 0xEF)
BAR_SLATE = (0x33, 0x41, 0x55)
BAR_GREEN = (0x3F, 0xB9, 0x50)


def _lerp_color(c0: tuple[int, int, int], c1: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, t))
    return (
        round(c0[0] + (c1[0] - c0[0]) * t),
        round(c0[1] + (c1[1] - c0[1]) * t),
        round(c0[2] + (c1[2] - c0[2]) * t),
    )


def _diagonal_gradient(size: int, c0: tuple[int, int, int], c1: tuple[int, int, int]) -> Image.Image:
    """Fast smooth diagonal gradient in RGB mode."""
    base = Image.new("RGB", (size, size))
    px = base.load()
    denom = max(1, (size - 1) * 2)
    for y in range(size):
        for x in range(size):
            t = (x + y) / denom
            px[x, y] = _lerp_color(c0, c1, t)
    return base


def render_master(size: int = 1024, glyph_scale: float = 1.0) -> Image.Image:
    """Render an opaque full-bleed Cadence icon at `size`x`size`."""
    # Render at 2x if smaller than 1024, or directly at 1024 for crisp AA.
    canvas = _diagonal_gradient(size, BG_TOP_LEFT, BG_BOT_RIGHT).convert("RGBA")

    # Map the original 64x64 favicon emblem (body x:12..52, pins y:10..52 -> center y=31)
    s = (size / 64.0) * glyph_scale
    offset_x = (size - 64.0 * s) / 2.0
    offset_y = (size - 62.0 * s) / 2.0

    def px(x: float) -> float:
        return x * s + offset_x

    def py(y: float) -> float:
        return y * s + offset_y

    def box(x0: float, y0: float, x1: float, y1: float) -> tuple[float, float, float, float]:
        return (px(x0), py(y0), px(x1), py(y1))

    draw = ImageDraw.Draw(canvas, "RGBA")

    # Calendar body with subtle border (centered vertically with pins at y=10..52)
    body_box = box(12, 16, 52, 52)
    draw.rounded_rectangle(body_box, radius=8 * s, fill=CAL_BODY + (255,), outline=CAL_STROKE + (255,), width=max(1, round(2 * s)))

    # Top accent header band masked to calendar body's rounded top corners
    header_mask = Image.new("L", (size, size), 0)
    mdraw = ImageDraw.Draw(header_mask)
    mdraw.rounded_rectangle(box(12, 16, 52, 34), radius=8 * s, fill=255)
    # Clip bottom of header at y=27
    mdraw.rectangle((0, round(py(27)), size, size), fill=0)
    # Inset slightly inside body stroke? Actually keep clean crisp overlap like favicon.svg.
    accent_grad = _diagonal_gradient(size, ACCENT_TL, ACCENT_BR).convert("RGBA")
    canvas.paste(accent_grad, (0, 0), header_mask)

    draw = ImageDraw.Draw(canvas, "RGBA")
    # Binding pins
    draw.rounded_rectangle(box(22, 10, 26.5, 20), radius=2.25 * s, fill=PIN_COLOR + (255,))
    draw.rounded_rectangle(box(37.5, 10, 42, 20), radius=2.25 * s, fill=PIN_COLOR + (255,))

    # Rhythmic cadence / time-block bars
    draw.rounded_rectangle(box(18.5, 33, 29.5, 37.5), radius=2.25 * s, fill=BAR_BLUE + (255,))
    draw.rounded_rectangle(box(33, 33, 45.5, 37.5), radius=2.25 * s, fill=BAR_SLATE + (255,))
    draw.rounded_rectangle(box(18.5, 41, 37.5, 45.5), radius=2.25 * s, fill=BAR_GREEN + (255,))
    draw.ellipse(box(39.75, 40.5, 45.25, 46.0), fill=BAR_BLUE + (255,))

    return canvas.convert("RGB")


def save_resized(master: Image.Image, path: Path, px: int, mode: str = "RGB") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img = master if master.size == (px, px) else master.resize((px, px), Image.Resampling.LANCZOS)
    if mode == "RGBA":
        # Disable optimize so Pillow keeps PNG color type 6 (RGBA) even when alpha is all 255.
        img.convert("RGBA").save(path, format="PNG", optimize=False)
    else:
        img.convert("RGB").save(path, format="PNG", optimize=True)


def main() -> None:
    standard = render_master(1024, glyph_scale=1.08)
    maskable = render_master(1024, glyph_scale=0.88)

    # PWA icons (all opaque full-bleed RGB — zero white border on iOS Home Screen)
    save_resized(standard, PWA_ICONS / "apple-touch-icon-180.png", 180)
    save_resized(standard, PWA_ICONS / "icon-192.png", 192)
    save_resized(standard, PWA_ICONS / "icon-512.png", 512)
    save_resized(maskable, PWA_ICONS / "icon-maskable-512.png", 512)

    # Native iOS AppIcon set (opaque full-bleed RGB)
    ios_sizes = {
        "AppIcon-20x20@1x.png": 20,
        "AppIcon-20x20@2x.png": 40,
        "AppIcon-20x20@2x-1.png": 40,
        "AppIcon-20x20@3x.png": 60,
        "AppIcon-29x29@1x.png": 29,
        "AppIcon-29x29@2x.png": 58,
        "AppIcon-29x29@2x-1.png": 58,
        "AppIcon-29x29@3x.png": 87,
        "AppIcon-40x40@1x.png": 40,
        "AppIcon-40x40@2x.png": 80,
        "AppIcon-40x40@2x-1.png": 80,
        "AppIcon-40x40@3x.png": 120,
        "AppIcon-60x60@2x.png": 120,
        "AppIcon-60x60@3x.png": 180,
        "AppIcon-76x76@1x.png": 76,
        "AppIcon-76x76@2x.png": 152,
        "AppIcon-83.5x83.5@2x.png": 167,
        "AppIcon-512@2x.png": 1024,
    }
    for name, px in ios_sizes.items():
        save_resized(standard, IOS_ICONS / name, px)

    # Tauri bundle.icon PNGs must be RGBA (tauri-codegen panics on non-RGBA PNGs);
    # alpha remains 255 everywhere so the icon stays full-bleed opaque.
    save_resized(standard, ROOT / "ios" / "src-tauri" / "icons" / "icon.png", 512, mode="RGBA")
    save_resized(standard, ROOT / "ios" / "src-tauri" / "icons" / "128x128@2x.png", 256, mode="RGBA")
    save_resized(standard, ROOT / "ios" / "src-tauri" / "icons" / "128x128.png", 128, mode="RGBA")
    save_resized(standard, ROOT / "ios" / "src-tauri" / "icons" / "32x32.png", 32, mode="RGBA")
    print(f"Generated {4 + len(ios_sizes) + 4} full-bleed opaque icons.")


if __name__ == "__main__":
    main()
