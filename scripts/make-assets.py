#!/usr/bin/env python3
"""
Regenerate everything in `assets/`.

    python3 scripts/make-assets.py

Needs Pillow, network access, and Google Chrome (used headless, as the SVG
renderer — macOS ships no `rsvg-convert`, and `qlmanage` hands back the Finder's
generic SVG thumbnail rather than the drawing).

Every icon is a 512x512 rounded plate on Cursor black. Language marks are the
real brand logos from devicon: coloured marks stay as-is; near-black / grey
marks (and wordmarks) are remapped to white so they stay readable. Cursor and
Claude share that same dark plate — app icons a reader identifies at badge size.

Up to 0.1.2 these were all lettermarks drawn from scratch, which is how a
markdown file ended up on the card as a 512px "MD". That version avoided having
any licences to audit; this one trades that for icons people recognise, so the
attribution in README's licence section is part of the deal.
"""

import base64
import os
import subprocess
import sys
import tempfile
import urllib.request

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "assets")
CHROME = next(
    (
        path
        for path in (
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        )
        if os.path.exists(path)
    ),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
)
FONT = next(
    (
        path
        for path in (
            "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
            r"C:\Windows\Fonts\arialbd.ttf",
        )
        if os.path.exists(path)
    ),
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
)

# Supersampling factor. Rounded corners and the sparkle's points alias badly at
# 512 straight; everything is drawn at 4x and downsampled once at the end.
S = 4
N = 512 * S

CURSOR_BLACK = (20, 18, 11, 255)
WHITE = (255, 255, 255, 255)
FILE_INK = (220, 220, 220, 255)
FILE_FOLD = (90, 90, 90, 255)
# Cursor cube fills this fraction of the plate (bounding box).
MARK_FRACTION = 0.56
# Solid language/Claude/file marks look heavier than the sparse cube at the
# same bbox — keep them optically smaller so Explorer/Discord badges balance.
LANGUAGE_MARK_FRACTION = 0.45

DEVICON = "https://cdn.jsdelivr.net/gh/devicons/devicon/icons/{n}/{n}-original.svg"
CURSOR_ICON = "https://cursor.com/pwa/icon-512x512.png"
CLAUDE_ICON = "https://claude.ai/images/claude_app_icon.png"

# asset basename -> devicon icon name
LANGUAGES = {
    "c": "c",
    "cpp": "cplusplus",
    "csharp": "csharp",
    "css": "css3",
    "dart": "dart",
    "docker": "docker",
    "elixir": "elixir",
    "go": "go",
    "haskell": "haskell",
    "html": "html5",
    "java": "java",
    "javascript": "javascript",
    "json": "json",
    "kotlin": "kotlin",
    "lua": "lua",
    "markdown": "markdown",
    "php": "php",
    "python": "python",
    "ruby": "ruby",
    "rust": "rust",
    "scala": "scala",
    "shell": "bash",
    "svelte": "svelte",
    "swift": "swift",
    "typescript": "typescript",
    "vue": "vuejs",
    "yaml": "yaml",
}

# No logo of their own upstream — a wordmark is honest, invented marks are not.
WORDMARKS = {"toml": "TOML", "sql": "SQL"}


def fetch(url: str) -> bytes:
    # `www.cursor.com` 308s to the apex, and python's redirect handler does not
    # follow 308 before 3.11 — hence the apex host in CURSOR_ICON rather than
    # the one a browser lands on.
    request = urllib.request.Request(url, headers={"User-Agent": "cursor-ultimate-rich-presence-assets"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return response.read()


def plate(fill) -> Image.Image:
    """Full-bleed opaque plate — Discord masks large/small images itself.

    Transparent rounded corners made language badges vanish in Discord's small
    image slot after the first paint (cursor.png stays visible because it is
    fully opaque). Match Cursor: opaque square, let Discord round the crop.
    """
    return Image.new("RGBA", (N, N), fill)


def save(img: Image.Image, name: str) -> None:
    # RGB (no alpha): Discord's small_image proxy drops badges that use
    # transparent rounded corners after the first successful paint.
    img.resize((512, 512), Image.LANCZOS).convert("RGB").save(
        os.path.join(ASSETS, f"{name}.png")
    )


def fit_mark_on_plate(
    mark: Image.Image, *, fraction: float = LANGUAGE_MARK_FRACTION
) -> Image.Image:
    """Center `mark` on a Cursor-black plate, scaled to `fraction` of N (Cursor cube size).

    Plate-colored pixels are punched out before measuring the bbox so an
    already-plated PNG cannot shrink the whole tile (including empty plate)
    down to `fraction` and leave a tiny logo.
    """
    punched = mark.copy()
    px = punched.load()
    w, h = punched.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = px[x, y]
            if a < 20:
                continue
            if abs(r - CURSOR_BLACK[0]) + abs(g - CURSOR_BLACK[1]) + abs(b - CURSOR_BLACK[2]) <= 10:
                px[x, y] = (0, 0, 0, 0)
    cropped = punched.split()[-1].getbbox()
    if not cropped:
        return plate(CURSOR_BLACK)
    content = punched.crop(cropped)
    max_side = max(1, int(N * fraction))
    scale = min(max_side / content.width, max_side / content.height)
    width = max(1, int(content.width * scale))
    height = max(1, int(content.height * scale))
    sized = content.resize((width, height), Image.LANCZOS)
    img = plate(CURSOR_BLACK)
    img.alpha_composite(sized, ((N - width) // 2, (N - height) // 2))
    return img


def luminance(r: int, g: int, b: int) -> float:
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def saturation(r: int, g: int, b: int) -> float:
    mx, mn = max(r, g, b), min(r, g, b)
    return (mx - mn) / mx if mx else 0.0


def adapt_mark_for_dark(mark: Image.Image) -> Image.Image:
    """Keep coloured brand marks; remap near-black/grey ink to white.

    Skips remapping when the mark already has a real black/white contrast pair
    (both dark and light achromatic ink in meaningful amounts) so those designs
    are not flipped inside-out. Also lifts overall-too-dark marks (e.g. bash)
    that would otherwise vanish into the Cursor-black plate.
    """
    pixels = mark.load()
    w, h = mark.size
    dark = light = chroma = opaque = 0
    lum_sum = 0.0
    for y in range(h):
        for x in range(w):
            r, g, b, a = pixels[x, y]
            if a < 24:
                continue
            opaque += 1
            lum_sum += luminance(r, g, b)
            if saturation(r, g, b) >= 0.22:
                chroma += 1
                continue
            if luminance(r, g, b) < 140:
                dark += 1
            elif luminance(r, g, b) > 200:
                light += 1

    avg_lum = (lum_sum / opaque) if opaque else 255.0
    too_dark = avg_lum < 90 and opaque > 200

    # Mostly coloured and already bright enough → leave alone (Ruby, Python, JS…).
    if not too_dark and chroma > (dark + light) * 0.35 and chroma > 80:
        return mark
    # Intentional B/W artwork → leave alone.
    if not too_dark and dark > 80 and light > 80 and light > dark * 0.25:
        return mark
    # Mostly dark/grey ink (or whole mark too dim) → paint dark greys white.
    if dark < 40 and not too_dark:
        return mark

    out = mark.copy()
    target = out.load()
    for y in range(h):
        for x in range(w):
            r, g, b, a = pixels[x, y]
            if a < 24:
                continue
            if saturation(r, g, b) >= 0.22:
                continue
            if luminance(r, g, b) > 200:
                continue
            # Darker source → more opaque white (soft antialias edges stay soft).
            strength = max(0.0, min(1.0, (200 - luminance(r, g, b)) / 200))
            target[x, y] = (255, 255, 255, int(a * (0.35 + 0.65 * strength)))
    return out


def punch_near_color(img: Image.Image, color, *, tolerance: float = 28.0) -> Image.Image:
    """Make pixels close to `color` transparent (Claude's baked-in cream plate)."""
    out = img.copy()
    pixels = out.load()
    cr, cg, cb = color[:3]
    w, h = out.size
    for y in range(h):
        for x in range(w):
            r, g, b, a = pixels[x, y]
            if a < 8:
                continue
            if abs(r - cr) + abs(g - cg) + abs(b - cb) <= tolerance * 3:
                pixels[x, y] = (r, g, b, 0)
    return out


def render_language_marks(work: str) -> Image.Image:
    """One Chrome run for all of devicon, as a transparent grid to slice up."""
    columns = 6
    rows = (len(LANGUAGES) + columns - 1) // columns
    width, height = columns * 512, rows * 512

    cells = []
    for icon in LANGUAGES.values():
        svg = base64.b64encode(fetch(DEVICON.format(n=icon))).decode()
        cells.append(f'<div class=c><img src="data:image/svg+xml;base64,{svg}"></div>')

    html = (
        "<style>html,body{margin:0;padding:0;background:transparent}"
        f".g{{display:grid;grid-template-columns:repeat({columns},512px);width:{width}px}}"
        ".c{width:512px;height:512px;display:flex;align-items:center;justify-content:center}"
        # Render large; fit_mark_on_plate shrinks to MARK_FRACTION of the plate.
        ".c img{width:360px;height:360px;object-fit:contain}</style>"
        f"<div class=g>{''.join(cells)}</div>"
    )
    page = os.path.join(work, "grid.html")
    shot = os.path.join(work, "grid.png")
    with open(page, "w") as handle:
        handle.write(html)

    subprocess.run(
        [
            CHROME, "--headless", "--disable-gpu", "--hide-scrollbars",
            "--default-background-color=00000000",
            f"--window-size={width},{height}",
            f"--screenshot={shot}", f"file://{page}",
        ],
        check=True,
        capture_output=True,
    )
    return Image.open(shot).convert("RGBA")


def write_languages(work: str) -> None:
    grid = render_language_marks(work)
    for index, name in enumerate(LANGUAGES):
        x, y = (index % 6) * 512, (index // 6) * 512
        mark = adapt_mark_for_dark(
            grid.crop((x, y, x + 512, y + 512)).resize((N, N), Image.LANCZOS)
        )
        save(fit_mark_on_plate(mark), name)


def write_wordmarks() -> None:
    for name, text in WORDMARKS.items():
        # Draw oversized then fit — keeps weight matched to the Cursor cube.
        canvas = Image.new("RGBA", (N, N), (0, 0, 0, 0))
        font = ImageFont.truetype(FONT, (220 if len(text) <= 3 else 170) * S)
        ImageDraw.Draw(canvas).text((N / 2, N / 2), text, font=font, fill=WHITE, anchor="mm")
        save(fit_mark_on_plate(canvas), name)


def write_file_icon() -> None:
    """A page with a folded corner: it stands for "some file", and any wordmark
    there would be a claim about a language we did not recognise."""
    canvas = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    x0, y0, x1, y1, fold = 150 * S, 118 * S, 362 * S, 394 * S, 74 * S
    draw.polygon(
        [(x0, y0), (x1 - fold, y0), (x1, y0 + fold), (x1, y1), (x0, y1)],
        fill=FILE_INK,
    )
    draw.polygon([(x1 - fold, y0), (x1, y0 + fold), (x1 - fold, y0 + fold)], fill=FILE_FOLD)
    save(fit_mark_on_plate(canvas), "file")


def extract_cursor_cube(source: Image.Image) -> Image.Image:
    """Lift the cube mark off Cursor's own plate (drop their border stroke)."""
    scaled = source.resize((N, N), Image.LANCZOS)
    pixels = scaled.load()
    cube = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    target = cube.load()
    for y in range(N):
        for x in range(N):
            r, g, b, _ = pixels[x, y]
            if 0.2126 * r + 0.7152 * g + 0.0722 * b > 150:
                target[x, y] = (235, 235, 235, 255)
    return cube.crop(cube.getbbox())


def write_cursor_plate(source: Image.Image, *, sparkles: bool, name: str) -> None:
    """Dark plate + cube for large image / Agent badge.

    Full-bleed opaque square — Discord clips large images to a rounded square
    and the Agent badge to a **circle**. Sparkles in the square's corner get
    sheared off that circle, so the badge layout keeps cube+sparkles inside
    an inscribed safe radius.
    """
    cube = extract_cursor_cube(source)
    img = Image.new("RGBA", (N, N), CURSOR_BLACK)

    # Same cube size on large image and Agent badge so the marks match.
    width = int(N * MARK_FRACTION)
    height = int(cube.height * width / cube.width)
    x = (N - width) // 2
    y = (N - height) // 2 - (int(N * 0.02) if sparkles else 0)
    img.alpha_composite(cube.resize((width, height), Image.LANCZOS), (x, y))
    if sparkles:
        draw = ImageDraw.Draw(img)

        def sparkle(cx, cy, radius, waist):
            draw.polygon(
                [
                    (cx, cy - radius), (cx + waist, cy - waist), (cx + radius, cy),
                    (cx + waist, cy + waist), (cx, cy + radius), (cx - waist, cy + waist),
                    (cx - radius, cy), (cx - waist, cy - waist),
                ],
                fill=(255, 255, 255, 255),
            )

        # Lower-right of the cube, inside Discord's circular small-image crop.
        sparkle(355 * S, 355 * S, 44 * S, 11 * S)
        sparkle(318 * S, 382 * S, 20 * S, 5 * S)
    save(img, name)


def write_cursor(source: Image.Image) -> None:
    """App large-image: same plate as the Agent badge, no sparkles."""
    write_cursor_plate(source, sparkles=False, name="cursor")


def write_cursor_ai(source: Image.Image) -> None:
    """Agent badge: identical plate + cube, with sparkles for "AI driving"."""
    write_cursor_plate(source, sparkles=True, name="cursor-ai")


def write_claude(work: str) -> None:
    raw = os.path.join(work, "claude.png")
    with open(raw, "wb") as handle:
        handle.write(fetch(CLAUDE_ICON))
    # Cropped inside the source's drop shadow, so the plate edge is ours rather
    # than a smudge of someone else's. Punch the baked-in cream so the mark
    # sits on the same Cursor-black plate as everything else.
    source = punch_near_color(
        Image.open(raw).convert("RGBA").crop((5, 3, 331, 329)).resize((N, N), Image.LANCZOS),
        (240, 238, 230),
        tolerance=36.0,
    )
    save(fit_mark_on_plate(source), "claude")


def main() -> int:
    if not os.path.exists(CHROME):
        print(f"Chrome not found at {CHROME}", file=sys.stderr)
        return 1

    with tempfile.TemporaryDirectory() as work:
        cursor = Image.open(
            _download(work, "cursor.png", CURSOR_ICON)
        ).convert("RGBA")
        write_languages(work)
        write_wordmarks()
        write_file_icon()
        write_cursor(cursor)
        write_cursor_ai(cursor)
        write_claude(work)

    print(f"wrote {len(LANGUAGES) + len(WORDMARKS) + 4} icons to {ASSETS}")
    return 0


def _download(work: str, name: str, url: str) -> str:
    path = os.path.join(work, name)
    with open(path, "wb") as handle:
        handle.write(fetch(url))
    return path


if __name__ == "__main__":
    raise SystemExit(main())
