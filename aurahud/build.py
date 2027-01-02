#!/usr/bin/env python3
# Builds aurahud/source.json (a jinsb source with one package) from aurahud.js,
# and draws a modern app-style icon. Run: python3 aurahud/build.py
import json, os, base64, io, math
HERE = os.path.dirname(os.path.abspath(__file__))

def make_icon(size=120):
    from PIL import Image, ImageDraw
    img = Image.new("RGB", (size, size))
    px = img.load()
    # diagonal gradient: deep indigo -> vivid blue
    a = (14, 18, 46); b = (40, 120, 255)
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * size)
            px[x, y] = tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))
    d = ImageDraw.Draw(img, "RGBA")
    # up arrow (bright) and down arrow (soft), stylised
    def arrow(cx, cy, up, col):
        s = 26
        dirn = -1 if up else 1
        d.line([(cx, cy - dirn * s), (cx, cy + dirn * s)], fill=col, width=9)
        d.line([(cx, cy - dirn * s), (cx - 16, cy - dirn * s + dirn * 16)], fill=col, width=9)
        d.line([(cx, cy - dirn * s), (cx + 16, cy - dirn * s + dirn * 16)], fill=col, width=9)
    arrow(size * 0.37, size * 0.5, True, (255, 255, 255, 255))
    arrow(size * 0.63, size * 0.5, False, (180, 210, 255, 235))
    buf = io.BytesIO(); img.save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode()

def main():
    with open(os.path.join(HERE, "aurahud.js"), "r", encoding="utf-8") as f:
        script = f.read()
    try:
        icon = make_icon()
    except Exception as e:
        print("icon skipped:", e); icon = None

    pkg = {
        "id": "com.aura.nethud",
        "name": "AuraHUD",
        "version": "1.7",
        "author": "you",
        "description": "A modern, animated network-speed HUD at the top of the screen: "
                       "a translucent pill with bobbing arrows, a shimmer bar and a glow "
                       "that heats up with real traffic.",
        "section": "Status Bar",
        "prefs": [
            {"key": "position", "title": "Position", "kind": "choice",
             "options": ["Center", "Left", "Right"], "default": "Center"},
            {"key": "offsetY", "title": "Distance from the top (Center: from the notch)", "kind": "slider",
             "min": 0, "max": 40, "step": 1, "default": 2},
            {"key": "size", "title": "Text size (at most 9 in Center, below a notch)", "kind": "slider",
             "min": 8, "max": 16, "step": 1, "default": 11},
            {"key": "accent", "title": "Accent colour (RRGGBB)", "kind": "text", "default": "3BA7FF"},
            {"key": "motion", "title": "Motion", "kind": "choice",
             "options": ["Full", "Subtle", "Off"], "default": "Full"},
            {"key": "glass", "title": "Translucent pill", "kind": "switch", "default": True},
            {"key": "sparkline", "title": "Live sparkline behind the text", "kind": "switch", "default": True},
            {"key": "statusBar", "title": "Animate the real status bar (battery, Wi-Fi, clock)",
             "kind": "switch", "default": True},
            {"key": "clock", "title": "Clock and date capsule (replaces the clock on the left)",
             "kind": "switch", "default": True},
            {"key": "clockFormat", "title": "Clock", "kind": "choice",
             "options": ["24 h", "12 h"], "default": "24 h"},
            {"key": "dateLanguage", "title": "Date language", "kind": "choice",
             "options": ["Español", "English"], "default": "Español"},
            {"key": "capsule", "title": "Battery capsule (replaces the icons on the right)",
             "kind": "switch", "default": True},
            {"key": "drips", "title": "Paint drips under the notch (home and lock screen)", "kind": "switch", "default": True},
            {"key": "dripLength", "title": "Paint length", "kind": "slider",
             "min": 40, "max": 180, "step": 5, "default": 100},
            {"key": "dripTop", "title": "Move the paint up or down", "kind": "slider",
             "min": -10, "max": 10, "step": 1, "default": 0},
            {"key": "hideIdle", "title": "Fade the pill when there is no traffic", "kind": "switch", "default": False},
            {"kind": "note", "title": "Up = upload, down = download, across Wi-Fi and cellular. "
                                      "The status-bar items get a pulsing glow and the clock "
                                      "an animated underline. Changes apply at once."},
        ],
        "script": script,
    }
    if icon:
        pkg["iconData"] = icon

    # jinsb drops settings of any other kind without a word (jinsb/Sources.m).
    for r in pkg["prefs"]:
        assert r["kind"] in ("switch", "slider", "text", "choice", "note"), r

    source = {
        "name": "AuraHUD",
        "description": "A modern animated network HUD for jinsb.",
        "packages": [pkg],
    }
    out = os.path.join(HERE, "source.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(source, f, ensure_ascii=False, indent=1)
    print("wrote", out, "(%d bytes)" % os.path.getsize(out))

if __name__ == "__main__":
    main()
