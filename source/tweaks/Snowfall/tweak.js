// Snowfall for jinsb
// Snow on the Lock Screen and the Home Screen, drawn with lightweight Core
// Animation shape layers (no CAEmitterLayer and no bitmap contents, so it
// stays visible and cheap through the jinsb bridge).
// Settings: where, flake shape, colour, density, speed, wind, flake size and
// whether Home Screen snow is in front of or behind the icons.
//
// This script runs inside the jinsb app (through its SpringBoard bridge), so
// the app must stay injected in the background.

const TAG = "Snowfall";
const FLAKES = { "Snowflake": "flake", "Soft Dot": "dot", "Star": "star" };
const COLOURS = {
  "White": [1, 1, 1],
  "Ice": [0.78, 0.93, 1],
  "Pink": [1, 0.79, 0.9],
  "Gold": [1, 0.88, 0.6]
};

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const num = (key, fallback, low, high) => {
  const raw = pref(key), value = Number(raw);
  return clamp(raw === null || raw === undefined || !Number.isFinite(value) ? fallback : value, low, high);
};
const read = (obj, key) => obj && obj.call("respondsToSelector:", key) ? obj.call(key) : null;
function safely(what, fn) {
  try { return fn(); }
  catch (e) { log(TAG + ":", what, String(e)); return undefined; }
}

let on = true, frontApp = null;
let current = null;                 // the mounted snow container while one is on screen
let windowRef = null, rootView = null, sceneHash = "";
let windowW = 0, windowH = 0;
let rng = 0x51f15e;

function random() {
  rng = (rng * 1664525 + 1013904223) >>> 0;
  return rng / 4294967296;
}

// ---------------- flake geometry ----------------
// A few shared paths per shape and size, so a screen of flakes only sends a
// handful of UIBezierPath calls across the jinsb bridge instead of one set
// of calls for every flake.
const PATH_BUCKETS = 6;

function flakePath(r, offset) {
  const curve = cls("UIBezierPath").bezierPath();
  for (let i = 0; i < 3; i++) {
    const a = i * Math.PI / 3, dx = Math.cos(a) * r, dy = Math.sin(a) * r;
    curve.moveToPoint_([offset - dx, offset - dy]);
    curve.addLineToPoint_([offset + dx, offset + dy]);
  }
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3;
    const bx = Math.cos(a) * r * 0.56, by = Math.sin(a) * r * 0.56;
    for (const side of [-1, 1]) {
      const ba = a + side * Math.PI / 3;
      curve.moveToPoint_([offset + bx, offset + by]);
      curve.addLineToPoint_([offset + bx + Math.cos(ba) * r * 0.4, offset + by + Math.sin(ba) * r * 0.4]);
    }
  }
  return curve;
}

function starPath(r, offset) {
  const curve = cls("UIBezierPath").bezierPath();
  const inner = r * 0.48;
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 === 0 ? r : inner;
    const p = [offset + Math.cos(a) * rr, offset + Math.sin(a) * rr];
    if (i === 0) curve.moveToPoint_(p); else curve.addLineToPoint_(p);
  }
  curve.closePath();
  return curve;
}

function flakePaths(shape, size) {
  const buckets = [];
  for (let i = 0; i < PATH_BUCKETS; i++) {
    const r = (2.6 + (i + 0.5) / PATH_BUCKETS * 3.4) * size;
    if (shape === "dot") {
      const rr = r * 0.66;
      buckets.push({ r, rr, path: null, width: 0 });
      continue;
    }
    const pad = shape === "star" ? Math.max(1, r * 0.14) : Math.max(1, r * 0.25);
    const half = (shape === "star" ? r * 1.08 : r) + pad;
    const curve = shape === "star" ? starPath(r * 1.08, half) : flakePath(r, half);
    buckets.push({
      r, half, curve,
      path: curve.CGPath(),
      width: shape === "star" ? Math.max(0.3, r * 0.1) : Math.max(0.7, r * 0.17)
    });
  }
  return buckets;
}

function flakeLayer(shape, cgColor, bucket) {
  const layer = cls("CAShapeLayer").layer();
  if (shape === "dot") {
    const rr = bucket.rr;
    layer.setBounds_([0, 0, rr * 2, rr * 2]);
    layer.setCornerRadius_(rr);
    layer.setBackgroundColor_(cgColor);
    return layer;
  }
  const size = bucket.half * 2;
  layer.setBounds_([0, 0, size, size]);
  layer.setPath_(bucket.path);
  if (shape === "star") {
    layer.setFillColor_(cgColor);
    layer.setStrokeColor_(cgColor);
    layer.setLineWidth_(bucket.width);
    layer.setLineJoin_("round");
  } else {
    layer.setFillColor_(null);
    layer.setStrokeColor_(cgColor);
    layer.setLineWidth_(bucket.width);
    layer.setLineCap_("round");
    layer.setLineJoin_("round");
  }
  return layer;
}

function loop(layer, keyPath, values, times, duration, offset) {
  const motion = cls("CAKeyframeAnimation").animationWithKeyPath_(keyPath);
  motion.setDuration_(duration);
  motion.setKeyTimes_(times);
  motion.setValues_(values);
  motion.setRepeatCount_(1e9);
  motion.setTimeOffset_(offset);
  motion.setRemovedOnCompletion_(false);
  layer.addAnimation_forKey_(motion, keyPath);
}

// ---------------- one snow container ----------------
function snowContainer(w, h) {
  const container = cls("CALayer").layer();
  container.setFrame_([0, 0, w, h]);
  container.setMasksToBounds_(true);

  const shape = FLAKES[String(pref("flake") || "Snowflake")] || "flake";
  const rgb = COLOURS[String(pref("colour") || "White")] || COLOURS.White;
  const color = cls("UIColor").colorWithRed_green_blue_alpha_(rgb[0], rgb[1], rgb[2], 1);
  const cgColor = color.CGColor();
  const speed = num("speed", 100, 25, 250) / 100;
  const wind = num("wind", 0, -100, 100) / 100;
  const size = num("size", 100, 25, 200) / 100;
  const count = Math.round(clamp(num("rate", 20, 4, 60) * 3, 12, 150));
  const margin = clamp(Math.max(w, h) * 0.06, 24, 56);
  const travel = h + margin * 2;
  const fallSpeed = 95 * speed;                 // points per second
  const fallTime = clamp(travel / fallSpeed, 1.2, 60);
  const buckets = flakePaths(shape, size);

  rng = 0x51f15e;
  for (let i = 0; i < count; i++) {
    const bucket = buckets[Math.min(PATH_BUCKETS - 1, Math.floor(random() * PATH_BUCKETS))];
    const r = bucket.r;
    const layer = flakeLayer(shape, cgColor, bucket);
    const dur = clamp(fallTime * (0.88 + random() * 0.24), 1.2, 65);
    const phase = random();
    const offset = phase * dur;
    const midX = -margin + random() * (w + margin * 2);
    const drift = wind * h * 0.85 * (0.75 + random() * 0.5);
    const startX = midX - drift * 0.5;
    const endX = midX + drift * 0.5;
    const sway = (random() * 2 - 1) * (7 + r * 2.4);
    const startY = -margin - r;
    const endY = h + margin + r;

    layer.setPosition_([startX, startY]);
    loop(layer, "position.y", [startY, endY], [0, 1], dur, offset);
    loop(layer, "position.x", [startX, midX + sway, endX], [0, 0.5, 1], dur, offset);

    const alpha = 0.55 + random() * 0.45;
    loop(layer, "opacity", [0, alpha, alpha * 0.88, 0], [0, 0.1, 0.9, 1], dur, offset);

    if (shape !== "dot") {
      const spinTime = dur * (0.75 + random() * 1.25);
      const direction = random() < 0.5 ? -1 : 1;
      loop(layer, "transform.rotation.z", [0, direction * Math.PI * 2], [0, 1],
        spinTime, random() * spinTime);
    }
    container.addSublayer_(layer);
  }
  return container;
}

function removeCurrent() {
  if (!current) return;
  const layer = current.layer;
  current = null;
  safely("unmount", () => layer.call("removeFromSuperlayer"));
}

function hideWindow() {
  if (windowRef) safely("hide window", () => windowRef.setHidden_(true));
}

// ---------------- display / scene ----------------
function sceneInfo() {
  return safely("scene", () => {
    const app = cls("UIApplication").sharedApplication();
    if (!app) return null;
    const scene = read(app, "embeddedDisplayWindowScene") ||
      read(read(app, "windowSceneManager"), "embeddedDisplayWindowScene");
    if (!scene) return null;
    const b = scene.coordinateSpace().bounds();
    return { scene, hash: String(scene.hash()), rect: [b[0], b[1], b[2], b[3]], w: b[2], h: b[3] };
  }) || null;
}

function ensureWindow(info) {
  if (!windowRef || sceneHash !== info.hash) {
    removeCurrent();
    if (windowRef) safely("old window", () => windowRef.setHidden_(true));
    windowRef = null; rootView = null; sceneHash = info.hash; windowW = 0; windowH = 0;

    const win = cls("UIWindow").alloc().initWithWindowScene_(info.scene);
    win.setUserInteractionEnabled_(false);
    win.setBackgroundColor_(cls("UIColor").clearColor());
    win.setWindowLevel_(100000);
    win.setFrame_(info.rect);
    const root = cls("UIView").alloc().initWithFrame_(info.rect);
    root.setUserInteractionEnabled_(false);
    root.setBackgroundColor_(cls("UIColor").clearColor());
    win.addSubview_(root);
    whenGone(win, "setHidden:", 1);
    windowRef = win; rootView = root;
  } else if (windowW !== info.w || windowH !== info.h) {
    safely("resize window", () => {
      windowRef.setFrame_(info.rect);
      rootView.setFrame_(info.rect);
    });
  }
  windowW = info.w; windowH = info.h;
  return rootView;
}

function homeHost() {
  const v = safely("root view", () => views("SBRootFolderView"));
  return v && v.length ? v[0] : null;
}

function clockLocked() {
  return safely("lock state", () => {
    const c = cls("SBLockScreenManager");
    if (!c) return false;
    const manager = read(c, "sharedInstance") || read(c, "sharedInstanceForMainDisplay");
    return !!(manager && read(manager, "isUILocked"));
  }) || false;
}

function layerSig(mode, w, h) {
  return [
    mode, pref("flake"), pref("colour"), pref("rate"), pref("speed"),
    pref("wind"), pref("size"), Math.round(w), Math.round(h)
  ].join("|");
}

// ---------------- mount / sync ----------------
function sync() {
  if (!on) { removeCurrent(); hideWindow(); return; }
  const where = String(pref("where") || "Both");
  const isLocked = clockLocked();

  let kind = null;
  if (isLocked) {
    if (where !== "Home Screen") kind = "lock";
  } else if (!frontApp) {
    if (where !== "Lock Screen") kind = "home";
  }
  if (!kind) {
    hideWindow();
    if (current && current.mode === "host") removeCurrent();
    return;
  }

  const behind = kind === "home" && !pref("front");
  const mode = behind ? "host" : "window";
  let target = null, w = 0, h = 0, hostHash = "", root = null, host = null;

  if (mode === "host") {
    host = homeHost();
    if (!host) { hideWindow(); return; }
    const b = safely("host bounds", () => host.bounds()) || [0, 0, 0, 0];
    w = b[2]; h = b[3];
    if (!(w > 0 && h > 0)) return;
    hostHash = safely("host hash", () => String(host.hash())) || "";
    hideWindow();
  } else {
    const info = sceneInfo();
    if (!info) { hideWindow(); return; }
    root = safely("window", () => ensureWindow(info));
    if (!root) { hideWindow(); return; }
    w = info.w; h = info.h;
    hostHash = sceneHash;
    if (!(w > 0 && h > 0)) { hideWindow(); return; }
  }

  const sig = layerSig(mode, w, h);
  const same = current && current.mode === mode && current.hostHash === hostHash && current.sig === sig;
  if (!same) {
    removeCurrent();
    const container = safely("snow layers", () => snowContainer(w, h));
    if (!container) return;
    if (mode === "host") {
      container.setZPosition_(-100);
      safely("host attach", () => host.layer().call("insertSublayer:atIndex:", container, 0));
      current = { mode, host, hostHash, sig, layer: container };
    } else {
      container.setZPosition_(10);
      safely("window attach", () => root.layer().addSublayer_(container));
      current = { mode, host: null, hostHash, sig, layer: container };
    }
  }
  if (mode === "window" && windowRef) safely("show window", () => windowRef.setHidden_(false));
}

// ---------------- hooks and timers ----------------
hook("SpringBoard", "frontDisplayDidChange:", (self, orig, display) => {
  try { orig(display); } catch (e) {}
  try {
    const has = display && display.call("respondsToSelector:", "bundleIdentifier");
    frontApp = has ? String(display.call("bundleIdentifier")) : null;
    sync();
  } catch (e) { log(TAG + ":", String(e)); }
});

hook("CSMainPageContentViewController", "viewDidAppear:", (self, orig, animated) => {
  try { orig(animated); } catch (e) {}
  try { sync(); } catch (e) { log(TAG + ":", String(e)); }
});

hook("CSMainPageContentViewController", "viewWillDisappear:", (self, orig, animated) => {
  try { orig(animated); } catch (e) {}
  try { sync(); } catch (e) { log(TAG + ":", String(e)); }
});

// Settings changed in the app: rebuild on the next pass.
onPrefs(() => {
  if (current) current.sig = "";
  sync();
});

onSwitch(value => {
  on = !!value;
  if (!on) { removeCurrent(); hideWindow(); }
  else sync();
});

after(1, sync);
every(0.5, sync);
