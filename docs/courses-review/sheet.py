import sys, os
from PIL import Image, ImageDraw
src, out = sys.argv[1], sys.argv[2]
views = sys.argv[3].split(',') if len(sys.argv) > 3 else ['tee', 'green']
os.makedirs(out, exist_ok=True)
for course in ['links', 'parkland', 'canyon']:
    for view in views:
        W, H = 560, 315
        sheet = Image.new('RGB', (W * 3, H * 3))
        d = ImageDraw.Draw(sheet)
        for n in range(1, 10):
            p = f'{src}/{course}-{n}-{view}.jpg'
            if not os.path.exists(p): continue
            im = Image.open(p).resize((W, H), Image.LANCZOS)
            x, y = ((n - 1) % 3) * W, ((n - 1) // 3) * H
            sheet.paste(im, (x, y))
            d.rectangle([x + 4, y + 4, x + 30, y + 22], fill=(0, 0, 0)); d.text((x + 10, y + 6), str(n), fill=(255, 255, 255))
        sheet.save(f'{out}/{course}-{view}.jpg', quality=82)
