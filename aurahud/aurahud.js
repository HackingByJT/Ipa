// AuraHUD — a modern, animated network HUD for the top of the screen.
//
// Runs inside SpringBoard as a jinsb script tweak. Six parts:
//   1) a floating "pill" with the live up/down speed, now with a LIVE SPARKLINE
//      of recent throughput behind the text;
//   2) a pulsing accent glow on the real status-bar items (battery, Wi-Fi,
//      signal, clock, date), removed again when the tweak is switched off;
//   3) a thin animated accent underline under the clock/date on the left;
//   4) a battery capsule (percentage, Wi-Fi, signal dots) in place of the icons
//      on the right;
//   5) paint dripping from under the notch, longer with more traffic;
//   6) a clock capsule (time, weekday, date, seconds around the edge) in place of
//      the clock on the left.
//
// Engine notes (resident.js): ObjC selectors become JS names with ':' -> '_',
// e.g. [v setFrame:r] -> v.setFrame_(r). A CGRect is a flat array [x,y,w,h];
// a CGPoint is [x,y]. views("Cls") returns every live view of that class across
// all windows (internal ones too). Objects stay alive while a JS var holds them.

// -------------------------------------------------------------------- preferences
const P = () => ({
  position:  pref('position') || 'Center',
  offsetY:   Number(pref('offsetY') ?? 2),
  size:      Number(pref('size') ?? 11),
  accentHex: pref('accent') || '3BA7FF',
  glass:     pref('glass') !== false,
  motion:    pref('motion') || 'Full',
  hideIdle:  pref('hideIdle') === true,
  sparkline: pref('sparkline') !== false,
  statusBar: pref('statusBar') !== false,      // animate the real status bar
  capsule:   pref('capsule') !== false,
  clock:     pref('clock') !== false,
  hours12:   pref('clockFormat') === '12 h',
  english:   pref('dateLanguage') === 'English',
  drips:     pref('drips') !== false,
  dripLen:   Number(pref('dripLength') ?? 100),
  dripTop:   Number(pref('dripTop') ?? 0),
});

// -------------------------------------------------------------------- helpers
const TAG = 0x41755241;          // 'AuRA'  — our pill window
const UL_TAG = 0x41754c4e;       // 'AuLN'  — our clock underline
const UIColor = () => cls('UIColor');
const num = x => cls('NSNumber').numberWithDouble_(x);
const WHITE = [1, 1, 1];

function rgb(hex, fallback) {
  hex = ('' + (hex || '')).replace(/[^0-9a-fA-F]/g, '');
  if (hex.length !== 6) hex = fallback;
  return [parseInt(hex.slice(0, 2), 16) / 255,
          parseInt(hex.slice(2, 4), 16) / 255,
          parseInt(hex.slice(4, 6), 16) / 255];
}
// CGColor() returns a raw pointer that dies with its UIColor. Every UIColor is kept
// here for good: if JS lets one go before the pointer is used, SpringBoard crashes.
// Callers must therefore use a small, fixed set of colours (see HEAT_STEPS).
const kept = new Map();
function color(c, a) {
  const q = [c[0], c[1], c[2], a === undefined ? 1 : a].map(x => Math.round(x * 255) / 255);
  const k = q.join();
  if (!kept.has(k)) kept.set(k, UIColor().colorWithRed_green_blue_alpha_(q[0], q[1], q[2], q[3]));
  return kept.get(k);
}
const cg = (c, a) => color(c, a).CGColor();
const mix = (a, b, t) => [a[0] + (b[0]-a[0])*t, a[1] + (b[1]-a[1])*t, a[2] + (b[2]-a[2])*t];

function fmt(bps) {
  const u = ['B','KB','MB','GB']; let i = 0, v = bps;
  while (v >= 1024 && i < u.length-1) { v /= 1024; i++; }
  const s = v >= 100 ? Math.round(v).toString() : v >= 10 ? v.toFixed(0) : v.toFixed(1);
  return s + ' ' + u[i] + '/s';
}

function anim(layer, key, from, to, dur, rev, begin, name, times) {
  try {
    const a = cls('CABasicAnimation').animationWithKeyPath_(key);
    a.setFromValue_(num(from)); a.setToValue_(num(to));
    a.setDuration_(dur); a.setAutoreverses_(!!rev); a.setRepeatCount_(times || 1e9);
    if (begin !== undefined) a.setBeginTime_(begin);
    a.setTimingFunction_(cls('CAMediaTimingFunction').functionWithName_('easeInEaseOut'));
    layer.addAnimation_forKey_(a, name || key);
  } catch (e) { log('anim ' + key + ': ' + e); }
}

// -------------------------------------------------------------------- state
let win=null, pill=null, blur=null, spark=null, sparkLayer=null, row=null,
    upArrow=null, upText=null, dnArrow=null, dnText=null, bar=null;
let lastGot=0, lastSent=0, lastT=0, primed=false;
let lastUp=0, lastDn=0, heat=0, idleFade=1;
const HIST = 48; const hist = new Array(HIST).fill(0); let peak = 1;
let flairLayers = [];        // status-bar layers we animated, for cleanup
let enabled = true;          // false while the tweak is switched off
const HEAT_STEPS = 8; let heatStep = -1;   // colours change only between steps
let sparkBez = null;         // owns the CGPath the sparkline layer was given
const FLAIR_EVERY = 3; let flairIn = 0;    // seconds between status-bar passes
let front = null, hurry = 0;               // after a change of app iOS rebuilds the bar: a few passes at once
let logged = false;          // false while this kind of screen has not been described in the log
const described = new Set(); // 'home', 'app'

function screen() { const b = cls('UIScreen').mainScreen().bounds(); return { w: b[2], h: b[3] }; }
// Notch size by screen size in points; null on other screens. 12-series notches are wider.
const NOTCHES = { '428x926': [162, 34], '390x844': [162, 34], '414x896': [210, 31], '375x812': [210, 31] };
function notch() {
  const s = screen(), n = NOTCHES[Math.round(s.w) + 'x' + Math.round(s.h)];
  return n ? { w: n[0], h: n[1] } : null;
}
// In Center the notch would hide the pill, so there it is a thin line in the free strip
// between the notch and the apps, whose content starts 47 pt from the top.
const slim = p => p.position === 'Center' && !!notch();
const SLIM_H = 12;
const pillY = p => slim(p) ? notch().h - 1 + p.offsetY : p.offsetY;

// The app in front: its bundle id, '' on the home and lock screen, null if iOS does not say.
let frontFailed = false;
function frontApp() {
  try {
    const a = cls('UIApplication').sharedApplication()._accessibilityFrontMostApplication();
    return a ? '' + a.bundleIdentifier() : '';
  } catch (e) {
    if (!frontFailed) { frontFailed = true; log('front app unknown, no paint drips: ' + e); }
    return null;
  }
}
function someScene() {
  try {
    const ws = cls('UIWindow').allWindowsIncludingInternalWindows_onlyVisibleWindows_(true, true);
    for (let i = 0; i < ws.length; i++) { try { const s = ws[i].windowScene(); if (s) return s; } catch (e) {} }
  } catch (e) {}
  return null;
}

// -------------------------------------------------------------------- build pill
function label(text, size, c, bold) {
  const l = cls('UILabel').alloc().init();
  l.setText_(text);
  l.setFont_(bold ? cls('UIFont').boldSystemFontOfSize_(size)
                  : cls('UIFont').monospacedDigitSystemFontOfSize_weight_(size, 0.2));
  l.setTextColor_(color(c, 1));
  l.setUserInteractionEnabled_(false);
  return l;
}

function build() {
  const p = P(), sc = screen();
  const accent = rgb(p.accentHex, '3BA7FF');
  const thin = slim(p), H = thin ? SLIM_H : Math.max(22, p.size + 12), size = thin ? Math.min(p.size, 9) : p.size;

  win = cls('UIWindow').alloc().initWithFrame_([0, 0, sc.w, 260]);
  const scene = someScene(); if (scene) win.setWindowScene_(scene);
  win.setWindowLevel_(10600);
  win.setBackgroundColor_(UIColor().clearColor());
  win.setUserInteractionEnabled_(false);
  try { win.setHidden_(false); } catch (e) {}

  buildDrips(p);
  buildCapsule(p);
  buildClock(p);

  pill = cls('UIView').alloc().initWithFrame_([0, pillY(p), 160, H]);
  pill.setTag_(TAG);
  pill.setUserInteractionEnabled_(false);
  pill.layer().setCornerRadius_(H/2);
  pill.layer().setMasksToBounds_(false);
  pill.setClipsToBounds_(false);

  if (p.glass) {
    try {
      blur = cls('UIVisualEffectView').alloc().initWithEffect_(cls('UIBlurEffect').effectWithStyle_(2));
      blur.setFrame_([0,0,160,H]);
      blur.layer().setCornerRadius_(H/2); blur.layer().setMasksToBounds_(true);
      blur.setUserInteractionEnabled_(false);
      pill.addSubview_(blur);
    } catch (e) { blur = null; }
  }
  if (!blur || dripHolder) pill.setBackgroundColor_(color([0,0,0], 0.55));   // readable over paint

  // live sparkline, clipped to the pill, behind the text
  spark = cls('UIView').alloc().initWithFrame_([0,0,160,H]);
  spark.setUserInteractionEnabled_(false);
  spark.setClipsToBounds_(true);
  spark.layer().setCornerRadius_(H/2);
  sparkLayer = cls('CAShapeLayer').alloc().init();
  sparkLayer.setFillColor_(cg(accent, 0.18));
  sparkLayer.setStrokeColor_(cg(accent, 0.75));
  sparkLayer.setLineWidth_(1.0);
  sparkLayer.setLineJoin_('round');
  spark.layer().addSublayer_(sparkLayer);
  pill.addSubview_(spark);

  pill.layer().setBorderWidth_(0.5);
  pill.layer().setBorderColor_(cg(WHITE, 0.12));
  pill.layer().setShadowColor_(cg(accent, 1));
  pill.layer().setShadowOffset_([0,0]);
  pill.layer().setShadowRadius_(thin ? 3 : 7);
  pill.layer().setShadowOpacity_(0.0);

  row = cls('UIView').alloc().initWithFrame_([0,0,160,H]);
  row.setUserInteractionEnabled_(false);
  upArrow = label('\u2191', size, accent, true);
  upText  = label('0 KB/s', size, WHITE, false);
  dnArrow = label('\u2193', size, accent, true);
  dnText  = label('0 KB/s', size, WHITE, false);
  [upArrow, upText, dnArrow, dnText].forEach(l => row.addSubview_(l));
  pill.addSubview_(row);

  bar = cls('UIView').alloc().initWithFrame_([0, H-3, 160, 2]);
  bar.setHidden_(thin);                          // no room under the text
  bar.setBackgroundColor_(color(accent, 0.9));
  bar.layer().setCornerRadius_(1);
  bar.setUserInteractionEnabled_(false);
  pill.addSubview_(bar);

  win.addSubview_(pill);
  heatStep = -1;
  startMotion(p);
  layout();
}

function startMotion(p) {
  if (p.motion === 'Off') return;
  const big = p.motion === 'Full';
  anim(upArrow.layer(), 'transform.translation.y', big?-1.5:-0.8, big?1.5:0.8, 1.1, true);
  anim(dnArrow.layer(), 'transform.translation.y', big?1.5:0.8, big?-1.5:-0.8, 1.1, true);
  if (big) anim(pill.layer(), 'transform.scale', 0.997, 1.012, 2.2, true);
  anim(bar.layer(), 'opacity', 0.35, 1.0, 0.9, true);
}

// -------------------------------------------------------------------- paint drips
// Plain views and repeating animations: once built, they cost nothing per tick.
const PAINT = [[25,205,215],[25,90,200],[130,40,180],[220,30,110],[245,60,40],[250,140,30]]
  .map(c => c.map(x => x / 255));
//             width, length (share of the longest), seconds per cycle
const DRIPS = [[2,.50,3.4],[4,.70,4.6],[3,.35,2.9],[5,.80,5.2],[2,.78,3.8],[3,.40,3.1],[4,.60,4.3],[2,.25,2.6],
               [3,.38,3.3],[5,.60,4.9],[3,.68,3.7],[4,.72,4.5],[5,1.0,5.6],[3,.45,3.0],[4,.70,4.1],[2,.30,2.8]];
let dripHolder = null, dripClip = null, dripY = 0, dripsOn = false;

function paintAt(t) {
  const x = Math.min(0.999, Math.max(0, t)) * (PAINT.length - 1), i = Math.floor(x);
  return mix(PAINT[i], PAINT[i+1], x - i);
}
function box(parent, frame, c, radius) {
  const v = cls('UIView').alloc().initWithFrame_(frame);
  v.setUserInteractionEnabled_(false);
  if (c) v.setBackgroundColor_(color(c, 1));
  if (radius) v.layer().setCornerRadius_(radius);
  parent.addSubview_(v);
  return v;
}

function buildDrips(p) {
  dripHolder = dripClip = null; dripsOn = false;
  const n = notch();
  if (!p.drips || !n) return;
  const x0 = (screen().w - n.w) / 2, top = n.h + p.dripTop, L = p.dripLen;

  // the wet edge: the part above the notch's bottom line is hidden by the notch
  const edge = [x0, top - 16, n.w, 20];
  const glow = box(win, edge, PAINT[4], 10);
  glow.layer().setShadowColor_(cg(PAINT[4], 1));
  glow.layer().setShadowOffset_([0, 0]);
  glow.layer().setShadowRadius_(7);
  glow.layer().setShadowOpacity_(0.9);

  // drips slide inside a clip that starts at the edge, so their tops never show
  const clip = box(win, [x0, top, n.w, L + 8], null, 0);
  clip.setClipsToBounds_(true);
  clip.setAlpha_(0);                                     // until showDrips() knows that no app is in front
  dripClip = clip;
  dripY = dripRest(p, 0);
  dripHolder = box(clip, [0, dripY, n.w, L], null, 0);
  const inset = 10, gap = (n.w - 2*inset) / (DRIPS.length - 1);
  DRIPS.forEach(([w, len, secs], i) => {
    const h = L * len, x = inset + i*gap - w/2, c = paintAt(i / (DRIPS.length - 1));
    // starts L above the clip, so it still reaches the edge when pulled up
    const d = box(dripHolder, [x, -L, w, L + h], c, w/2);
    box(d, [-1, L + h - w - 3, w + 2, w + 3], c, (w+2)/2);      // the drop at the tip
    if (p.motion !== 'Off')
      anim(d.layer(), 'transform.translation.y', -h * (p.motion === 'Full' ? 0.45 : 0.2), 0, secs, true);
  });

  const lip = box(win, edge, null, 10);
  lip.setClipsToBounds_(true);
  const N = 27, sw = n.w / N;
  for (let i = 0; i < N; i++) box(lip, [i*sw, 0, sw + 0.5, 20], paintAt(i / (N-1)), 0);
}

// Idle paint hangs at 60% of its length; heavy traffic lets it all the way down.
const dripRest = (p, h) => -Math.round(p.dripLen * 0.4 * (1 - h));
function flowDrips(p, h) {
  if (!dripHolder) return;
  const y = dripRest(p, h), from = dripY - y;
  if (!from) return;
  dripY = y;
  dripHolder.setFrame_([0, y, notch().w, p.dripLen]);
  if (p.motion !== 'Off') anim(dripHolder.layer(), 'transform.translation.y', from, 0, 0.9, false, undefined, 'aura_flow', 1);
}

// Only on the home and lock screen: in an app they would cover its title.
function showDrips(on) {
  if (!dripClip || on === dripsOn) return;
  dripsOn = on;
  dripClip.setAlpha_(on ? 1 : 0);
  anim(dripClip.layer(), 'opacity', on ? 0 : 1, on ? 1 : 0, 0.3, false, undefined, 'aura_fade', 1);
}

// -------------------------------------------------------------------- battery capsule
// The capsule and the hiding of the real icons are both short animations renewed on
// every status-bar pass. If the script stops (jinsb asleep), they run out and the real
// icons come back, instead of a frozen battery level staying on screen.
const LEASE = 30, HIDE = 'aura_hide', SHOW = 'aura_show';
const CAP_W = 96, CAP_H = 25;
const GREEN = [0.19,0.82,0.35], YELLOW = [1,0.8,0], RED = [1,0.23,0.19], GREY = [0.3,0.3,0.32];
let cap = null, capFill = null, capRing = null, capText = null, capWifi = null, capDots = null, capDot = [], capSeen = '';

function ring(parent, c, w, x) {
  const r = box(parent, [x || 0, 0, w || CAP_W, CAP_H], null, CAP_H/2);
  r.layer().setBorderWidth_(2);
  r.layer().setBorderColor_(cg(c, 1));
  return r;
}
function buildCapsule(p) {
  cap = null; capSeen = '';
  if (!p.capsule) return;
  const sc = screen(), n = notch();
  const left = n ? (sc.w + n.w) / 2 : sc.w - CAP_W - 40;       // free space right of the notch
  const c = box(win, [Math.round((left + sc.w - CAP_W) / 2), 12.5, CAP_W, CAP_H], [0,0,0], CAP_H/2);
  c.setAlpha_(0);                                               // shown only by the SHOW lease
  ring(c, GREY);
  capFill = box(c, [0, 0, CAP_W, CAP_H], null, 0);              // its width is the battery level
  capFill.setClipsToBounds_(true);
  capRing = ring(capFill, GREEN);
  capText = label('', 12, WHITE, true);
  c.addSubview_(capText);
  capWifi = cls('UIImageView').alloc().initWithFrame_([0, 0, 17, 13]);
  capWifi.setImage_(cls('UIImage').systemImageNamed_('wifi'));
  capWifi.setContentMode_(1);                                   // aspect fit
  capWifi.setTintColor_(color(WHITE, 1));
  c.addSubview_(capWifi);
  capDots = box(c, [(CAP_W - 32) / 2, CAP_H - 4.5, 32, 4.5], [0,0,0], 0);
  capDot = [0,1,2,3].map(i => box(capDots, [3 + i*7.5, 0.5, 3.5, 3.5], GREY, 1.75));
  cap = c;
}

// 0..1, or null if iOS does not say
function battery() {
  const d = cls('UIDevice').currentDevice();
  d.setBatteryMonitoringEnabled_(true);
  const level = Number(d.batteryLevel()), state = Number(d.batteryState());
  return level >= 0 && level <= 1 ? { level, charging: state === 2 || state === 3 } : null;
}

// net: { wifi: bool, bars: 0..4 or -1 if unknown }. Returns false when there is nothing true to show.
function updateCapsule(net) {
  if (!cap) return false;
  const b = battery();
  if (!b) return false;
  const pct = Math.round(b.level * 100);
  const now = [pct, b.charging, net.wifi, net.bars].join();
  if (now !== capSeen) {
    const c = b.charging || pct > 50 ? GREEN : pct > 20 ? YELLOW : RED;
    capRing.layer().setBorderColor_(cg(c, 1));
    capFill.setFrame_([0, 0, CAP_W * b.level, CAP_H]);
    capText.setText_((b.charging ? '\u26A1\uFE0E' : '') + pct + '%');
    capText.sizeToFit();
    const f = capText.frame(), total = f[2] + (net.wifi ? 23 : 0), x = (CAP_W - total) / 2;
    capText.setFrame_([x, (CAP_H - f[3]) / 2, f[2], f[3]]);
    capWifi.setHidden_(!net.wifi);
    capWifi.setFrame_([x + f[2] + 6, (CAP_H - 13) / 2, 17, 13]);
    capDots.setHidden_(net.bars < 0);
    capDot.forEach((d, i) => d.setBackgroundColor_(color(i < net.bars ? WHITE : GREY, 1)));
    capSeen = now;
  }
  anim(cap.layer(), 'opacity', 1, 1, LEASE, false, undefined, SHOW, 1);
  return true;
}

// -------------------------------------------------------------------- clock capsule
// Same lease as the battery capsule: if the script stops, the real clock comes back.
const CLK_W = 112, CLK_SEG = 12;                                // one segment of the border = 5 seconds
const DAYS = { es: ['DOM','LUN','MAR','MI\u00C9','JUE','VIE','S\u00C1B'], en: ['SUN','MON','TUE','WED','THU','FRI','SAT'] };
const MONTHS = { es: ['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'],
                 en: ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'] };
let clk = null, clkTime = null, clkDay = null, clkDate = null, clkIcon = null, clkSeg = [], clkLit = -1, clkSeen = '', clkHasIcon = false;

function buildClock(p) {
  clk = null; clkSeen = ''; clkLit = -1; clkHasIcon = false;
  if (!p.clock) return;
  const sc = screen(), n = notch();
  const room = n ? (sc.w - n.w) / 2 : CLK_W + 40;               // free space left of the notch
  const c = box(win, [Math.round((room - CLK_W) / 2), 12.5, CLK_W, CAP_H], [0,0,0], CAP_H/2);
  c.setAlpha_(0);                                               // shown only by the SHOW lease
  // the border in the colours of the paint: each segment is a window onto a ring of its own
  const w = CLK_W / CLK_SEG;
  clkSeg = [];
  for (let i = 0; i < CLK_SEG; i++) {
    const seg = box(c, [i*w, 0, w, CAP_H], null, 0);
    seg.setClipsToBounds_(true);
    ring(seg, paintAt(i / (CLK_SEG - 1)), CLK_W, -i*w);
    clkSeg.push(seg);
  }
  clkTime = label('', 15, WHITE, false);
  clkTime.setFont_(cls('UIFont').monospacedDigitSystemFontOfSize_weight_(15, 0.4));
  clkDay = label('', 8, rgb(p.accentHex, '3BA7FF'), true);
  clkDate = label('', 8, WHITE, true);
  clkIcon = cls('UIImageView').alloc().initWithFrame_([0, 0, 10, 10]);
  clkIcon.setContentMode_(1);
  clkIcon.setTintColor_(color(WHITE, 1));
  clkIcon.setHidden_(true);
  [clkTime, clkDay, clkDate, clkIcon].forEach(v => c.addSubview_(v));
  clk = c;
}

// Every second, but it only talks to SpringBoard when something on it changes.
function paintClock(p, now) {
  if (!clk) return;
  const d = new Date(now * 1000), lang = p.english ? 'en' : 'es';
  const h = p.hours12 ? (d.getHours() % 12 || 12) : d.getHours();
  const time = h + ':' + ('0' + d.getMinutes()).slice(-2);
  const day = DAYS[lang][d.getDay()], month = MONTHS[lang][d.getMonth()];
  const date = p.english ? month + ' ' + d.getDate() : d.getDate() + ' ' + month;
  const key = [time, day, date, clkHasIcon].join();
  if (key !== clkSeen) {
    [[clkTime, time], [clkDay, day], [clkDate, date]].forEach(([l, t]) => { l.setText_(t); l.sizeToFit(); });
    const a = clkTime.frame(), b = clkDay.frame(), c = clkDate.frame(), side = Math.max(b[2], c[2]);
    let x = (CLK_W - (a[2] + 6 + side + (clkHasIcon ? 14 : 0))) / 2;
    clkTime.setFrame_([x, (CAP_H - a[3]) / 2, a[2], a[3]]); x += a[2] + 6;
    clkDay.setFrame_([x, CAP_H/2 - b[3] + 0.5, b[2], b[3]]);
    clkDate.setFrame_([x, CAP_H/2 - 0.5, c[2], c[3]]); x += side + 4;
    clkIcon.setHidden_(!clkHasIcon);
    clkIcon.setFrame_([x, (CAP_H - 10) / 2, 10, 10]);
    clkSeen = key;
  }
  const lit = Math.floor(d.getSeconds() / 5) + 1;
  if (lit !== clkLit) {
    clkSeg.forEach((seg, i) => { if (clkLit < 0 || (i < lit) !== (i < clkLit)) seg.setAlpha_(i < lit ? 1 : 0.28); });
    clkLit = lit;
  }
}

// A video in full screen hides the status bar: the capsules go with it.
function isShown(bar) {
  for (let v = bar, i = 0; v && i < 12; v = v.superview(), i++) if (v.isHidden() || v.alpha() < 0.05) return false;
  return true;
}

// Renews the lease. The capsule covers the icon beside the real clock (the location
// arrow, above all), so that icon is shown inside it.
function renewClock(bars) {
  if (!clk || !clkSeen || !bars.some(([, nodes]) => nodes.some(n => n.isClock && !n.v.isHidden()))) return false;
  let image = null;
  for (const [fg, nodes] of bars) for (const n of nodes) {
    if (image || !/ImageView/.test(n.cn) || n.v.isHidden() || n.v.alpha() < 0.01) continue;
    const b = n.v.bounds();
    if (b[2] > 2 && fg.convertRect_fromView_(b, n.v)[0] < fg.bounds()[2] / 2) image = n.v.image();
  }
  if (image) clkIcon.setImage_(image);
  clkHasIcon = !!image;
  anim(clk.layer(), 'opacity', 1, 1, LEASE, false, undefined, SHOW, 1);
  return true;
}

// -------------------------------------------------------------------- sparkline
function sparkPath(w, h) {
  const path = cls('UIBezierPath').bezierPath();
  const n = HIST, step = n > 1 ? w/(n-1) : w;
  const pk = Math.max(peak, 1);
  const yOf = v => h - Math.min(1, v/pk) * (h * 0.9) - 1;
  path.moveToPoint_([0, h]);
  for (let i = 0; i < n; i++) path.addLineToPoint_([i*step, yOf(hist[i])]);
  path.addLineToPoint_([w, h]);
  path.closePath();
  return path;
}

// -------------------------------------------------------------------- layout + paint
function layout() {
  if (!pill) return;
  const p = P(), sc = screen();
  const H = pill.bounds()[3], thin = slim(p), pad = thin ? 7 : 9, gap = thin ? 3 : 4, colGap = thin ? 9 : 12;

  const W = [upArrow, upText, dnArrow, dnText].map(l => { l.sizeToFit(); return l.frame()[2]; });
  const Hs = [upArrow, upText, dnArrow, dnText].map(l => l.frame()[3]);
  const pillW = Math.round(W[0]+gap+W[1]+colGap+W[2]+gap+W[3] + pad*2);

  let x = pad;
  const place = (l, w, hh) => { l.setFrame_([x, (H-hh)/2, w, hh]); x += w; };
  place(upArrow, W[0], Hs[0]); x += gap;
  place(upText,  W[1], Hs[1]); x += colGap;
  place(dnArrow, W[2], Hs[2]); x += gap;
  place(dnText,  W[3], Hs[3]);

  row.setFrame_([0,0,pillW,H]);
  if (blur) blur.setFrame_([0,0,pillW,H]);
  spark.setFrame_([0,0,pillW,H]);
  try { sparkLayer.setFrame_([0,0,pillW,H]); 
    const bez = sparkPath(pillW, H); sparkLayer.setPath_(bez.CGPath()); sparkBez = bez; } catch (e) {}
  bar.setFrame_([pad, H-3, pillW-pad*2, 2]);

  let px = p.position === 'Left' ? 10 : p.position === 'Right' ? sc.w-pillW-10 : (sc.w-pillW)/2;
  pill.setFrame_([Math.round(px), pillY(p), pillW, H]);
}

function paint() {
  const p = P(), accent = rgb(p.accentHex, '3BA7FF');
  const target = Math.min(1, Math.log2(1 + Math.max(lastUp,lastDn)/1024) / 12);
  heat += (target - heat) * 0.5;

  const wantFade = p.hideIdle && heat < 0.02 ? 0.22 : 1;
  idleFade += (wantFade - idleFade) * 0.25;
  try { pill.setAlpha_(idleFade); } catch (e) {}

  const step = Math.round(heat * HEAT_STEPS);
  if (step !== heatStep) {
    heatStep = step;
    const h = step / HEAT_STEPS;
    const hot = mix(accent, WHITE, 0.6*h), textC = mix([0.92,0.94,0.98], WHITE, h);
    try {
      upArrow.setTextColor_(color(hot,1)); dnArrow.setTextColor_(color(hot,1));
      upText.setTextColor_(color(textC,1)); dnText.setTextColor_(color(textC,1));
      bar.setBackgroundColor_(color(hot, 0.5+0.5*h));
      sparkLayer.setFillColor_(cg(hot, 0.14+0.22*h));
      sparkLayer.setStrokeColor_(cg(hot, 0.6+0.4*h));
      flowDrips(p, h);
    } catch (e) {}
  }
  try { pill.layer().setShadowOpacity_(0.15+0.6*heat); } catch (e) {}
  if (p.motion !== 'Off') { try { bar.layer().setSpeed_(0.6+2.4*heat); } catch (e) {} }
}

// -------------------------------------------------------------------- status-bar flair
// We only add a layer shadow, keyed layer animations and one tagged underline.
// flair() runs again and again, so each step must be a no-op when already applied:
// re-adding an animation restarts it and it never gets past its first frames.
const GLOW = 'aura_glow', BREATH = 'aura_breath';
const classOf = v => '' + v.class().description();

// The visible text of a status-bar label, or null for any other kind of view.
const textOf = (v, cn) => /StringView|^UILabel$/.test(cn) ? '' + (v.text() || '') : null;
// "20:04", "8.04 PM", "Fri 01/01/2027"
const isTimeOrDate = t => t !== null && /\d{1,2}[:.]\d{2}|\d{1,2}[\/-]\d{1,2}/.test(t);

function glowItem(view, accent, motion) {
  const layer = view.layer();
  flairLayers.push(layer);
  if (!(layer.shadowOpacity() >= 1)) {
    layer.setShadowColor_(cg(accent, 1));
    layer.setShadowOffset_([0, 0]);
    layer.setShadowRadius_(5);
    layer.setShadowOpacity_(1);
  }
  if (motion === 'Off') return;
  const full = motion === 'Full';
  if (!layer.animationForKey_(GLOW))
    anim(layer, 'shadowOpacity', full ? 0.25 : 0.6, 1.0, 1.4, true, undefined, GLOW);
  // Items iOS has dimmed or faded out keep their own opacity.
  if (view.alpha() < 0.99) layer.removeAnimationForKey_(BREATH);
  else if (!layer.animationForKey_(BREATH))
    anim(layer, 'opacity', full ? 0.55 : 0.8, 1.0, 1.4, true, undefined, BREATH);
}

// Reads the tree below view once. Every native call is a round trip into SpringBoard,
// so the rest of the pass works on these nodes instead of asking again.
function collect(view, depth, out) {
  let hasClock = false;
  const subs = view.subviews(), n = subs ? subs.length : 0;
  for (let i = 0; i < n; i++) {
    const v = subs[i];
    if (v.tag() === UL_TAG) continue;                    // our own underline
    const cn = classOf(v), node = { v, cn, end: 0 };
    node.isClock = isTimeOrDate(textOf(v, cn));
    out.push(node);
    const inside = depth < 6 && !node.isClock && collect(v, depth + 1, out);
    node.holdsClock = inside;
    node.end = out.length;                               // index just past its descendants
    hasClock = hasClock || inside || node.isClock;
  }
  return hasClock;
}

function clockUnderline(fg, clock, accent, motion) {
  const fr = fg.convertRect_fromView_(clock.bounds(), clock);   // clock frame in fg coords
  const frame = [fr[0], fr[1] + fr[3] + 1, Math.max(10, fr[2]), 2];
  let ul = fg.viewWithTag_(UL_TAG);
  if (ul) { ul.setFrame_(frame); return; }
  ul = cls('UIView').alloc().initWithFrame_(frame);
  ul.setTag_(UL_TAG);
  ul.setUserInteractionEnabled_(false);
  ul.setBackgroundColor_(color(accent, 1));
  ul.layer().setCornerRadius_(1);
  fg.addSubview_(ul);
  if (motion !== 'Off') anim(ul.layer(), 'opacity', 0.4, 1.0, 1.4, true);
}

// Wi-Fi and mobile signal, as the real icons show them.
function readNet(nodes) {
  const net = { wifi: false, bars: -1 };
  for (const n of nodes) {
    const wifi = /wifi/i.test(n.cn);
    if ((!wifi && !/cellular/i.test(n.cn)) || n.v.isHidden()) continue;
    if (wifi) { net.wifi = true; continue; }
    try {
      const k = Number(n.v.numberOfActiveBars());
      if (k >= 0 && k <= 4) net.bars = Math.max(net.bars, k);
    } catch (e) {}                                       // not the signal view itself
  }
  return net;
}

function hideItem(view) {
  const layer = view.layer();
  flairLayers.push(layer);
  layer.removeAnimationForKey_(BREATH);
  anim(layer, 'opacity', 0, 0, LEASE, false, undefined, HIDE, 1);
}

function flairBar(fg, nodes, p, accent, capsuleOn, clockOn) {
  const clocks = nodes.filter(n => n.isClock).map(n => n.v);
  const middle = fg.bounds()[2] / 2;

  for (let i = 0; i < nodes.length; ) {
    const n = nodes[i];
    let item = n.isClock, hide = item && clockOn;
    if (!item && !n.holdsClock) {
      const b = n.v.bounds();
      item = b[2] > 2 && b[3] > 2 && b[2] < 80;          // an icon
      if (item && (capsuleOn || clockOn))
        hide = fg.convertRect_fromView_(b, n.v)[0] > middle ? capsuleOn : clockOn;
    }
    if (hide) { hideItem(n.v); i = n.end; continue; }
    if (item && p.statusBar) glowItem(n.v, accent, p.motion);
    i = item ? n.end : i + 1;                            // an item covers its children
  }
  if (!p.statusBar || clockOn) return;

  // Underline the lowest visible one, so the line sits below the date if there is one.
  let low = null, lowY = -1;
  for (const c of clocks) {
    if (c.isHidden()) continue;
    const fr = fg.convertRect_fromView_(c.bounds(), c);
    if (fr[1] + fr[3] > lowY) { low = c; lowY = fr[1] + fr[3]; }
  }
  if (low) clockUnderline(fg, low, accent, p.motion);
}

function flair() {
  const p = P();
  if (!enabled || !(p.statusBar || p.capsule || p.clock)) return;
  const accent = rgb(p.accentHex, '3BA7FF');
  const fgs = views('STUIStatusBarForegroundView'), bars = [];
  for (let i = 0; i < fgs.length; i++) {
    const nodes = [];
    try { if (!isShown(fgs[i])) continue; collect(fgs[i], 0, nodes); bars.push([fgs[i], nodes]); }
    catch (e) { if (!logged) log('status bar: ' + e); }
  }
  if (!bars.length)
    for (const c of [cap, clk]) if (c) c.layer().removeAnimationForKey_(SHOW);
  const all = [].concat(...bars.map(b => b[1])), net = readNet(all);
  let capsuleOn = false;
  try { capsuleOn = bars.length > 0 && updateCapsule(net); } catch (e) { if (!logged) log('capsule: ' + e); }

  let clockOn = false;
  try { clockOn = renewClock(bars); } catch (e) { if (!logged) log('clock: ' + e); }

  flairLayers = [];                                      // rebuilt on every pass
  for (const [fg, nodes] of bars) {
    try { flairBar(fg, nodes, p, accent, capsuleOn, clockOn); }
    catch (e) { if (!logged) log('flair: ' + e); }
  }
  if (!logged && hurry < 1) {                            // once the bar has settled
    logged = true;
    const seen = {};
    for (const n of all) seen[n.cn] = (seen[n.cn] || 0) + 1;
    log('status bar (' + (front ? 'app' : 'home') + '): ' + bars.length + ' of ' + fgs.length + ' bar(s), ' + flairLayers.length + ' item(s), ' +
        all.filter(n => n.isClock).length + ' clock/date label(s); capsule ' + (capsuleOn ? 'on ' + capSeen : 'off') +
        '; clock ' + (clockOn ? 'on ' + clkSeen : 'off') + '; notch ' + JSON.stringify(notch()) + '; classes: ' + JSON.stringify(seen));
  }
}

function clearFlair() {
  for (const l of flairLayers) {
    try {
      l.removeAnimationForKey_(GLOW); l.removeAnimationForKey_(BREATH); l.removeAnimationForKey_(HIDE);
      l.setShadowOpacity_(0);
    } catch (e) {}
  }
  flairLayers = [];
  try {
    const fgs = views('STUIStatusBarForegroundView');
    for (let i = 0; i < fgs.length; i++) {
      const ul = fgs[i].viewWithTag_(UL_TAG); if (ul) ul.removeFromSuperview();
    }
  } catch (e) {}
}

// -------------------------------------------------------------------- tick
function tick() {
  try { if (!win || !pill || !pill.window()) build(); } catch (e) { log('build: ' + e); return; }

  let got=0, sent=0;
  try { const t = traffic(); got=t[0]; sent=t[1]; } catch (e) { return; }
  const now = Date.now()/1000;
  if (!primed) { lastGot=got; lastSent=sent; lastT=now; primed=true; return; }
  const dt = Math.max(0.2, now-lastT);
  lastDn = Math.max(0,(got-lastGot))/dt;
  lastUp = Math.max(0,(sent-lastSent))/dt;
  lastGot=got; lastSent=sent; lastT=now;

  // sparkline history (track the faster direction)
  const sample = Math.max(lastUp, lastDn);
  hist.push(sample); hist.shift();
  peak = Math.max(1, peak * 0.85, ...hist);    // decaying peak, responsive

  try { upText.setText_(fmt(lastUp)); dnText.setText_(fmt(lastDn)); } catch (e) {}
  layout();
  paint();
  try { paintClock(P(), now); } catch (e) { if (!logged) log('clock: ' + e); }
  const app = frontApp();
  if (app !== front) {
    front = app; hurry = 4;
    const kind = app ? 'app' : 'home';
    if (!described.has(kind)) { described.add(kind); logged = false; }
  }
  showDrips(app === '');
  if (--flairIn <= 0 || hurry > 0) {
    flairIn = FLAIR_EVERY; hurry--;
    try { flair(); } catch (e) { log('flair: ' + e); }
  }
}

// -------------------------------------------------------------------- lifecycle
build();
every(1, tick);
onPrefs(() => {
  try { clearFlair(); } catch (e) {}
  try { if (win) win.setHidden_(true); } catch (e) {}
  win=pill=blur=spark=sparkLayer=row=upArrow=upText=dnArrow=dnText=bar=null;
  primed=false; logged=false; flairIn=0; described.clear(); front=null;
  build();
});
onSwitch(state => {
  enabled = !!state; flairIn = 0;
  try { if (win) win.setHidden_(!state); } catch (e) {}
  if (!state) { try { clearFlair(); } catch (e) {} }
});
