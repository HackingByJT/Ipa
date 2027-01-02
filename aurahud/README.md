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

- gives the battery / Wi-Fi / signal icons, the clock and the date a **pulsing
  glow** in the accent colour (removed when the tweak is switched off), and
- draws a pulsing **accent underline** below the clock (or below the date, if
  there is one).

It reattaches these if iOS rebuilds the bar. The first run logs the status-bar
item class names to the **Log** tab (`com.aura.nethud`) so battery/Wi-Fi can be
targeted precisely later.

## Battery capsule

Replaces the icons on the right with one capsule: percentage, Wi-Fi, four signal
dots and a border that empties with the battery (green, yellow from 50%, red from
20%). While it is on, other icons on that side (VPN, airplane mode, 5G) are hidden
too. If jinsb goes to sleep, the capsule goes away within 30 seconds and the real
icons come back, so an old battery level never stays on screen.

## Clock capsule

Replaces the clock and date on the left: time, weekday and date, with a border in
the colours of the paint that lights up with the seconds. The icon beside the real
clock (the location arrow) moves into it. 24 h or 12 h, Spanish or English. Like the
battery capsule, it gives way to the real clock if the script stops.

## Paint drips

Coloured paint that hangs from the notch and gets longer with traffic. Only on
iPhones with a notch, and only on the home and lock screen: in an app it would cover
the title. In **Center** the speed is a thin line in the free strip between the notch
and the app, for the same reason. Both capsules go away with the status bar, for
example while a video plays in full screen.

## Icon spiral between pages

Not part of AuraHUD: jinsb has it built in. **Tweaks** tab → **Cylinder** →
Effect → **Beta382/Curl and Roll Away**.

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

In jinsb: **Sources** tab → **+** → paste this exact address (the repository
page, `github.com/HackingByJT/Ipa`, does not work: it is a web page, not a source):

```
https://raw.githubusercontent.com/HackingByJT/Ipa/project/aurahud/source.json
```

### Testing local changes

jinsb reads sources over the network (local network is allowed), so the quickest
loop is to serve this folder from your computer on the same Wi-Fi:

```bash
cd aurahud
python3 -m http.server 8000
```

Then on the iPhone, in jinsb:

1. **Sources** tab → **Add a source** → `http://<your-computer-ip>:8000/source.json`
2. Open the source, enable **AuraHUD**.
3. Go to the **Apps** tab and **Inject** (SpringBoard), or tap **Inject** so it
   loads into SpringBoard.
4. Adjust **Position / colour / motion** in the tweak's settings — changes apply
   at once.

If nothing appears, open jinsb → **Log** tab and look for lines tagged
`com.aura.nethud` (the script logs build errors there).

## Settings

- **Position** — Center (below the notch, if there is one) / Left / Right.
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
