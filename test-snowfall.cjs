const fs = require("node:fs"), assert = require("node:assert/strict"), crypto = require("node:crypto");
const pkgFile = "packages/io.github.justaiden9.snowfall-1.0.0.json";
const entry = require("./repo.json").packages.find(p => p.id === "io.github.justaiden9.snowfall");
assert(entry, "Snowfall is listed in repo.json");
const raw = fs.readFileSync(pkgFile);
assert.equal(crypto.createHash("sha256").update(raw).digest("hex"), entry.sha256);
const pkg = JSON.parse(raw);
assert.equal(pkg.script, fs.readFileSync("source/tweaks/Snowfall/tweak.js", "utf8"));
for (const [key, kind] of [["speed", "slider"], ["wind", "slider"], ["size", "slider"]]) {
  const p = pkg.prefs.find(p => p.key === key);
  assert(p && p.kind === kind && p.min < p.default && p.default < p.max, key + " is an adjustable slider");
}

let serial = 0, clock = 0, active = true;
const timers = [], hooks = {}, views = [], logs = [], gone = [], windows = [];
const settings = Object.fromEntries(pkg.prefs.filter(p => p.key).map(p => [p.key, p.default]));
let locked = true;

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
  if (sel === "respondsToSelector:") return state.has.has(args[0]) || (args[0] in state.props) || !!methods[args[0]];
  if (sel in state.props && !args.length) return state.props[sel];
  if (sel === "hash") return state.id;
  if (sel === "init" || sel === "initWithWindowScene:" || sel === "initWithFrame:") {
    if (sel === "initWithWindowScene:") state.scene = args[0];
    if (sel === "initWithFrame:") { state.frame = args[0].slice(); state.bounds = [0, 0, args[0][2], args[0][3]]; }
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
  if (sel === "coordinateSpace") return state.coordinateSpace;
  if (sel === "addSublayer:") {
    const child = args[0].state;
    child.superlayer = state;
    state.subLayers.push(child);
    return proxy;
  }
  if (sel === "insertSublayer:atIndex:") {
    const child = args[0].state;
    child.superlayer = state;
    state.subLayers.splice(Math.min(args[1], state.subLayers.length), 0, child);
    return proxy;
  }
  if (sel === "removeFromSuperlayer") {
    const s = state.superlayer;
    if (s) s.subLayers = s.subLayers.filter(x => x !== state);
    state.superlayer = null;
    return proxy;
  }
  if (sel === "addSubview:") { state.subviews = state.subviews || []; state.subviews.push(args[0]); return proxy; }
  if (sel === "addAnimation:forKey:") { state.animations[args[1]] = args[0].state; return proxy; }
  if (sel === "moveToPoint:") { state.moveCount = (state.moveCount || 0) + 1; state.points = (state.points || 0) + 1; return proxy; }
  if (sel === "addLineToPoint:") { state.lineCount = (state.lineCount || 0) + 1; return proxy; }
  if (sel === "closePath") { state.closed = true; return proxy; }
  if (sel === "CGPath") return { pointer: "CGPath", state };
  if (sel === "CGColor") return { pointer: "CGColor", state };
  if (sel.startsWith("set") && sel.endsWith(":")) {
    const value = args[0];
    state.setters[sel] = value;
    if (sel === "setDuration:") state.duration = value;
    if (sel === "setKeyTimes:") state.times = value.slice();
    if (sel === "setValues:") state.values = value.slice();
    if (sel === "setRepeatCount:") state.repeatCount = value;
    if (sel === "setTimeOffset:") state.timeOffset = value;
    if (sel === "setRemovedOnCompletion:") state.removedOnCompletion = value;
    if (sel === "setHidden:") state.hidden = value;
    if (sel === "setPosition:") state.position = value.slice();
    if (sel === "setCornerRadius:") state.cornerRadius = value;
    if (sel === "setPath:") state.path = value;
    return proxy;
  }
  if (sel === "setHidden:") { state.hidden = args[0]; return proxy; }
  throw new Error("unexpected call " + sel + " on " + state.kind);
}

function makeLayer(kind) {
  return remote({ kind, subLayers: [], frame: [0, 0, 0, 0], bounds: [0, 0, 0, 0], animations: {}, setters: {} });
}
function makeView(kind, frame = [0, 0, 390, 844]) {
  const L = makeLayer("CALayer");
  const state = {
    kind, frame: frame.slice(), bounds: [0, 0, frame[2], frame[3]],
    has: ["bounds", "layer", "addSubview:"], props: {}, layer: L, subviews: []
  };
  return remote(state);
}
function makeColor(red, green, blue, alpha) {
  return remote({ kind: "UIColor", rgba: [red, green, blue, alpha], has: ["CGColor"] });
}
function makePath() {
  return remote({ kind: "UIBezierPath", has: ["CGPath", "moveToPoint:", "addLineToPoint:", "closePath"] });
}
function makeAnimation(keyPath) {
  return remote({ kind: "CAKeyframeAnimation", keyPath, has: [] });
}

const coordinator = remote({
  kind: "UICoordinateSpace",
  bounds: [0, 0, 390, 844],
  has: ["bounds"],
});
const scene = remote({
  kind: "UIWindowScene",
  has: ["hash", "coordinateSpace"],
  coordinateSpace: coordinator,
});
const app = remote({
  kind: "UIApplication",
  has: ["embeddedDisplayWindowScene"],
  props: { embeddedDisplayWindowScene: scene },
});
const manager = remote({
  kind: "SBLockScreenManager",
  has: ["isUILocked"],
}, {
  "isUILocked": () => locked,
});
const classDefs = {
  UIWindow: { alloc: () => { const w = remote({ kind: "UIWindow", subviews: [], has: [] }); windows.push(w); return w; } },
  UIView: { alloc: () => makeView("UIView") },
  CALayer: { layer: () => makeLayer("CALayer"), alloc: () => makeLayer("CALayer") },
  CAShapeLayer: { layer: () => makeLayer("CAShapeLayer"), alloc: () => makeLayer("CAShapeLayer") },
  CAKeyframeAnimation: { "animationWithKeyPath:": keyPath => makeAnimation(keyPath), alloc: () => makeAnimation(null) },
  UIBezierPath: { bezierPath: () => makePath(), alloc: () => makePath() },
  UIColor: {
    "colorWithRed:green:blue:alpha:": (...args) => makeColor(...args),
    clearColor: () => makeColor(0, 0, 0, 0),
    alloc: () => remote({ kind: "UIColor", rgba: [0, 0, 0, 0] }),
  },
  UIApplication: { sharedApplication: () => app },
  SBLockScreenManager: {
    sharedInstance: () => manager,
    sharedInstanceForMainDisplay: () => manager,
  },
};
function cls(name) {
  const def = classDefs[name];
  if (!def) throw new Error("unexpected class " + name);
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
        if (!def[sel]) throw new Error("unexpected class call " + name + " " + sel);
        return def[sel](...args);
      };
    },
  });
}

const prefs = [], switches = [];
const env = {
  cls,
  views: name => views.filter(v => v.state.kind === name),
  hook: (c, s, fn) => { hooks[c + " " + s] = fn; return true; },
  after: (s, fn) => timers.push({ at: clock + s * 1000, every: 0, fn }),
  every: (s, fn) => { const r = { at: clock + s * 1000, every: s * 1000, fn }; timers.push(r); return () => { r.stopped = true; }; },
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
    if (active) next.fn();
  }
  clock = target;
}
function setPref(k, v) { settings[k] = v; for (const fn of prefs) fn(); }
function fire(c, s, self, ...args) { return hooks[c + " " + s](self, (...a) => undefined, ...args); }
function turn(v) { active = !!v; for (const fn of switches) fn(active); }

const lockView = makeView("CSMainPageView"), rootView = makeView("SBRootFolderView");
views.push(lockView, rootView);
const iconLayer = makeLayer("CALayer");
rootView.state.layer.state.subLayers.push(iconLayer.state);
iconLayer.state.superlayer = rootView.state.layer.state;

const sub = L => L.state.subLayers;
const containerIn = L => sub(L).find(l => l.kind === "CALayer" && l.setters["setMasksToBounds:"] === true);
const layerOf = doc => windows[0].state.subviews[0].layer();
const windowHidden = () => windows[0].state.hidden;
const close = (a, b) => Math.abs(a - b) < 1e-9;

new Function(...Object.keys(env), pkg.script)(...Object.values(env));

advance(1.2);
assert.deepEqual(logs, []);
assert.equal(windows.length, 1, "one overlay window created");
assert.equal(gone.length, 1, "window is cleaned up when the tweak is gone");
assert.equal(windowHidden(), false, "lock screen snow window is visible");
let snow = containerIn(layerOf(lockView));
assert(snow, "snow container is on the lock screen overlay");
assert.deepEqual(snow.frame, [0, 0, 390, 844]);
assert.equal(snow.setters["setMasksToBounds:"], true);
assert.equal(snow.subLayers.length, 60, "default rate gives 60 snowflakes");
let flake = snow.subLayers[0];
assert.equal(flake.kind, "CAShapeLayer");
assert.deepEqual(flake.setters["setFillColor:"], null);
assert.equal(flake.setters["setStrokeColor:"].pointer, "CGColor");
assert.deepEqual(flake.setters["setStrokeColor:"].state.rgba, [1, 1, 1, 1]);
assert.equal(flake.setters["setLineCap:"], "round");
assert.equal(flake.setters["setLineJoin:"], "round");
assert(flake.setters["setLineWidth:"] > 0);
assert.equal(flake.path.pointer, "CGPath");
assert.equal(flake.path.state.moveCount, 15);
assert.equal(flake.path.state.lineCount, 15);
assert.equal(!!flake.path.state.closed, false);
assert.deepEqual(Object.keys(flake.animations).sort(),
  ["opacity", "position.x", "position.y", "transform.rotation.z"]);
const defaultDuration = flake.animations["position.y"].duration;
assert(defaultDuration > 8 && defaultDuration < 12, "default fall duration is about 10s");
assert.equal(flake.animations["position.y"].repeatCount, 1e9);
assert.equal(flake.animations["position.y"].removedOnCompletion, false);
assert.deepEqual(flake.animations["position.y"].times, [0, 1]);
assert.equal(flake.animations["position.y"].values.length, 2);
assert(flake.animations["position.y"].values[0] < 0);
assert(flake.animations["position.y"].values[1] > 844);
assert.equal(flake.animations["position.x"].values.length, 3);
assert(flake.animations["position.x"].values[2] === flake.animations["position.x"].values[0],
  "default wind 0 has no net sideways travel");
assert.notEqual(flake.animations["position.x"].values[1], flake.animations["position.x"].values[0],
  "snow still sways sideways with no wind");
assert.deepEqual(flake.animations["opacity"].times, [0, 0.1, 0.9, 1]);
assert.equal(flake.animations["opacity"].values.length, 4);
assert.equal(flake.animations["opacity"].values[0], 0);
assert.equal(flake.animations["opacity"].values[3], 0);
assert.deepEqual(flake.animations["transform.rotation.z"].values.map(Math.abs),
  [0, Math.PI * 2]);

// all adjustable settings rebuild the snow, including Soft Dot and every colour
setPref("flake", "Soft Dot"); setPref("colour", "Ice");
setPref("rate", 50); setPref("speed", 250); setPref("wind", 100); setPref("size", 200);
snow = containerIn(layerOf(lockView));
assert(snow, "settings rebuild keeps snow mounted");
assert.equal(layerOf(lockView).state.subLayers.length, 1, "old container is removed on rebuild");
assert.equal(snow.subLayers.length, 150, "rate is capped at 150 snowflakes");
let dot = snow.subLayers[0];
assert.equal(dot.kind, "CAShapeLayer");
assert.equal(dot.path, undefined, "soft dot does not need a path");
assert.equal(dot.setters["setBackgroundColor:"].pointer, "CGColor");
assert.deepEqual(dot.setters["setBackgroundColor:"].state.rgba, [0.78, 0.93, 1, 1]);
assert(dot.cornerRadius > 3.4 && dot.cornerRadius <= 7.92, "size 200% scales the dot radius");
assert(close(dot.bounds[2], dot.cornerRadius * 2));
assert.deepEqual(Object.keys(dot.animations).sort(), ["opacity", "position.x", "position.y"]);
assert(close(dot.animations["position.y"].duration, defaultDuration / 2.5),
  "speed 250% makes flakes fall 2.5x faster");
assert(dot.animations["position.x"].values[2] - dot.animations["position.x"].values[0] > 500,
  "wind 100 pushes snow from left to right");

// values stay inside the sliders' ranges
setPref("rate", 999); setPref("speed", 1); setPref("wind", -999); setPref("size", 999);
snow = containerIn(layerOf(lockView));
assert.equal(snow.subLayers.length, 150);
dot = snow.subLayers[0];
assert(dot.animations["position.x"].values[2] < dot.animations["position.x"].values[0],
  "negative wind pushes snow from right to left");
assert(close(dot.animations["position.y"].duration, defaultDuration * 4),
  "speed 25% (slider minimum) falls 4x slower");
assert(dot.bounds[2] <= 15.84 + 1e-9 && dot.bounds[2] >= 6.86 - 1e-9,
  "size is clamped to 200%");
assert.equal(settings.wind, -999, "mock pref stores the raw slider value");

// reset to defaults
Object.assign(settings, { flake: "Snowflake", colour: "White", rate: 20, speed: 100, wind: 0, size: 100, where: "Both", front: true });
prefs.forEach(fn => fn());
snow = containerIn(layerOf(lockView));
assert.equal(snow.subLayers.length, 60);

// unlock: Lock Screen window hides, Home Screen uses the same in-front window
locked = false;
fire("SpringBoard", "frontDisplayDidChange:", {}, null);
assert.equal(windowHidden(), false, "home screen snow window is visible");
snow = containerIn(layerOf(rootView));
assert(snow, "home screen snow is in front of icons by default");
assert.equal(rootView.state.layer.state.subLayers[0], iconLayer.state, "icon layer stays in place");
// behind icons: inserted at index 0 of SBRootFolderView's layer and overlay hidden
setPref("front", false);
snow = containerIn(rootView.state.layer);
assert(snow, "home snow attaches behind icons when front is off");
assert.equal(rootView.state.layer.state.subLayers[0], snow);
assert.equal(rootView.state.layer.state.subLayers[1], iconLayer.state);
assert.equal(windowHidden(), true, "overlay hides when snow is behind icons");
// in front again
setPref("front", true);
assert(containerIn(layerOf(rootView)), "home snow moves back to the overlay window");
assert.equal(rootView.state.layer.state.subLayers.length, 1, "behind-icons container is removed");
assert.equal(rootView.state.layer.state.subLayers[0], iconLayer.state);
assert.equal(windowHidden(), false);
// an app in front hides Home Screen snow, leaving it brings it back
const appDisplay = remote({
  kind: "SBDisplay",
  has: ["bundleIdentifier"],
}, {
  "bundleIdentifier": () => "com.example.app",
});
fire("SpringBoard", "frontDisplayDidChange:", {}, appDisplay);
assert.equal(windowHidden(), true, "snow hides in front of apps");
fire("SpringBoard", "frontDisplayDidChange:", {}, null);
assert.equal(windowHidden(), false);
assert(containerIn(layerOf(rootView)));

// where setting and the 0.5 s check
setPref("where", "Lock Screen");
assert.equal(windowHidden(), true, "no snow on Home Screen when set to Lock Screen");
locked = true; advance(0.8);
assert.equal(windowHidden(), false);
assert(containerIn(layerOf(lockView)));
setPref("where", "Home Screen");
assert.equal(windowHidden(), true, "no snow on Lock Screen when set to Home Screen");
locked = false; advance(0.8);
assert.equal(windowHidden(), false);
assert(containerIn(layerOf(rootView)));

// Lock Screen page lifecycle hooks do not throw
const vc = remote({ kind: "CSMainPageContentViewController", has: ["view"] });
fire("CSMainPageContentViewController", "viewDidAppear:", vc, true);
fire("CSMainPageContentViewController", "viewWillDisappear:", vc, true);
advance(0.8);
assert.deepEqual(logs, []);

// switch off removes every layer and timers do nothing; switching on brings snow back
setPref("where", "Both");
turn(false);
assert.equal(containerIn(layerOf(rootView)), undefined, "switch off removes snow layers");
assert.equal(containerIn(rootView.state.layer), undefined);
assert.equal(windowHidden(), true, "switch off hides the overlay");
locked = true; advance(3);
assert.equal(containerIn(layerOf(lockView)), undefined, "timers do not rebuild while off");
turn(true);
assert.equal(windowHidden(), false);
assert(containerIn(layerOf(lockView)), "switch on brings snow back");
advance(20);
assert(containerIn(layerOf(lockView)), "snow stays mounted across its long repeating animations");

assert.deepEqual(logs, []);
console.log("Snowfall package, layers, timings, lock/home switching and settings passed.");
