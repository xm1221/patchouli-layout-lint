"""Generate bitmap font advances from a Minecraft 1.20.1 client asset jar.

Usage:
    python scripts/generate-font-widths.py <minecraft-client-only.jar>

Requires Pillow. The generated table is checked in so the tool is standalone.
"""

from __future__ import annotations

import io
import json
import sys
import zipfile
from pathlib import Path

from PIL import Image


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: generate-font-widths.py <minecraft-client-only.jar>")

    jar = Path(sys.argv[1])
    widths: dict[int, int] = {0x20: 4, 0x200C: 0}

    with zipfile.ZipFile(jar) as archive:
        definition = json.loads(
            archive.read("assets/minecraft/font/include/default.json")
        )
        for provider in definition["providers"]:
            rows = provider.get("chars")
            if provider.get("type") != "bitmap" or not rows:
                continue
            texture = "assets/minecraft/textures/" + provider["file"].split(":")[1]
            image = Image.open(io.BytesIO(archive.read(texture))).convert("RGBA")
            cell_width = image.width // 16
            cell_height = image.height // len(rows)
            for row_index, row in enumerate(rows):
                for column_index, char in enumerate(row):
                    codepoint = ord(char)
                    if codepoint == 0 or codepoint in widths:
                        continue
                    cell = image.crop(
                        (
                            column_index * cell_width,
                            row_index * cell_height,
                            (column_index + 1) * cell_width,
                            (row_index + 1) * cell_height,
                        )
                    )
                    pixels = cell.load()
                    rightmost = -1
                    for x in range(cell_width - 1, -1, -1):
                        if any(pixels[x, y][3] > 0 for y in range(cell_height)):
                            rightmost = x
                            break
                    widths[codepoint] = rightmost + 2 if rightmost >= 0 else 1

    lines = [
        "// Generated from Minecraft 1.20.1 default bitmap font metrics.",
        "// Values are glyph advances in GUI pixels.",
        "export const BITMAP_FONT_WIDTHS: Readonly<Record<number, number>> = {",
    ]
    for codepoint, width in sorted(widths.items()):
        lines.append(f"  {codepoint}: {width},")
    lines.extend(["};", ""])
    print("\n".join(lines))


if __name__ == "__main__":
    main()
