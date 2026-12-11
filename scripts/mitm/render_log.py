import sys, textwrap
from PIL import Image, ImageDraw, ImageFont
src, dst, title = sys.argv[1], sys.argv[2], sys.argv[3]
lines = []
for raw in open(src, encoding="utf-8").read().splitlines():
    lines.extend(textwrap.wrap(raw, 118, subsequent_indent="    ") or [""])
font = None
for name in ["C:/Windows/Fonts/consola.ttf", "C:/Windows/Fonts/cour.ttf"]:
    try:
        font = ImageFont.truetype(name, 15); bold = ImageFont.truetype(name.replace(".ttf","b.ttf"), 15); break
    except OSError:
        pass
lh = 20; pad = 18; w = 1180; h = pad*2 + lh*(len(lines)+2)
img = Image.new("RGB", (w, h), (24, 28, 36)); d = ImageDraw.Draw(img)
d.text((pad, pad), title, fill=(255, 196, 100), font=bold)
for i, line in enumerate(lines):
    color = (220, 224, 230)
    if "ZERWANE" in line or "ODRZUCIL" in line or "tls_failed_client" in line: color = (120, 220, 140)
    if "ODSZYFROWANO" in line or "polaczenie udane" in line or "decrypted_flow" in line: color = (255, 120, 120)
    d.text((pad, pad + lh*(i+2)), line, fill=color, font=font)
img.save(dst)
print(dst, img.size)
