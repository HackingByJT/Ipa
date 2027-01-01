# AuraHUD

A modern, animated **network-speed HUD** for the top of the screen — a jinsb
script tweak. It replaces the plain `↑ x KB/s ↓ y KB/s` line with a translucent
pill that moves:

- blurred glass pill with a hairline border,
- up/down arrows that gently bob (out of phase),
- a thin accent bar underneath that **shimmers faster as traffic rises**,
- **live sparkline** of recent throughput behind the text (decaying peak),
- colour + glow that **heat up** toward white as throughput climbs,
- an optional soft fade when the network is idle.

It reads real byte counters (`traffic()`), so the numbers are the true combined
Wi-Fi + cellular up/down speed.


## Status bar (real items)

With **Animate the real status bar** on, AuraHUD also:

- gives the battery / Wi-Fi / signal icons a gentle, **synchronised breathing glow**
  (non-destructive layer animation — nothing of iOS is changed), and
- draws an **animated accent underline** with a sweeping shimmer under the clock
  on the left.

It reattaches these if iOS rebuilds the bar. The first run logs the status-bar
item class names to the **Log** tab (`com.aura.nethud`) so battery/Wi-Fi can be
targeted precisely later.

## Files

| File | What it is |
|------|------------|
| `aurahud.js` | The tweak script — **edit this**. Heavily commented. |
| `build.py` | Regenerates `source.json` and draws the icon from `aurahud.js`. |
| `source.json` | A jinsb **source** (repo) with one package. This is what you install. |

After editing `aurahud.js`, rebuild:

```bash
python3 aurahud/build.py
```

## Install / test

jinsb takes a source as a **base URL** and fetches `repo.json` from it (so point
it at the *folder*, not at a `.html` page). The repo is private, so a
`raw.githubusercontent.com` link will 404 — use one of these:

### A) Local server on your computer (recommended, fully private)

On a computer on the **same Wi-Fi**, get the files and serve the folder:

```bash
git clone --branch claude/relaxed-ritchie-qn51t6 https://github.com/HackingByJT/Ipa
cd Ipa/aurahud
python3 -m http.server 8000
```

Find the computer's LAN IP (`ipconfig getifaddr en0` on macOS, `hostname -I` on
Linux). Then in jinsb → **Sources** → **＋** → enter:

```
http://<computer-ip>:8000
```

jinsb will fetch `http://<computer-ip>:8000/repo.json`. (A URL that already ends
in `/repo.json` also works.) This matches jinsb's "a source from a computer on
your network" — local networking is allowed by the app.

### B) Make the repo public, then use GitHub raw

If you make `HackingByJT/Ipa` public, add this base URL (jinsb appends
`repo.json`):

```
https://raw.githubusercontent.com/HackingByJT/Ipa/refs/heads/claude/relaxed-ritchie-qn51t6/aurahud
```

### Then

1. Open the **AuraHUD** source, enable the tweak.
2. **Apps** tab → **Inject** (SpringBoard), or tap **Inject**.
3. Tune **Position / colour / motion / sparkline / status bar** — applies at once.

If nothing appears, open jinsb → **Log** and look for `com.aura.nethud` lines
(the script logs build errors and, once, the status-bar item class names).

## Settings

- **Position** — Center / Left / Right at the top edge.
- **Distance from the top** — nudge it below the notch / clock.
- **Text size**, **Accent colour**.
- **Motion** — Full (bob + breathe + shimmer) / Subtle / Off.
- **Translucent pill** — blur vs. solid dark.
- **Fade when there is no traffic**.

## Notes / ideas for v2

- Show only one direction, or a combined total.
- A mini live sparkline of the last ~30s of throughput.
- Bits/s (Mbps) mode.
- Tuck it "beside the bell" on devices that have the split status bar.
