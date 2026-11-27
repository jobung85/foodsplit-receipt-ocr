"""Generate synthetic Indonesian restaurant receipts (qty formats, PB1, service, Rp, 25.000 / 25,000)
with explicit ground truth for the food-split parser test. Dev tool only: needs pillow + numpy
(pip install pillow numpy) and DejaVu fonts. Output: tests/restaurant/*.png + ground_truth.json
"""
import json, random
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageEnhance

random.seed(11); np.random.seed(11)
OUT = Path(__file__).parent / "restaurant"; OUT.mkdir(exist_ok=True)
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"

def dot(v): return f"{v:,}".replace(",", ".")
def com(v): return f"{v:,}"
def rpdec(v): return "Rp " + dot(v) + ",00"

# Each receipt: rows of (left, right) text plus ground truth.
def padang():
    items = [("Nasi Rendang", 2, 25000), ("Es Jeruk", 3, 8000), ("Teh Tawar", 1, 3000), ("Ayam Pop", 2, 22000)]
    sub = sum(q * u for _, q, u in items); svc = round(sub * 0.05); pb1 = round(sub * 0.10); tot = sub + svc + pb1
    rows = [("RM PADANG SEDERHANA", None), ("Jl. Sudirman No. 8, Padang", None), ("Meja 4   Kasir: Rina", None),
            ("2 x Nasi Rendang", dot(50000)), ("Es Jeruk", None), ("  3 x 8.000", dot(24000)),
            ("1 Teh Tawar", dot(3000)), ("Ayam Pop x2", dot(44000)), ("-" * 30, None),
            ("Sub Total", dot(sub)), ("Service 5%", dot(svc)), ("PB1 10%", dot(pb1)), ("TOTAL", dot(tot)),
            ("TUNAI", dot(150000)), ("KEMBALI", dot(150000 - tot))]
    return rows, items, sub, pb1, svc, tot

def cafe():
    items = [("Kopi Susu", 2, 25000), ("Croissant", 1, 28000), ("Matcha Latte", 1, 32000)]
    sub = sum(q * u for _, q, u in items); svc = round(sub * 0.05); tax = round((sub + svc) * 0.10); tot = sub + svc + tax
    rows = [("SENJA COFFEE & CO", None), ("Bill No: 0042  Table 7", None), ("29/10/2026 13:20", None),
            ("Kopi Susu 2 @25,000", com(50000)), ("Croissant 1 @28,000", com(28000)), ("Matcha Latte", com(32000)),
            ("-" * 30, None), ("Subtotal", com(sub)), ("Service Charge", com(svc)), ("Tax 10%", com(tax)),
            ("Grand Total", com(tot)), ("Debit BCA", com(tot))]
    return rows, items, sub, tax, svc, tot

def bakso():
    items = [("Mie Ayam", 1, 18000), ("Bakso Urat", 2, 20000), ("Es Teh", 2, 4000)]
    sub = sum(q * u for _, q, u in items); tot = sub
    rows = [("BAKSO PAK KUMIS", None), ("Jl. Pemuda 21, Semarang", None),
            ("Mie Ayam", rpdec(18000)), ("Bakso Urat 2 x Rp 20.000,00", rpdec(40000)),
            ("Es Teh 2 x Rp 4.000,00", rpdec(8000)), ("-" * 30, None), ("TOTAL BAYAR", rpdec(tot)),
            ("TUNAI", rpdec(100000)), ("Terima kasih", None)]
    return rows, items, None, None, None, tot

def sate():
    items = [("Sate Ayam", 2, 30000), ("Lontong", 2, 5000), ("Sate Kambing", 1, 45000), ("Jus Alpukat", 1, 15000)]
    sub = sum(q * u for _, q, u in items); pb1 = round(sub * 0.10); tot = sub + pb1
    rows = [("SATE KHAS SENAYAN", None), ("Qty Item          Harga  Jumlah", None),
            ("2 Sate Ayam    30.000", dot(60000)), ("2 Lontong       5.000", dot(10000)),
            ("1 Sate Kambing 45.000", dot(45000)), ("1 Jus Alpukat   15.000", dot(15000)), ("-" * 30, None),
            ("SUBTOTAL", dot(sub)), ("PB1 (10%)", dot(pb1)), ("GRAND TOTAL", dot(tot)), ("QRIS", dot(tot))]
    return rows, items, sub, pb1, None, tot

def render(rows, width=560):
    F = ImageFont.truetype(FONT, 20)
    im = Image.new("RGB", (width, 40 + 36 * len(rows)), (250, 250, 246)); d = ImageDraw.Draw(im)
    y = 20
    for left, right in rows:
        d.text((20, y), left, font=F, fill=(20, 20, 20))
        if right:
            w = d.textlength(right, font=F); d.text((width - 20 - w, y), right, font=F, fill=(20, 20, 20))
        y += 36
    return im

def photo(im, angle):
    bg = Image.new("RGB", (int(im.width * 1.5), int(im.height * 1.3)), (70, 60, 50))
    arr = np.array(bg).astype(np.int16) + np.random.randint(-15, 15, (bg.height, bg.width, 3))
    bg = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
    rim = im.rotate(angle, expand=True, fillcolor=(70, 60, 50)); mask = Image.new("L", im.size, 255).rotate(angle, expand=True)
    bg.paste(rim, ((bg.width - rim.width) // 2, (bg.height - rim.height) // 2), mask)
    return ImageEnhance.Brightness(bg).enhance(0.85)

def lowres(im):
    sm = im.resize((im.width * 2 // 3, im.height * 2 // 3), Image.BILINEAR).filter(ImageFilter.GaussianBlur(0.8))
    arr = np.array(sm).astype(np.int16) + np.random.randint(-20, 20, (sm.height, sm.width, 3))
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))

gt = {}
for name, fn in [("padang", padang), ("cafe", cafe), ("bakso", bakso), ("sate", sate)]:
    rows, items, sub, tax, svc, tot = fn()
    base = render(rows)
    for var, img in [("clean", base), ("photo", photo(base, random.choice([-6, -4, 4, 6]))), ("lowres", lowres(base))]:
        f = f"{name}_{var}." + ("png" if var == "clean" else "jpg")
        img.save(OUT / f, **({"optimize": True} if var == "clean" else {"quality": 88}))
        gt[f] = dict(items=[dict(name=n, quantity=q, unitPrice=u, lineTotal=q * u) for n, q, u in items],
                     subtotal=sub, taxAmount=tax, serviceAmount=svc, total=tot, distortion=var)
(OUT / "ground_truth.json").write_text(json.dumps(gt, indent=1))
print(len(gt), "images ->", OUT)
