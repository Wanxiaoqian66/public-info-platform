"""放大 + 灰度 + 自动对比度 + 锐化，提升老版年鉴扫描件的 OCR 识别率。"""
from pathlib import Path
from PIL import Image, ImageOps, ImageFilter

BASE = Path(__file__).resolve().parent.parent / "data" / "nbs-yearbook" / "provinces"
OUT = BASE / "preprocessed"
OUT.mkdir(parents=True, exist_ok=True)

for edition_dir in sorted(BASE.iterdir()):
    if not edition_dir.is_dir() or edition_dir.name == "preprocessed":
        continue
    images = list(edition_dir.glob("*.jpg"))
    if not images:
        continue
    src = images[0]
    img = Image.open(src).convert("L")
    w, h = img.size
    # 2 倍放大（LANCZOS 对文字边缘最友好），再增强对比与锐度
    img = img.resize((w * 2, h * 2), Image.LANCZOS)
    img = ImageOps.autocontrast(img, cutoff=1)
    img = img.filter(ImageFilter.SHARPEN)
    dst = OUT / f"{edition_dir.name}.png"
    img.save(dst, "PNG", optimize=True)
    print(f"{edition_dir.name}: {w}x{h} -> {w*2}x{h*2}  {dst.name}")
