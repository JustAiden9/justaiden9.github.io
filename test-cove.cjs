const fs = require("node:fs");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const cove = require("./source/tweaks/Cove/tweak.js");

// ---------------- 1. Repo & package integrity ----------------
const pkgFile = "packages/io.github.justaiden9.cove-2.0.0.json";
const repo = require("./repo.json");
const entry = repo.packages.find(p => p.id === "io.github.justaiden9.cove");
assert(entry, "Cove is listed in repo.json");
assert.equal(entry.version, "2.0.0");
assert.equal(entry.file, pkgFile);
assert.equal(entry.only, "bar", "Cove targets standard notched iPhones");

const raw = fs.readFileSync(pkgFile);
assert.equal(crypto.createHash("sha256").update(raw).digest("hex"), entry.sha256, "sha256 matches");
const pkg = JSON.parse(raw);
assert.equal(pkg.script, fs.readFileSync("source/tweaks/Cove/tweak.js", "utf8"), "script matches source");

const validKinds = new Set(["switch", "slider", "text", "choice", "note"]);
for (const p of pkg.prefs) {
  assert(validKinds.has(p.kind), "valid pref kind: " + p.kind);
  if (p.kind !== "note") assert(p.key, "non-note pref needs key");
}

// ---------------- 2. Pure geometry & spring invariants ----------------
const m14 = cove.coveMetrics(390, 844, 47, "iPhone14,7", "Auto", 0, 0);
assert.equal(m14.wide, false, "iPhone 14 auto-detects narrow notch");
assert.equal(m14.notchW, 162);
assert.equal(m14.notchH, 32);

const idleHandle = cove.coveStateSpec("idle", m14, "Handle");
const idleHidden = cove.coveStateSpec("idle", m14, "Hidden");
assert(idleHandle.h > m14.notchH + 8, "idle Handle extends into live touchscreen below notch");
assert.equal(idleHidden.h, m14.notchH, "idle Hidden sits flush inside hardware notch");

const compactSpec = cove.coveStateSpec("compact", m14, "Handle");
assert(compactSpec.w <= m14.screenW - 138, "compact chin clears status bar clock and battery");

for (const mode of [
  "idle", "compact", "hud-compact", "hud", "banner", "timer-ring",
  "expanded-media", "expanded-timer", "expanded-controls", "expanded-customize",
  "expanded-flashlight", "expanded-notification"
]) {
  const sp = cove.coveStateSpec(mode, m14, "Handle");
  const body = cove.covePathSegments(m14.cx, sp.w, sp.h, sp.ear, sp.r);
  assert.deepEqual(body.map(s => s[0]), ["M", "C", "L", "C", "L", "C", "L", "C", "Z"], mode + " path topology");
}

assert.equal(cove.coveFormatDuration(244), "4:04");
assert.equal(cove.coveFormatDuration(3665), "1:01:05");
assert.equal(cove.coveAudioRouteIcon("BluetoothA2DPOutput", "Aiden's AirPods Pro"), "airpodspro");

// ---------------- 3. Mock SpringBoard runtime ----------------
function createMockRuntime(opts = {}) {
  const withNewClass = opts.newClass !== false;
  const withCallback = opts.callback !== false;
  let serial = 0, clock = 100000, active = true;
  const timers = [], hooks = {}, logs = [], gone = [], windows = [], customClasses = {};
  const launchedApps = [], mediaActions = [], haptics = [], userDefaults = {};
  let springCalls = 0, caSpringCount = 0, tookScreenshot = 0, simulatedLock = 0;

  const settings = Object.fromEntries(pkg.prefs.filter(p => p.key).map(p => [p.key, p.default]));
  const prefsListeners = [], switchListeners = [];

  const mock = {
    locked: false,
    orientation: 1,
    screenOn: true,
    brightness: 0.5,
    volume: 0.5,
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
    batteryState: 1,
    batteryLevel: 0.84,
    lowPower: false,
    audioPortType: "Speaker",
    audioPortName: "iPhone"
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
      return state.has.has(args[0]) || (args[0] in state.props) || !!methods[args[0]];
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
    if (sel === "addGestureRecognizer:") { state.gestures.push(args[0]); return proxy; }
    if (sel === "addTarget:action:forControlEvents:") {
      state.targets.push({ target: args[0], action: args[1], events: args[2] });
      return proxy;
    }
    if (sel === "addAnimation:forKey:") {
      state.animations[args[1]] = args[0].state;
      if (args[0].state.kind === "CASpringAnimation") caSpringCount++;
      return proxy;
    }
    if (sel === "layoutIfNeeded") return proxy;
    if (sel === "settlingDuration") return 0.48;
    if (sel === "moveToPoint:" || sel === "addLineToPoint:" ||
        sel === "addCurveToPoint:controlPoint1:controlPoint2:" || sel === "closePath") return proxy;
    if (sel === "CGPath") return { pointer: "CGPath", state };
    if (sel === "CGColor") return { pointer: "CGColor", state };
    if (sel === "imageWithRenderingMode:") return proxy;
    if (sel === "setTitle:forState:") { state.title = args[0]; return proxy; }
    if (sel === "setTitleColor:forState:" || sel === "setImage:forState:") { state.setters[sel] = args[0]; return proxy; }
    if (sel === "setValue:forKeyPath:") { state.setters[args[1]] = args[0]; return proxy; }
    if (sel === "titleLabel") return state.titleLabel || (state.titleLabel = makeView("UILabel"));
    if (sel === "prepare") return proxy;
    if (sel === "impactOccurred" || sel === "notificationOccurred:") { haptics.push(args[0] || state.style || 0); return proxy; }
    if (sel === "safeAreaInsets") return [47, 0, 34, 0];
    if (sel === "isHidden") return !!state.hidden;
    if (sel.startsWith("set") && sel.endsWith(":")) {
      state.setters[sel] = args[0];
      if (sel === "setHidden:") state.hidden = !!args[0];
      if (sel === "setTag:") state.tag = args[0];
      if (sel === "setWindowLevel:") state.windowLevel = args[0];
      if (sel === "setAlpha:") state.alpha = args[0];
      if (sel === "setTransform:") state.transform = args[0].slice();
      if (sel === "setText:") state.text = args[0];
      if (sel === "setDirection:") state.direction = args[0];
      if (sel === "setUserInteractionEnabled:") state.userInteractionEnabled = !!args[0];
      return proxy;
    }
    if (state.customMethods && state.customMethods[sel]) {
      return state.customMethods[sel](proxy, () => 0, ...args);
    }
    throw new Error("unexpected call " + sel + " on " + state.kind);
  }

  function makeLayer(kind) {
    return remote({ kind, has: ["setCornerCurve:", "setMaskedCorners:", "setValue:forKeyPath:"] });
  }
  function makeView(kind, frame = [0, 0, 390, 844]) {
    return remote({
      kind,
      frame: frame.slice(),
      bounds: [0, 0, frame[2], frame[3]],
      layer: makeLayer("CALayer"),
      has: ["layer", "bounds", "frame", "subviews", "setTag:", "tag", "setUserInteractionEnabled:", "titleLabel", "isHidden", "layoutIfNeeded"]
    });
  }

  const ringerControl = remote({
    kind: "SBRingerControl",
    has: ["_accessibilityIsRingerMuted", "setRingerMuted:withFeedback:reason:clientType:"]
  }, {
    "_accessibilityIsRingerMuted": () => mock.ringerMuted,
    "setRingerMuted:withFeedback:reason:clientType:": (m) => { mock.ringerMuted = !!m; }
  });

  const screen = remote({ kind: "UIScreen", has: ["bounds", "scale", "brightness", "setBrightness:"] }, {
    bounds: () => [0, 0, 390, 844],
    scale: () => 3,
    brightness: () => mock.brightness,
    "setBrightness:": (b) => { mock.brightness = b; }
  });
  const scene = remote({ kind: "UIWindowScene", has: ["screen", "activationState"] }, {
    screen: () => screen,
    activationState: () => 0
  });
  const sceneMgr = remote({ kind: "SBWindowSceneManager", has: ["activeDisplayWindowScene"] }, {
    activeDisplayWindowScene: () => scene
  });
  const app = remote({
    kind: "UIApplication",
    has: [
      "windowSceneManager", "activeInterfaceOrientation", "ringerControl",
      "launchApplicationWithIdentifier:suspended:", "takeScreenshot", "_simulateLockButtonPress"
    ],
    props: { windowSceneManager: sceneMgr, ringerControl }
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
    "togglePlayPauseForEventSource:": () => { mediaActions.push("togglePlayPause"); mock.media.playing = !mock.media.playing; },
    "changeTrack:eventSource:": (dir) => { mediaActions.push(dir > 0 ? "next" : "prev"); }
  });

  const volCtrl = remote({ kind: "SBVolumeControl", has: ["increaseVolume", "decreaseVolume"] }, {
    increaseVolume: () => { mock.volume = Math.min(1, mock.volume + 0.08); },
    decreaseVolume: () => { mock.volume = Math.max(0, mock.volume - 0.08); }
  });
  const flashCtrl = remote({ kind: "SBUIFlashlightController", has: ["level", "setLevel:"] }, {
    level: () => mock.flashlightLevel,
    "setLevel:": (lvl) => { mock.flashlightLevel = lvl; }
  });
  const uiDevice = remote({ kind: "UIDevice", has: ["setBatteryMonitoringEnabled:", "batteryState", "batteryLevel"] }, {
    "setBatteryMonitoringEnabled:": () => {},
    batteryState: () => mock.batteryState,
    batteryLevel: () => mock.batteryLevel
  });
  const procInfo = remote({ kind: "NSProcessInfo", has: ["isLowPowerModeEnabled"] }, {
    isLowPowerModeEnabled: () => mock.lowPower
  });
  const audioSess = remote({ kind: "AVAudioSession", has: ["currentRoute", "outputVolume"] }, {
    outputVolume: () => mock.volume,
    currentRoute: () => remote({ kind: "AVAudioSessionRouteDescription", has: ["outputs"] }, {
      outputs: () => [
        remote({ kind: "AVAudioSessionPortDescription", has: ["portType", "portName"] }, {
          portType: () => mock.audioPortType,
          portName: () => mock.audioPortName
        })
      ]
    })
  });
  const coverMgr = remote({ kind: "SBCoverSheetPresentationManager", has: ["isVisible", "isDismissGestureActive"] }, {
    isVisible: () => mock.locked,
    isDismissGestureActive: () => false
  });
  const backlight = remote({ kind: "SBBacklightController", has: ["screenIsOn"] }, {
    screenIsOn: () => mock.screenOn
  });
  const ud = remote({ kind: "NSUserDefaults", has: ["stringForKey:", "setObject:forKey:", "removeObjectForKey:"] }, {
    "stringForKey:": (k) => userDefaults[k] || null,
    "setObject:forKey:": (v, k) => { userDefaults[k] = v; },
    "removeObjectForKey:": (k) => { delete userDefaults[k]; }
  });

  const classDefs = {
    UIApplication: { sharedApplication: () => app },
    UIScreen: { mainScreen: () => screen },
    NSUserDefaults: { standardUserDefaults: () => ud },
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
    UIView: {
      alloc: () => makeView("UIView"),
      "animateWithDuration:delay:usingSpringWithDamping:initialSpringVelocity:options:animations:completion:": (
        dur, delay, damp, vel, opt, blockFn
      ) => {
        springCalls++;
        if (typeof blockFn === "function") blockFn();
      },
      "beginAnimations:context:": () => {},
      "setAnimationDuration:": () => {},
      "setAnimationCurve:": () => {},
      commitAnimations: () => {}
    },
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
    CATransaction: { begin: () => {}, commit: () => {}, "setDisableActions:": () => {} },
    UIBezierPath: { bezierPath: () => remote({ kind: "UIBezierPath", has: ["CGPath"] }) },
    UILongPressGestureRecognizer: {
      alloc: () => remote({ kind: "UILongPressGestureRecognizer", has: ["setCancelsTouchesInView:", "state"], props: { state: 1 } })
    },
    UISwipeGestureRecognizer: {
      alloc: () => remote({ kind: "UISwipeGestureRecognizer", has: ["setCancelsTouchesInView:"] })
    },
    UIImpactFeedbackGenerator: {
      alloc: () => remote({ kind: "UIImpactFeedbackGenerator", has: ["initWithStyle:", "prepare", "impactOccurred"] })
    },
    UINotificationFeedbackGenerator: {
      alloc: () => remote({ kind: "UINotificationFeedbackGenerator", has: ["init", "prepare", "notificationOccurred:"] })
    },
    SBMediaController: { sharedInstance: () => mediaCtrl },
    SBVolumeControl: { sharedInstance: () => volCtrl },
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
      alloc: () => {
        const v = makeView(name);
        v.state.customMethods = methodMap;
        for (const k of Object.keys(methodMap)) v.state.has.add(k);
        return v;
      }
    };
    customClasses[name] = klass;
    return klass;
  }

  // Simulate Date.now() tracking simulated clock for timer & debounce accuracy
  const realNow = Date.now;
  const FakeDate = Object.assign(function (...a) { return new realNow.constructor(...a); }, {
    now: () => clock
  });

  const env = {
    Date: FakeDate,
    cls,
    views: () => [],
    hook: (c, s, fn) => { hooks[c + " " + s] = fn; return true; },
    after: (s, fn) => timers.push({ at: clock + s * 1000, every: 0, fn }),
    every: (s, fn) => { const r = { at: clock + s * 1000, every: s * 1000, fn }; timers.push(r); return () => { r.stopped = true; }; },
    pref: k => settings[k],
    onPrefs: fn => prefsListeners.push(fn),
    onSwitch: fn => switchListeners.push(fn),
    whenGone: (o, sel, arg) => gone.push([o.state, sel, arg]),
    log: (...a) => logs.push(a.join(" ")),
    device: { model: "iPhone14,7", system: "27.0.1", width: 390, height: 844, scale: 3, duo: false }
  };
  if (withNewClass) env.newClass = newClass;
  if (withCallback) env.callback = fn => fn;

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
  function panelView() { return windows[0].state.subviews[0]; }
  function scrimView() { return panelView().state.subviews[0]; }
  function cardView() { return panelView().state.subviews[1]; }
  function pillTapBtn() { return panelView().state.subviews[2]; }
  function texts() { return findViews(windows[0], v => v.state.kind === "UILabel").map(v => v.state.text); }
  function buttonByTag(tag) { return findViews(windows[0], v => v.state.kind === "UIButton" && v.state.tag === tag)[0]; }
  function tapButton(tag) {
    const btn = buttonByTag(tag);
    assert(btn, "button with tag " + tag + " exists");
    const rec = btn.state.targets.find(t => (t.events & 64) !== 0);
    assert(rec, "button " + tag + " has TouchUpInside handler");
    rec.target.call(rec.action, btn);
  }
  function tapPill() {
    const b = pillTapBtn();
    assert.equal(b.state.hidden, false, "pill tap cover button is visible and hittable");
    assert(b.state.frame[3] >= 50, "pill tap button extends into live capacitive digitizer below notch");
    const rec = b.state.targets.find(t => (t.events & 64) !== 0);
    assert(rec, "pill tap cover has TouchUpInside handler");
    rec.target.call(rec.action, b);
  }
  function tapScrim() {
    const s = scrimView();
    const rec = s.state.targets.find(t => (t.events & 64) !== 0);
    assert(rec, "scrim has click handler");
    rec.target.call(rec.action, s);
  }
  function triggerSwipe(dir) {
    const g = panelView().state.gestures.find(x => x.state.kind === "UISwipeGestureRecognizer" && x.state.direction === dir);
    assert(g, "swipe gesture dir=" + dir + " is installed on panel");
    g.state.target.call(g.state.action, g);
  }
  function triggerLongPress() {
    const g = panelView().state.gestures.find(x => x.state.kind === "UILongPressGestureRecognizer");
    assert(g, "long press gesture is installed");
    g.state.target.call(g.state.action, g);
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
    mock, windows, hooks, logs, gone, launchedApps, mediaActions, haptics, userDefaults,
    get springCalls() { return springCalls; },
    get caSpringCount() { return caSpringCount; },
    get tookScreenshot() { return tookScreenshot; },
    get simulatedLock() { return simulatedLock; },
    advance, panelView, scrimView, cardView, pillTapBtn, texts, buttonByTag,
    tapButton, tapPill, tapScrim, triggerSwipe, triggerLongPress, setPref, turn, fireHook
  };
}

// ---------------- 4. Resident-mode full end-to-end tests ----------------
const rt = createMockRuntime({ newClass: true, callback: true });
assert.equal(rt.windows.length, 1);
assert.equal(rt.windows[0].state.windowLevel, 1101, "uses proven interactive SpringBoard windowLevel 1101");
assert.equal(rt.panelView().state.kind, "CovePanelViewV2", "panel is a UIView subclass directly retained by window");
assert.equal(rt.gone.length, 1, "deadman cleanup registered");

// Startup welcome pop-in animation fires after 1-frame pre-commit!
rt.advance(0.9);
assert(rt.springCalls >= 1, "startup pop-in runs real UIKit spring animation");
assert.equal(rt.windows[0].state.hidden, false, "idle notch handle is visible and ready to tap");
const idleFrame = rt.windows[0].state.frame;
assert(idleFrame[0] >= 98 && idleFrame[2] < 200 && idleFrame[3] >= 54,
  "idle window sits strictly between status bar icons with >=54pt live touch height");

// Tap the notch handle -> bounces open into Cove Hub (Controls tab)!
const springsBefore = rt.springCalls;
rt.tapPill();
assert(rt.springCalls > springsBefore, "tapping notch fires UIKit spring expand animation");
assert.equal(rt.scrimView().state.hidden, false, "expanded hub shows dismiss scrim");
assert.equal(rt.pillTapBtn().state.hidden, true, "pill cover hides when expanded so hub buttons get direct touches");
assert(rt.texts().some(t => t.includes("84%")), "Controls tab shows live battery");

// Real Brightness stop inside Controls tab!
rt.tapButton(154); // 100% brightness
assert.equal(rt.mock.brightness, 1.0, "brightness stop updates real UIScreen brightness");
rt.tapButton(152); // 50% brightness
assert.equal(rt.mock.brightness, 0.5);

// Switch to Live Timer tab -> start 1 min timer -> collapse -> ticks live in compact chin -> rings at 0:00!
rt.tapButton(11); // TAB_TIMER
rt.tapButton(160); // 1 min preset
assert(rt.texts().includes("1:00"), "timer card displays 1:00 countdown");
rt.tapScrim(); // collapse to compact ticking timer chin
rt.advance(0.7);
assert(rt.texts().some(t => t === "0:59" || t === "1:00"), "compact chin shows live ticking timer");

// Re-tap ticking compact timer -> Pause -> +1 min -> Resume -> expire to Timer Done alarm -> Stop
rt.tapPill();
rt.tapButton(171); // Pause
assert(rt.texts().includes("PAUSED"), "timer pauses cleanly");
rt.tapButton(172); // +1 min
rt.tapButton(171); // Resume
rt.advance(125); // run down past 0:00
assert(rt.texts().includes("Timer Done"), "reaching 0:00 pops open Timer Done alarm banner");
rt.tapButton(174); // Stop alarm
rt.advance(0.6);

// Live On-Notch Customizer (⚙ tab) changes Resting, Accent, Feel, Width live & persists to NSUserDefaults!
rt.tapPill();
rt.tapButton(13); // TAB_CUSTOMIZE
rt.tapButton(181); // Toggle Resting -> Hidden
rt.tapButton(192); // Accent -> Amber
rt.tapButton(202); // Feel -> Snappy
rt.tapButton(212); // Width +4
const saved = JSON.parse(rt.userDefaults["io.github.justaiden9.cove.livePrefs.v2"]);
assert.equal(saved.restingStyle, "Hidden");
assert.equal(saved.accent, "Amber");
assert.equal(saved.feel, "Snappy");
assert.equal(saved.widthAdjust, 4);
rt.tapButton(215); // Reset back to defaults
rt.tapScrim();
rt.advance(0.6);

// Now Playing: pops compact -> swipe left skips Next -> swipe right skips Prev -> tap expands -> Vol+/− & Play/Pause
rt.mock.media.hasTrack = true;
rt.mock.media.playing = true;
rt.mock.media.title = "Midnight City";
rt.mock.media.artist = "M83";
rt.fireHook("SBMediaController", "_mediaRemoteNowPlayingInfoDidChange:", null);
rt.advance(0.1);
assert(rt.texts().includes("Midnight City"), "compact Now Playing shows track title");
rt.triggerSwipe(2); // swipe left -> next track
rt.triggerSwipe(1); // swipe right -> previous track
assert.deepEqual(rt.mediaActions, ["next", "prev"], "swiping compact pill skips tracks");

rt.tapPill(); // expand Now Playing card
assert(rt.texts().includes("M83"), "expanded media card shows artist");
const volBefore = rt.mock.volume;
rt.tapButton(106); // Vol +
assert(rt.mock.volume > volBefore, "Volume + button raises real system volume");
rt.tapButton(102); // Play/Pause
rt.tapButton(104); // Open Music app
assert.equal(rt.launchedApps[0], "com.apple.Music");
rt.mock.media.hasTrack = false;
rt.mock.media.playing = false;
rt.advance(1.1);

// System HUDs: Volume, Charging, LPM, Silent, AirPods, Unlock
rt.mock.volume = 0.85;
rt.fireHook("SBVolumeControl", "increaseVolume");
rt.advance(0.1);
assert(rt.texts().includes("85%"), "Volume button pops out notch Volume HUD");
rt.advance(2.2);

rt.mock.batteryState = 2;
rt.advance(1.1);
assert(rt.texts().includes("Charging") && rt.texts().includes("84%"), "Charging HUD pops in");
rt.advance(3.0);

rt.mock.lowPower = true;
rt.advance(1.1);
assert(rt.texts().includes("Low Power Mode") && rt.texts().includes("On"), "LPM HUD pops in");
rt.advance(2.5);

rt.fireHook("SBRingerControl", "setRingerMuted:withFeedback:reason:clientType:", true, true, "Switch", 0);
rt.advance(0.05);
assert(rt.texts().includes("Silent Mode"), "Silent HUD pops in");
rt.advance(2.5);

rt.mock.audioPortType = "BluetoothA2DPOutput";
rt.mock.audioPortName = "Aiden's AirPods Pro";
rt.advance(1.1);
assert(rt.texts().includes("Aiden's AirPods Pro"), "AirPods HUD pops in");
rt.advance(3.2);

// Notifications: locked privacy, unlocked preview, long-press expand, swipe up dismiss
function makeNotifReq(id, bid, appName, title, msg) {
  const ts = { call: (sel) => sel === "respondsToSelector:" ? true : clock / 1000 };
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

rt.mock.locked = true;
rt.advance(1.1);
rt.fireHook("SBNotificationBannerDestination", "postNotificationRequest:",
  makeNotifReq("n1", "com.apple.MobileSMS", "Messages", "Alex", "Secret 4412"));
rt.advance(0.1);
assert(rt.texts().includes("New Notification") && !rt.texts().includes("Secret 4412"), "locked notification hides preview");
rt.advance(5.0);

rt.mock.locked = false;
rt.advance(2.5); // let unlock padlock finish
rt.fireHook("SBNotificationBannerDestination", "postNotificationRequest:",
  makeNotifReq("n2", "com.apple.MobileSMS", "Messages", "Alex", "Dinner at 7?"));
rt.advance(0.1);
assert(rt.texts().includes("Dinner at 7?"), "unlocked banner shows preview");
rt.triggerLongPress();
rt.tapButton(131); // Open
assert.equal(rt.launchedApps[rt.launchedApps.length - 1], "com.apple.MobileSMS");

// Swipe up dismisses banner
rt.fireHook("SBNotificationBannerDestination", "postNotificationRequest:",
  makeNotifReq("n3", "com.apple.mobilemail", "Mail", "Team", "Shipped!"));
rt.advance(0.1);
rt.triggerSwipe(4); // swipe up
rt.advance(0.6);

// Landscape auto-hide & Switch OFF teardown
rt.mock.orientation = 3;
rt.advance(1.1);
assert.equal(rt.windows[0].state.hidden, true, "hides in landscape");
rt.mock.orientation = 1;
rt.advance(1.1);

rt.turn(false);
assert.equal(rt.windows[0].state.hidden, true, "switch off hides window");
assert.equal(rt.windows[0].state.userInteractionEnabled, false, "switch off disables touch");

// ---------------- 5. Fallback test (no callback -> uses scalar CASpringAnimation!) ----------------
const fb = createMockRuntime({ newClass: false, callback: false });
fb.advance(0.6);
fb.setPref("previewMode", "Charging");
fb.setPref("preview", true);
fb.advance(0.1);
assert(fb.texts().includes("Charging"), "fallback renders Charging HUD");
assert(fb.caSpringCount > 0, "without callback(), falls back cleanly to scalar CASpringAnimation");

console.log("Cove 2.0 package, interactive window (1101), UIKit & CA springs, Timer, Brightness, Volume, Now Playing, Live Customize, HUDs & notifications passed.");
