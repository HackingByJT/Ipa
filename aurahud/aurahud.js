// AuraHUD — a modern, animated network-speed HUD for the top of the screen.
//
// Runs inside SpringBoard as a jinsb script tweak. It reads the live byte counters
// of the physical network interfaces with traffic(), turns the deltas into an
// up/down speed, and shows them in a floating "pill" at the top of the display.
//
// "Modern, with movement":
//   - a translucent rounded pill (blur when available),
//   - up/down arrows that gently bob (GPU-side CABasicAnimation, no per-frame JS),
//   - a thin accent bar underneath whose shimmer speeds up with real traffic,
//   - colour + glow that "heat up" as throughput rises, and a soft idle fade.
//
// Engine notes (see resident.js): Objective-C selectors become JS names with ':'
// turned into '_', e.g. [v setFrame:r] -> v.setFrame_(r). A CGRect is a flat
// array [x, y, w, h]. Objects returned by a call are kept alive as long as a JS
// variable holds them, so the window below survives until SpringBoard restarts.

// -------------------------------------------------------------------- preferences
const P = () => ({
  position: pref('position') || 'Center',         // Center | Left | Right
  offsetY:  Number(pref('offsetY') ?? 8),         // points from the top edge
  size:     Number(pref('size') ?? 11),           // font size
  accentHex: pref('accent') || '3BA7FF',          // RRGGBB
  glass:    pref('glass') !== false,              // blurred pill vs. solid
  motion:   pref('motion') || 'Full',             // Full | Subtle | Off
  hideIdle: pref('hideIdle') === true,            // fade when there is no traffic
});

// -------------------------------------------------------------------- tiny helpers
const TAG = 0x41755241;                           // 'AuRA'
const UIColor = () => cls('UIColor');
const num = x => cls('NSNumber').numberWithDouble_(x);

function rgb(hex, fallback) {
  hex = ('' + (hex || '')).replace(/[^0-9a-fA-F]/g, '');
  if (hex.length !== 6) hex = fallback;
  return [parseInt(hex.slice(0, 2), 16) / 255,
          parseInt(hex.slice(2, 4), 16) / 255,
          parseInt(hex.slice(4, 6), 16) / 255];
}
function color(c, a) {
  return UIColor().colorWithRed_green_blue_alpha_(c[0], c[1], c[2], a === undefined ? 1 : a);
}
// mix two rgb triples, t in [0,1]
const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function fmt(bytesPerSec) {
  const u = ['B', 'KB', 'MB', 'GB']; let i = 0, v = bytesPerSec;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  const s = v >= 100 ? Math.round(v).toString()
          : v >= 10  ? v.toFixed(0)
          :            v.toFixed(1);
  return s + ' ' + u[i] + '/s';
}

// -------------------------------------------------------------------- state
let win = null, pill = null, blur = null, row = null,
    upArrow = null, upText = null, dnArrow = null, dnText = null, bar = null;
let lastGot = 0, lastSent = 0, lastT = 0, primed = false;
let heat = 0, idleFade = 1;
const WHITE = [1, 1, 1];

// A visible window to borrow a UIWindowScene from (needed for a new window to show).
function someScene() {
  try {
    const ws = cls('UIWindow').allWindowsIncludingInternalWindows_onlyVisibleWindows_(true, true);
    for (let i = 0; i < ws.length; i++) {
      try { const s = ws[i].windowScene(); if (s) return s; } catch (e) {}
    }
  } catch (e) {}
  return null;
}

function screen() {
  const b = cls('UIScreen').mainScreen().bounds();   // [x, y, w, h]
  return { w: b[2], h: b[3] };
}

// -------------------------------------------------------------------- build the HUD
function build() {
  const p = P(), sc = screen();
  const accent = rgb(p.accentHex, '3BA7FF');

  // A slim overlay window across the top; touches pass straight through.
  const H = Math.max(22, p.size + 12);
  win = cls('UIWindow').alloc().initWithFrame_([0, 0, sc.w, p.offsetY + H + 14]);
  const scene = someScene(); if (scene) win.setWindowScene_(scene);
  win.setWindowLevel_(10600);                        // above the status bar
  win.setBackgroundColor_(UIColor().clearColor());
  win.setUserInteractionEnabled_(false);
  try { win.setHidden_(false); } catch (e) {}

  // The pill.
  pill = cls('UIView').alloc().initWithFrame_([0, p.offsetY, 160, H]);
  pill.setTag_(TAG);
  pill.setUserInteractionEnabled_(false);
  pill.layer().setCornerRadius_(H / 2);
  pill.layer().setMasksToBounds_(false);
  pill.setClipsToBounds_(false);
  if (p.glass) {
    try {
      const effect = cls('UIBlurEffect').effectWithStyle_(2);     // dark
      blur = cls('UIVisualEffectView').alloc().initWithEffect_(effect);
      blur.setFrame_([0, 0, 160, H]);
      blur.layer().setCornerRadius_(H / 2);
      blur.layer().setMasksToBounds_(true);
      blur.setUserInteractionEnabled_(false);
      pill.addSubview_(blur);
    } catch (e) { blur = null; }
  }
  if (!blur) pill.setBackgroundColor_(color([0, 0, 0], 0.55));
  // a faint hairline border + a coloured glow that will breathe
  pill.layer().setBorderWidth_(0.5);
  pill.layer().setBorderColor_(color(WHITE, 0.12).CGColor());
  pill.layer().setShadowColor_(color(accent, 1).CGColor());
  pill.layer().setShadowOffset_([0, 0]);
  pill.layer().setShadowRadius_(7);
  pill.layer().setShadowOpacity_(0.0);

  // the text row
  row = cls('UIView').alloc().initWithFrame_([0, 0, 160, H]);
  row.setUserInteractionEnabled_(false);
  upArrow = label('\u2191', p.size, accent, true);
  upText  = label('0 KB/s', p.size, WHITE, false);
  dnArrow = label('\u2193', p.size, accent, true);
  dnText  = label('0 KB/s', p.size, WHITE, false);
  [upArrow, upText, dnArrow, dnText].forEach(l => row.addSubview_(l));
  pill.addSubview_(row);

  // a thin accent shimmer bar under the text
  bar = cls('UIView').alloc().initWithFrame_([0, H - 3, 160, 2]);
  bar.setBackgroundColor_(color(accent, 0.9));
  bar.layer().setCornerRadius_(1);
  bar.setUserInteractionEnabled_(false);
  pill.addSubview_(bar);

  win.addSubview_(pill);

  startMotion(p);
  layout();
}

function label(text, size, c, bold) {
  const l = cls('UILabel').alloc().init();
  l.setText_(text);
  const f = bold ? cls('UIFont').boldSystemFontOfSize_(size)
                 : cls('UIFont').monospacedDigitSystemFontOfSize_weight_(size, 0.2);
  l.setFont_(f);
  l.setTextColor_(color(c, 1));
  l.setUserInteractionEnabled_(false);
  return l;
}

// -------------------------------------------------------------------- motion (GPU)
function anim(layer, key, from, to, dur, rev) {
  try {
    const a = cls('CABasicAnimation').animationWithKeyPath_(key);
    a.setFromValue_(num(from));
    a.setToValue_(num(to));
    a.setDuration_(dur);
    a.setAutoreverses_(!!rev);
    a.setRepeatCount_(1e9);
    a.setTimingFunction_(cls('CAMediaTimingFunction').functionWithName_('easeInEaseOut'));
    layer.addAnimation_forKey_(a, key);
  } catch (e) { log('anim ' + key + ': ' + e); }
}
function startMotion(p) {
  if (p.motion === 'Off') return;
  const big = p.motion === 'Full';
  // arrows bob up and down, out of phase
  anim(upArrow.layer(), 'transform.translation.y', big ? -1.5 : -0.8, big ? 1.5 : 0.8, 1.1, true);
  anim(dnArrow.layer(), 'transform.translation.y', big ? 1.5 : 0.8, big ? -1.5 : -0.8, 1.1, true);
  // the whole pill breathes very slightly
  if (big) anim(pill.layer(), 'transform.scale', 0.997, 1.012, 2.2, true);
  // the accent bar shimmers; its speed reacts to traffic via layer.speed later
  anim(bar.layer(), 'opacity', 0.35, 1.0, 0.9, true);
}

// -------------------------------------------------------------------- layout + paint
function layout() {
  if (!pill) return;
  const p = P(), sc = screen();
  const H = pill.bounds()[3];
  const pad = 9, gap = 4, colGap = 12;

  const widths = [upArrow, upText, dnArrow, dnText].map(l => { l.sizeToFit(); return l.frame()[2]; });
  const hs = [upArrow, upText, dnArrow, dnText].map(l => l.frame()[3]);
  const contentW = widths[0] + gap + widths[1] + colGap + widths[2] + gap + widths[3];
  const pillW = Math.round(contentW + pad * 2);

  let x = 0;
  const place = (l, w, hh) => { l.setFrame_([x, (H - hh) / 2, w, hh]); x += w; };
  x = pad;
  place(upArrow, widths[0], hs[0]); x += gap;
  place(upText,  widths[1], hs[1]); x += colGap;
  place(dnArrow, widths[2], hs[2]); x += gap;
  place(dnText,  widths[3], hs[3]);

  row.setFrame_([0, 0, pillW, H]);
  if (blur) blur.setFrame_([0, 0, pillW, H]);
  bar.setFrame_([pad, H - 3, pillW - pad * 2, 2]);

  let px;
  if (p.position === 'Left')  px = 10;
  else if (p.position === 'Right') px = sc.w - pillW - 10;
  else px = (sc.w - pillW) / 2;
  pill.setFrame_([Math.round(px), p.offsetY, pillW, H]);
}

function paint() {
  const p = P();
  const accent = rgb(p.accentHex, '3BA7FF');
  // heat: 0 idle -> 1 busy, on a log scale of the faster direction
  const bytes = Math.max(lastUp, lastDn);
  const target = Math.min(1, Math.log2(1 + bytes / 1024) / 12);
  heat += (target - heat) * 0.5;                    // ease toward target

  // idle fade
  const wantFade = p.hideIdle && heat < 0.02 ? 0.22 : 1;
  idleFade += (wantFade - idleFade) * 0.25;
  try { pill.setAlpha_(idleFade); } catch (e) {}

  // arrow + text colour warms toward white-hot as it gets busy
  const hot = mix(accent, WHITE, 0.6 * heat);
  const textC = mix([0.92, 0.94, 0.98], WHITE, heat);
  try {
    upArrow.setTextColor_(color(hot, 1));
    dnArrow.setTextColor_(color(hot, 1));
    upText.setTextColor_(color(textC, 1));
    dnText.setTextColor_(color(textC, 1));
    bar.setBackgroundColor_(color(hot, 0.5 + 0.5 * heat));
  } catch (e) {}

  // glow and shimmer react to real traffic
  try { pill.layer().setShadowOpacity_(0.15 + 0.6 * heat); } catch (e) {}
  if (p.motion !== 'Off') { try { bar.layer().setSpeed_(0.6 + 2.4 * heat); } catch (e) {} }
}

// -------------------------------------------------------------------- the tick
let lastUp = 0, lastDn = 0;
function tick() {
  // (re)build if we lost the HUD (first run, rotation, SpringBoard rebuild)
  try { if (!win || !pill || !pill.window()) build(); } catch (e) { log('build: ' + e); return; }

  let got = 0, sent = 0;
  try { const t = traffic(); got = t[0]; sent = t[1]; } catch (e) { return; }
  const now = Date.now() / 1000;
  if (!primed) { lastGot = got; lastSent = sent; lastT = now; primed = true; return; }
  const dt = Math.max(0.2, now - lastT);
  lastDn = Math.max(0, (got - lastGot)) / dt;       // download = bytes received
  lastUp = Math.max(0, (sent - lastSent)) / dt;     // upload = bytes sent
  lastGot = got; lastSent = sent; lastT = now;

  try { upText.setText_(fmt(lastUp)); dnText.setText_(fmt(lastDn)); } catch (e) {}
  layout();
  paint();
}

// -------------------------------------------------------------------- lifecycle
build();
every(1, tick);
onPrefs(() => {                                     // rebuild cleanly when settings change
  try { if (win) { win.setHidden_(true); } } catch (e) {}
  win = pill = blur = row = upArrow = upText = dnArrow = dnText = bar = null;
  primed = false;
  build();
});
onSwitch(state => {
  try { if (win) win.setHidden_(!state); } catch (e) {}
});
