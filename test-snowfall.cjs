const fs = require("node:fs"), assert = require("node:assert/strict"), crypto = require("node:crypto");

const entry = require("./repo.json").packages.find(p => p.id === "io.github.justaiden9.snowfall");
assert(entry, "Snowfall is listed in repo.json");
assert.equal(entry.version, "1.1.0");
const raw = fs.readFileSync(entry.file);
assert.equal(crypto.createHash("sha256").update(raw).digest("hex"), entry.sha256);
const pkg = JSON.parse(raw);
assert.equal(pkg.script, fs.readFileSync("source/tweaks/Snowfall/tweak.js", "utf8"));
for (const [key, kind] of [["rate", "slider"], ["speed", "slider"], ["wind", "slider"], ["size", "slider"]]) {
  const p = pkg.prefs.find(x => x.key === key);
  assert(p && p.kind === kind && p.min < p.default && p.default < p.max, key + " is an adjustable slider");
}

let serial = 0, clock = 0, active = true;
let pathCreations = 0, windowCreations = 0, viewScans = 0, containerBuilds = 0;
const timers = [], hooks = {}, allViews = [], logs = [], gone = [];
const settings = Object.fromEntries(pkg.prefs.filter(p => p.key).map(p => [p.key, p.default]));

let coverVisible = true;
let coverDismissGesture = false;
let coverDismissing = false;
let coverPreparingDismiss = false;
let coverVisibleNotDisappearing = true;
let uiLocked = true;

function selFor(name, n) {
  if (name.includes(":") || !n || !name.includes("_")) return name;
  if (!name.endsWith("_")) return name;
  const base = name.slice(0, -1), parts = base.split("_");
  if (n === 1) return base + ":";
  if (parts.length === n) return parts.join(":") + ":";
  return base + ":";
}

function remote(state, methods = {}) {
  state.id = state.id || ++serial;
  state.subLayers = state.subLayers || [];
  state.subviews = state.subviews || [];
  state.animations = state.animations || {};
  state.setters = state.setters || {};
  state.has = new Set(state.has || []);
  state.props = state.props || {};
  const target = { state, methods };
  let proxy;
  proxy = new Proxy(target, {
    get(t, key) {
      if (key === "state") return state;
      if (key === "methods") return methods;
      if (key === "call") return (sel, ...args) => invoke(proxy, sel, args);
      if (key in methods) return methods[key];
      if (typeof key !== "string") return undefined;
      return (...args) => invoke(proxy, selFor(key, args.length), args);
    },
  });
  return proxy;
}

function invoke(proxy, sel, args) {
  const state = proxy.state, methods = proxy.methods || {};
  if (methods[sel]) return methods[sel](...args);
  if (sel === "respondsToSelector:") {
    return state.has.has(args[0]) || (args[0] in state.props) || !!methods[args[0]];
  }
  if (sel in state.props && !args.length) return state.props[sel];
  if (sel === "class") return state.kind;
  if (sel === "hash") return state.id;
  if (sel === "isEqual:") return args[0] && args[0].state && args[0].state.id === state.id;
  if (sel === "init" || sel === "initWithFrame:") {
    if (sel === "initWithFrame:") {
      state.frame = args[0].slice();
      state.bounds = [0, 0, args[0][2], args[0][3]];
    }
    return proxy;
  }
  if (sel === "setFrame:") {
    state.frame = args[0].slice();
    if (state.kind === "CALayer") state.bounds = [0, 0, args[0][2], args[0][3]];
    return proxy;
  }
  if (sel === "setBounds:") { state.bounds = args[0].slice(); state.setters[sel] = args[0].slice(); return proxy; }
  if (sel === "bounds") return state.bounds || [0, 0, 0, 0];
  if (sel === "layer") return state.layer;
  if (sel === "window") return state.window || null;
  if (sel === "superview") return state.superview || null;
  if (sel === "isHidden") return !!state.hidden;
  if (sel === "viewWithTag:") {
    const tag = args[0];
    return state.subviews.find(v => v.state.tag === tag) || null;
  }
  if (sel === "addSubview:") {
    const child = args[0];
    if (child.state.superview && child.state.superview !== proxy) {
      const old = child.state.superview.state;
      old.subviews = old.subviews.filter(v => v !== child);
    }
    state.subviews = state.subviews.filter(v => v !== child);
    state.subviews.push(child);
    child.state.superview = proxy;
    child.state.window = state.window || (state.kind.includes("Window") ? proxy : null);
    return proxy;
  }
  if (sel === "insertSubview:atIndex:") {
    const child = args[0], idx = Math.min(args[1], state.subviews.length);
    if (child.state.superview && child.state.superview !== proxy) {
      const old = child.state.superview.state;
      old.subviews = old.subviews.filter(v => v !== child);
    }
    state.subviews = state.subviews.filter(v => v !== child);
    state.subviews.splice(Math.min(idx, state.subviews.length), 0, child);
    child.state.superview = proxy;
    child.state.window = state.window || (state.kind.includes("Window") ? proxy : null);
    return proxy;
  }
  if (sel === "bringSubviewToFront:") {
    const child = args[0];
    if (state.subviews.includes(child)) {
      state.subviews = state.subviews.filter(v => v !== child);
      state.subviews.push(child);
    }
    return proxy;
  }
  if (sel === "sendSubviewToBack:") {
    const child = args[0];
    if (state.subviews.includes(child)) {
      state.subviews = state.subviews.filter(v => v !== child);
      state.subviews.unshift(child);
    }
    return proxy;
  }
  if (sel === "removeFromSuperview") {
    const sv = state.superview;
    if (sv) sv.state.subviews = sv.state.subviews.filter(v => v !== proxy);
    state.superview = null;
    state.window = null;
    return proxy;
  }
  if (sel === "addSublayer:") {
    const child = args[0].state;
    child.superlayer = state;
    state.subLayers.push(child);
    return proxy;
  }
  if (sel === "removeFromSuperlayer") {
    const s = state.superlayer;
    if (s) s.subLayers = s.subLayers.filter(x => x !== state);
    state.superlayer = null;
    return proxy;
  }
  if (sel === "addAnimation:forKey:") {
    state.animations[args[1]] = args[0].state;
    return proxy;
  }
  if (sel === "moveToPoint:") { state.moveCount = (state.moveCount || 0) + 1; return proxy; }
  if (sel === "addLineToPoint:") { state.lineCount = (state.lineCount || 0) + 1; return proxy; }
  if (sel === "addCurveToPoint:controlPoint1:controlPoint2:") { state.curveCount = (state.curveCount || 0) + 1; return proxy; }
  if (sel === "closePath") { state.closed = true; return proxy; }
  if (sel === "CGPath") return { pointer: "CGPath", state };
  if (sel === "CGColor") return { pointer: "CGColor", state };
  if (sel.startsWith("set") && sel.endsWith(":")) {
    const value = args[0];
    state.setters[sel] = value;
    if (sel === "setTag:") state.tag = value;
    if (sel === "setDuration:") state.duration = value;
    if (sel === "setKeyTimes:") state.times = value.slice();
    if (sel === "setValues:") state.values = value.slice();
    if (sel === "setRepeatCount:") state.repeatCount = value;
    if (sel === "setTimeOffset:") state.timeOffset = value;
    if (sel === "setRemovedOnCompletion:") state.removedOnCompletion = value;
    if (sel === "setFillMode:") state.fillMode = value;
    if (sel === "setHidden:") state.hidden = !!value;
    if (sel === "setPosition:") state.position = value.slice();
    if (sel === "setOpacity:") state.opacity = value;
    if (sel === "setContentsScale:") state.contentsScale = value;
    if (sel === "setZPosition:") state.zPosition = value;
    if (sel === "setPath:") state.path = value;
    if (sel === "setCornerRadius:") state.cornerRadius = value;
    return proxy;
  }
  throw new Error("unexpected call " + sel + " on " + state.kind);
}

function makeLayer(kind) {
  return remote({
    kind,
    subLayers: [],
    frame: [0, 0, 0, 0],
    bounds: [0, 0, 0, 0],
    animations: {},
    setters: {},
    has: ["addSublayer:", "removeFromSuperlayer", "setZPosition:", "setCornerRadius:", "setFrame:"],
  });
}

function makeView(kind, frame = [0, 0, 390, 844], win = null) {
  const L = makeLayer("CALayer");
  return remote({
    kind,
    frame: frame.slice(),
    bounds: [0, 0, frame[2], frame[3]],
    window: win,
    layer: L,
    subviews: [],
    hidden: false,
    has: [
      "bounds", "layer", "window", "superview", "class", "hash", "isEqual:",
      "addSubview:", "insertSubview:atIndex:", "bringSubviewToFront:", "sendSubviewToBack:",
      "removeFromSuperview", "viewWithTag:", "isHidden", "setHidden:", "setAutoresizingMask:"
    ],
  });
}

function makeColor(red, green, blue, alpha) {
  return remote({ kind: "UIColor", rgba: [red, green, blue, alpha], has: ["CGColor"] });
}
function makePath() {
  pathCreations++;
  return remote({
    kind: "UIBezierPath",
    has: ["CGPath", "moveToPoint:", "addLineToPoint:", "addCurveToPoint:controlPoint1:controlPoint2:", "closePath"],
  });
}
function makeAnimation(keyPath) {
  return remote({ kind: "CAKeyframeAnimation", keyPath, has: ["setFillMode:"] });
}

const screenObj = remote({
  kind: "UIScreen",
  bounds: [0, 0, 390, 844],
  has: ["bounds", "scale", "_displayCornerRadius"],
  props: { scale: 3, _displayCornerRadius: 47 },
});

const coverWin = makeView("SBCoverSheetWindow");
const homeWin = makeView("SBHomeScreenWindow");
const coverSheetView = makeView("CSCoverSheetView", [0, 0, 390, 844], coverWin);
const decoyRootInCover = makeView("SBRootFolderView", [0, 0, 390, 844], coverWin);
let homeRootView = makeView("SBRootFolderView", [0, 0, 390, 844], homeWin);

// Existing icons & dock inside SBRootFolderView + leftover orphans from an earlier inject
const iconGridView = makeView("SBIconScrollView", [0, 0, 390, 844], homeWin);
const dockView = makeView("SBDockView", [0, 740, 390, 104], homeWin);
homeRootView.addSubview_(iconGridView);
homeRootView.addSubview_(dockView);

const staleLockOrphan = makeView("UIView", [0, 0, 390, 844], coverWin);
staleLockOrphan.setTag_(934591);
coverSheetView.addSubview_(staleLockOrphan);

const staleHomeOrphan = makeView("UIView", [0, 0, 390, 844], homeWin);
staleHomeOrphan.setTag_(934592);
homeRootView.addSubview_(staleHomeOrphan);

allViews.push(coverSheetView, decoyRootInCover, homeRootView, homeWin);

const coverSheetVC = remote({
  kind: "CSCoverSheetViewController",
  has: ["viewIfLoaded", "view"],
}, {
  viewIfLoaded: () => coverSheetView,
  view: () => coverSheetView,
});

const lockManager = remote({
  kind: "SBLockScreenManager",
  has: ["coverSheetViewController", "isUILocked"],
}, {
  coverSheetViewController: () => coverSheetVC,
  isUILocked: () => uiLocked,
});

const coverPresManager = remote({
  kind: "SBCoverSheetPresentationManager",
  has: [
    "isVisible",
    "isVisibleAndNotDisappearing",
    "isDismissGestureActive",
    "dismissingCoverSheet",
    "preparingToDismissCoverSheet",
  ],
}, {
  isVisible: () => coverVisible,
  isVisibleAndNotDisappearing: () => coverVisibleNotDisappearing,
  isDismissGestureActive: () => coverDismissGesture,
  dismissingCoverSheet: () => coverDismissing,
  preparingToDismissCoverSheet: () => coverPreparingDismiss,
});

const classDefs = {
  UIWindow: {
    alloc: () => {
      windowCreations++;
      return makeView("UIWindow");
    },
  },
  UIView: { alloc: () => makeView("UIView") },
  CALayer: {
    layer: () => {
      containerBuilds++;
      return makeLayer("CALayer");
    },
  },
  CAShapeLayer: { layer: () => makeLayer("CAShapeLayer") },
  CAKeyframeAnimation: { "animationWithKeyPath:": kp => makeAnimation(kp) },
  UIBezierPath: { bezierPath: () => makePath() },
  UIColor: {
    "colorWithRed:green:blue:alpha:": (...args) => makeColor(...args),
    clearColor: () => makeColor(0, 0, 0, 0),
  },
  UIScreen: { mainScreen: () => screenObj },
  SBLockScreenManager: {
    sharedInstance: () => lockManager,
    sharedInstanceForMainDisplay: () => lockManager,
  },
  SBCoverSheetPresentationManager: {
    sharedInstanceForMainDisplay: () => coverPresManager,
    sharedInstance: () => coverPresManager,
  },
};

function cls(name) {
  const def = classDefs[name];
  if (!def) return null;
  return new Proxy({}, {
    get(t, key) {
      if (key === "call") return (sel, ...args) => {
        if (sel === "respondsToSelector:") return !!def[args[0]] || args[0] === "respondsToSelector:";
        if (!def[sel]) throw new Error("unexpected class call " + name + " " + sel);
        return def[sel](...args);
      };
      if (typeof key !== "string") return undefined;
      return (...args) => {
        const sel = selFor(key, args.length);
        if (sel === "respondsToSelector:") return !!def[args[0]];
        if (!def[sel]) throw new Error("unexpected class call " + name + " " + sel);
        return def[sel](...args);
      };
    },
  });
}

const prefs = [], switches = [];
const env = {
  cls,
  views: name => {
    viewScans++;
    return allViews.filter(v => v.state.kind === name);
  },
  hook: (c, s, fn) => { hooks[c + " " + s] = fn; return true; },
  after: (s, fn) => timers.push({ at: clock + s * 1000, every: 0, fn }),
  every: (s, fn) => {
    const r = { at: clock + s * 1000, every: s * 1000, fn };
    timers.push(r);
    return () => { r.stopped = true; };
  },
  pref: k => settings[k],
  onPrefs: fn => prefs.push(fn),
  onSwitch: fn => switches.push(fn),
  whenGone: (o, sel, arg) => gone.push([o.state, sel, arg]),
  log: (...a) => logs.push(a.join(" ")),
  device: { model: "iPhone17,1", system: "27.0.1", width: 390, height: 844, scale: 3, duo: false },
};

function advance(seconds) {
  const target = clock + seconds * 1000;
  for (;;) {
    let next = null;
    for (const t of timers) if (!t.stopped && t.at <= target && (!next || t.at < next.at)) next = t;
    if (!next) break;
    clock = next.at;
    if (next.every) next.at += next.every; else next.stopped = true;
    next.fn();
  }
  clock = target;
}
function setPref(k, v) { settings[k] = v; for (const fn of prefs) fn(); }
function fire(c, s, self, ...args) {
  let calledOrig = false;
  const res = hooks[c + " " + s](self, (...a) => { calledOrig = true; return 123; }, ...args);
  assert.equal(calledOrig, true, "hook must forward to original " + c + " " + s);
  assert.equal(res, 123, "hook must return original result");
  return res;
}
function turn(v) { active = !!v; for (const fn of switches) fn(active); }

const snowBoxIn = (host, tag) => host.state.subviews.find(v => v.state.tag === tag) || null;
const snowContainerIn = box => box && box.state.layer.state.subLayers.find(l => l.setters["setMasksToBounds:"] === true) || null;

// Load Snowfall script
new Function(...Object.keys(env), pkg.script)(...Object.values(env));

// 1. Staggered startup while locked: Lock Screen mounts first at 0.5 s, Home Screen at 0.85 s
advance(0.55);
assert.deepEqual(logs, []);
assert.equal(windowCreations, 0, "must NEVER create a floating UIWindow");
assert.equal(staleLockOrphan.state.superview, null, "stale lock orphan from prior inject is cleaned up");

let lockBox = snowBoxIn(coverSheetView, 934591);
assert(lockBox, "Lock Screen snow mounts directly inside CSCoverSheetView");
assert.equal(lockBox.state.hidden, false, "Lock Screen snow is visible while locked");
assert.equal(lockBox.state.setters["setUserInteractionEnabled:"], false);
assert.equal(lockBox.state.setters["setClipsToBounds:"], true);
assert.equal(lockBox.state.setters["setOpaque:"], false);
assert.equal(lockBox.state.layer.state.cornerRadius, 47);
assert.equal(snowBoxIn(homeRootView, 934592), staleHomeOrphan, "Home Screen mount is staggered so Lock Screen appears immediately");

// Wait for staggered secondary mount (0.35 s later)
advance(0.45);
assert.equal(staleHomeOrphan.state.superview, null, "stale home orphan from prior inject is cleaned up");
assert.equal(snowBoxIn(decoyRootInCover, 934592), null, "must ignore SBRootFolderView inside CoverSheet window");

let homeBox = snowBoxIn(homeRootView, 934592);
assert(homeBox, "Home Screen snow mounts inside SBRootFolderView in SBHomeScreenWindow");
assert.equal(homeBox.state.hidden, true, "Home Screen snow stays hidden while Cover Sheet is fully up");
assert.equal(homeRootView.state.subviews.at(-1), homeBox, "front=true places snow in front of icons & dock");
assert.equal(homeBox.state.layer.state.zPosition, 1000);
assert.equal(gone.length, 2, "whenGone registered once per mounted host");
assert.equal(pathCreations, 6, "6 shared UIBezierPath buckets built once and reused across both Lock and Home screens");

// 2. Verify 3-band depth physics, Retina contentsScale, smooth sinusoidal sway, and fade-in
const lockSnow = snowContainerIn(lockBox);
assert(lockSnow, "Lock Screen snow container mounted");
assert.equal(lockSnow.animations.fadeIn.duration, 0.35);
assert.deepEqual(lockSnow.animations.fadeIn.values, [0, 1]);
const flakes = lockSnow.subLayers;
assert(flakes.length >= 40 && flakes.length <= 50, "default density gives ~42-48 rich depth-layered flakes");

// Far band (first flake) vs Near band (last flake)
const farFlake = flakes[0];
const nearFlake = flakes[flakes.length - 1];
assert.equal(farFlake.contentsScale, 3, "Retina 3x contentsScale set on far flakes");
assert.equal(nearFlake.contentsScale, 3, "Retina 3x contentsScale set on near flakes");
assert(farFlake.bounds[2] < nearFlake.bounds[2], "near flakes are larger than far flakes");
assert(farFlake.opacity < nearFlake.opacity, "near flakes are brighter than far flakes");
assert(farFlake.animations["position.y"].duration > nearFlake.animations["position.y"].duration,
  "far flakes fall slower than near flakes for 3D parallax");
assert.equal(farFlake.animations["transform.rotation.z"], undefined, "tiny far specks skip spin animation");
assert(nearFlake.animations["transform.rotation.z"], "mid/near crystals gently spin");
assert.equal(farFlake.animations.opacity, undefined, "no mid-screen opacity popping animation");
assert.equal(farFlake.path.state.moveCount, 3, "far specks use crisp 6-spoke crystal");
assert.equal(nearFlake.path.state.moveCount, 15, "mid/near snowflakes use full 6-arm branched crystal");
assert.equal(nearFlake.animations["position.x"].times.length, 9, "smooth 9-point sinusoidal sway");
assert.equal(nearFlake.animations["position.x"].values.length, 9);
assert.equal(nearFlake.animations["position.x"].fillMode, "both");
assert(nearFlake.animations["position.y"].values[0] <= -18, "flakes start offscreen above top edge");
assert(nearFlake.animations["position.y"].values[1] >= 844 + 18, "flakes finish offscreen below bottom edge");
assert(Math.abs(nearFlake.animations["position.x"].values[8] - nearFlake.animations["position.x"].values[0]) <= 0.2,
  "zero wind returns to the same horizontal wave phase");
assert.notEqual(nearFlake.animations["position.x"].values[2], nearFlake.animations["position.x"].values[0],
  "snow gently sways sideways with no wind");

// 3. Swipe-up unlock hand-off reveals Home snow IMMEDIATELY without rebuilding
const buildsBeforeUnlock = containerBuilds;
coverDismissGesture = true;
fire("SBCoverSheetPresentationManager", "coverSheetSlidingViewControllerUserDismissGestureBegan:", coverPresManager, {});
assert.equal(homeBox.state.hidden, false, "Home snow reveals the instant swipe-up begins (zero pop-in)");
assert.equal(containerBuilds, buildsBeforeUnlock, "unlocking does NOT rebuild snow");

// Complete unlock
coverVisible = false;
coverDismissGesture = false;
uiLocked = false;
fire("SBCoverSheetPresentationManager", "coverSheetSlidingViewControllerDidEndTransition:toPresented:", coverPresManager, {}, false);
assert.equal(homeBox.state.hidden, false, "Home snow stays visible after unlock");
assert.equal(containerBuilds, buildsBeforeUnlock, "settling on Home Screen does NOT rebuild snow");

// 4. Idle maintenance ticks do ZERO view-tree scans and ZERO rebuilds
const scansBeforeIdle = viewScans;
advance(10);
assert.equal(viewScans, scansBeforeIdle, "idle 2s ticks do NOT walk SpringBoard's view hierarchy");
assert.equal(containerBuilds, buildsBeforeUnlock, "idle ticks do NOT rebuild snow");

// 5. Reordering Home Screen front/behind icons happens in-place with ZERO rebuild and ZERO new whenGone
const goneBeforeReorder = gone.length;
setPref("front", false);
assert.equal(homeRootView.state.subviews[0], homeBox, "front=false moves snow behind icons & dock");
assert.equal(homeBox.state.layer.state.zPosition, -100);
assert.equal(containerBuilds, buildsBeforeUnlock, "toggling front does NOT rebuild flakes");
assert.equal(gone.length, goneBeforeReorder, "toggling front does NOT leak whenGone entries");

setPref("front", true);
assert.equal(homeRootView.state.subviews.at(-1), homeBox, "front=true moves snow back in front of icons & dock");
assert.equal(homeBox.state.layer.state.zPosition, 1000);
assert.equal(containerBuilds, buildsBeforeUnlock, "toggling front back does NOT rebuild flakes");

// 6. Debounced slider dragging + cached path reuse
const pathsBeforeSlider = pathCreations;
const buildsBeforeSlider = containerBuilds;
for (let r = 22; r <= 50; r += 4) setPref("rate", r);
setPref("speed", 200);
setPref("wind", 100);
assert.equal(containerBuilds, buildsBeforeSlider, "rapid slider ticks are debounced");
advance(0.3);
// Primary (home, since unlocked) rebuilds after debounce; lock follows 0.35s later
assert.equal(containerBuilds, buildsBeforeSlider + 1, "only one primary rebuild runs after debounce");
advance(0.4);
assert.equal(containerBuilds, buildsBeforeSlider + 2, "secondary screen updates cleanly after stagger");
assert.equal(pathCreations, pathsBeforeSlider, "density/speed/wind changes REUSE cached UIBezierPaths");
assert.equal(gone.length, goneBeforeReorder, "rebuilding reuses existing host UIViews with zero extra whenGone");

const windFlakes = snowContainerIn(homeBox).subLayers;
const startXs = windFlakes.map(f => f.animations["position.x"].values[0]);
const endXs = windFlakes.map(f => f.animations["position.x"].values[8]);
assert(startXs.some(x => x < -100), "positive wind spawns upstream of left edge so bottom-left corner stays full");
assert(startXs.some(x => x > 260), "positive wind still covers top-right corner");
assert(endXs.every((ex, i) => ex > startXs[i] + 100), "positive wind drifts all flakes right");

// 7. Soft Dot and Star shapes + out-of-range clamping
setPref("flake", "Soft Dot");
setPref("colour", "Ice");
setPref("size", 200);
setPref("rate", 999);
setPref("speed", 1);
setPref("wind", -999);
advance(0.8);
const dotSnow = snowContainerIn(homeBox);
assert.equal(dotSnow.subLayers.length, 110, "flake count safely capped at 110");
const nearDot = dotSnow.subLayers.at(-1);
assert.equal(nearDot.path.state.curveCount, 4, "Soft Dot uses smooth 4-segment cubic Bezier circle");
assert.equal(nearDot.path.state.closed, true);
assert.deepEqual(nearDot.setters["setFillColor:"].state.rgba, [0.78, 0.94, 1, 1]);
assert.deepEqual(nearDot.setters["setStrokeColor:"].state.rgba, [0.78, 0.94, 1, 0.3]);
assert(nearDot.setters["setLineWidth:"] > 0, "Soft Dot renders translucent soft outer halo");
assert.equal(nearDot.animations["transform.rotation.z"], undefined, "Soft Dot skips spin");
assert(nearDot.animations["position.x"].values[8] < nearDot.animations["position.x"].values[0],
  "negative wind pushes flakes left");

setPref("flake", "Star");
setPref("colour", "Gold");
setPref("size", 100);
advance(0.8);
const starNear = snowContainerIn(homeBox).subLayers.at(-1);
assert.equal(starNear.path.state.closed, true, "Star path is closed");
assert.equal(starNear.path.state.lineCount, 9, "5-pointed star has 10 vertices (1 move + 9 lines)");
assert(starNear.animations["transform.rotation.z"], "near Star tumbles gently");
assert.deepEqual(starNear.setters["setFillColor:"].state.rgba, [1, 0.89, 0.62, 1]);

// 8. Show Snow On ("Lock Screen" / "Home Screen" / "Both") without touching kept surface
const buildsBeforeWhere = containerBuilds;
setPref("where", "Lock Screen");
assert.equal(snowBoxIn(homeRootView, 934592), null, "Home Screen snow removed when where=Lock Screen");
assert(snowBoxIn(coverSheetView, 934591), "Lock Screen snow remains untouched");
assert.equal(containerBuilds, buildsBeforeWhere, "changing where does not rebuild kept screen");

setPref("where", "Home Screen");
assert.equal(snowBoxIn(coverSheetView, 934591), null, "Lock Screen snow removed when where=Home Screen");
assert(snowBoxIn(homeRootView, 934592), "Home Screen snow mounted when where=Home Screen");
// Locking hides Home-only snow so it cannot peek through transparent Cover Sheet
coverVisible = true;
coverVisibleNotDisappearing = true;
fire("SBCoverSheetPresentationManager", "coverSheetSlidingViewControllerCleanupPresentationTransition:", coverPresManager, {});
assert.equal(snowBoxIn(homeRootView, 934592).state.hidden, true, "Home-only snow hides when Cover Sheet is up");

// 9. Recovery when SpringBoard replaces SBRootFolderView
setPref("where", "Both");
coverVisible = false;
fire("SBCoverSheetPresentationManager", "coverSheetSlidingViewControllerDidEndTransition:toPresented:", coverPresManager, {}, false);
advance(0.5);
const oldHome = homeRootView;
oldHome.state.window = null; // old root view detached from window by SpringBoard
const newHome = makeView("SBRootFolderView", [0, 0, 390, 844], homeWin);
allViews.splice(allViews.indexOf(oldHome), 1, newHome);
homeRootView = newHome;
advance(2.1);
assert(snowBoxIn(newHome, 934592), "Snowfall automatically recovers when SpringBoard replaces SBRootFolderView");

// 10. Switch off cancels timers and tears down cleanly; switch on restores both screens
turn(false);
assert.equal(snowBoxIn(coverSheetView, 934591), null, "switch off removes Lock Screen snow");
assert.equal(snowBoxIn(homeRootView, 934592), null, "switch off removes Home Screen snow");
advance(5);
assert.equal(snowBoxIn(coverSheetView, 934591), null, "timers do nothing while switched off");
assert.equal(snowBoxIn(homeRootView, 934592), null);

turn(true);
advance(0.5);
assert(snowBoxIn(homeRootView, 934592), "switch on restores Home Screen snow");
assert(snowBoxIn(coverSheetView, 934591), "switch on restores Lock Screen snow");
assert.equal(windowCreations, 0, "still zero floating UIWindows ever created");
assert.deepEqual(logs, [], "zero errors logged across entire test suite");

console.log("Snowfall 1.1.0 native hosts, transitions, depth physics, debouncing, caching and recovery passed.");
