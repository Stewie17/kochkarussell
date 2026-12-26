# Erzeugt die App-Icons: python3 tools/make_icons.py icons
import sys, os, math
from PIL import Image, ImageDraw
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
S = 2048
PETROL=(31,84,96); CREAM=(255,248,239); TRACK=(120,165,172)
DISH=[(243,214,189),(138,70,48),(181,138,105),(226,180,145)]

def draw(scale):
    im = Image.new('RGB',(S,S),PETROL); d = ImageDraw.Draw(im)
    c = S/2
    u = lambda v: v*S*scale
    R = u(0.33)            # Karussellbahn
    # Bahn mit Drehpfeilen (im Uhrzeigersinn) zwischen den Tellern
    w = int(u(0.028))
    for k in range(4):
        a0 = -90 + k*90 + 24; a1 = -90 + (k+1)*90 - 30
        d.arc([c-R,c-R,c+R,c+R], a0, a1, fill=CREAM, width=w)
        # Pfeilspitze am Ende des Bogens, tangential
        t = math.radians(a1)
        px, py = c+R*math.cos(t), c+R*math.sin(t)
        tx, ty = -math.sin(t), math.cos(t)       # Tangente (Uhrzeigersinn)
        nx, ny = math.cos(t), math.sin(t)
        L = u(0.07); B = u(0.045)
        tip = (px+tx*L*0.75, py+ty*L*0.75)
        b1 = (px-tx*L*0.25+nx*B, py-ty*L*0.25+ny*B)
        b2 = (px-tx*L*0.25-nx*B, py-ty*L*0.25-ny*B)
        d.polygon([tip,b1,b2], fill=CREAM)
    # vier Teller
    for k,col in enumerate(DISH):
        t = math.radians(-90 + k*90)
        x, y = c+R*math.cos(t), c+R*math.sin(t)
        r = u(0.085)
        d.ellipse([x-r,y-r,x+r,y+r], fill=CREAM)
        ri = r*0.62
        d.ellipse([x-ri,y-ri,x+ri,y+ri], fill=col)
    # Kochtopf in der Mitte
    pw, ph = u(0.30), u(0.18)
    top = c - u(0.04)
    d.rounded_rectangle([c-pw/2, top, c+pw/2, top+ph], radius=u(0.045), fill=CREAM)
    # Rand
    d.rounded_rectangle([c-pw/2-u(0.02), top-u(0.012), c+pw/2+u(0.02), top+u(0.03)], radius=u(0.015), fill=CREAM)
    # Griffe
    hw, hh = u(0.06), u(0.03)
    for sgn in (-1,1):
        x0 = c + sgn*(pw/2-u(0.01))
        xs = sorted([x0, x0+sgn*hw])
        d.rounded_rectangle([xs[0], top+u(0.035), xs[1], top+u(0.035)+hh], radius=hh/2, fill=CREAM)
    # Deckel
    lw = pw*0.92
    d.chord([c-lw/2, top-u(0.10), c+lw/2, top+u(0.0)], 180, 360, fill=CREAM)
    d.rounded_rectangle([c-u(0.03), top-u(0.085), c+u(0.03), top-u(0.055)], radius=u(0.012), fill=CREAM)
    # Trennlinie Deckel/Topf
    d.line([c-pw/2-u(0.02), top-u(0.012), c+pw/2+u(0.02), top-u(0.012)], fill=PETROL, width=int(u(0.012)))
    # Zierstreifen am Topf
    d.line([c-pw/2+u(0.03), top+ph*0.62, c+pw/2-u(0.03), top+ph*0.62], fill=TRACK, width=int(u(0.014)))
    return im

std, mask = draw(1.0), draw(0.82)
def save(im, size, name): im.resize((size,size), Image.LANCZOS).save(f'{out}/{name}')
save(std,180,'apple-touch-icon.png'); save(std,192,'icon-192.png'); save(std,512,'icon-512.png'); save(mask,512,'icon-maskable-512.png')
