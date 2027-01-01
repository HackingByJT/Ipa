// AuraHUD — a modern, animated network HUD for the top of the screen.
//
// Runs inside SpringBoard as a jinsb script tweak. Three parts:
//   1) a floating "pill" with the live up/down speed, now with a LIVE SPARKLINE
//      of recent throughput behind the text;
//   2) gentle, synchronised "breathing"/glow on the real status-bar items
//      (battery, Wi-Fi, signal, clock) — non-destructive layer animations;
//   3) a thin animated accent underline under the clock on the left.
//
// Engine notes (resident.js): ObjC selectors become JS names with ':' -> '_',
// e.g. [v setFrame:r] -> v.setFrame_(r). A CGRect is a flat array [x,y,w,h];
// a CGPoint is [x,y]. views("Cls") returns every live view of that class across
// all windows (internal ones too). Objects stay alive while a JS var holds them.

// -------------------------------------------------------------------- preferences
const P = () => ({
  position:  pref('position') || 'Center',
  offsetY:   Number(pref('offsetY') ?? 8),
  size:      Number(pref('size') ?? 11),
  accentHex: pref('accent') || '3BA7FF',
  glass:     pref('glass') !== false,
  motion:    pref('motion') || 'Full',
  hideIdle:  pref('hideIdle') === true,
  sparkline: pref('sparkline') !== false,
  statusBar: pref('statusBar') !== false,      // animate the real status bar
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
const color = (c, a) => UIColor().colorWithRed_green_blue_alpha_(c[0], c[1], c[2], a === undefined ? 1 : a);
const cg = (c, a) => color(c, a).CGColor();
const mix = (a, b, t) => [a[0] + (b[0]-a[0])*t, a[1] + (b[1]-a[1])*t, a[2] + (b[2]-a[2])*t];

function fmt(bps) {
  const u = ['B','KB','MB','GB']; let i = 0, v = bps;
  while (v >= 1024 && i < u.length-1) { v /= 1024; i++; }
  const s = v >= 100 ? Math.round(v).toString() : v >= 10 ? v.toFixed(0) : v.toFixed(1);
  return s + ' ' + u[i] + '/s';
}

function anim(layer, key, from, to, dur, rev, begin) {
  try {
    const a = cls('CABasicAnimation').animationWithKeyPath_(key);
    a.setFromValue_(num(from)); a.setToValue_(num(to));
    a.setDuration_(dur); a.setAutoreverses_(!!rev); a.setRepeatCount_(1e9);
    if (begin !== undefined) a.setBeginTime_(begin);
    a.setTimingFunction_(cls('CAMediaTimingFunction').functionWithName_('easeInEaseOut'));
    layer.addAnimation_forKey_(a, key);
  } catch (e) { log('anim ' + key + ': ' + e); }
}

// -------------------------------------------------------------------- state
let win=null, pill=null, blur=null, spark=null, sparkLayer=null, row=null,
    upArrow=null, upText=null, dnArrow=null, dnText=null, bar=null;
let lastGot=0, lastSent=0, lastT=0, primed=false;
let lastUp=0, lastDn=0, heat=0, idleFade=1;
const HIST = 48; const hist = new Array(HIST).fill(0); let peak = 1;
let flairLayers = [];        // status-bar layers we animated, for cleanup
let logged = false;          // one-time class-tree discovery log

function screen() { const b = cls('UIScreen').mainScreen().bounds(); return { w: b[2], h: b[3] }; }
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
  const H = Math.max(22, p.size + 12);

  win = cls('UIWindow').alloc().initWithFrame_([0, 0, sc.w, p.offsetY + H + 14]);
  const scene = someScene(); if (scene) win.setWindowScene_(scene);
  win.setWindowLevel_(10600);
  win.setBackgroundColor_(UIColor().clearColor());
  win.setUserInteractionEnabled_(false);
  try { win.setHidden_(false); } catch (e) {}

  pill = cls('UIView').alloc().initWithFrame_([0, p.offsetY, 160, H]);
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
  if (!blur) pill.setBackgroundColor_(color([0,0,0], 0.55));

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
  pill.layer().setShadowRadius_(7);
  pill.layer().setShadowOpacity_(0.0);

  row = cls('UIView').alloc().initWithFrame_([0,0,160,H]);
  row.setUserInteractionEnabled_(false);
  upArrow = label('\u2191', p.size, accent, true);
  upText  = label('0 KB/s', p.size, WHITE, false);
  dnArrow = label('\u2193', p.size, accent, true);
  dnText  = label('0 KB/s', p.size, WHITE, false);
  [upArrow, upText, dnArrow, dnText].forEach(l => row.addSubview_(l));
  pill.addSubview_(row);

  bar = cls('UIView').alloc().initWithFrame_([0, H-3, 160, 2]);
  bar.setBackgroundColor_(color(accent, 0.9));
  bar.layer().setCornerRadius_(1);
  bar.setUserInteractionEnabled_(false);
  pill.addSubview_(bar);

  win.addSubview_(pill);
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
  const H = pill.bounds()[3], pad = 9, gap = 4, colGap = 12;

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
  try { sparkLayer.setFrame_([0,0,pillW,H]); sparkLayer.setPath_(sparkPath(pillW, H).CGPath()); } catch (e) {}
  bar.setFrame_([pad, H-3, pillW-pad*2, 2]);

  let px = p.position === 'Left' ? 10 : p.position === 'Right' ? sc.w-pillW-10 : (sc.w-pillW)/2;
  pill.setFrame_([Math.round(px), p.offsetY, pillW, H]);
}

function paint() {
  const p = P(), accent = rgb(p.accentHex, '3BA7FF');
  const target = Math.min(1, Math.log2(1 + Math.max(lastUp,lastDn)/1024) / 12);
  heat += (target - heat) * 0.5;

  const wantFade = p.hideIdle && heat < 0.02 ? 0.22 : 1;
  idleFade += (wantFade - idleFade) * 0.25;
  try { pill.setAlpha_(idleFade); } catch (e) {}

  const hot = mix(accent, WHITE, 0.6*heat);
  const textC = mix([0.92,0.94,0.98], WHITE, heat);
  try {
    upArrow.setTextColor_(color(hot,1)); dnArrow.setTextColor_(color(hot,1));
    upText.setTextColor_(color(textC,1)); dnText.setTextColor_(color(textC,1));
    bar.setBackgroundColor_(color(hot, 0.5+0.5*heat));
    sparkLayer.setFillColor_(cg(hot, 0.14+0.22*heat));
    sparkLayer.setStrokeColor_(cg(hot, 0.6+0.4*heat));
  } catch (e) {}
  try { pill.layer().setShadowOpacity_(0.15+0.6*heat); } catch (e) {}
  if (p.motion !== 'Off') { try { bar.layer().setSpeed_(0.6+2.4*heat); } catch (e) {} }
}

// -------------------------------------------------------------------- status-bar flair
// Non-destructive: we only add keyed layer animations (and one tagged underline),
// and we reattach them if iOS rebuilds the bar. Nothing of iOS is changed.
function isStringView(v) { try { return ('' + v.class().description()).indexOf('StringView') >= 0; } catch (e) { return false; } }

function breatheItem(layer) {
  try { if (layer.animationForKey_('aura_breath')) return; } catch (e) {}
  anim(layer, 'opacity', 0.84, 1.0, 1.9, true, 0);     // begin 0 => all in sync
  flairLayers.push(layer);
}

function walk(view, depth, fn) {
  if (depth > 6) return;
  let subs; try { subs = view.subviews(); } catch (e) { return; }
  const n = subs ? subs.length : 0;
  for (let i = 0; i < n; i++) { const c = subs[i]; fn(c, depth); walk(c, depth+1, fn); }
}

function clockUnderline(fg, clock, accent) {
  try {
    let ul = fg.viewWithTag_(UL_TAG);
    const fr = fg.convertRect_fromView_(clock.bounds(), clock);   // clock frame in fg coords
    const w = Math.max(10, fr[2]), h = 2;
    const x = fr[0], y = fr[1] + fr[3] - 1;
    if (!ul) {
      ul = cls('UIView').alloc().initWithFrame_([x, y, w, h]);
      ul.setTag_(UL_TAG);
      ul.setUserInteractionEnabled_(false);
      ul.layer().setCornerRadius_(1);
      ul.layer().setMasksToBounds_(true);
      const g = cls('CAGradientLayer').alloc().init();
      g.setFrame_([0,0,w,h]);
      g.setStartPoint_([0,0.5]); g.setEndPoint_([1,0.5]);
      g.setColors_([cg(accent,0.0), cg(accent,0.95), cg(accent,0.0)]);
      ul.layer().addSublayer_(g);
      fg.addSubview_(ul);
      // a bright band sweeps left<->right, plus a soft opacity pulse: a living shimmer
      anim(g, 'position.x', w/2 - w*0.28, w/2 + w*0.28, 1.7, true, 0);
      anim(ul.layer(), 'opacity', 0.45, 1.0, 1.4, true, 0);
      ul.__g = g;
    }
    ul.setFrame_([x, y, w, h]);
    if (ul.__g) ul.__g.setFrame_([0,0,w,h]);
  } catch (e) { log('underline: ' + e); }
}

function flair() {
  const p = P();
  if (!p.statusBar) { return; }
  const accent = rgb(p.accentHex, '3BA7FF');
  let fgs; try { fgs = views('STUIStatusBarForegroundView'); } catch (e) { return; }
  if (!fgs || !fgs.length) return;

  const seen = {};
  for (let i = 0; i < fgs.length; i++) {
    const fg = fgs[i];
    let clock = null;
    walk(fg, 0, (v, d) => {
      try {
        const cn = '' + v.class().description();
        if (!logged) seen[cn] = (seen[cn]||0) + 1;
        if (v.tag && v.tag() === UL_TAG) return;            // our own underline
        if (cn.indexOf('StringView') >= 0) { if (!clock) clock = v; return; }
        const b = v.bounds();
        if (b[2] > 2 && b[3] > 2 && b[2] < 80) breatheItem(v.layer());  // icon-sized items
      } catch (e) {}
    });
    if (clock) clockUnderline(fg, clock, accent);
  }
  if (!logged) { logged = true; log('status-bar classes: ' + JSON.stringify(seen)); }
}

function clearFlair() {
  for (const l of flairLayers) { try { l.removeAnimationForKey_('aura_breath'); } catch (e) {} }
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
  try { flair(); } catch (e) { log('flair: ' + e); }
}

// -------------------------------------------------------------------- lifecycle
build();
every(1, tick);
onPrefs(() => {
  try { clearFlair(); } catch (e) {}
  try { if (win) win.setHidden_(true); } catch (e) {}
  win=pill=blur=spark=sparkLayer=row=upArrow=upText=dnArrow=dnText=bar=null;
  primed=false; logged=false;
  build();
});
onSwitch(state => {
  try { if (win) win.setHidden_(!state); } catch (e) {}
  if (!state) { try { clearFlair(); } catch (e) {} }
});
