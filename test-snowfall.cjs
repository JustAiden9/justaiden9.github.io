const fs = require("node:fs"), assert = require("node:assert/strict"), crypto = require("node:crypto");

const entry = require("./repo.json").packages.find(p => p.id === "io.github.justaiden9.snowfall");
assert(entry, "Snowfall is listed in repo.json");
assert.equal(entry.version, "1.2.0");
const raw = fs.readFileSync(entry.file);
assert.equal(crypto.createHash("sha256").update(raw).digest("hex"), entry.sha256);
const pkg = JSON.parse(raw);
assert.equal(pkg.script, fs.readFileSync("source/tweaks/Snowfall/tweak.js", "utf8"));
for (const [key, kind] of [
  ["rate", "slider"], ["speed", "slider"], ["wind", "slider"], ["size", "slider"],
  ["front", "switch"], ["pile", "switch"], ["gyro", "switch"]
]) {
  const p = pkg.prefs.find(x => x.key === key);
  assert(p && p.kind === kind, key + " pref has kind " + kind);
  if (kind === "slider") assert(p.min < p.default && p.default < p.max, key + " is an adjustable slider");
}

let serial = 0, clock = 100000, active = true;
let pathCreations = 0, windowCreations = 0, viewScans = 0, containerBuilds = 0;
const timers = [], hooks = {}, allViews = [], logs = [], gone = [];
const settings = Object.fromEntries(pkg.prefs.filter(p => p.key).map(p => [p.key, p.default]));

let coverVisible = true;
let coverDismissGesture = false;
let coverDismissing = false;
let coverPreparingDismiss = false;
let coverVisibleNotDisappearing = true;
let uiLocked = true;
let screenOn = true;

// Simulated CoreMotion state
let motionStarted = false;
let motionStartCount = 0;
let motionStopCount = 0;
let simGravity = [0, -1, 0];
let simUserAccel = [0, 0, 0];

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
  if (sel === "frame") return state.frame || [0, 0, 0, 0];
  if (sel === "setBounds:") { state.bounds = args[0].slice(); state.setters[sel] = args[0].slice(); return proxy; }
  if (sel === "bounds") return state.bounds || [0, 0, 0, 0];
  if (sel === "layer") return state.layer;
  if (sel === "window") return state.window || null;
  if (sel === "superview") return state.superview || null;
  if (sel === "subviews") return state.subviews.slice();
  if (sel === "tag") return state.tag || 0;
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
  if (sel === "insertSubview:aboveSubview:") {
    const child = args[0], sibling = args[1];
    if (child.state.superview && child.state.superview !== proxy) {
      const old = child.state.superview.state;
      old.subviews = old.subviews.filter(v => v !== child);
    }
    state.subviews = state.subviews.filter(v => v !== child);
    const idx = state.subviews.indexOf(sibling);
    if (idx >= 0) state.subviews.splice(idx + 1, 0, child);
    else state.subviews.push(child);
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
    state.animCalls = (state.animCalls || 0) + 1;
    return proxy;
  }
  if (sel === "removeAllAnimations") {
    state.animations = {};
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
    if (sel === "setPosition:") { state.position = value.slice(); state.posCalls = (state.posCalls || 0) + 1; }
    if (sel === "setAnchorPoint:") state.anchorPoint = value.slice();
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
    has: [
      "addSublayer:", "removeFromSuperlayer", "removeAllAnimations",
      "setZPosition:", "setCornerRadius:", "setFrame:", "setAnchorPoint:"
    ],
  });
}

function makeView(kind, frame = [0, 0, 390, 844], win = null, extraProps = {}) {
  const L = makeLayer("CALayer");
  return remote({
    kind,
    frame: frame.slice(),
    bounds: [0, 0, frame[2], frame[3]],
    window: win,
    layer: L,
    subviews: [],
    hidden: false,
    props: extraProps,
    has: [
      "frame", "bounds", "layer", "window", "superview", "subviews", "tag", "class", "hash", "isEqual:",
      "addSubview:", "insertSubview:atIndex:", "insertSubview:aboveSubview:",
      "bringSubviewToFront:", "sendSubviewToBack:",
      "removeFromSuperview", "viewWithTag:", "isHidden", "setHidden:", "setAutoresizingMask:",
      ...Object.keys(extraProps)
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
const searchWin = makeView("SBSearchWindow");
const coverSheetView = makeView("CSCoverSheetView", [0, 0, 390, 844], coverWin);
const decoyRootInCover = makeView("SBRootFolderView", [0, 0, 390, 844], coverWin);
let homeRootView = makeView("SBRootFolderView", [0, 0, 390, 844], homeWin);

// Home Screen icon grid, Dock, App icons, Widget, plus exclusions (App Library & Spotlight)
const iconListView = makeView("SBIconListView", [0, 60, 390, 660], homeWin);
const dockView = makeView("SBDockView", [0, 736, 390, 108], homeWin);
const dockPillBg = makeView("MTMaterialView", [12, 4, 366, 94], homeWin);
const dockIconList = makeView("SBDockIconListView", [18, 12, 354, 78], homeWin);
dockView.addSubview_(dockPillBg);
dockView.addSubview_(dockIconList);
homeRootView.addSubview_(iconListView);
homeRootView.addSubview_(dockView);

function makeIcon(superList, frame, imageRect, win, withBadge = false) {
  const img = makeView("SBIconImageView", imageRect, win);
  const icon = makeView("SBIconView", frame, win, {
    iconImageFrame: imageRect,
    currentImageView: img,
  });
  icon.addSubview_(img);
  if (withBadge) {
    const badge = makeView("SBIconBadgeView", [imageRect[2] - 12, -8, 24, 24], win);
    icon.addSubview_(badge);
  }
  superList.addSubview_(icon);
  allViews.push(icon);
  return { icon, img };
}

const app1 = makeIcon(iconListView, [26, 80, 60, 76], [0, 0, 60, 60], homeWin, true);
const app2 = makeIcon(iconListView, [110, 80, 60, 76], [0, 0, 60, 60], homeWin, false);
const widget1 = makeIcon(iconListView, [26, 180, 158, 174], [0, 0, 158, 158], homeWin, false);
const dockApp = makeIcon(dockIconList, [20, 8, 60, 60], [0, 0, 60, 60], homeWin, false);

// Icons that MUST be ignored (App Library pod, Spotlight, and hidden icon)
const libraryList = makeView("SBHLibraryPodIconListView", [0, 0, 390, 500], homeWin);
const libraryIcon = makeIcon(libraryList, [10, 10, 60, 76], [0, 0, 60, 60], homeWin, false);
const searchList = makeView("SBIconListView", [0, 0, 390, 200], searchWin);
const searchIcon = makeIcon(searchList, [10, 10, 60, 76], [0, 0, 60, 60], searchWin, false);
const hiddenIcon = makeIcon(iconListView, [200, 80, 60, 76], [0, 0, 60, 60], homeWin, false);
hiddenIcon.icon.state.hidden = true;

// Leftover orphans from an earlier inject
const staleLockOrphan = makeView("UIView", [0, 0, 390, 844], coverWin);
staleLockOrphan.setTag_(934591);
coverSheetView.addSubview_(staleLockOrphan);

const staleHomeOrphan = makeView("UIView", [0, 0, 390, 844], homeWin);
staleHomeOrphan.setTag_(934592);
homeRootView.addSubview_(staleHomeOrphan);

const staleDockCap = makeView("UIView", [20, 0, 320, 16], homeWin);
staleDockCap.setTag_(934593);
dockView.addSubview_(staleDockCap);

const staleIconCap = makeView("UIView", [4, -4, 48, 10], homeWin);
staleIconCap.setTag_(934594);
app1.icon.addSubview_(staleIconCap);

allViews.push(coverSheetView, decoyRootInCover, homeRootView, homeWin, dockView);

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

const backlightController = remote({
  kind: "SBBacklightController",
  has: ["screenIsOn"],
}, {
  screenIsOn: () => screenOn,
});

const motionSample = remote({
  kind: "CMDeviceMotion",
  has: ["gravity", "userAcceleration"],
}, {
  gravity: () => simGravity.slice(),
  userAcceleration: () => simUserAccel.slice(),
});

const motionManagerInstance = remote({
  kind: "CMMotionManager",
  has: [
    "isDeviceMotionAvailable", "setDeviceMotionUpdateInterval:",
    "startDeviceMotionUpdates", "stopDeviceMotionUpdates", "deviceMotion"
  ],
}, {
  isDeviceMotionAvailable: () => true,
  "setDeviceMotionUpdateInterval:": () => undefined,
  startDeviceMotionUpdates: () => { motionStarted = true; motionStartCount++; },
  stopDeviceMotionUpdates: () => { motionStarted = false; motionStopCount++; },
  deviceMotion: () => motionSample,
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
  SBBacklightController: {
    sharedInstanceForMainDisplay: () => backlightController,
    sharedInstance: () => backlightController,
  },
  CMMotionManager: {
    alloc: () => motionManagerInstance,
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
const FakeDate = { now: () => clock };
const env = {
  cls,
  Date: FakeDate,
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

const viewWithTagIn = (host, tag) => host.state.subviews.find(v => v.state.tag === tag) || null;
const snowContainerIn = box => box && box.state.layer.state.subLayers.find(l => l.setters["setMasksToBounds:"] === true) || null;
const allFlakesIn = container => container.subLayers.flatMap(band => band.subLayers);

// Load Snowfall 1.2.0 script
new Function(...Object.keys(env), pkg.script)(...Object.values(env));

// 1. Staggered startup: Lock mounts at 0.5 s, Home at 0.85 s, Dock & Icon snow caps at 1.2 s
advance(0.55);
assert.deepEqual(logs, []);
assert.equal(windowCreations, 0, "must NEVER create a floating UIWindow");
assert.equal(staleLockOrphan.state.superview, null, "stale lock orphan cleaned up");

let lockBox = viewWithTagIn(coverSheetView, 934591);
assert(lockBox, "Lock Screen snow mounts inside CSCoverSheetView");
assert.equal(lockBox.state.hidden, false);
assert.equal(viewWithTagIn(homeRootView, 934592), staleHomeOrphan, "Home mount staggered behind Lock Screen");

advance(0.40); // t = 0.95 s -> Home Screen snow mounted
assert.equal(staleHomeOrphan.state.superview, null, "stale home orphan cleaned up");
assert.equal(viewWithTagIn(decoyRootInCover, 934592), null, "ignores SBRootFolderView inside CoverSheet");
let homeBox = viewWithTagIn(homeRootView, 934592);
assert(homeBox, "Home Screen snow mounts inside SBRootFolderView in SBHomeScreenWindow");
assert.equal(homeBox.state.hidden, true, "Home snow hidden while Cover Sheet is stationary");
assert.equal(homeBox.state.layer.state.zPosition, 1000);

// Verify 3 oversized diagonal depth-band layers (for full 360° gyro gravity!)
const lockSnow = snowContainerIn(lockBox);
assert.equal(lockSnow.subLayers.length, 3, "3 depth-band container layers (far, mid, near)");
const expectedDiag = Math.ceil(Math.hypot(390, 844));
assert.deepEqual(lockSnow.subLayers[0].bounds, [0, 0, expectedDiag, expectedDiag], "gyro band layers sized to screen diagonal");
assert(Math.abs(lockSnow.subLayers[0].position[0] - 195) <= 1 && Math.abs(lockSnow.subLayers[0].position[1] - 422) <= 5,
  "gyro band layers stay centered on screen with subtle upright parallax");

const farFlake = lockSnow.subLayers[0].subLayers[0];
const nearFlake = lockSnow.subLayers[2].subLayers[0];
assert.equal(farFlake.contentsScale, 3);
assert.equal(nearFlake.contentsScale, 3);
assert(farFlake.bounds[2] < nearFlake.bounds[2], "near flakes are larger than far flakes");
assert(farFlake.opacity < nearFlake.opacity, "near flakes are brighter than far flakes");
assert(farFlake.animations["position.y"].duration > nearFlake.animations["position.y"].duration, "far flakes fall slower than near flakes");
assert.equal(nearFlake.animations["position.x"].times.length, 9, "smooth 9-point sinusoidal sway");

// 2. Dock & App Icon snow pileup mounts at t = 1.2 s
advance(0.45);
assert.equal(staleDockCap.state.superview, null, "stale dock cap orphan cleaned up");
assert.equal(staleIconCap.state.superview, null, "stale icon cap orphan cleaned up");

const dockCap = viewWithTagIn(dockView, 934593);
assert(dockCap, "snowbank mounts onto SBDockView");
assert.equal(dockCap.state.setters["setUserInteractionEnabled:"], false);
assert.equal(dockCap.state.setters["setClipsToBounds:"], false);
assert(dockCap.state.frame[0] > 12 && dockCap.state.frame[2] < 366, "dock snowbank hugs inside the rounded pill edges");
const dockShape = dockCap.state.layer.state.subLayers[0];
assert.equal(dockShape.kind, "CAShapeLayer");
assert.equal(dockShape.path.state.closed, true, "dock snowbank is a closed sculpted path");
assert(dockShape.path.state.curveCount >= 16, "multi-mound organic cubic Bezier snowbank");
assert(dockShape.animations.pileGrow, "dock snow gradually piles up");
assert(dockShape.animations.pileOp, "dock snow smoothly fades in as it piles up");
assert.deepEqual(dockShape.animations.pileGrow.values, [0.06, 0.34, 0.74, 1]);
assert.equal(dockShape.opacity, 0, "model opacity is 0 to prevent flash during shed/regrow");

const app1Cap = viewWithTagIn(app1.icon, 934594);
const app2Cap = viewWithTagIn(app2.icon, 934594);
const widgetCap = viewWithTagIn(widget1.icon, 934594);
const dockAppCap = viewWithTagIn(dockApp.icon, 934594);
assert(app1Cap && app2Cap && widgetCap && dockAppCap, "snow caps mount on Home Screen apps, widgets, and dock icons");
// Verify badge-aware ordering on app1: [SBIconImageView, snowCap, SBIconBadgeView]
const app1Subs = app1.icon.state.subviews;
assert(app1Subs.indexOf(app1Cap) > app1Subs.indexOf(app1.img), "snow cap sits ABOVE app icon artwork");
assert(app1Subs.indexOf(app1Cap) < app1Subs.findIndex(v => v.state.kind === "SBIconBadgeView"),
  "snow cap sits BEHIND the red notification badge");
assert(widgetCap.state.frame[2] > app1Cap.state.frame[2] * 2, "widget cap scales cleanly to widget width");

// Exclusions: App Library, Spotlight, and hidden icons MUST NOT get snow caps
assert.equal(viewWithTagIn(libraryIcon.icon, 934594), null, "App Library icons are excluded");
assert.equal(viewWithTagIn(searchIcon.icon, 934594), null, "Spotlight search icons are excluded");
assert.equal(viewWithTagIn(hiddenIcon.icon, 934594), null, "hidden icons are excluded");

// 3. Cover Sheet swipe-up unlock reveals Home snow immediately without rebuilding
const buildsBeforeUnlock = containerBuilds;
coverDismissGesture = true;
fire("SBCoverSheetPresentationManager", "coverSheetSlidingViewControllerUserDismissGestureBegan:", coverPresManager, {});
assert.equal(homeBox.state.hidden, false, "Home snow reveals as soon as swipe-up begins");
assert.equal(containerBuilds, buildsBeforeUnlock, "unlocking does NOT rebuild snow");
coverVisible = false;
coverDismissGesture = false;
uiLocked = false;
fire("SBCoverSheetPresentationManager", "coverSheetSlidingViewControllerDidEndTransition:toPresented:", coverPresManager, {}, false);

// 4. Gyroscope gravity & 3D tilt parallax on Home Screen
assert.equal(motionStarted, true, "CoreMotion starts automatically when snow is visible");
const homeSnow = snowContainerIn(homeBox);
const [farBand, midBand, nearBand] = homeSnow.subLayers;

// Tilt phone 35° to the right: gravity = [+0.57, -0.82, 0] -> rotation should be negative (down-right)
simGravity = [0.5736, -0.8192, 0];
advance(0.6);
assert(nearBand.animations.gyroRot, "near depth band receives gravity rotation");
assert(nearBand.animations.gyroRot.values[1] < -0.35, "right tilt rotates gravity negative (down-right)");
assert(Math.abs(nearBand.position[0] - 195) > Math.abs(midBand.position[0] - 195),
  "near band shifts further than mid band for 3D parallax");
assert(Math.abs(midBand.position[0] - 195) > Math.abs(farBand.position[0] - 195),
  "mid band shifts further than far band for 3D parallax");

// Crossing ±180° (upside down!) stays smooth and wraps shortest way
simGravity = [0.1, 0.995, 0];
advance(1.2);
const rotAtPlus = nearBand.animations.gyroRot.values[1];
simGravity = [-0.1, 0.995, 0];
advance(0.25);
const rotDeltaAcrossPi = Math.abs(nearBand.animations.gyroRot.values[1] - nearBand.animations.gyroRot.values[0]);
assert(rotDeltaAcrossPi < 0.8, "crossing 180° upside down turns the short way without a 360° snap");

// Wait for steady upright phone and verify ZERO bridge spam while still
simGravity = [0, -1, 0];
advance(2.0);
const animCallsWhenStill = nearBand.animCalls;
const posCallsWhenStill = nearBand.posCalls;
advance(1.0);
assert.equal(nearBand.animCalls, animCallsWhenStill, "stationary phone sends ZERO rotation animations");
assert.equal(nearBand.posCalls, posCallsWhenStill, "stationary phone sends ZERO position updates");

// 5. Shake-to-swirl & Shake-to-shed snowdrifts off dock & apps, then automatic regrow!
advance(4.0); // ensure shed cooldown clear
simUserAccel = [1.55, 0.35, 0.1];
advance(0.1);
simUserAccel = [0, 0, 0];
assert(dockShape.animations.shedX && dockShape.animations.shedY && dockShape.animations.shedOp,
  "shaking phone sheds snowdrift off the dock");
const app1Shape = app1Cap.state.layer.state.subLayers[0];
assert(app1Shape.animations.shedOp, "shaking phone sheds snow caps off app icons");
assert.deepEqual(dockShape.animations.shedOp.values, [0.96, 0.72, 0]);
assert(Math.abs(nearBand.position[0] - 195) > 5, "shake kicks snow into an elastic snow-globe swirl");

// 1.2s after shake, fresh snow automatically starts piling back up!
advance(1.3);
assert(dockShape.animations.pileGrow && dockShape.animations.pileOp, "fresh snow automatically piles back up after shed");
assert.equal(dockShape.animations.shedOp, undefined, "shed animations are cleared when regrowth begins");
assert(app1Shape.animations.pileGrow, "app icon snow caps automatically regrow after shed");

// 6. Power-saving CoreMotion pause when inside an app OR display is off
const appDisplay = remote({ kind: "SBApplication", has: ["bundleIdentifier"] }, { bundleIdentifier: () => "com.apple.mobilesafari" });
fire("SpringBoard", "frontDisplayDidChange:", {}, appDisplay);
advance(0.2);
assert.equal(motionStarted, false, "CoreMotion pauses automatically while an app is open (saves battery)");
assert.equal(homeBox.state.hidden, false, "Home Screen snow stays mounted behind the app (zero pop-in on close)");

fire("SpringBoard", "frontDisplayDidChange:", {}, null);
advance(0.2);
assert.equal(motionStarted, true, "CoreMotion resumes immediately when returning to Home Screen");

screenOn = false;
advance(1.7);
assert.equal(motionStarted, false, "CoreMotion pauses automatically when the display turns off");
screenOn = true;
advance(1.7);
assert.equal(motionStarted, true, "CoreMotion resumes automatically when display wakes");

// 7. Toggling front/behind icons happens in-place with ZERO rebuild
const buildsBeforeReorder = containerBuilds;
setPref("front", false);
assert.equal(homeRootView.state.subviews[0], homeBox);
assert.equal(homeBox.state.layer.state.zPosition, -100);
assert.equal(containerBuilds, buildsBeforeReorder, "toggling front does NOT rebuild flakes");
setPref("front", true);
assert.equal(homeRootView.state.subviews.at(-1), homeBox);
assert.equal(containerBuilds, buildsBeforeReorder);

// 8. Toggling pile OFF removes all dock & app snow caps cleanly; turning back ON restores them
setPref("pile", false);
assert.equal(viewWithTagIn(dockView, 934593), null, "pile=false removes dock snowbank");
assert.equal(viewWithTagIn(app1.icon, 934594), null, "pile=false removes app icon snow caps");
assert.equal(viewWithTagIn(widget1.icon, 934594), null, "pile=false removes widget snow caps");
setPref("pile", true);
assert(viewWithTagIn(dockView, 934593), "pile=true restores dock snowbank");
assert(viewWithTagIn(app1.icon, 934594), "pile=true restores app icon snow caps");

// 9. Toggling gyro OFF stops CoreMotion and shrinks band layers back to exact screen dimensions
setPref("gyro", false);
assert.equal(motionStarted, false, "gyro=false immediately stops CoreMotion");
advance(0.9);
const flatHomeSnow = snowContainerIn(homeBox);
assert.deepEqual(flatHomeSnow.subLayers[0].bounds, [0, 0, 390, 844], "gyro=false uses exact screen-sized depth bands");
setPref("gyro", true);
advance(0.9);

// 10. Debounced sliders, Soft Dot, Star, wind coverage, where=Lock Screen
const pathsBeforeSlider = pathCreations;
const buildsBeforeSlider = containerBuilds;
for (let r = 24; r <= 48; r += 6) setPref("rate", r);
setPref("speed", 180);
setPref("wind", 100);
assert.equal(containerBuilds, buildsBeforeSlider, "rapid slider changes are debounced");
advance(0.8);
assert.equal(pathCreations, pathsBeforeSlider, "density/speed/wind changes reuse cached flake & cap paths");

setPref("flake", "Soft Dot");
setPref("colour", "Ice");
setPref("size", 200);
setPref("rate", 999);
setPref("speed", 1);
setPref("wind", -999);
advance(1.2);
const dotFlakes = allFlakesIn(snowContainerIn(homeBox));
assert.equal(dotFlakes.length, 120, "gyro-mode flake count safely capped at 120");
assert.equal(dotFlakes.at(-1).path.state.curveCount, 4, "Soft Dot uses 4-curve Bezier circle");
assert.deepEqual(dotFlakes.at(-1).setters["setFillColor:"].state.rgba, [0.78, 0.94, 1, 1]);
// Dock snowbank updated to Ice colour too!
const iceDockShape = viewWithTagIn(dockView, 934593).state.layer.state.subLayers[0];
assert.deepEqual(iceDockShape.setters["setFillColor:"].state.rgba, [0.86, 0.96, 1, 0.96]);

setPref("where", "Lock Screen");
assert.equal(viewWithTagIn(homeRootView, 934592), null, "Home snow removed when where=Lock Screen");
assert.equal(viewWithTagIn(dockView, 934593), null, "Dock snowbank removed when where=Lock Screen");
assert.equal(viewWithTagIn(app1.icon, 934594), null, "Icon snow caps removed when where=Lock Screen");

// 11. Switch off removes every snow view, every pile cap, and stops CoreMotion
setPref("where", "Both");
advance(0.9);
turn(false);
assert.equal(motionStarted, false, "switch off stops CoreMotion");
assert.equal(viewWithTagIn(coverSheetView, 934591), null);
assert.equal(viewWithTagIn(homeRootView, 934592), null);
assert.equal(viewWithTagIn(dockView, 934593), null);
assert.equal(viewWithTagIn(app1.icon, 934594), null);
advance(5);
assert.equal(viewWithTagIn(coverSheetView, 934591), null, "timers stay quiet while switched off");
assert.equal(motionStarted, false);

turn(true);
advance(1.4);
assert(viewWithTagIn(coverSheetView, 934591), "switch on restores Lock Screen snow");
assert(viewWithTagIn(homeRootView, 934592), "switch on restores Home Screen snow");
assert(viewWithTagIn(dockView, 934593), "switch on restores Dock snowbank");
assert(viewWithTagIn(app1.icon, 934594), "switch on restores App Icon snow caps");
assert.equal(windowCreations, 0, "zero floating UIWindows ever created");
assert.deepEqual(logs, [], "zero errors logged across entire test suite");

console.log("Snowfall 1.2.0 native hosts, dock/app snowdrifts, gyro gravity, shake-to-shed and power management passed.");
