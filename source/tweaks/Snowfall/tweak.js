// Snowfall for jinsb
// Atmospheric, depth-layered snow on the Lock Screen and Home Screen.
//
// Mounts dedicated pass-through UIViews directly inside native SpringBoard
// hosts instead of a floating UIWindow:
//   - Lock Screen: CSCoverSheetView (inside the secure SBCoverSheetWindow, so
//     snow renders while locked and glides naturally with the Cover Sheet).
//   - Home Screen: SBRootFolderView (inside SBHomeScreenWindow, strictly below
//     all app windows, Control Center and App Switcher so snow can never appear
//     on top of apps, and cleanly behind or in front of icons and the dock).
//
// Flakes are drawn with Retina-sharp Core Animation CAShapeLayers sharing a
// small cached set of UIBezierPath / CGPath buckets, built atomically inside a
// detached container layer so all animations lock to the exact same beginTime.
//
// This script runs inside the jinsb app (through its SpringBoard bridge), so
// the app must stay injected in the background.

const TAG = "Snowfall";
const LOCK_TAG = 934591;
const HOME_TAG = 934592;

const FLAKES = { "Snowflake": "flake", "Soft Dot": "dot", "Star": "star" };
// Near and distant depth tints per colour choice for atmospheric perspective.
const COLOURS = {
  "White": { near: [1.0, 1.0, 1.0], far: [0.91, 0.96, 1.0] },
  "Ice":   { near: [0.78, 0.94, 1.0], far: [0.62, 0.85, 1.0] },
  "Pink":  { near: [1.0, 0.80, 0.91], far: [0.95, 0.69, 0.86] },
  "Gold":  { near: [1.0, 0.89, 0.62], far: [0.95, 0.79, 0.46] }
};

// 6 shared path buckets covering the 3 atmospheric depth bands:
//   buckets 0-1: far (distant delicate specks)
//   buckets 2-3: mid (medium drifting flakes)
//   buckets 4-5: near (lush foreground flakes)
const PATH_BUCKETS = 6;
const BUCKET_RADII = [1.9, 2.5, 3.3, 4.3, 5.4, 6.6];
const SWAY_STEPS = 8;
const SWAY_TIMES = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1];
const GOLDEN = 0.6180339887498949;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const round1 = v => Math.round(v * 10) / 10;

function prefValue(key, fallback) {
  try {
    if (typeof pref === "function") {
      const value = pref(key);
      if (value !== undefined && value !== null) return value;
    }
  } catch (e) {}
  return fallback;
}

const num = (key, fallback, low, high) => {
  const raw = prefValue(key, fallback);
  const value = Number(raw);
  return clamp(!Number.isFinite(value) ? fallback : value, low, high);
};

function boolPref(key, fallback) {
  const v = prefValue(key, fallback);
  if (v === false || v === 0 || v === "0" || v === "false" || v === "") return false;
  return !!v;
}

function supports(obj, sel) {
  if (!obj) return false;
  try {
    if (typeof obj.call === "function") return !!obj.call("respondsToSelector:", sel);
    if (typeof obj.respondsToSelector_ === "function") return !!obj.respondsToSelector_(sel);
  } catch (e) {}
  return false;
}

function read(obj, sel) {
  if (!supports(obj, sel)) return null;
  try { return obj.call(sel); } catch (e) { return null; }
}

function safely(what, fn) {
  try { return fn(); }
  catch (e) { log(TAG + ":", what, String(e)); return undefined; }
}

function displayScale() {
  if (typeof device === "object" && device && Number(device.scale) > 0) return Number(device.scale);
  const s = safely("screen scale", () => read(cls("UIScreen").mainScreen(), "scale"));
  return s && Number(s) > 0 ? Number(s) : 3;
}

// ---------------- state ----------------
let on = true;
let generation = 0;                 // invalidates queued debounced / staggered work
let prefToken = 0;
let lastVisualSig = "";
let assetCache = null;              // cached CGPaths + CGColors shared by lock & home
let coverSheetRef = null;
let coverSheetMethods = null;

// Independently mounted surfaces: { host, hostHash, box, container, sig, front }
const mounted = { lock: null, home: null };

// ---------------- deterministic PRNG ----------------
let rng = 0x51f15e;
function seedRng(seed) { rng = (seed >>> 0) || 1; }
function random() {
  rng = (rng * 1664525 + 1013904223) >>> 0;
  return rng / 4294967296;
}

// ---------------- cached flake geometry & colours ----------------
// Paths and colours are created once per (shape, colour, size) combination and
// reused across both Lock Screen and Home Screen, as well as across density,
// speed and wind adjustments.
function circlePath(r, cx, cy) {
  const k = r * 0.55228475;
  const curve = cls("UIBezierPath").bezierPath();
  curve.moveToPoint_([cx, cy - r]);
  curve.addCurveToPoint_controlPoint1_controlPoint2_([cx + r, cy], [cx + k, cy - r], [cx + r, cy - k]);
  curve.addCurveToPoint_controlPoint1_controlPoint2_([cx, cy + r], [cx + r, cy + k], [cx + k, cy + r]);
  curve.addCurveToPoint_controlPoint1_controlPoint2_([cx - r, cy], [cx - k, cy + r], [cx - r, cy + k]);
  curve.addCurveToPoint_controlPoint1_controlPoint2_([cx, cy - r], [cx - r, cy - k], [cx - k, cy - r]);
  curve.closePath();
  return curve;
}

function simpleCrystalPath(r, offset) {
  const curve = cls("UIBezierPath").bezierPath();
  for (let i = 0; i < 3; i++) {
    const a = i * Math.PI / 3;
    const dx = Math.cos(a) * r, dy = Math.sin(a) * r;
    curve.moveToPoint_([offset - dx, offset - dy]);
    curve.addLineToPoint_([offset + dx, offset + dy]);
  }
  return curve;
}

function crystalPath(r, offset) {
  const curve = simpleCrystalPath(r, offset);
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3;
    const bx = Math.cos(a) * r * 0.56;
    const by = Math.sin(a) * r * 0.56;
    const arm = r * 0.38;
    for (const side of [-1, 1]) {
      const ba = a + side * Math.PI / 3;
      curve.moveToPoint_([offset + bx, offset + by]);
      curve.addLineToPoint_([offset + bx + Math.cos(ba) * arm, offset + by + Math.sin(ba) * arm]);
    }
  }
  return curve;
}

function starPath(r, offset) {
  const curve = cls("UIBezierPath").bezierPath();
  const inner = r * 0.44;
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + i * Math.PI / 5;
    const rr = i % 2 === 0 ? r : inner;
    const p = [offset + Math.cos(a) * rr, offset + Math.sin(a) * rr];
    if (i === 0) curve.moveToPoint_(p);
    else curve.addLineToPoint_(p);
  }
  curve.closePath();
  return curve;
}

function ensureAssets(shape, colourName, size) {
  const key = [shape, colourName, Math.round(size * 100)].join("|");
  if (assetCache && assetCache.key === key) return assetCache;

  const palette = COLOURS[colourName] || COLOURS.White;
  const UIColor = cls("UIColor");
  const nearUI = UIColor.colorWithRed_green_blue_alpha_(palette.near[0], palette.near[1], palette.near[2], 1);
  const farUI = UIColor.colorWithRed_green_blue_alpha_(palette.far[0], palette.far[1], palette.far[2], 1);
  const haloUI = UIColor.colorWithRed_green_blue_alpha_(palette.near[0], palette.near[1], palette.near[2], 0.30);
  const farHaloUI = UIColor.colorWithRed_green_blue_alpha_(palette.far[0], palette.far[1], palette.far[2], 0.26);

  const buckets = [];
  for (let i = 0; i < PATH_BUCKETS; i++) {
    const r = BUCKET_RADII[i] * size;
    const isFar = i < 2;
    const isNear = i >= 4;
    if (shape === "dot") {
      const coreR = r * 0.62;
      const haloW = r * (isNear ? 0.72 : 0.56);
      const half = coreR + haloW * 0.6 + 1;
      const curve = circlePath(coreR, half, half);
      buckets.push({ r, half, curve, path: curve.CGPath(), width: haloW, isFar, isNear });
    } else if (shape === "star") {
      const outer = r * 1.06;
      const width = Math.max(0.55, r * 0.20);
      const half = outer + width + 1;
      const curve = starPath(outer, half);
      buckets.push({ r, half, curve, path: curve.CGPath(), width, isFar, isNear });
    } else {
      const width = isFar ? Math.max(0.65, r * 0.24) : Math.max(0.75, r * 0.17);
      const half = r + width + 1;
      const curve = isFar ? simpleCrystalPath(r, half) : crystalPath(r, half);
      buckets.push({ r, half, curve, path: curve.CGPath(), width, isFar, isNear });
    }
  }

  assetCache = {
    key,
    // Retain UIColor and UIBezierPath objects so ARC keeps CGColor/CGPath alive.
    colors: [nearUI, farUI, haloUI, farHaloUI],
    nearCG: nearUI.CGColor(),
    farCG: farUI.CGColor(),
    haloCG: haloUI.CGColor(),
    farHaloCG: farHaloUI.CGColor(),
    buckets
  };
  return assetCache;
}

function makeFlakeLayer(shape, assets, bucket, scale, opacity) {
  const layer = cls("CAShapeLayer").layer();
  const dim = bucket.half * 2;
  layer.setBounds_([0, 0, dim, dim]);
  layer.setPath_(bucket.path);
  try { layer.setContentsScale_(scale); } catch (e) {}
  layer.setOpacity_(opacity);

  const mainCG = bucket.isFar ? assets.farCG : assets.nearCG;
  const haloCG = bucket.isFar ? assets.farHaloCG : assets.haloCG;

  if (shape === "dot") {
    layer.setFillColor_(mainCG);
    layer.setStrokeColor_(haloCG);
    layer.setLineWidth_(bucket.width);
  } else if (shape === "star") {
    layer.setFillColor_(mainCG);
    layer.setStrokeColor_(haloCG);
    layer.setLineWidth_(bucket.width);
    layer.setLineJoin_("round");
  } else {
    layer.setFillColor_(null);
    layer.setStrokeColor_(mainCG);
    layer.setLineWidth_(bucket.width);
    layer.setLineCap_("round");
    layer.setLineJoin_("round");
  }
  return layer;
}

function addLoop(layer, keyPath, values, times, duration, offset) {
  const motion = cls("CAKeyframeAnimation").animationWithKeyPath_(keyPath);
  motion.setDuration_(duration);
  motion.setKeyTimes_(times);
  motion.setValues_(values);
  motion.setRepeatCount_(1e9);
  motion.setTimeOffset_(offset);
  motion.setRemovedOnCompletion_(false);
  try { motion.setFillMode_("both"); } catch (e) {}
  layer.addAnimation_forKey_(motion, keyPath);
}

// ---------------- depth-layered snow container ----------------
function flakeCountFor(rate, windAbs) {
  // Smooth continuous density curve across the full 4..60 slider range,
  // with gentle wind compensation so angled snow fills the whole display.
  const t = clamp((rate - 4) / 56, 0, 1);
  const base = 14 + Math.pow(t, 0.85) * 82;
  const windBoost = 1 + windAbs * 0.25;
  return Math.round(clamp(base * windBoost, 14, 110));
}

function snowContainer(w, h, seed) {
  const container = cls("CALayer").layer();
  container.setFrame_([0, 0, w, h]);
  container.setMasksToBounds_(true);
  try { container.setAllowsGroupOpacity_(false); } catch (e) {}

  const shape = FLAKES[String(prefValue("flake", "Snowflake"))] || "flake";
  const colourName = String(prefValue("colour", "White"));
  const rate = num("rate", 20, 4, 60);
  const speed = num("speed", 100, 25, 250) / 100;
  const wind = num("wind", 0, -100, 100) / 100;
  const size = num("size", 100, 25, 200) / 100;

  const assets = ensureAssets(shape, colourName, size);
  const scale = displayScale();
  const count = flakeCountFor(rate, Math.abs(wind));

  // Stratified depth counts: 40% far, 38% mid, 22% near.
  // Built far -> mid -> near so foreground flakes naturally layer on top.
  const farCount = Math.round(count * 0.40);
  const midCount = Math.round(count * 0.38);
  const nearCount = Math.max(1, count - farCount - midCount);
  const bands = [
    { n: farCount,  buckets: [0, 1], speedMin: 42,  speedMax: 62,  opMin: 0.26, opMax: 0.44, swayMin: 6,  swayMax: 12, windMul: 0.65, spin: false },
    { n: midCount,  buckets: [2, 3], speedMin: 72,  speedMax: 102, opMin: 0.50, opMax: 0.72, swayMin: 12, swayMax: 22, windMul: 1.00, spin: true  },
    { n: nearCount, buckets: [4, 5], speedMin: 112, speedMax: 150, opMin: 0.74, opMax: 0.94, swayMin: 18, swayMax: 32, windMul: 1.30, spin: true  }
  ];

  seedRng(seed);
  let index = 0;

  for (let b = 0; b < bands.length; b++) {
    const band = bands[b];
    for (let j = 0; j < band.n; j++) {
      const bucketIdx = band.buckets[j % band.buckets.length];
      const bucket = assets.buckets[bucketIdx];

      // Vertical bounds start and finish strictly outside the clipped viewport
      // so wraps are 100% invisible without mid-screen fade-in/out popping.
      const padY = Math.max(18, bucket.half * 1.6 + 8);
      const startY = round1(-padY);
      const endY = round1(h + padY);
      const travel = endY - startY;

      const fallSpeed = (band.speedMin + random() * (band.speedMax - band.speedMin)) * speed;
      const dur = clamp(travel / fallSpeed, 1.4, 70);

      // Stratified initial phase per depth band prevents clumping on frame 1.
      const phase = ((j + 0.15 + random() * 0.7) / band.n) % 1;
      const offset = phase * dur;

      const opacity = band.opMin + random() * (band.opMax - band.opMin);
      const layer = makeFlakeLayer(shape, assets, bucket, scale, opacity);

      // Wind drift + zero-dead-corner horizontal spawn range using a
      // golden-ratio low-discrepancy lane + jitter so every corner stays even.
      const drift = wind * h * 0.62 * band.windMul * (0.85 + random() * 0.30);
      const swayAmp = band.swayMin + random() * (band.swayMax - band.swayMin);
      const swayMargin = swayAmp + bucket.half + 8;
      const minStartX = -swayMargin - Math.max(0, drift);
      const maxStartX = w + swayMargin - Math.min(0, drift);
      const lane = (((index + 1) * GOLDEN) + random() * 0.12) % 1;
      const startX = minStartX + lane * (maxStartX - minStartX);

      const cycles = random() < 0.55 ? 1 : 2;
      const swayPhase = random() * Math.PI * 2;
      const xVals = [];
      for (let k = 0; k <= SWAY_STEPS; k++) {
        const u = k / SWAY_STEPS;
        const primary = Math.sin(u * Math.PI * 2 * cycles + swayPhase) * swayAmp;
        const gust = Math.sin(u * Math.PI * 4 * cycles + swayPhase * 1.7) * swayAmp * 0.22;
        xVals.push(round1(startX + drift * u + primary + gust));
      }

      layer.setPosition_([xVals[0], startY]);
      addLoop(layer, "position.y", [startY, endY], [0, 1], dur, offset);
      addLoop(layer, "position.x", xVals, SWAY_TIMES, dur, offset);

      if (shape !== "dot" && band.spin) {
        const spinDur = dur * (0.7 + random() * 0.9);
        const dir = random() < 0.5 ? -1 : 1;
        addLoop(layer, "transform.rotation.z", [0, dir * Math.PI * 2], [0, 1],
          spinDur, random() * spinDur);
      }

      container.addSublayer_(layer);
      index++;
    }
  }

  // Gentle 0.35 s dissolve when newly mounted or rebuilt so flakes never snap in.
  const fade = cls("CAKeyframeAnimation").animationWithKeyPath_("opacity");
  fade.setDuration_(0.35);
  fade.setKeyTimes_([0, 1]);
  fade.setValues_([0, 1]);
  container.addAnimation_forKey_(fade, "fadeIn");

  return container;
}

// ---------------- native SpringBoard host lookup ----------------
function lockHost() {
  const managerClass = cls("SBLockScreenManager");
  if (managerClass) {
    for (const name of ["sharedInstance", "sharedInstanceForMainDisplay"]) {
      const m = read(managerClass, name);
      if (!m) continue;
      const vc = read(m, "coverSheetViewController");
      const v = vc ? (read(vc, "viewIfLoaded") || read(vc, "view")) : null;
      if (v) {
        const cname = String(read(v, "class") || "");
        if (!cname || cname === "CSCoverSheetView") return v;
      }
    }
  }
  const coverViews = safely("cover sheet views", () => views("CSCoverSheetView")) || [];
  for (let i = 0; i < coverViews.length; i++) {
    if (read(coverViews[i], "window")) return coverViews[i];
  }
  if (coverViews.length) return coverViews[0];

  const pageViews = safely("main page views", () => views("CSMainPageView")) || [];
  for (let i = 0; i < pageViews.length; i++) {
    if (read(pageViews[i], "window")) return pageViews[i];
  }
  return pageViews.length ? pageViews[0] : null;
}

function homeHost() {
  const list = safely("root folder views", () => views("SBRootFolderView")) || [];
  let fallback = null;
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    const win = read(v, "window");
    if (win) {
      const wc = String(read(win, "class") || "");
      if (wc.indexOf("CoverSheet") >= 0) continue;
      if (wc === "SBHomeScreenWindow" || wc.indexOf("HomeScreen") >= 0) return v;
      if (!fallback) fallback = v;
    } else if (!fallback) {
      fallback = v;
    }
  }
  if (fallback) return fallback;
  const wins = safely("home windows", () => views("SBHomeScreenWindow")) || [];
  return wins.length ? wins[0] : null;
}

function hostRect(host) {
  const b = safely("host bounds", () => read(host, "bounds"));
  if (b && b[2] > 0 && b[3] > 0) return [b[0], b[1], b[2], b[3]];
  const s = safely("screen bounds", () => {
    const scr = cls("UIScreen") && cls("UIScreen").mainScreen();
    return scr ? scr.bounds() : null;
  });
  if (s && s[2] > 0 && s[3] > 0) return [0, 0, s[2], s[3]];
  if (typeof device === "object" && device && device.width > 0 && device.height > 0) {
    return [0, 0, device.width, device.height];
  }
  return null;
}

// ---------------- Cover Sheet presentation state ----------------
// Mirrors DriftLive's proven iOS 26/27 hand-off: hide Home snow only while the
// Cover Sheet is fully stationary on screen, and reveal it the instant the
// swipe-up unlock gesture starts so Home snow is already falling underneath.
function coverSheetManager() {
  if (coverSheetRef) return coverSheetRef;
  const managerClass = cls("SBCoverSheetPresentationManager");
  if (!managerClass) return null;
  for (const name of [
    "sharedInstanceForMainDisplay",
    "sharedInstance",
    "sharedInstanceForMainDisplayIfExists",
    "sharedInstanceIfExists"
  ]) {
    const manager = read(managerClass, name);
    if (manager) { coverSheetRef = manager; return manager; }
  }
  return null;
}

function coverSheetInfo(manager) {
  if (coverSheetMethods) return coverSheetMethods;
  const found = {};
  for (const name of [
    "isVisible",
    "isVisibleAndNotDisappearing",
    "isDismissGestureActive",
    "dismissingCoverSheet",
    "preparingToDismissCoverSheet"
  ]) {
    found[name] = supports(manager, name);
  }
  coverSheetMethods = found;
  return found;
}

function lockState() {
  const manager = coverSheetManager();
  if (manager) {
    const has = coverSheetInfo(manager);
    let visible = null;
    if (has.isVisible) {
      try { visible = !!manager.isVisible(); } catch (e) { visible = null; }
    }
    if (visible !== null) {
      if (!visible) return { locked: false, leaving: false };
      let leaving = false;
      try { if (has.isDismissGestureActive && manager.isDismissGestureActive()) leaving = true; } catch (e) {}
      try { if (!leaving && has.dismissingCoverSheet && manager.dismissingCoverSheet()) leaving = true; } catch (e) {}
      try { if (!leaving && has.preparingToDismissCoverSheet && manager.preparingToDismissCoverSheet()) leaving = true; } catch (e) {}
      try { if (!leaving && has.isVisibleAndNotDisappearing && !manager.isVisibleAndNotDisappearing()) leaving = true; } catch (e) {}
      return { locked: true, leaving };
    }
  }
  const c = cls("SBLockScreenManager");
  if (c) {
    const m = read(c, "sharedInstance") || read(c, "sharedInstanceForMainDisplay");
    if (m) return { locked: !!read(m, "isUILocked"), leaving: false };
  }
  return { locked: false, leaving: false };
}

function syncHomeVisibility(state) {
  const entry = mounted.home;
  if (!entry || !entry.box) return;
  const cur = state || lockState();
  const hide = !!(cur.locked && !cur.leaving);
  try {
    const wasHidden = supports(entry.box, "isHidden") ? !!entry.box.isHidden() : entry.hidden;
    if (wasHidden !== hide) {
      entry.box.setHidden_(hide);
      entry.hidden = hide;
    }
  } catch (e) {}
}

// ---------------- mount / reorder / teardown ----------------
function visualSig() {
  return [
    prefValue("flake", "Snowflake"),
    prefValue("colour", "White"),
    num("rate", 20, 4, 60),
    num("speed", 100, 25, 250),
    num("wind", 0, -100, 100),
    num("size", 100, 25, 200)
  ].join("|");
}

function wanted(place) {
  const where = String(prefValue("where", "Both"));
  if (place === "lock") return where !== "Home Screen";
  return where !== "Lock Screen";
}

function clearOrphans(host, tag) {
  if (!supports(host, "viewWithTag:")) return;
  for (let i = 0; i < 8; i++) {
    const old = safely("orphan lookup", () => host.viewWithTag_(tag));
    if (!old) break;
    safely("orphan remove", () => old.removeFromSuperview());
  }
}

function makeHostBox(rect, tag) {
  const box = cls("UIView").alloc().initWithFrame_(rect);
  box.setTag_(tag);
  box.setUserInteractionEnabled_(false);
  box.setOpaque_(false);
  box.setBackgroundColor_(cls("UIColor").clearColor());
  box.setClipsToBounds_(true);
  try { if (supports(box, "setAutoresizingMask:")) box.setAutoresizingMask_(18); } catch (e) {}
  try {
    const scr = cls("UIScreen") && cls("UIScreen").mainScreen();
    const radius = scr ? read(scr, "_displayCornerRadius") : null;
    if (radius && Number(radius) > 0) box.layer().setCornerRadius_(Number(radius));
  } catch (e) {}
  whenGone(box, "setHidden:", 1);
  return box;
}

function placeHomeBox(host, box, front) {
  const layer = read(box, "layer");
  if (layer) safely("home z", () => layer.setZPosition_(front ? 1000 : -100));
  const attached = !!read(box, "superview");
  if (front) {
    if (attached && supports(host, "bringSubviewToFront:")) {
      safely("home front", () => host.bringSubviewToFront_(box));
    } else {
      safely("home attach front", () => host.addSubview_(box));
    }
  } else {
    if (attached && supports(host, "sendSubviewToBack:")) {
      safely("home back", () => host.sendSubviewToBack_(box));
    } else {
      safely("home attach back", () => host.call("insertSubview:atIndex:", box, 0));
    }
  }
}

function unmount(place) {
  const entry = mounted[place];
  mounted[place] = null;
  if (!entry) return;
  if (entry.container) safely("remove layer", () => entry.container.call("removeFromSuperlayer"));
  if (entry.box) safely("remove view", () => entry.box.removeFromSuperview());
}

function unmountAll() {
  unmount("lock");
  unmount("home");
}

function syncPlace(place, state) {
  if (!on || !wanted(place)) {
    unmount(place);
    return false;
  }

  const cur = mounted[place];
  const curAlive = !!(
    cur && cur.box && cur.host &&
    read(cur.box, "superview") &&
    (!cur.hadWindow || read(cur.host, "window"))
  );
  const host = curAlive ? cur.host : (place === "lock" ? lockHost() : homeHost());
  if (!host) return false;

  const rect = hostRect(host);
  if (!rect) return false;
  const w = rect[2], h = rect[3];
  const front = place === "home" ? boolPref("front", true) : true;
  const sig = visualSig() + "|" + Math.round(w) + "x" + Math.round(h);

  if (curAlive && cur.sig === sig) {
    if (place === "home" && cur.front !== front) {
      placeHomeBox(host, cur.box, front);
      cur.front = front;
    }
    if (place === "home") syncHomeVisibility(state);
    return false;
  }

  // Reuse existing mounted UIView when only snow settings or bounds changed,
  // avoiding extra view hierarchy churn and duplicate whenGone registrations.
  const seed = place === "lock" ? 0x51f15e : 0x7a3d91;
  const container = safely("snow container", () => snowContainer(w, h, seed));
  if (!container) return false;

  if (curAlive) {
    if (cur.container) safely("swap layer", () => cur.container.call("removeFromSuperlayer"));
    safely("resize box", () => cur.box.setFrame_(rect));
    safely("attach layer", () => cur.box.layer().addSublayer_(container));
    if (place === "home" && cur.front !== front) {
      placeHomeBox(host, cur.box, front);
      cur.front = front;
    }
    cur.container = container;
    cur.sig = sig;
    if (place === "home") syncHomeVisibility(state);
    return true;
  }

  unmount(place);
  const hostHash = safely("host hash", () => String(host.hash())) || "";
  const tag = place === "lock" ? LOCK_TAG : HOME_TAG;
  clearOrphans(host, tag);

  const box = safely("snow view", () => makeHostBox(rect, tag));
  if (!box) return false;
  safely("attach layer", () => box.layer().addSublayer_(container));

  if (place === "lock") {
    safely("lock attach", () => host.addSubview_(box));
  } else {
    placeHomeBox(host, box, front);
  }

  mounted[place] = {
    host,
    hostHash,
    hadWindow: !!read(host, "window"),
    box,
    container,
    sig,
    front,
    hidden: false
  };
  if (place === "home") syncHomeVisibility(state);
  return true;
}

function sync(stagger) {
  if (!on) { unmountAll(); return; }
  const state = lockState();
  const primary = state.locked ? "lock" : "home";
  const secondary = primary === "lock" ? "home" : "lock";

  // Remove any surface no longer wanted immediately.
  if (!wanted("lock")) unmount("lock");
  if (!wanted("home")) unmount("home");

  const rebuiltPrimary = syncPlace(primary, state);
  if (stagger && rebuiltPrimary && wanted(secondary)) {
    const token = ++generation;
    after(0.35, () => {
      if (!on || token !== generation) return;
      syncPlace(secondary, lockState());
    });
  } else {
    syncPlace(secondary, state);
  }
}

// ---------------- Cover Sheet transition hooks ----------------
// Only methods with object/bool/number arguments are hooked (no ObjC blocks).
// Hooks run only the fast visibility toggle synchronously; any missing surface
// is mounted asynchronously so SpringBoard gestures never hitch.
let deferredSync = false;
function scheduleMountCheck() {
  if (deferredSync || !on) return;
  deferredSync = true;
  const token = generation;
  after(0.05, () => {
    deferredSync = false;
    if (!on || token !== generation) return;
    sync(false);
  });
}

function coverSheetChanged() {
  if (!on) return;
  const state = lockState();
  syncHomeVisibility(state);
  if ((wanted("lock") && !mounted.lock) || (wanted("home") && !mounted.home)) {
    scheduleMountCheck();
  }
}

function watchCoverSheet() {
  const manager = "SBCoverSheetPresentationManager";
  const events = [
    "coverSheetSlidingViewControllerUserDismissGestureBegan:",
    "coverSheetSlidingViewController:dismissGestureChangedWithProgress:",
    "coverSheetSlidingViewController:prepareForDismissalTransitionForReversingTransition:forUserGesture:",
    "coverSheetSlidingViewController:committingToEndPresented:",
    "coverSheetSlidingViewController:isTransitioning:",
    "_prepareForDismissalTransition",
    "setPreparingToDismissCoverSheet:",
    "setDismissingCoverSheet:",
    "coverSheetSlidingViewControllerDidEndTransition:toPresented:",
    "coverSheetSlidingViewControllerCleanupDismissalTransition:",
    "_cleanupDismissalTransition",
    "coverSheetSlidingViewControllerUserPresentGestureBegan:",
    "coverSheetSlidingViewController:prepareForPresentationTransitionForUserGesture:",
    "_prepareForPresentationTransitionForUserGesture:",
    "coverSheetSlidingViewControllerCleanupPresentationTransition:",
    "_cleanupPresentationTransition"
  ];
  function changed(self, orig) {
    const result = orig.apply(null, Array.prototype.slice.call(arguments, 2));
    try { coverSheetChanged(); } catch (e) {}
    return result;
  }
  for (const sel of events) {
    try { hook(manager, sel, changed); } catch (e) {}
  }
  for (const sel of ["viewWillAppear:", "viewWillDisappear:"]) {
    try { hook("CSCoverSheetViewController", sel, changed); } catch (e) {}
  }
}
watchCoverSheet();

// ---------------- preferences & lifecycle ----------------
lastVisualSig = visualSig();

onPrefs(() => {
  if (!on) return;
  const nextVisual = visualSig();
  if (nextVisual === lastVisualSig) {
    // Only placement changed (where / front): apply immediately with zero rebuild.
    sync(false);
    return;
  }
  lastVisualSig = nextVisual;
  // Debounce visual slider changes so dragging never floods the jinsb bridge.
  const token = ++prefToken;
  generation++;
  after(0.25, () => {
    if (!on || token !== prefToken) return;
    sync(true);
  });
});

onSwitch(value => {
  on = !!value;
  generation++;
  prefToken++;
  deferredSync = false;
  if (!on) {
    unmountAll();
    assetCache = null;
    coverSheetRef = null;
    coverSheetMethods = null;
  } else {
    lastVisualSig = visualSig();
    sync(true);
  }
});

after(0.5, () => sync(true));
every(2, () => sync(false));
