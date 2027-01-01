const fs = require("node:fs");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const cove = require("./source/tweaks/Cove/tweak.js");

// ---------------- 1. Repo & package integrity ----------------
const pkgFile = "packages/io.github.justaiden9.cove-1.0.0.json";
const repo = require("./repo.json");
const entry = repo.packages.find(p => p.id === "io.github.justaiden9.cove");
assert(entry, "Cove is listed in repo.json");
assert.equal(entry.file, pkgFile);
assert.equal(entry.only, "bar", "Cove targets bar (standard) iPhones");
assert(fs.existsSync("icons/io.github.justaiden9.cove.png"), "published Cove icon exists");
assert(fs.existsSync("source/tweaks/Cove/icon.png"), "source Cove icon exists");

const raw = fs.readFileSync(pkgFile);
assert.equal(crypto.createHash("sha256").update(raw).digest("hex"), entry.sha256, "sha256 matches");
const pkg = JSON.parse(raw);
assert.equal(pkg.script, fs.readFileSync("source/tweaks/Cove/tweak.js", "utf8"), "script matches source");

const validKinds = new Set(["switch", "slider", "text", "choice", "note"]);
for (const p of pkg.prefs) {
  assert(validKinds.has(p.kind), "valid pref kind: " + p.kind);
  if (p.kind !== "note") assert(p.key, "non-note pref needs key");
}

// ---------------- 2. Pure geometry & topology invariants ----------------
const m14 = cove.coveMetrics(390, 844, 47, "iPhone14,7", "Auto", 0, 0);
assert.equal(m14.wide, false, "iPhone 14 auto-detects narrow notch");
assert.equal(m14.notchW, 162);
assert.equal(m14.notchH, 32);
assert.equal(m14.contentTop, 36, "content renders strictly below physical notch");

const m12 = cove.coveMetrics(390, 844, 47, "iPhone13,2", "Auto", 0, 0);
assert.equal(m12.wide, true, "iPhone 12 auto-detects wide notch");
assert(m12.notchW >= 200, "wide notch is >= 200pt");

const mAdj = cove.coveMetrics(390, 844, 47, "iPhone14,7", "Auto", 99, 99);
assert.equal(mAdj.notchW, 182, "widthAdjust clamps at +20pt");
assert.equal(mAdj.dropAdjust, 10, "dropAdjust clamps at +10pt");

const allModes = [
  "idle", "compact", "hud-compact", "hud", "banner",
  "expanded-media", "expanded-flashlight", "expanded-notification", "expanded-shelf"
];
const expectedBodyOps = ["M", "C", "L", "C", "L", "C", "L", "C", "Z"];
const expectedRimOps = ["M", "L", "C", "L", "C", "L"];

for (const mode of allModes) {
  const spec = cove.coveStateSpec(mode, m14);
  const body = cove.covePathSegments(m14.cx, spec.w, spec.h, spec.ear, spec.r);
  const rim = cove.coveRimSegments(m14.cx, spec.w, spec.h, spec.ear, spec.r);
  assert.deepEqual(body.map(s => s[0]), expectedBodyOps, mode + " keeps identical Bezier morph topology");
  assert.deepEqual(rim.map(s => s[0]), expectedRimOps, mode + " rim excludes top bezel segment");
  assert.equal(body[0][2], 0, mode + " left ear anchors at y=0");
  assert.equal(body[7][6], 0, mode + " right ear anchors at y=0");
  assert(rim[0][2] > 0, mode + " rim starts below y=0");
  assert(cove.coveSegmentsToSvg(body).includes("C"), "SVG serialization works");
}

const compactSpec = cove.coveStateSpec("compact", m14);
assert(compactSpec.w <= m14.screenW - 140, "compact chin clears status bar clock and battery");
assert(compactSpec.h > m14.contentTop + 20, "compact chin leaves clean visible lane below notch");
assert.equal(cove.coveFormatDuration(244), "4:04");
assert.equal(cove.coveFormatSpeed(512), "512 B/s");
assert.equal(cove.coveFormatSpeed(1536), "1.5 KB/s");
assert.equal(cove.coveFormatSpeed(2621440), "2.5 MB/s");
assert.equal(cove.coveAudioRouteIcon("BluetoothA2DPOutput", "Aiden's AirPods Pro"), "airpodspro");
assert.equal(cove.coveAudioRouteIcon("CarAudio", "CarPlay"), "car.fill");

// ---------------- 3. Mock SpringBoard runtime helper ----------------
function createMockRuntime(opts = {}) {
  const withNewClass = opts.newClass !== false;
  let serial = 0, clock = 0, active = true;
  const timers = [], hooks = {}, logs = [], gone = [], windows = [], customClasses = {};
  const launchedApps = [], mediaActions = [], haptics = [];
  let tookScreenshot = 0, simulatedLock = 0;

  const settings = Object.fromEntries(pkg.prefs.filter(p => p.key).map(p => [p.key, p.default]));
  const prefsListeners = [], switchListeners = [];

  const mock = {
    locked: false,
    orientation: 1,
    screenOn: true,
    media: {
      hasTrack: false,
      playing: false,
      title: "",
      artist: "",
      bundleId: "com.apple.Music",
      duration: 210,
      elapsed: 45,
      rate: 1
    },
    flashlightLevel: 0,
    ringerMuted: false,
    batteryState: 1, // unplugged
    batteryLevel: 0.84,
    lowPower: false,
    audioPortType: "Speaker",
    audioPortName: "iPhone",
    trafficBytes: [100000, 20000]
  };

  function selFor(name, n) {
    if (name.includes(":") || !n || !name.endsWith("_")) return name;
    const base = name.slice(0, -1), parts = base.split("_");
    if (n === 1) return base + ":";
    if (parts.length === n) return parts.join(":") + ":";
    return base + ":";
  }

  function remote(state, methods = {}) {
    state.id = state.id || ++serial;
    state.subviews = state.subviews || [];
    state.subLayers = state.subLayers || [];
    state.gestures = state.gestures || [];
    state.targets = state.targets || [];
    state.animations = state.animations || {};
    state.setters = state.setters || {};
    state.props = state.props || {};
    state.has = new Set(state.has || []);
    let proxy;
    proxy = new Proxy({ state, methods }, {
      get(t, key) {
        if (key === "state") return state;
        if (key === "methods") return methods;
        if (key === "call") return (sel, ...args) => invoke(proxy, sel, args);
        if (key in methods) return methods[key];
        if (typeof key !== "string" || key === "then" || key === "toJSON") return undefined;
        return (...args) => invoke(proxy, selFor(key, args.length), args);
      }
    });
    return proxy;
  }

  function invoke(proxy, sel, args) {
    const state = proxy.state, methods = proxy.methods || {};
    if (methods[sel]) return methods[sel](...args);
    if (sel === "respondsToSelector:") {
      return state.has.has(args[0]) || (args[0] in state.props) || !!methods[args[0]] ||
        sel.startsWith("set");
    }
    if (sel in state.props && !args.length) return state.props[sel];
    if (sel === "hash") return state.id;
    if (sel === "init" || sel === "initWithWindowScene:" || sel === "initWithFrame:" ||
        sel === "initWithStyle:" || sel === "initWithTarget:action:") {
      if (sel === "initWithWindowScene:") state.scene = args[0];
      if (sel === "initWithFrame:") {
        state.frame = args[0].slice();
        state.bounds = [0, 0, args[0][2], args[0][3]];
      }
      if (sel === "initWithStyle:") state.style = args[0];
      if (sel === "initWithTarget:action:") { state.target = args[0]; state.action = args[1]; }
      return proxy;
    }
    if (sel === "setFrame:") {
      state.frame = args[0].slice();
      state.bounds = [0, 0, args[0][2], args[0][3]];
      return proxy;
    }
    if (sel === "frame") return state.frame || [0, 0, 0, 0];
    if (sel === "bounds") return state.bounds || [0, 0, 0, 0];
    if (sel === "layer") return state.layer;
    if (sel === "subviews") return state.subviews.slice();
    if (sel === "tag") return state.tag || 0;
    if (sel === "addSubview:") {
      args[0].state.superview = proxy;
      state.subviews.push(args[0]);
      return proxy;
    }
    if (sel === "removeFromSuperview") {
      const sv = state.superview;
      if (sv) sv.state.subviews = sv.state.subviews.filter(x => x !== proxy);
      state.superview = null;
      return proxy;
    }
    if (sel === "addSublayer:") {
      args[0].state.superlayer = state;
      state.subLayers.push(args[0].state);
      return proxy;
    }
    if (sel === "addGestureRecognizer:") {
      state.gestures.push(args[0]);
      return proxy;
    }
    if (sel === "addTarget:action:forControlEvents:") {
      state.targets.push({ target: args[0], action: args[1], events: args[2] });
      return proxy;
    }
    if (sel === "addAnimation:forKey:") {
      state.animations[args[1]] = args[0].state;
      return proxy;
    }
    if (sel === "presentationLayer") return proxy;
    if (sel === "path") return state.path || null;
    if (sel === "settlingDuration") return 0.45;
    if (sel === "moveToPoint:") { state.ops = (state.ops || 0) + 1; return proxy; }
    if (sel === "addLineToPoint:") { state.ops = (state.ops || 0) + 1; return proxy; }
    if (sel === "addCurveToPoint:controlPoint1:controlPoint2:") { state.ops = (state.ops || 0) + 1; return proxy; }
    if (sel === "closePath") { state.closed = true; return proxy; }
    if (sel === "CGPath") return { pointer: "CGPath", state };
    if (sel === "CGColor") return { pointer: "CGColor", state };
    if (sel === "imageWithRenderingMode:") return proxy;
    if (sel === "setTitle:forState:") { state.title = args[0]; return proxy; }
    if (sel === "setTitleColor:forState:" || sel === "setImage:forState:") { state.setters[sel] = args[0]; return proxy; }
    if (sel === "setValue:forKeyPath:") { state.setters[args[1]] = args[0]; return proxy; }
    if (sel === "titleLabel") return state.titleLabel || (state.titleLabel = makeView("UILabel"));
    if (sel === "prepare") return proxy;
    if (sel === "impactOccurred") { haptics.push(state.style || 0); return proxy; }
    if (sel === "safeAreaInsets") return [47, 0, 34, 0];
    if (sel === "isHidden") return !!state.hidden;
    if (sel.startsWith("set") && sel.endsWith(":")) {
      state.setters[sel] = args[0];
      if (sel === "setHidden:") state.hidden = !!args[0];
      if (sel === "setTag:") state.tag = args[0];
      if (sel === "setPath:") state.path = args[0];
      if (sel === "setText:") state.text = args[0];
      if (sel === "setOpacity:") state.opacity = args[0];
      if (sel === "setUserInteractionEnabled:") state.userInteractionEnabled = !!args[0];
      if (sel === "setMask:") state.mask = args[0];
      return proxy;
    }
    // Custom class methods created via newClass
    if (state.customMethods && state.customMethods[sel]) {
      return state.customMethods[sel](proxy, () => 0, ...args);
    }
    throw new Error("unexpected call " + sel + " on " + state.kind);
  }

  function makeLayer(kind) {
    return remote({
      kind,
      has: ["setPath:", "path", "presentationLayer", "setCornerCurve:", "setMask:", "setValue:forKeyPath:"]
    });
  }
  function makeView(kind, frame = [0, 0, 390, 844]) {
    return remote({
      kind,
      frame: frame.slice(),
      bounds: [0, 0, frame[2], frame[3]],
      layer: makeLayer("CALayer"),
      has: ["layer", "bounds", "frame", "subviews", "setTag:", "tag", "setUserInteractionEnabled:", "titleLabel"]
    });
  }

  const ringerControl = remote({
    kind: "SBRingerControl",
    has: ["_accessibilityIsRingerMuted", "setRingerMuted:withFeedback:reason:clientType:"]
  }, {
    "_accessibilityIsRingerMuted": () => mock.ringerMuted,
    "setRingerMuted:withFeedback:reason:clientType:": (muted) => { mock.ringerMuted = !!muted; }
  });

  const screen = remote({ kind: "UIScreen", has: ["bounds", "scale"] }, {
    bounds: () => [0, 0, 390, 844],
    scale: () => 3
  });
  const scene = remote({ kind: "UIWindowScene", has: ["screen", "activationState"] }, {
    screen: () => screen,
    activationState: () => 0
  });
  const app = remote({
    kind: "UIApplication",
    has: [
      "embeddedDisplayWindowScene", "activeInterfaceOrientation", "ringerControl",
      "launchApplicationWithIdentifier:suspended:", "takeScreenshot", "_simulateLockButtonPress"
    ],
    props: { embeddedDisplayWindowScene: scene, ringerControl }
  }, {
    activeInterfaceOrientation: () => mock.orientation,
    "launchApplicationWithIdentifier:suspended:": (bid) => { launchedApps.push(bid); },
    takeScreenshot: () => { tookScreenshot++; },
    _simulateLockButtonPress: () => { simulatedLock++; }
  });

  const mediaCtrl = remote({
    kind: "SBMediaController",
    has: [
      "hasTrack", "isPlaying", "nowPlayingTitle", "nowPlayingArtist",
      "_nowPlayingInfo", "nowPlayingApplication",
      "togglePlayPauseForEventSource:", "changeTrack:eventSource:"
    ]
  }, {
    hasTrack: () => mock.media.hasTrack,
    isPlaying: () => mock.media.playing,
    nowPlayingTitle: () => mock.media.title,
    nowPlayingArtist: () => mock.media.artist,
    _nowPlayingInfo: () => ({
      kMRMediaRemoteNowPlayingInfoTitle: mock.media.title,
      kMRMediaRemoteNowPlayingInfoArtist: mock.media.artist,
      kMRMediaRemoteNowPlayingInfoDuration: mock.media.duration,
      kMRMediaRemoteNowPlayingInfoElapsedTime: mock.media.elapsed,
      kMRMediaRemoteNowPlayingInfoPlaybackRate: mock.media.rate
    }),
    nowPlayingApplication: () => remote({ kind: "SBApplication", has: ["bundleIdentifier"] }, {
      bundleIdentifier: () => mock.media.bundleId
    }),
    "togglePlayPauseForEventSource:": () => {
      mediaActions.push("togglePlayPause");
      mock.media.playing = !mock.media.playing;
    },
    "changeTrack:eventSource:": (dir) => {
      mediaActions.push(dir > 0 ? "next" : "prev");
    }
  });

  const flashCtrl = remote({
    kind: "SBUIFlashlightController",
    has: ["level", "setLevel:"]
  }, {
    level: () => mock.flashlightLevel,
    "setLevel:": (lvl) => { mock.flashlightLevel = lvl; }
  });

  const uiDevice = remote({
    kind: "UIDevice",
    has: ["setBatteryMonitoringEnabled:", "batteryState", "batteryLevel"]
  }, {
    "setBatteryMonitoringEnabled:": () => {},
    batteryState: () => mock.batteryState,
    batteryLevel: () => mock.batteryLevel
  });

  const procInfo = remote({
    kind: "NSProcessInfo",
    has: ["isLowPowerModeEnabled"]
  }, {
    isLowPowerModeEnabled: () => mock.lowPower
  });

  const audioSess = remote({
    kind: "AVAudioSession",
    has: ["currentRoute"]
  }, {
    currentRoute: () => remote({ kind: "AVAudioSessionRouteDescription", has: ["outputs"] }, {
      outputs: () => [
        remote({ kind: "AVAudioSessionPortDescription", has: ["portType", "portName"] }, {
          portType: () => mock.audioPortType,
          portName: () => mock.audioPortName
        })
      ]
    })
  });

  const coverMgr = remote({
    kind: "SBCoverSheetPresentationManager",
    has: ["isVisible", "isDismissGestureActive"]
  }, {
    isVisible: () => mock.locked,
    isDismissGestureActive: () => false
  });

  const backlight = remote({ kind: "SBBacklightController", has: ["screenIsOn"] }, {
    screenIsOn: () => mock.screenOn
  });

  const classDefs = {
    UIApplication: { sharedApplication: () => app },
    UIScreen: { mainScreen: () => screen },
    UIWindow: {
      alloc: () => {
        const w = makeView("UIWindow");
        w.state.has.add("initWithWindowScene:");
        w.state.has.add("_setSecure:");
        w.state.has.add("safeAreaInsets");
        windows.push(w);
        return w;
      }
    },
    UIView: { alloc: () => makeView("UIView") },
    UIButton: { alloc: () => makeView("UIButton") },
    UILabel: { alloc: () => makeView("UILabel") },
    UIImageView: { alloc: () => makeView("UIImageView") },
    UIImage: {
      "systemImageNamed:": (name) => remote({ kind: "UIImage", props: { name }, has: ["imageWithRenderingMode:"] }),
      "systemImageNamed:withConfiguration:": (name) => remote({ kind: "UIImage", props: { name }, has: ["imageWithRenderingMode:"] }),
      "_applicationIconImageForBundleIdentifier:format:scale:": (bid) => remote({ kind: "UIImage", props: { bundleId: bid }, has: [] }),
      "imageWithData:": () => remote({ kind: "UIImage", has: [] })
    },
    UIImageSymbolConfiguration: {
      "configurationWithPointSize:weight:": () => remote({ kind: "UIImageSymbolConfiguration", has: [] })
    },
    UIFont: {
      "systemFontOfSize:": (s) => remote({ kind: "UIFont", props: { s }, has: [] }),
      "boldSystemFontOfSize:": (s) => remote({ kind: "UIFont", props: { s, bold: true }, has: [] }),
      "systemFontOfSize:weight:": (s, w) => remote({ kind: "UIFont", props: { s, w }, has: [] }),
      "monospacedDigitSystemFontOfSize:weight:": (s, w) => remote({ kind: "UIFont", props: { s, w, mono: true }, has: [] })
    },
    UIColor: {
      "colorWithRed:green:blue:alpha:": (...rgba) => remote({ kind: "UIColor", rgba, has: ["CGColor"] }),
      clearColor: () => remote({ kind: "UIColor", rgba: [0, 0, 0, 0], has: ["CGColor"] }),
      blackColor: () => remote({ kind: "UIColor", rgba: [0, 0, 0, 1], has: ["CGColor"] }),
      whiteColor: () => remote({ kind: "UIColor", rgba: [1, 1, 1, 1], has: ["CGColor"] })
    },
    CALayer: { layer: () => makeLayer("CALayer") },
    CAShapeLayer: { layer: () => makeLayer("CAShapeLayer") },
    CASpringAnimation: {
      "animationWithKeyPath:": (kp) => remote({ kind: "CASpringAnimation", keyPath: kp, has: ["settlingDuration"] })
    },
    CAKeyframeAnimation: {
      "animationWithKeyPath:": (kp) => remote({ kind: "CAKeyframeAnimation", keyPath: kp, has: [] })
    },
    CATransaction: {
      begin: () => {},
      commit: () => {},
      "setDisableActions:": () => {}
    },
    UIBezierPath: {
      bezierPath: () => remote({ kind: "UIBezierPath", has: ["CGPath"] })
    },
    UITapGestureRecognizer: {
      alloc: () => remote({ kind: "UITapGestureRecognizer", has: ["setCancelsTouchesInView:"] })
    },
    UILongPressGestureRecognizer: {
      alloc: () => remote({ kind: "UILongPressGestureRecognizer", has: ["setCancelsTouchesInView:", "state"], props: { state: 1 } })
    },
    UISwipeGestureRecognizer: {
      alloc: () => remote({ kind: "UISwipeGestureRecognizer", has: ["setCancelsTouchesInView:"] })
    },
    UIImpactFeedbackGenerator: {
      alloc: () => remote({ kind: "UIImpactFeedbackGenerator", has: ["initWithStyle:", "prepare", "impactOccurred"] })
    },
    SBMediaController: { sharedInstance: () => mediaCtrl },
    SBUIFlashlightController: { sharedInstance: () => flashCtrl },
    UIDevice: { currentDevice: () => uiDevice },
    NSProcessInfo: { processInfo: () => procInfo },
    AVAudioSession: { sharedInstance: () => audioSess },
    SBCoverSheetPresentationManager: { sharedInstanceForMainDisplay: () => coverMgr },
    SBBacklightController: { sharedInstanceForMainDisplay: () => backlight }
  };

  function cls(name) {
    if (customClasses[name]) return customClasses[name];
    const def = classDefs[name];
    if (!def) return null;
    return new Proxy({}, {
      get(t, key) {
        if (key === "call") return (sel, ...args) => {
          if (sel === "respondsToSelector:") return !!def[args[0]];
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
      }
    });
  }

  function newClass(name, above, methods) {
    const methodMap = {};
    for (const [sel, pair] of Object.entries(methods)) methodMap[sel] = pair[1];
    const klass = {
      alloc: () => remote({ kind: name, customMethods: methodMap, has: Object.keys(methodMap) })
    };
    customClasses[name] = klass;
    return klass;
  }

  const env = {
    cls,
    views: () => [],
    hook: (c, s, fn) => { hooks[c + " " + s] = fn; return true; },
    after: (s, fn) => timers.push({ at: clock + s * 1000, every: 0, fn }),
    every: (s, fn) => { const r = { at: clock + s * 1000, every: s * 1000, fn }; timers.push(r); return () => { r.stopped = true; }; },
    pref: k => settings[k],
    onPrefs: fn => prefsListeners.push(fn),
    onSwitch: fn => switchListeners.push(fn),
    whenGone: (o, sel, arg) => gone.push([o.state, sel, arg]),
    traffic: () => mock.trafficBytes.slice(),
    log: (...a) => logs.push(a.join(" ")),
    device: { model: "iPhone14,7", system: "27.0.1", width: 390, height: 844, scale: 3, duo: false }
  };
  if (withNewClass) env.newClass = newClass;

  new Function(...Object.keys(env), pkg.script)(...Object.values(env));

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

  function findViews(root, pred, out = []) {
    if (!root) return out;
    if (pred(root)) out.push(root);
    for (const c of root.state.subviews || []) findViews(c, pred, out);
    return out;
  }
  function texts() {
    return findViews(windows[0], v => v.state.kind === "UILabel").map(v => v.state.text);
  }
  function buttonByTag(tag) {
    return findViews(windows[0], v => v.state.kind === "UIButton" && v.state.tag === tag)[0];
  }
  function tapButton(tag) {
    const btn = buttonByTag(tag);
    assert(btn, "button with tag " + tag + " exists");
    const rec = btn.state.targets.find(t => (t.events & 64) !== 0);
    assert(rec, "button " + tag + " has TouchUpInside handler");
    rec.target.call(rec.action, btn);
  }
  function shellView() { return windows[0].state.subviews[1]; }
  function scrimView() { return windows[0].state.subviews[0]; }
  function triggerGesture(kind) {
    const g = shellView().state.gestures.find(x => x.state.kind === kind);
    assert(g, "gesture " + kind + " is installed");
    g.state.target.call(g.state.action, g);
  }
  function tapScrim() {
    const s = scrimView();
    const rec = s.state.targets.find(t => (t.events & 64) !== 0);
    assert(rec, "scrim has click handler");
    rec.target.call(rec.action, s);
  }
  function setPref(k, v) { settings[k] = v; prefsListeners.forEach(fn => fn()); }
  function turn(v) { active = !!v; switchListeners.forEach(fn => fn(active)); }
  function fireHook(c, s, ...args) {
    const fn = hooks[c + " " + s];
    assert(fn, "hook exists: " + c + " " + s);
    let origCalled = false;
    const res = fn({}, () => { origCalled = true; }, ...args);
    return { res, origCalled };
  }

  return {
    mock, windows, hooks, logs, gone, launchedApps, mediaActions, haptics,
    get tookScreenshot() { return tookScreenshot; },
    get simulatedLock() { return simulatedLock; },
    advance, texts, buttonByTag, tapButton, shellView, scrimView,
    triggerGesture, tapScrim, setPref, turn, fireHook, findViews
  };
}

// ---------------- 4. Resident-mode full end-to-end tests ----------------
const rt = createMockRuntime({ newClass: true });
assert.equal(rt.windows.length, 1, "single Cove overlay window");
assert.equal(rt.gone.length, 1, "deadman cleanup registered via whenGone");
assert(rt.hooks["SBNotificationBannerDestination postNotificationRequest:"], "notification hook installed");
assert(rt.hooks["SBMediaController _mediaRemoteNowPlayingInfoDidChange:"], "media hook installed");
assert(rt.hooks["SBRingerControl setRingerMuted:withFeedback:reason:clientType:"], "ringer hook installed");

// Startup tick initializes baselines without spurious HUDs
rt.advance(0.5);
const idleWinFrame = rt.windows[0].state.frame;
assert(idleWinFrame[0] >= 98 && idleWinFrame[2] < 200 && idleWinFrame[3] <= 44,
  "idle window tightly hugs the physical notch without touching status bar or apps");
assert.equal(rt.scrimView().state.hidden, true, "scrim is hidden while idle");

// Tap idle notch -> Quick Shelf opens full-screen scrim with live battery & speed
rt.mock.trafficBytes = [204800, 40960];
rt.triggerGesture("UITapGestureRecognizer");
assert.equal(rt.scrimView().state.hidden, false, "Quick Shelf activates dismiss scrim");
assert.deepEqual(rt.windows[0].state.frame, [0, 0, 390, 844], "expanded card uses full-screen window");
assert(rt.texts().some(t => t.includes("84%")), "Quick Shelf shows live battery");
assert(rt.texts().some(t => t.includes("Torch")) && rt.texts().some(t => t.includes("Lock")), "Quick Shelf renders tiles");

// Tap Torch inside Quick Shelf -> turns flashlight ON
rt.tapButton(141);
assert.equal(rt.mock.flashlightLevel, 4, "Quick Shelf Torch turns flashlight ON");

// Tap outside scrim -> collapses to compact Flashlight chin (since torch is now ON!)
rt.tapScrim();
assert.equal(rt.scrimView().state.hidden, true, "tapping outside collapses card");
assert(rt.texts().includes("Flashlight"), "collapsing with torch ON settles into compact Flashlight chin");

// Wait for post-settle window shrink -> window shrinks around compact chin!
rt.advance(0.7);
const compactFrame = rt.windows[0].state.frame;
assert(compactFrame[0] > 90 && compactFrame[2] < 210, "compact chin window never overlaps status bar clock/battery");

// Tap compact Flashlight chin -> expands dimmer card -> step down to 50% -> Turn Off
rt.triggerGesture("UITapGestureRecognizer");
assert(rt.texts().includes("100% Brightness"), "Flashlight dimmer opens at 100%");
rt.tapButton(122); // 50%
assert.equal(rt.mock.flashlightLevel, 2, "brightness button sets hardware level to 2");
assert(rt.texts().includes("50% Brightness"), "label updates to 50%");
rt.tapButton(110); // Turn Off
assert.equal(rt.mock.flashlightLevel, 0, "Turn Off disables hardware flashlight");

// Now Playing: starts playing -> morphs compact with animated waveform -> tap expands media card
rt.mock.media.hasTrack = true;
rt.mock.media.playing = true;
rt.mock.media.title = "Midnight City";
rt.mock.media.artist = "M83";
rt.fireHook("SBMediaController", "_mediaRemoteNowPlayingInfoDidChange:", null);
rt.advance(0.1);
assert(rt.texts().includes("Midnight City"), "compact Now Playing shows track title");
const bodyAnims = rt.shellView().state.layer.state.subLayers[0].animations;
assert(bodyAnims.coveMorphBody, "CASpringAnimation morphs the OLED notch path");

// Tap compact Now Playing -> expands full card with Play/Pause, Next, Previous, Open App
rt.triggerGesture("UITapGestureRecognizer");
assert(rt.texts().includes("M83"), "expanded media card shows artist");
rt.tapButton(103); // Next
rt.tapButton(101); // Prev
rt.tapButton(102); // Play/Pause
assert.deepEqual(rt.mediaActions, ["next", "prev", "togglePlayPause"], "media transport controls forward to SBMediaController");
rt.tapButton(104); // Open app
assert.deepEqual(rt.launchedApps, ["com.apple.Music"], "Open App launches playing app");
rt.mock.media.hasTrack = false;
rt.mock.media.playing = false;
rt.advance(1.1);

// System HUDs: Charging, Low Power Mode, Silent Mode (bell shake), AirPods Pro, Unlock padlock
rt.mock.batteryState = 2;
rt.advance(1.1);
assert(rt.texts().includes("Charging") && rt.texts().includes("84%"), "plugging in shows Charging HUD");
rt.advance(3.0); // auto-dismisses

rt.mock.lowPower = true;
rt.advance(1.1);
assert(rt.texts().includes("Low Power Mode") && rt.texts().includes("On"), "toggling LPM shows HUD");
rt.advance(2.5);

rt.fireHook("SBRingerControl", "setRingerMuted:withFeedback:reason:clientType:", true, true, "Switch", 0);
rt.advance(0.05);
assert(rt.texts().includes("Silent Mode") && rt.texts().includes("Silent"), "ringer hook triggers Silent HUD");
rt.advance(2.5);

rt.mock.audioPortType = "BluetoothA2DPOutput";
rt.mock.audioPortName = "Aiden's AirPods Pro";
rt.advance(1.1);
assert(rt.texts().includes("Aiden's AirPods Pro") && rt.texts().includes("Audio Connected"), "AirPods connection shows HUD");
rt.advance(3.2);

// Lock -> Unlock feedback
rt.mock.locked = true;
rt.advance(1.1);
rt.mock.locked = false;
rt.fireHook("SBCoverSheetPresentationManager", "_cleanupDismissalTransition");
rt.advance(0.1);
assert(rt.texts().includes("Unlocked"), "unlock transition pulses compact Unlock padlock");
rt.advance(1.5);

// Notifications: locked privacy vs unlocked preview, long-press expand, swipe-up dismiss, open app
function makeNotifReq(id, bid, appName, title, msg) {
  const ts = { call: (sel) => sel === "respondsToSelector:" ? true : Date.now() / 1000 };
  const content = {
    call: (sel, arg) => {
      if (sel === "respondsToSelector:") return ["defaultHeader", "title", "subtitle", "message"].includes(arg);
      if (sel === "defaultHeader") return appName;
      if (sel === "title") return title;
      if (sel === "subtitle") return "";
      if (sel === "message") return msg;
      return null;
    }
  };
  return {
    call: (sel, arg) => {
      if (sel === "respondsToSelector:") return ["timestamp", "notificationIdentifier", "sectionIdentifier", "content"].includes(arg);
      if (sel === "timestamp") return ts;
      if (sel === "notificationIdentifier") return id;
      if (sel === "sectionIdentifier") return bid;
      if (sel === "content") return content;
      return null;
    }
  };
}

// Locked privacy check
rt.mock.locked = true;
rt.fireHook("SBNotificationBannerDestination", "postNotificationRequest:",
  makeNotifReq("n1", "com.apple.MobileSMS", "Messages", "Alex", "Secret code 9921"));
rt.advance(0.1);
assert(rt.texts().includes("New Notification"), "locked notification hides sensitive preview by default");
assert(!rt.texts().includes("Secret code 9921"), "message text stays private while locked");
rt.advance(5.0);

// Unlocked banner + long-press expand + Open App + optional banner suppression
rt.mock.locked = false;
rt.advance(2.5); // let unlock pulse finish cleanly before banner/shelf tests
rt.setPref("suppressBanner", true);
const supRes = rt.fireHook("SBNotificationBannerDestination", "postNotificationRequest:",
  makeNotifReq("n2", "com.apple.MobileSMS", "Messages", "Alex", "Dinner at 7?"));
assert.equal(supRes.origCalled, false, "suppressBanner skips stock banner when unlocked");
rt.advance(0.1);
assert(rt.texts().includes("Alex") && rt.texts().includes("Dinner at 7?"), "unlocked banner shows sender and message");

rt.triggerGesture("UILongPressGestureRecognizer");
assert(rt.scrimView().state.hidden === false, "long-press expands notification into full card");
rt.tapButton(131); // Open
assert.equal(rt.launchedApps[rt.launchedApps.length - 1], "com.apple.MobileSMS", "Open button launches notification app");

// Swipe up dismisses banner cleanly
rt.fireHook("SBNotificationBannerDestination", "postNotificationRequest:",
  makeNotifReq("n3", "com.apple.mobilemail", "Mail", "Team", "Shipped!"));
rt.advance(0.1);
assert(rt.texts().includes("Shipped!"));
rt.triggerGesture("UISwipeGestureRecognizer");
assert.equal(rt.texts().length, 0, "swipe up immediately dismisses banner back into notch");

// Quick Shelf Screenshot & Lock actions
rt.triggerGesture("UITapGestureRecognizer");
rt.tapButton(143); // Shot
rt.advance(0.6);
assert.equal(rt.tookScreenshot, 1, "Quick Shelf collapses Cove then triggers screenshot");

rt.triggerGesture("UITapGestureRecognizer");
rt.tapButton(144); // Lock
rt.advance(0.3);
assert.equal(rt.simulatedLock, 1, "Quick Shelf Lock button simulates lock press");

// Landscape auto-hide
rt.mock.orientation = 3;
rt.advance(1.1);
assert.equal(rt.windows[0].state.hidden, true, "Cove hides cleanly in landscape");
rt.mock.orientation = 1;
rt.advance(1.1);

// Preview toggle in prefs works immediately
rt.setPref("previewMode", "Charging");
rt.setPref("preview", true);
assert(rt.texts().includes("Charging") && rt.texts().includes("84%"), "preview toggle shows Charging demo");

// Switch OFF tears down cleanly, timers stay silent; switch ON restores
rt.turn(false);
assert.equal(rt.windows[0].state.hidden, true, "switch off hides window");
assert.equal(rt.windows[0].state.userInteractionEnabled, false, "switch off disables touch");
rt.advance(5.0);
assert.equal(rt.windows[0].state.hidden, true, "timers do not reopen window while switched off");
rt.turn(true);

// ---------------- 5. Non-resident (bridge-only) fallback test ----------------
const bridge = createMockRuntime({ newClass: false });
bridge.advance(0.5);
assert.equal(bridge.windows[0].state.hidden, true, "without newClass, idle window stays completely hidden");
bridge.setPref("previewMode", "AirPods");
bridge.setPref("preview", true);
assert(bridge.texts().includes("Aiden’s AirPods Pro"), "bridge fallback still renders all visual HUD morphs cleanly");
assert(bridge.logs.some(l => l.includes("Stay without jinsb")), "logs helpful note when newClass is unavailable");

console.log("Cove package, geometry, spring morphs, Now Playing, HUDs, notifications, Quick Shelf & fallback tests passed.");
