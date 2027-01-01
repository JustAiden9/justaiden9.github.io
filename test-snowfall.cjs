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
const assets = JSON.parse(pkg.script.match(/const ASSETS = (\{.*\});\n/)[1]);

let serial = 0, clock = 0, active = true;
const timers = [], hooks = {}, views = [], logs = [], gone = [];
const settings = Object.fromEntries(pkg.prefs.filter(p => p.key).map(p => [p.key, p.default]));
let locked = true, front = null;

function remote(state, methods = {}) {
  state.id = ++serial;
  const target = { state };
  let proxy;
  proxy = new Proxy(target, {
    get(t, key) {
      if (key === "state" || key === "call") {
        if (key === "call") return (sel, ...args) => {
          const name = sel.replace(/:$/, "");
          return methods[sel] ? methods[sel](...args) : methods[name] ? methods[name](...args) : invoke(proxy, sel, args);
        };
        return state;
      }
      if (methods[key]) return methods[key];
      if (typeof key !== "string") return undefined;
      if (key === "hash") return () => state.id;
      if (key === "CGImage") return () => ({ image: proxy });
      return (...args) => invoke(proxy, key.endsWith("_") ? key.slice(0, -1) + ":" : key, args);
    },
  });
  return proxy;
}
function invoke(proxy, sel, args) {
  const state = proxy.state;
  if (sel === "init") return proxy;
  if (sel === "respondsToSelector:") return args[0] === "bundleIdentifier";
  if (sel === "setFrame:") { state.frame = args[0].slice(); state.bounds = [0, 0, args[0][2], args[0][3]]; return proxy; }
  if (sel === "addSublayer:") { args[0].state.superlayer = state; state.subLayers.push(args[0].state); return proxy; }
  if (sel === "insertSublayer:atIndex:") {
    args[0].state.superlayer = state;
    state.subLayers.splice(Math.min(args[1], state.subLayers.length), 0, args[0].state);
    return proxy;
  }
  if (sel === "removeFromSuperlayer") {
    const s = state.superlayer;
    if (s) s.subLayers = s.subLayers.filter(x => x !== state);
    state.superlayer = null;
    return proxy;
  }
  if (sel === "initWithBase64EncodedString:options:") { state.b64 = args[0]; return proxy; }
  if (sel.startsWith("set") && sel.endsWith(":")) {
    state.setters = state.setters || {};
    state.setters[sel] = args[0];
    return proxy;
  }
  throw new Error("unexpected call " + sel + " on " + state.kind);
}
function layer(kind = "CALayer") {
  const state = { kind, subLayers: [], superlayer: null, frame: [0, 0, 0, 0], bounds: [0, 0, 0, 0] };
  return remote(state, {});
}
function view(kind) {
  const L = layer();
  const state = { kind, bounds: [0, 0, 390, 844], frame: [0, 0, 390, 844] };
  return remote(state, {
    bounds: () => state.bounds,
    layer: () => L,
    window: () => ({}),
  });
}
const classDefs = {
  NSData: { alloc: () => remote({ kind: "NSData" }) },
  UIImage: { imageWithData: (data) => remote({ kind: "UIImage", data }) },
  CAEmitterLayer: { alloc: () => layer("CAEmitterLayer") },
  CAEmitterCell: { alloc: () => remote({ kind: "CAEmitterCell" }) },
  CALayer: { alloc: () => layer() },
  SBLockScreenManager: { sharedInstance: () => remote({ kind: "SBLockScreenManager" }, { isUILocked: () => locked }) },
};
function cls(name) {
  const def = classDefs[name];
  if (!def) throw new Error("unexpected class " + name);
  return {
    call: (sel, ...args) => {
      const m = sel.replace(/:$/, "");
      if (def[m]) return def[m](...args);
      throw new Error("unexpected class call " + name + " " + sel);
    },
    alloc: () => def.alloc(),
    sharedInstance: () => def.sharedInstance(),
    imageWithData_: data => def.imageWithData(data),
  };
}
const env = {
  cls,
  views: (name) => views.filter(v => v.state.kind === name),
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
const prefs = [], switches = [];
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
function fire(c, s, self, ...args) {
  return hooks[c + " " + s](self, (...a) => undefined, ...args);
}
function turn(v) { active = !!v; for (const fn of switches) fn(active); }

const lockView = view("CSMainPageView"), rootView = view("SBRootFolderView");
views.push(lockView, rootView);
const iconLayer = layer(); rootView.layer().state.subLayers.push(iconLayer.state); iconLayer.state.superlayer = rootView.layer().state;
const sub = L => L.state.subLayers;
const emitters = v => sub(v.layer()).filter(l => l.kind === "CAEmitterLayer");
new Function(...Object.keys(env), pkg.script)(...Object.values(env));

advance(1.2);
assert.deepEqual(logs, []);
assert.equal(emitters(lockView).length, 1, "snow mounted on Lock Screen");
assert.equal(emitters(rootView).length, 0, "no snow on Home Screen while locked");
let em = emitters(lockView)[0];
assert.deepEqual(em.frame, [0, 0, 390, 844]);
assert.equal(em.setters["setEmitterShape:"], "line");
assert.deepEqual(em.setters["setEmitterSize:"], [390, 0]);
assert.deepEqual(em.setters["setEmitterPosition:"], [195, -24]);
assert.equal(em.setters["setMasksToBounds:"], true);
assert.equal(gone.length, 1);
let cell = em.setters["setEmitterCells:"][0].state;
assert.equal(cell.setters["setContents:"].image.state.data.state.b64, assets.snow_flake_white);
assert.equal(cell.setters["setName:"], "snowflake");
assert.equal(cell.setters["setBirthRate:"], 20);
assert.equal(cell.setters["setLifetime:"], 26);
assert.equal(cell.setters["setLifetimeRange:"], 4);
assert.equal(cell.setters["setVelocity:"], 24);
assert.equal(cell.setters["setVelocityRange:"], 22);
assert.equal(cell.setters["setEmissionLongitude:"], Math.PI / 2);
assert.equal(cell.setters["setEmissionRange:"], Math.PI / 8);
assert.equal(cell.setters["setYAcceleration:"], 15);
assert.equal(cell.setters["setXAcceleration:"], 0);
assert.equal(cell.setters["setScale:"], 0.105);
assert.equal(cell.setters["setScaleRange:"], 0.075);
assert.equal(cell.setters["setScaleSpeed:"], 0.002);

// all adjustable settings rebuild the emitter, including Soft Dot and every colour
setPref("flake", "Soft Dot"); setPref("colour", "Ice");
setPref("rate", 50); setPref("speed", 250); setPref("wind", 100); setPref("size", 200);
em = emitters(lockView)[0]; cell = em.setters["setEmitterCells:"][0].state;
assert.equal(cell.setters["setContents:"].image.state.data.state.b64, assets.snow_dot_ice);
assert.equal(cell.setters["setBirthRate:"], 50);
assert.equal(cell.setters["setYAcceleration:"], 37.5);
assert.equal(cell.setters["setXAcceleration:"], 25);
assert.equal(cell.setters["setVelocity:"], 60);
assert.equal(cell.setters["setVelocityRange:"], 55);
assert.equal(cell.setters["setScale:"], 0.21);
assert.equal(cell.setters["setScaleRange:"], 0.15);
assert.equal(cell.setters["setScaleSpeed:"], 0.004);
// values stay inside the sliders' ranges
setPref("rate", 999); setPref("speed", 1); setPref("wind", -999); setPref("size", 999);
cell = emitters(lockView)[0].setters["setEmitterCells:"][0].state;
assert.equal(cell.setters["setBirthRate:"], 60);
assert.equal(cell.setters["setYAcceleration:"], 3.75);
assert.equal(cell.setters["setXAcceleration:"], -25);
assert.equal(cell.setters["setScale:"], 0.21);
Object.assign(settings, { flake: "Snowflake", colour: "White", rate: 20, speed: 100, wind: 0, size: 100, where: "Both", front: true });
prefs.forEach(fn => fn());

// unlock: Lock Screen snow goes, Home Screen snow sits after the icon layer when in front
locked = false;
fire("SpringBoard", "frontDisplayDidChange:", {}, null);
assert.equal(emitters(lockView).length, 0);
assert.equal(emitters(rootView).length, 1);
assert.equal(sub(rootView.layer())[1].kind, "CAEmitterLayer");
// behind icons: inserted at the bottom
setPref("front", false);
assert.equal(sub(rootView.layer())[0].kind, "CAEmitterLayer");
assert.equal(sub(rootView.layer())[1], iconLayer.state);
setPref("front", true);
assert.equal(sub(rootView.layer())[1].kind, "CAEmitterLayer");
// an app in front hides Home Screen snow, leaving it brings it back
const appDisplay = remote({ kind: "SBDisplay" }, { bundleIdentifier: () => "com.example.app" });
fire("SpringBoard", "frontDisplayDidChange:", {}, appDisplay);
assert.equal(emitters(rootView).length, 0);
fire("SpringBoard", "frontDisplayDidChange:", {}, null);
assert.equal(emitters(rootView).length, 1);

// where setting and the 0.7 s check
setPref("where", "Lock Screen");
assert.equal(emitters(rootView).length, 0);
locked = true; advance(0.8);
assert.equal(emitters(lockView).length, 1);
setPref("where", "Home Screen");
assert.equal(emitters(lockView).length, 0);
locked = false; advance(0.8);
assert.equal(emitters(rootView).length, 1);

// Lock Screen page lifecycle hooks do not throw
const vc = remote({ kind: "CSMainPageContentViewController" }, { view: () => lockView });
fire("CSMainPageContentViewController", "viewDidAppear:", vc, true);
fire("CSMainPageContentViewController", "viewWillDisappear:", vc, true);
advance(0.8);
assert.deepEqual(logs, []);

// switch off removes every layer and timers do nothing; switching on brings snow back
setPref("where", "Both");
turn(false);
assert.equal(emitters(lockView).length, 0);
assert.equal(emitters(rootView).length, 0);
locked = true; advance(3);
assert.equal(emitters(lockView).length, 0);
turn(true);
assert.equal(emitters(lockView).length, 1);

assert.deepEqual(logs, []);
console.log("Snowfall package, assets, timings, lock/home switching and settings passed.");
