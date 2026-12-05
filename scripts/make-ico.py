"""Packs build/icon-<n>.png (from scripts/render-icon.cjs) into build/icon.ico, one frame per size."""
from pathlib import Path
from PIL import Image

d = Path(__file__).resolve().parent.parent / "build"
sizes = [256, 128, 64, 48, 32, 24, 16]
frames = [Image.open(d / f"icon-{n}.png").convert("RGBA") for n in sizes]
frames[0].save(d / "icon.ico", format="ICO", sizes=[(n, n) for n in sizes], append_images=frames[1:])
print("wrote", d / "icon.ico")
