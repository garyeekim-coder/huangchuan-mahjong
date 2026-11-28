"""Build a realistic 3D-style mahjong tile set.
Face glyphs: FluffyStuff/riichi-mahjong-tiles (CC0). Flower/season faces + tile body: original.
Usage: python3 build_tiles.py <fluffy_regular_dir> <out_dir>
"""
import sys, os, json, copy, subprocess
from lxml import etree
from fontTools.ttLib import TTCollection
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.boundsPen import BoundsPen

SRC, OUT = sys.argv[1], sys.argv[2]
os.makedirs(os.path.join(OUT, "svg"), exist_ok=True)
os.makedirs(os.path.join(OUT, "png"), exist_ok=True)
SVGNS = "http://www.w3.org/2000/svg"
XLINK = "http://www.w3.org/1999/xlink"

W, FACE_H, THICK = 300, 400, 40
VB = f"-12 -8 {W+24} {FACE_H+THICK+24}"

DEFS = f"""
<defs>
  <linearGradient id="face" x1="0" y1="0" x2="0.35" y2="1">
    <stop offset="0" stop-color="#fffdf7"/><stop offset="0.55" stop-color="#f8f2e4"/><stop offset="1" stop-color="#ece2cb"/>
  </linearGradient>
  <linearGradient id="ivoryside" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#e6dcc3"/><stop offset="1" stop-color="#cbbf9f"/>
  </linearGradient>
  <linearGradient id="jade" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#1f8a5e"/><stop offset="1" stop-color="#0b4a33"/>
  </linearGradient>
  <linearGradient id="jadeface" x1="0" y1="0" x2="0.4" y2="1">
    <stop offset="0" stop-color="#2fa673"/><stop offset="0.6" stop-color="#178256"/><stop offset="1" stop-color="#0e6141"/>
  </linearGradient>
  <linearGradient id="gloss" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#ffffff" stop-opacity="0.75"/><stop offset="0.35" stop-color="#ffffff" stop-opacity="0"/>
  </linearGradient>
  <filter id="shadow" x="-20%" y="-20%" width="140%" height="140%">
    <feGaussianBlur stdDeviation="6"/>
  </filter>
</defs>"""

def body(face_fill="url(#face)"):
    return f"""
<rect x="2" y="16" width="{W}" height="{FACE_H+THICK-10}" rx="30" fill="#000" opacity="0.28" filter="url(#shadow)"/>
<rect x="0" y="14" width="{W}" height="{FACE_H+THICK-14}" rx="30" fill="url(#jade)"/>
<rect x="0" y="6" width="{W}" height="{FACE_H+10}" rx="30" fill="url(#ivoryside)"/>
<rect x="0" y="0" width="{W}" height="{FACE_H}" rx="30" fill="{face_fill}"/>
<rect x="3" y="3" width="{W-6}" height="{FACE_H-6}" rx="27" fill="none" stroke="#ffffff" stroke-opacity="0.9" stroke-width="3"/>
<rect x="0" y="0" width="{W}" height="{FACE_H}" rx="30" fill="none" stroke="#b9ab88" stroke-opacity="0.55" stroke-width="2"/>
"""

GLOSS = f'<rect x="0" y="0" width="{W}" height="{FACE_H}" rx="30" fill="url(#gloss)" opacity="0.35"/>'

def wrap(inner, face_fill="url(#face)", gloss=True):
    return (f'<svg xmlns="{SVGNS}" xmlns:xlink="{XLINK}" viewBox="{VB}" width="{W+24}" height="{FACE_H+THICK+24}">'
            + DEFS + body(face_fill) + inner + (GLOSS if gloss else "") + "</svg>")

def glyph_inner(fname, scale=0.82):
    tree = etree.parse(fname if os.path.isabs(fname) else os.path.join(SRC, fname))
    root = tree.getroot()
    # drop inkscape metadata, keep drawing
    for el in root.findall(f"{{{SVGNS}}}metadata"):
        root.remove(el)
    for el in list(root.iter()):
        for a in list(el.attrib):
            if a.startswith("{http://www.inkscape.org") or a.startswith("{http://sodipodi"):
                del el.attrib[a]
    for el in list(root.iter()):
        if isinstance(el.tag, str) and (el.tag.startswith("{http://www.inkscape.org") or el.tag.startswith("{http://sodipodi")):
            el.getparent().remove(el)
    nested = etree.Element(f"{{{SVGNS}}}svg", nsmap={None: SVGNS})
    nw, nh = W*scale, FACE_H*scale
    nested.set("x", f"{(W-nw)/2:.1f}"); nested.set("y", f"{(FACE_H-nh)/2:.1f}")
    nested.set("width", f"{nw:.1f}"); nested.set("height", f"{nh:.1f}")
    nested.set("viewBox", root.get("viewBox", "0 0 300 400"))
    for ch in root:
        nested.append(copy.deepcopy(ch))
    s = etree.tostring(nested, encoding="unicode")
    # make ids unique per tile (avoid clashes when several inline SVGs on one page)
    return s

# ---------- text to path for flower/season faces ----------
ttc = TTCollection("/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc")
font = next(f for f in ttc.fonts if "SC" in f["name"].getDebugName(1))
gs = font.getGlyphSet(); cmap = font.getBestCmap(); upm = font["head"].unitsPerEm

def text_path(ch, cx, cy, size, fill):
    g = gs[cmap[ord(ch)]]
    bp = BoundsPen(gs); g.draw(bp); x0, y0, x1, y1 = bp.bounds
    pen = SVGPathPen(gs); g.draw(pen)
    s = size / upm
    tx = cx - (x0 + x1) / 2 * s
    ty = cy + (y0 + y1) / 2 * s
    return f'<path d="{pen.getCommands()}" fill="{fill}" transform="translate({tx:.1f},{ty:.1f}) scale({s:.4f},{-s:.4f})"/>'

def bonus_face(ch, num, color, kind):
    inner = f'<rect x="34" y="34" width="{W-68}" height="{FACE_H-68}" rx="14" fill="none" stroke="{color}" stroke-width="5" opacity="0.85"/>'
    inner += f'<rect x="46" y="46" width="{W-92}" height="{FACE_H-92}" rx="8" fill="none" stroke="{color}" stroke-width="2" opacity="0.6"/>'
    inner += text_path(ch, W/2, FACE_H/2 + 18, 170, color)
    inner += f'<circle cx="84" cy="92" r="26" fill="{color}"/>'
    inner += text_path(str(num), 84, 92, 40, "#fffaf0")
    return inner

def haku_frame():
    c = "#2a4fa8"
    return (f'<rect x="62" y="70" width="{W-124}" height="{FACE_H-140}" rx="10" fill="none" stroke="{c}" stroke-width="12"/>'
            f'<rect x="84" y="92" width="{W-168}" height="{FACE_H-184}" rx="6" fill="none" stroke="{c}" stroke-width="4"/>')

tiles = []
def add(tid, name_zh, inner, **kw):
    svg = wrap(inner, **kw).replace('id="', f'id="{tid}-').replace('url(#', f'url(#{tid}-').replace('href="#', f'href="#{tid}-')
    p = os.path.join(OUT, "svg", f"{tid}.svg")
    open(p, "w").write(svg)
    subprocess.run(["rsvg-convert", "-w", "324", p, "-o", os.path.join(OUT, "png", f"{tid}.png")], check=True)
    tiles.append({"id": tid, "name": name_zh, "svg": f"svg/{tid}.svg", "png": f"png/{tid}.png"})

cn = "一二三四五六七八九"
for i in range(1, 10):
    add(f"m{i}", f"{cn[i-1]}万", glyph_inner(f"Man{i}.svg"))
for i in range(1, 10):
    add(f"p{i}", f"{cn[i-1]}筒", glyph_inner(f"Pin{i}.svg"))
BIRD = sys.argv[3]  # classic sparrow for 1-bamboo (KDE "Traditional" tileset, GPL-2.0-or-later)
add("s1", "一条（幺鸡）", glyph_inner(BIRD, scale=0.92))
for i in range(2, 10):
    add(f"s{i}", f"{cn[i-1]}条", glyph_inner(f"Sou{i}.svg"))
for tid, n, f in [("z1","东风","Ton"),("z2","南风","Nan"),("z3","西风","Shaa"),("z4","北风","Pei"),
                  ("z5","白板","Haku"),("z6","发财","Hatsu"),("z7","红中","Chun")]:
    add(tid, n, glyph_inner(f + ".svg"))
add("z5b", "白板（带蓝框，中式）", haku_frame())
add("back", "牌背", "", face_fill="url(#jadeface)")

json.dump({"tileSize": {"viewBox": VB, "faceWidth": W, "faceHeight": FACE_H, "thickness": THICK},
           "tiles": tiles}, open(os.path.join(OUT, "tiles.json"), "w"), ensure_ascii=False, indent=2)
print(len(tiles), "tiles")
