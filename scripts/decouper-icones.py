#!/usr/bin/env python3
"""Découpe les 18 icônes d'applications d'une planche (assets/app-icons-source.webp) en PNG transparents.

    python scripts/decouper-icones.py [planche] [dossier de sortie] [planche de contrôle.png]

Défauts : assets/app-icons-source.webp → public/img/apps/<slug>.png. Dépendances : Pillow et numpy.

Méthode :
- grille trouvée d'après les pixels éloignés du fond (6 colonnes, 3 rangées d'icônes ; les noms, sur des bandes à part,
  sont ignorés) ;
- contour, resserré d'un pixel pour écarter le liseré : distance de couleur au fond, suréchantillonnée ×4 (bicubique) et lissée, puis seuillée ; l'extérieur est
  rempli depuis un coin, donc une zone sombre à l'intérieur d'une icône reste opaque ; seule la composante de l'icône est
  gardée (aucun reste de texte) ; le liseré sombre et l'ombre portée restent dehors (l'ombre est refaite en CSS) ;
- anticrénelage : masque ramené à la taille d'origine par moyenne (couverture réelle de chaque pixel du bord) ;
- couleurs : pixels intérieurs gardés tels quels (dégradés, reflets) ; ceux du bord reprennent la couleur de leurs voisins
  intérieurs, sans le mélange avec le fond (pas de frange sombre sur un fond clair) ;
- taille : chaque icône est ramenée à la même boîte (taille médiane des 18, quelques pixels d'écart au plus) et centrée
  sur une toile carrée de 256 px : mêmes dimensions et mêmes marges partout.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
# Ordre de la planche, ligne par ligne ; noms = identifiants des applications dans apps.json.
SLUGS = ['pdfcraft', 'wordcraft', 'gridcraft', 'deckcraft', 'mailcraft', 'photocraft',
         'lightcraft', 'figcraft', 'vectorcraft', 'designcraft', 'cadcraft', 'texturecraft',
         'materialcraft', 'solidcraft', 'effectcraft', 'soundcraft', 'filmcraft', 'craft-anything']
SS = 4          # suréchantillonnage du masque
THRESHOLD = 45  # distance de couleur au fond (le fond varie de ±7, le liseré sombre est à ~15, l'icône au-delà de 80)
PAD = 6         # marge autour de chaque case (l'écart avec les noms est de 11 px)
ERODE = 1       # resserrement du contour, en pixels de la planche
CANVAS = 256    # toile carrée de sortie


def runs(values, minimum):
    """Plages d'indices consécutifs où values > 0, d'au moins `minimum` de long."""
    out, start = [], None
    for i, v in enumerate(list(values) + [0]):
        if v > 0 and start is None:
            start = i
        elif v <= 0 and start is not None:
            if i - start >= minimum:
                out.append((start, i - 1))
            start = None
    return out


def background(rgb):
    border = np.concatenate([rgb[:8].reshape(-1, 3), rgb[-8:].reshape(-1, 3), rgb[:, :8].reshape(-1, 3), rgb[:, -8:].reshape(-1, 3)])
    return np.median(border, axis=0)


def cut(rgb, dist, box):
    """Une icône : (RGBA float, masque alpha) recadrés sur l'icône."""
    y0, y1, x0, x1 = box
    y0, y1, x0, x1 = y0 - PAD, y1 + PAD + 1, x0 - PAD, x1 + PAD + 1
    d = np.clip(dist[y0:y1, x0:x1], 0, 255).astype(np.uint8)
    h, w = d.shape
    big = Image.fromarray(d).resize((w * SS, h * SS), Image.BICUBIC).filter(ImageFilter.GaussianBlur(SS * 0.6))
    # .copy() : une image tirée de fromarray partage la mémoire du tableau, et floodfill ne l'écrit pas (Pillow 13).
    mask = Image.fromarray(((np.asarray(big) > THRESHOLD) * 255).astype(np.uint8)).copy()
    # Extérieur : rempli depuis un coin (toujours du fond grâce à PAD) ; le reste est l'icône, creux compris.
    outside = mask.copy()
    ImageDraw.floodfill(outside, (0, 0), 128)
    inside = np.asarray(outside) != 128
    # Composante de l'icône (depuis le centre) : sa boîte élimine tout îlot étranger (bout de texte).
    comp = Image.fromarray((inside * 255).astype(np.uint8)).copy()
    ImageDraw.floodfill(comp, (w * SS // 2, h * SS // 2), 200)
    ys, xs = np.where(np.asarray(comp) == 200)
    keep = np.zeros_like(inside)
    keep[ys.min():ys.max() + 1, xs.min():xs.max() + 1] = True
    # Contour resserré d'un pixel : les pixels de transition, mêlés au liseré sombre de la planche, deviennent des bords
    # semi-transparents recolorés depuis l'intérieur (sinon, frange sombre visible sur fond clair).
    final = inside & keep
    final = np.asarray(Image.fromarray((final * 255).astype(np.uint8)).filter(ImageFilter.MinFilter(2 * ERODE * SS + 1))) > 127
    alpha = final.reshape(h, SS, w, SS).mean(axis=(1, 3))  # couverture de chaque pixel : anticrénelage
    # Couleurs du bord : propagées depuis les pixels pleins voisins (4 voisins, quelques passes).
    color = rgb[y0:y1, x0:x1].astype(float)
    known = alpha >= 0.999
    for _ in range(6):
        acc = np.zeros_like(color)
        cnt = np.zeros(alpha.shape)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            k = np.roll(known, (dy, dx), axis=(0, 1))
            acc += np.roll(color, (dy, dx), axis=(0, 1)) * k[..., None]
            cnt += k
        fill = ~known & (cnt > 0)
        color[fill] = acc[fill] / cnt[fill][:, None]
        known = known | fill
    ys, xs = np.where(alpha > 0)
    sl = (slice(ys.min(), ys.max() + 1), slice(xs.min(), xs.max() + 1))
    rgba = np.dstack([color[sl], alpha[sl] * 255])
    return rgba, final


def main():
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'assets' / 'app-icons-source.webp'
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT / 'public' / 'img' / 'apps'
    sheet_path = Path(sys.argv[3]) if len(sys.argv) > 3 else None
    rgb = np.asarray(Image.open(src).convert('RGB')).astype(float)
    dist = np.sqrt(((rgb - background(rgb)) ** 2).sum(axis=2))
    solid = dist > 60
    cols = runs(solid.sum(axis=0) > 5, 150)
    rows = runs(solid.sum(axis=1) > 5, 150)  # rangées d'icônes ; les bandes de texte font moins de 40 px
    if len(cols) != 6 or len(rows) != 3:
        sys.exit(f'grille inattendue : {len(cols)} colonnes, {len(rows)} rangées')
    icons = [cut(rgb, dist, (y0, y1, x0, x1)) for (y0, y1) in rows for (x0, x1) in cols]
    sizes = np.array([r.shape[:2] for r, _ in icons])
    box_h, box_w = (int(round(v)) for v in np.median(sizes, axis=0))
    out.mkdir(parents=True, exist_ok=True)
    tiles = []
    for slug, (rgba, _) in zip(SLUGS, icons):
        im = Image.fromarray(np.clip(rgba, 0, 255).round().astype(np.uint8), 'RGBA')
        # Redimensionnement en alpha prémultiplié (pas de halo), puis centrage sur la toile.
        im = im.convert('RGBa').resize((box_w, box_h), Image.LANCZOS).convert('RGBA')
        canvas = Image.new('RGBA', (CANVAS, CANVAS), (0, 0, 0, 0))
        canvas.paste(im, ((CANVAS - box_w) // 2, (CANVAS - box_h) // 2))
        canvas.save(out / f'{slug}.png', optimize=True)
        tiles.append(canvas)
        print(f'{slug:15s} {rgba.shape[1]}×{rgba.shape[0]} → {box_w}×{box_h} sur {CANVAS}×{CANVAS}')
    print(f'marges : {(CANVAS - box_w) // 2} px à gauche et à droite, {(CANVAS - box_h) // 2} px en haut et en bas')
    if sheet_path:  # planche de contrôle : damier (transparence), fond clair, fond sombre
        cell = CANVAS + 16
        sheet = Image.new('RGBA', (cell * 6, cell * 9), (255, 255, 255, 255))
        draw = ImageDraw.Draw(sheet)
        for band, fill in enumerate([None, (246, 245, 251, 255), (14, 12, 28, 255)]):
            for i, tile in enumerate(tiles):
                x, y = (i % 6) * cell, (band * 3 + i // 6) * cell
                if fill:
                    draw.rectangle([x, y, x + cell, y + cell], fill=fill)
                else:
                    for cy in range(0, cell, 16):
                        for cx in range(0, cell, 16):
                            draw.rectangle([x + cx, y + cy, x + cx + 15, y + cy + 15], fill=(200, 200, 200, 255) if (cx + cy) // 16 % 2 else (255, 255, 255, 255))
                sheet.alpha_composite(tile, (x + 8, y + 8))
        sheet.convert('RGB').save(sheet_path)


if __name__ == '__main__':
    main()
