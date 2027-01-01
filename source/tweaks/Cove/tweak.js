// Cove for jinsb
// A fluid, pure-OLED Dynamic Notch experience built natively for notched
// iPhones (iPhone X through base iPhone 14).
//
// Geometry & visual design:
//   - Anchored flush to the top bezel (y = 0) with concave top-corner fillets
//     ("ears") and continuous bottom corners so the morphing surface reads as
//     the physical hardware notch itself stretching like liquid obsidian.
//   - Hybrid morphology:
//       * idle     : 100% hidden inside the physical notch (zero clutter).
//       * compact  : stays notch-width and drops cleanly below the cutout so
//                    the status bar clock and signal/battery stay untouched.
//       * hud      : widens smoothly from the notch ears for brief system HUDs
//                    (Charging, Silent/Ring, AirPods, Low Power, Unlock).
//       * banner   : notch-fused notification banner (tap to open, swipe up to
//                    dismiss, long-press for full message).
//       * expanded : full OLED interactive card (Now Playing, Flashlight
//                    dimmer, Notification detail, or Idle Quick Shelf).
//   - All visible content sits strictly below the physical notch cutout so
//     nothing is ever clipped behind sensors on any notched iPhone.
//   - Touch window dynamically shrinks to the notch/chin footprint when compact
//     or idle and expands only while an interactive card is open, leaving apps,
//     status bar gestures and Control Center completely unobstructed.

const COVE_VERSION = "1.0.0";
const COVE_TAG = 934701;

// ---------------- shared pure geometry & helpers ----------------
// Consumed by native Core Animation (UIBezierPath / CAShapeLayer), the web
// simulator (cove.html) and the Node test suite (test-cove.cjs).

function coveClamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function coveMetrics(screenW, screenH, safeTop, model, notchStyle, widthAdjust, dropAdjust) {
  const w = Number(screenW) > 0 ? Number(screenW) : 390;
  const h = Number(screenH) > 0 ? Number(screenH) : 844;
  const m = String(model || "");
  const style = String(notchStyle || "Auto");

  // iPhone 13/14 family (iPhone14,2..8) uses the narrower 162 pt notch;
  // iPhone X/XS/XR/11/12 (iPhone10..13) uses the wider ~208 pt notch.
  let wide = false;
  if (style.indexOf("Wide") === 0) wide = true;
  else if (style.indexOf("Narrow") === 0) wide = false;
  else wide = /^iPhone1[0-3],/.test(m);

  const wAdj = coveClamp(Number(widthAdjust) || 0, -20, 20);
  const dAdj = coveClamp(Number(dropAdjust) || 0, -6, 10);

  const baseW = wide ? Math.min(208, Math.round(w * 0.54)) : Math.min(162, Math.round(w * 0.42));
  const notchW = coveClamp(baseW + wAdj, 136, Math.round(w * 0.62));
  const notchH = wide ? 30 : 32;
  const ear = wide ? 6 : 7;
  const safe = Number(safeTop) > 0 ? Number(safeTop) : 47;

  return {
    screenW: w,
    screenH: h,
    cx: w / 2,
    wide,
    notchW,
    notchH,
    ear,
    safeTop: safe,
    dropAdjust: dAdj,
    // Everything visible renders below contentTop so hardware sensors never clip UI.
    contentTop: notchH + 4
  };
}

// Returns the target silhouette parameters for any Cove mode.
function coveStateSpec(mode, metrics) {
  const W = metrics.screenW;
  const nW = metrics.notchW;
  const nH = metrics.notchH;
  const dAdj = metrics.dropAdjust || 0;
  const cardW = Math.min(W - 18, 368);

  switch (mode) {
    case "compact":
      return {
        mode: "compact",
        w: Math.min(W - 140, Math.max(nW + 4, 168)),
        h: nH + 29 + dAdj,
        ear: metrics.ear,
        r: 22,
        rimOpacity: 0.12,
        interactive: true,
        fullscreenScrim: false
      };
    case "hud-compact":
      return {
        mode: "hud-compact",
        w: Math.min(W - 132, Math.max(nW + 12, 178)),
        h: nH + 31 + dAdj,
        ear: metrics.ear,
        r: 23,
        rimOpacity: 0.13,
        interactive: false,
        fullscreenScrim: false
      };
    case "hud":
      return {
        mode: "hud",
        w: Math.min(W - 24, Math.max(nW + 148, 332)),
        h: nH + 42,
        ear: 9,
        r: 30,
        rimOpacity: 0.14,
        interactive: false,
        fullscreenScrim: false
      };
    case "banner":
      return {
        mode: "banner",
        w: cardW,
        h: nH + 62,
        ear: 10,
        r: 34,
        rimOpacity: 0.15,
        interactive: true,
        fullscreenScrim: false
      };
    case "expanded-media":
      return {
        mode: "expanded-media",
        w: cardW,
        h: nH + 174,
        ear: 12,
        r: 40,
        rimOpacity: 0.17,
        interactive: true,
        fullscreenScrim: true
      };
    case "expanded-flashlight":
      return {
        mode: "expanded-flashlight",
        w: Math.min(W - 22, 356),
        h: nH + 128,
        ear: 12,
        r: 38,
        rimOpacity: 0.17,
        interactive: true,
        fullscreenScrim: true
      };
    case "expanded-notification":
      return {
        mode: "expanded-notification",
        w: cardW,
        h: nH + 148,
        ear: 12,
        r: 38,
        rimOpacity: 0.17,
        interactive: true,
        fullscreenScrim: true
      };
    case "expanded-shelf":
      return {
        mode: "expanded-shelf",
        w: Math.min(W - 20, 362),
        h: nH + 146,
        ear: 12,
        r: 38,
        rimOpacity: 0.17,
        interactive: true,
        fullscreenScrim: true
      };
    case "idle":
    default:
      return {
        mode: "idle",
        w: nW,
        h: nH,
        ear: metrics.ear,
        r: Math.min(18, nH * 0.55),
        rimOpacity: 0,
        interactive: false,
        fullscreenScrim: false
      };
  }
}

// Builds a top-anchored OLED notch silhouette with identical Bezier segment
// topology across every state so Core Animation's CASpringAnimation interpolates
// every control point smoothly without kinks or jumps.
//
// Segments (always 1 move + 4 cubics + 3 lines + close):
//   M  left-ear top
//   C  top-left concave fillet into vertical left edge
//   L  left edge down to bottom-left corner start
//   C  bottom-left Apple continuous corner (k = 0.62)
//   L  bottom edge across
//   C  bottom-right Apple continuous corner (k = 0.62)
//   L  right edge up to top-right ear start
//   C  top-right concave fillet out to top bezel
//   Z  close across top bezel (y = 0)
function covePathSegments(cx, w, h, ear, r) {
  const half = w / 2;
  const xL = cx - half;
  const xR = cx + half;
  const e = coveClamp(ear, 2, Math.min(16, h * 0.35));
  const rad = coveClamp(r, 4, Math.min(half - 2, h - e - 1));
  const k = 0.62; // Fuller than circular 0.5523 for Apple continuous squircle feel.
  const c = rad * (1 - k);

  return [
    ["M", xL - e, 0],
    ["C", xL - e * 0.24, 0, xL, e * 0.24, xL, e],
    ["L", xL, h - rad],
    ["C", xL, h - c, xL + c, h, xL + rad, h],
    ["L", xR - rad, h],
    ["C", xR - c, h, xR, h - c, xR, h - rad],
    ["L", xR, e],
    ["C", xR, e * 0.24, xR + e * 0.24, 0, xR + e, 0],
    ["Z"]
  ];
}

// Open U-shaped rim contour (excludes the top bezel line y = 0) so the subtle
// OLED glass hairline only outlines the visible sides and bottom edge.
function coveRimSegments(cx, w, h, ear, r) {
  const inset = 0.5;
  const half = Math.max(4, w / 2 - inset);
  const xL = cx - half;
  const xR = cx + half;
  const bottom = h - inset;
  const e = coveClamp(ear, 2, Math.min(16, bottom * 0.35));
  const rad = coveClamp(r - inset, 3, Math.min(half - 2, bottom - e - 1));
  const k = 0.62;
  const c = rad * (1 - k);

  return [
    ["M", xL, e],
    ["L", xL, bottom - rad],
    ["C", xL, bottom - c, xL + c, bottom, xL + rad, bottom],
    ["L", xR - rad, bottom],
    ["C", xR - c, bottom, xR, bottom - c, xR, bottom - rad],
    ["L", xR, e]
  ];
}

function coveSegmentsToSvg(segs) {
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (s[0] === "Z") out.push("Z");
    else out.push(s[0] + s.slice(1).map(n => Math.round(n * 100) / 100).join(" "));
  }
  return out.join(" ");
}

function coveSpringParams(feel, expanding) {
  const f = String(feel || "Fluid");
  if (f === "Calm") {
    return expanding
      ? { mass: 1.0, stiffness: 210, damping: 29, duration: 0.46 }
      : { mass: 1.0, stiffness: 240, damping: 32, duration: 0.40 };
  }
  if (f === "Snappy") {
    return expanding
      ? { mass: 1.0, stiffness: 420, damping: 34, duration: 0.36 }
      : { mass: 1.0, stiffness: 460, damping: 40, duration: 0.30 };
  }
  // Fluid (default): Apple Dynamic Island tactile spring with gentle overshoot on expand,
  // crisp critically-settled retraction on collapse.
  return expanding
    ? { mass: 1.0, stiffness: 295, damping: 23.5, duration: 0.54 }
    : { mass: 1.0, stiffness: 350, damping: 32.5, duration: 0.40 };
}

function coveAppAccent(bundleId) {
  const id = String(bundleId || "").toLowerCase();
  if (id.indexOf("music") >= 0) return [0.98, 0.18, 0.28];        // Apple Music
  if (id.indexOf("spotify") >= 0) return [0.12, 0.84, 0.38];      // Spotify
  if (id.indexOf("youtube") >= 0) return [1.0, 0.23, 0.19];       // YouTube / YT Music
  if (id.indexOf("podcast") >= 0) return [0.69, 0.37, 0.98];      // Podcasts
  if (id.indexOf("soundcloud") >= 0) return [1.0, 0.36, 0.08];    // SoundCloud
  if (id.indexOf("overcast") >= 0) return [0.99, 0.50, 0.08];     // Overcast
  if (id.indexOf("tidal") >= 0) return [0.35, 0.88, 1.0];         // TIDAL
  if (id.indexOf("audible") >= 0) return [0.99, 0.62, 0.12];      // Audible
  if (id.indexOf("mobilesms") >= 0) return [0.20, 0.84, 0.35];    // Messages
  if (id.indexOf("mail") >= 0) return [0.20, 0.60, 1.0];          // Mail
  if (id.indexOf("discord") >= 0) return [0.35, 0.40, 0.95];      // Discord
  return [0.46, 0.78, 1.0];                                       // Apple Ice Blue fallback
}

function coveAudioRouteIcon(portType, portName) {
  const t = String(portType || "").toLowerCase();
  const n = String(portName || "").toLowerCase();
  if (n.indexOf("airpods max") >= 0) return "airpodsmax";
  if (n.indexOf("airpods pro") >= 0) return "airpodspro";
  if (n.indexOf("airpods") >= 0) return "airpods";
  if (n.indexOf("beats") >= 0) return "beats.headphones";
  if (t.indexOf("car") >= 0 || n.indexOf("carplay") >= 0) return "car.fill";
  if (t.indexOf("airplay") >= 0) return "airplayaudio";
  if (t.indexOf("bluetooth") >= 0 || t.indexOf("headphone") >= 0) return "headphones";
  return "speaker.wave.2.fill";
}

function coveFormatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m + ":" + (r < 10 ? "0" : "") + r;
}

function coveFormatSpeed(bytesPerSec) {
  const n = Math.max(0, Number(bytesPerSec) || 0);
  if (n < 1024) return Math.round(n) + " B/s";
  if (n < 1048576) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB/s";
  return (n / 1048576).toFixed(1) + " MB/s";
}

function covePriorityMode(state) {
  if (state.expandedMode) return state.expandedMode;
  if (state.banner) return "banner";
  if (state.hud) return state.hud.compact ? "hud-compact" : "hud";
  if (state.mediaActive || state.flashlightLevel > 0) return "compact";
  return "idle";
}

// ---------------- native SpringBoard runtime ----------------
function installCove() {
  const TAG = "Cove";
  const BTN_PREV = 101;
  const BTN_PLAY = 102;
  const BTN_NEXT = 103;
  const BTN_OPEN_MEDIA = 104;
  const BTN_TO_FLASH = 105;
  const BTN_TO_MEDIA = 106;
  const BTN_FLASH_OFF = 110;
  const BTN_FLASH_LVL_BASE = 120; // 121..124
  const BTN_NOTIF_OPEN = 131;
  const BTN_NOTIF_DISMISS = 132;
  const BTN_SHELF_TORCH = 141;
  const BTN_SHELF_SILENT = 142;
  const BTN_SHELF_SHOT = 143;
  const BTN_SHELF_LOCK = 144;
  const BTN_SHELF_RESUME = 145;

  let on = true;
  let win = null;
  let scrimBtn = null;
  let shellView = null;
  let bodyLayer = null;
  let rimLayer = null;
  let contentHost = null;
  let contentMask = null;
  let actionTarget = null;
  let hasInteractiveTarget = false;
  let warnedBridgeOnly = false;
  let previewFlag = false;

  // Retained ObjC objects so ARC keeps active CGPath / CGColor pointers alive.
  const retained = {
    bodyBezier: null,
    prevBodyBezier: null,
    rimBezier: null,
    prevRimBezier: null,
    colors: [],
    artworkImage: null
  };

  // Live state
  const state = {
    mode: "idle",
    expandedMode: null, // "expanded-media" | "expanded-flashlight" | "expanded-notification" | "expanded-shelf"
    banner: null,       // { id, bundleId, appName, title, message, timeLabel }
    hud: null,          // { kind, icon, title, subtitle, badge, accent, progress, compact, shake }
    media: {
      hasTrack: false,
      playing: false,
      pausedAt: 0,
      title: "",
      artist: "",
      bundleId: "",
      duration: 0,
      elapsed: 0,
      rate: 0,
      timestamp: 0,
      artworkKey: "",
      hasArtwork: false
    },
    mediaActive: false,
    flashlightLevel: 0,
    ringerMuted: false,
    batteryPct: -1,
    batteryState: 0, // 1 unplugged, 2 charging, 3 full
    lowPower: false,
    lowBatteryAlerted: 0,
    audioRouteKey: "",
    locked: false,
    landscape: false,
    netUp: 0,
    netDown: 0,
    lastTraffic: null,
    lastTrafficAt: 0
  };

  let currentSpec = null;
  let currentWindowRect = null;
  let currentContentSig = "";
  let morphGen = 0;
  let hudToken = 0;
  let bannerToken = 0;
  let shrinkToken = 0;
  let demoMediaUntil = 0;
  let demoFlashUntil = 0;
  let prevNotificationAt = -Infinity;
  const seenNotifs = new Map();
  let coverSheetRef = null;
  let coverSheetMethods = null;

  // Dynamic UI refs updated in place without full rebuild
  let liveProgressFill = null;
  let liveProgressTrackW = 0;
  let liveElapsedLabel = null;
  let liveRemainLabel = null;
  let liveSpeedLabel = null;
  let liveBatteryLabel = null;

  // ---------------- safe ObjC helpers ----------------
  function prefVal(key, fallback) {
    try {
      if (typeof pref === "function") {
        const v = pref(key);
        if (v !== undefined && v !== null) return v;
      }
    } catch (e) {}
    return fallback;
  }

  function boolPref(key, fallback) {
    const v = prefVal(key, fallback);
    if (v === false || v === 0 || v === "0" || v === "false" || v === "") return false;
    return !!v;
  }

  function numPref(key, fallback, lo, hi) {
    const n = Number(prefVal(key, fallback));
    return coveClamp(Number.isFinite(n) ? n : fallback, lo, hi);
  }

  function debugLog() {
    if (!boolPref("debug", false)) return;
    try {
      const parts = [TAG];
      for (let i = 0; i < arguments.length; i++) parts.push(String(arguments[i]));
      log(parts.join(" • "));
    } catch (e) {}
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
    catch (e) {
      if (boolPref("debug", false)) log(TAG + " error (" + what + "):", String(e));
      return undefined;
    }
  }

  function rgba(r, g, b, a) {
    const c = cls("UIColor").colorWithRed_green_blue_alpha_(r, g, b, a === undefined ? 1 : a);
    return c;
  }

  function rgbArr(arr, a) {
    return rgba(arr[0], arr[1], arr[2], a === undefined ? 1 : a);
  }

  function makeFont(size, weightName) {
    const UIFont = cls("UIFont");
    if (weightName === "mono") {
      if (supports(UIFont, "monospacedDigitSystemFontOfSize:weight:")) {
        return safely("mono font", () => UIFont.monospacedDigitSystemFontOfSize_weight_(size, 0.23)) ||
          UIFont.systemFontOfSize_(size);
      }
      return UIFont.systemFontOfSize_(size);
    }
    if (weightName === "bold") {
      return safely("bold font", () => UIFont.boldSystemFontOfSize_(size)) || UIFont.systemFontOfSize_(size);
    }
    if (weightName === "semibold" || weightName === "medium") {
      const w = weightName === "semibold" ? 0.30 : 0.23;
      if (supports(UIFont, "systemFontOfSize:weight:")) {
        return safely("weight font", () => UIFont.systemFontOfSize_weight_(size, w)) ||
          (weightName === "semibold" ? UIFont.boldSystemFontOfSize_(size) : UIFont.systemFontOfSize_(size));
      }
      return weightName === "semibold" ? UIFont.boldSystemFontOfSize_(size) : UIFont.systemFontOfSize_(size);
    }
    return UIFont.systemFontOfSize_(size);
  }

  function symbolImage(name, ptSize, weightCode) {
    const UIImage = cls("UIImage");
    if (!UIImage) return null;
    let img = null;
    const Cfg = cls("UIImageSymbolConfiguration");
    if (Cfg && supports(Cfg, "configurationWithPointSize:weight:") &&
        supports(UIImage, "systemImageNamed:withConfiguration:")) {
      img = safely("symbol cfg", () => {
        const cfg = Cfg.configurationWithPointSize_weight_(ptSize || 16, weightCode || 6);
        return cfg ? UIImage.systemImageNamed_withConfiguration_(name, cfg) : null;
      });
    }
    if (!img && supports(UIImage, "systemImageNamed:")) {
      img = safely("symbol plain", () => UIImage.systemImageNamed_(name));
    }
    if (img && supports(img, "imageWithRenderingMode:")) {
      img = safely("symbol template", () => img.imageWithRenderingMode_(2)) || img;
    }
    return img;
  }

  function appIconImage(bundleId) {
    if (!bundleId) return null;
    const UIImage = cls("UIImage");
    if (!UIImage) return null;
    const scale = (typeof device === "object" && device && Number(device.scale)) || 3;
    if (supports(UIImage, "_applicationIconImageForBundleIdentifier:format:scale:")) {
      const img = safely("app icon", () =>
        UIImage.call("_applicationIconImageForBundleIdentifier:format:scale:", String(bundleId), 0, scale)
      );
      if (img) return img;
    }
    return null;
  }

  function haptic(style) {
    if (!boolPref("haptics", true)) return;
    safely("haptic", () => {
      const G = cls("UIImpactFeedbackGenerator");
      if (!G) return;
      const g = G.alloc().initWithStyle_(style || 0);
      if (g) {
        if (supports(g, "prepare")) g.prepare();
        g.impactOccurred();
      }
    });
  }

  function bezierFromSegments(segs) {
    const path = cls("UIBezierPath").bezierPath();
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s[0] === "M") path.moveToPoint_([s[1], s[2]]);
      else if (s[0] === "L") path.addLineToPoint_([s[1], s[2]]);
      else if (s[0] === "C") {
        path.addCurveToPoint_controlPoint1_controlPoint2_(
          [s[5], s[6]], [s[1], s[2]], [s[3], s[4]]
        );
      } else if (s[0] === "Z") path.closePath();
    }
    return path;
  }

  // ---------------- display, scene & orientation ----------------
  function screenIsOn() {
    return safely("screenIsOn", () => {
      const c = cls("SBBacklightController");
      if (!c) return true;
      const ctrl = read(c, "sharedInstanceForMainDisplay") || read(c, "sharedInstance");
      if (!ctrl) return true;
      if (!supports(ctrl, "screenIsOn")) return true;
      return !!ctrl.screenIsOn();
    }) !== false;
  }

  function currentOrientation() {
    return safely("orientation", () => {
      const app = cls("UIApplication").sharedApplication();
      const o = read(app, "activeInterfaceOrientation");
      const n = Number(o);
      return n >= 1 && n <= 4 ? n : 1;
    }) || 1;
  }

  function mainScene() {
    const app = cls("UIApplication").sharedApplication();
    if (!app) return null;
    const direct = read(app, "embeddedDisplayWindowScene") ||
      read(read(app, "windowSceneManager"), "embeddedDisplayWindowScene") ||
      read(read(app, "windowSceneManager"), "activeDisplayWindowScene");
    if (direct) return direct;
    const connected = read(app, "connectedScenes");
    const all = connected ? read(connected, "allObjects") : null;
    if (all && all.length) {
      const WSC = cls("UIWindowScene");
      let best = null;
      for (let i = 0; i < all.length; i++) {
        const s = all[i];
        if (WSC && supports(s, "isKindOfClass:") && !s.isKindOfClass_(WSC)) continue;
        if (Number(read(s, "activationState")) === 0) return s;
        if (!best) best = s;
      }
      return best;
    }
    return null;
  }

  function currentMetrics() {
    let w = (typeof device === "object" && device && Number(device.width)) || 390;
    let h = (typeof device === "object" && device && Number(device.height)) || 844;
    let safeTop = 47;
    safely("screen bounds", () => {
      const scr = cls("UIScreen") && cls("UIScreen").mainScreen();
      const b = scr ? read(scr, "bounds") : null;
      if (b && b[2] > 0 && b[3] > 0) {
        // Normalize to portrait dimensions since Cove hides in landscape.
        w = Math.min(b[2], b[3]);
        h = Math.max(b[2], b[3]);
      }
    });
    if (win && supports(win, "safeAreaInsets")) {
      const ins = safely("safeArea", () => win.safeAreaInsets());
      if (ins && Number(ins[0]) > 0) safeTop = Number(ins[0]);
    }
    const model = (typeof device === "object" && device && device.model) || "";
    return coveMetrics(
      w, h, safeTop, model,
      prefVal("notchStyle", "Auto"),
      numPref("widthAdjust", 0, -20, 20),
      numPref("dropAdjust", 0, -6, 10)
    );
  }

  // ---------------- Cover Sheet / Lock state ----------------
  function coverSheetManager() {
    if (coverSheetRef) return coverSheetRef;
    const c = cls("SBCoverSheetPresentationManager");
    if (!c) return null;
    for (const sel of [
      "sharedInstanceForMainDisplay",
      "sharedInstance",
      "sharedInstanceForMainDisplayIfExists",
      "sharedInstanceIfExists"
    ]) {
      const m = read(c, sel);
      if (m) { coverSheetRef = m; return m; }
    }
    return null;
  }

  function isDeviceLocked() {
    const m = coverSheetManager();
    if (m) {
      if (!coverSheetMethods) {
        coverSheetMethods = {
          isVisible: supports(m, "isVisible"),
          isVisibleAndNotDisappearing: supports(m, "isVisibleAndNotDisappearing"),
          isDismissGestureActive: supports(m, "isDismissGestureActive")
        };
      }
      if (coverSheetMethods.isVisible) {
        const vis = safely("cs visible", () => !!m.isVisible());
        if (vis !== undefined) {
          if (!vis) return false;
          if (coverSheetMethods.isDismissGestureActive && safely("cs dismiss", () => !!m.isDismissGestureActive())) {
            return false;
          }
          return true;
        }
      }
    }
    const lsm = cls("SBLockScreenManager");
    if (lsm) {
      const inst = read(lsm, "sharedInstanceForMainDisplay") || read(lsm, "sharedInstance");
      if (inst) return !!read(inst, "isUILocked");
    }
    return false;
  }

  // ---------------- action target (resident mode gestures & buttons) ----------------
  function ensureActionTarget() {
    if (actionTarget) return actionTarget;
    if (typeof newClass !== "function") {
      if (!warnedBridgeOnly) {
        warnedBridgeOnly = true;
        log(TAG + ": running without newClass (keep Stay without jinsb ON for touch/gestures)");
      }
      return null;
    }
    const clsName = "CoveActionProxyV1";
    const ProxyClass = safely("newClass", () => newClass(clsName, "NSObject", {
      "cv_tap:": ["v24@0:8@16", () => { if (on) handleCoveTap(); }],
      "cv_hold:": ["v24@0:8@16", (self, orig, g) => {
        if (!on) return;
        const st = g ? Number(read(g, "state")) : 1;
        if (st === 1) handleCoveLongPress();
      }],
      "cv_swipeUp:": ["v24@0:8@16", () => { if (on) handleSwipeUp(); }],
      "cv_scrim:": ["v24@0:8@16", () => { if (on) collapseExpanded(); }],
      "cv_btn:": ["v24@0:8@16", (self, orig, sender) => {
        if (!on || !sender) return;
        const tag = Number(read(sender, "tag")) || 0;
        handleButtonTag(tag, sender);
      }],
      "cv_down:": ["v24@0:8@16", (self, orig, sender) => {
        if (!on || !sender) return;
        pressButtonScale(sender, 0.93);
      }],
      "cv_up:": ["v24@0:8@16", (self, orig, sender) => {
        if (!on || !sender) return;
        pressButtonScale(sender, 1.0);
      }]
    }));
    if (!ProxyClass) return null;
    actionTarget = safely("alloc target", () => ProxyClass.alloc().init());
    hasInteractiveTarget = !!actionTarget;
    return actionTarget;
  }

  function pressButtonScale(btn, scale) {
    safely("press scale", () => {
      const layer = read(btn, "layer");
      if (!layer) return;
      const anim = cls("CASpringAnimation").animationWithKeyPath_("transform.scale");
      anim.setMass_(1.0);
      anim.setStiffness_(520);
      anim.setDamping_(32);
      anim.setToValue_(scale);
      anim.setDuration_(0.22);
      const tx = cls("CATransaction");
      if (tx) { tx.begin(); tx.setDisableActions_(true); }
      layer.setValue_forKeyPath_(scale, "transform.scale");
      if (tx) tx.commit();
      layer.addAnimation_forKey_(anim, "pressScale");
    });
  }

  function wireButton(btn, tag) {
    btn.setTag_(tag);
    if (!actionTarget) return;
    safely("wire btn", () => {
      btn.addTarget_action_forControlEvents_(actionTarget, "cv_btn:", 64);
      btn.addTarget_action_forControlEvents_(actionTarget, "cv_down:", 1);
      btn.addTarget_action_forControlEvents_(actionTarget, "cv_up:", 448); // 64|128|256
    });
  }

  // ---------------- window & layer setup ----------------
  function ensureWindow() {
    if (win) return win;
    const scene = mainScene();
    const metrics = currentMetrics();
    const allocWin = cls("UIWindow").alloc();
    win = scene && supports(allocWin, "initWithWindowScene:")
      ? allocWin.initWithWindowScene_(scene)
      : allocWin.initWithFrame_([0, 0, metrics.screenW, metrics.screenH]);
    if (!win) return null;

    win.setTag_(COVE_TAG);
    win.setBackgroundColor_(cls("UIColor").clearColor());
    win.setOpaque_(false);
    win.setClipsToBounds_(false);
    win.setWindowLevel_(100000);
    safely("secure window", () => { if (supports(win, "_setSecure:")) win._setSecure_(true); });
    whenGone(win, "setHidden:", 1);

    ensureActionTarget();

    // Full-screen invisible dismiss scrim (only active while expanded card is open).
    scrimBtn = cls("UIButton").alloc().initWithFrame_([0, 0, metrics.screenW, metrics.screenH]);
    scrimBtn.setBackgroundColor_(cls("UIColor").clearColor());
    scrimBtn.setHidden_(true);
    if (actionTarget) {
      safely("scrim action", () => scrimBtn.addTarget_action_forControlEvents_(actionTarget, "cv_scrim:", 64));
    }
    win.addSubview_(scrimBtn);

    // Shell view holds the OLED shape layers + clipped content layer.
    shellView = cls("UIView").alloc().initWithFrame_([0, 0, metrics.screenW, metrics.notchH]);
    shellView.setBackgroundColor_(cls("UIColor").clearColor());
    shellView.setOpaque_(false);
    shellView.setClipsToBounds_(false);
    win.addSubview_(shellView);

    // Pure OLED black fused body layer
    bodyLayer = cls("CAShapeLayer").layer();
    bodyLayer.setFillColor_(cls("UIColor").blackColor().CGColor());
    bodyLayer.setStrokeColor_(null);
    bodyLayer.setShadowColor_(cls("UIColor").blackColor().CGColor());
    bodyLayer.setShadowOffset_([0, 6]);
    bodyLayer.setShadowRadius_(16);
    bodyLayer.setShadowOpacity_(0);
    shellView.layer().addSublayer_(bodyLayer);

    // Subtle Apple OLED glass rim along the sides & bottom U-contour (never top edge)
    rimLayer = cls("CAShapeLayer").layer();
    const rimUI = rgba(1, 1, 1, 1);
    retained.colors.push(rimUI);
    rimLayer.setFillColor_(null);
    rimLayer.setStrokeColor_(rimUI.CGColor());
    const scale = (typeof device === "object" && device && Number(device.scale)) || 3;
    rimLayer.setLineWidth_(Math.max(0.66, 2 / scale));
    rimLayer.setLineCap_("round");
    rimLayer.setOpacity_(0);
    shellView.layer().addSublayer_(rimLayer);

    // Clipped content host sits inside shellView and holds labels, icons and controls
    contentHost = cls("UIView").alloc().initWithFrame_([0, 0, metrics.screenW, metrics.notchH]);
    contentHost.setBackgroundColor_(cls("UIColor").clearColor());
    contentHost.setClipsToBounds_(true);
    shellView.addSubview_(contentHost);

    // Clip content strictly to the OLED shape so nothing ever bleeds outside the curves
    contentMask = cls("CAShapeLayer").layer();
    contentMask.setFillColor_(cls("UIColor").blackColor().CGColor());
    safely("content mask", () => contentHost.layer().setMask_(contentMask));

    // Attach gestures directly to shellView (resident mode)
    if (actionTarget) {
      safely("tap gesture", () => {
        const tap = cls("UITapGestureRecognizer").alloc().initWithTarget_action_(actionTarget, "cv_tap:");
        try { if (supports(tap, "setCancelsTouchesInView:")) tap.setCancelsTouchesInView_(false); } catch (e) {}
        shellView.addGestureRecognizer_(tap);
      });
      safely("hold gesture", () => {
        const hold = cls("UILongPressGestureRecognizer").alloc().initWithTarget_action_(actionTarget, "cv_hold:");
        hold.setMinimumPressDuration_(0.42);
        try { if (supports(hold, "setCancelsTouchesInView:")) hold.setCancelsTouchesInView_(false); } catch (e) {}
        shellView.addGestureRecognizer_(hold);
      });
      safely("swipe up gesture", () => {
        const up = cls("UISwipeGestureRecognizer").alloc().initWithTarget_action_(actionTarget, "cv_swipeUp:");
        up.setDirection_(4); // UISwipeGestureRecognizerDirectionUp
        try { if (supports(up, "setCancelsTouchesInView:")) up.setCancelsTouchesInView_(false); } catch (e) {}
        shellView.addGestureRecognizer_(up);
      });
    }

    // Initialize to exact hardware notch silhouette
    const idleSpec = coveStateSpec("idle", metrics);
    applyStaticShape(idleSpec, metrics, 0);
    currentSpec = idleSpec;
    updateWindowBoundsForSpec(idleSpec, metrics, true);
    return win;
  }

  // ---------------- window hit-area & coordinate mapping ----------------
  // To guarantee Cove never steals touches from status bar, Control Center or apps:
  //   - expanded cards: full-screen window with invisible dismiss scrim behind the card.
  //   - compact/banner/idle: window shrinks tightly around the active Cove footprint.
  // Shell coordinates live in window-local space, shifted by winX so the notch
  // center is always at localCx = metrics.cx - winX.
  function windowRectForSpec(spec, metrics) {
    if (spec.fullscreenScrim) {
      return [0, 0, metrics.screenW, metrics.screenH];
    }
    if (spec.mode === "idle") {
      if (!boolPref("idleShelf", true) || !hasInteractiveTarget) {
        return [metrics.cx - spec.w / 2, 0, spec.w, spec.h];
      }
      const padX = 6;
      const x = Math.max(98, Math.round(metrics.cx - spec.w / 2 - padX));
      const w = Math.min(metrics.screenW - 2 * x, Math.round(spec.w + padX * 2));
      return [x, 0, w, Math.round(spec.h + 8)];
    }
    const padX = spec.ear + 4;
    const x = Math.max(0, Math.round(metrics.cx - spec.w / 2 - padX));
    const w = Math.min(metrics.screenW - x, Math.round(spec.w + padX * 2));
    const h = Math.min(metrics.screenH, Math.round(spec.h + 24));
    return [x, 0, w, h];
  }

  function applyStaticShape(spec, metrics, winX) {
    const localCx = metrics.cx - winX;
    const bodySegs = covePathSegments(localCx, spec.w, spec.h, spec.ear, spec.r);
    const rimSegs = coveRimSegments(localCx, spec.w, spec.h, spec.ear, spec.r);
    const bodyBezier = bezierFromSegments(bodySegs);
    const rimBezier = bezierFromSegments(rimSegs);
    retained.prevBodyBezier = retained.bodyBezier;
    retained.bodyBezier = bodyBezier;
    retained.prevRimBezier = retained.rimBezier;
    retained.rimBezier = rimBezier;

    const tx = cls("CATransaction");
    if (tx) { tx.begin(); tx.setDisableActions_(true); }
    bodyLayer.setPath_(bodyBezier.CGPath());
    rimLayer.setPath_(rimBezier.CGPath());
    rimLayer.setOpacity_(spec.rimOpacity);
    bodyLayer.setShadowOpacity_(spec.mode === "idle" ? 0 : spec.fullscreenScrim ? 0.55 : 0.34);
    if (contentMask) contentMask.setPath_(bodyBezier.CGPath());
    if (tx) tx.commit();
  }

  function updateWindowBoundsForSpec(spec, metrics, immediate) {
    if (!win) return;
    if (state.landscape && boolPref("hideLandscape", true)) {
      win.setHidden_(true);
      return;
    }
    const idleHidden = spec.mode === "idle" && (!boolPref("idleShelf", true) || !hasInteractiveTarget);
    if (idleHidden) {
      win.setUserInteractionEnabled_(false);
      win.setHidden_(true);
      return;
    }

    const rect = windowRectForSpec(spec, metrics);
    const winX = rect[0];
    currentWindowRect = rect;
    win.setFrame_(rect);
    win.setHidden_(false);
    win.setUserInteractionEnabled_(
      spec.mode === "idle" ? (boolPref("idleShelf", true) && hasInteractiveTarget) : !!spec.interactive
    );
    scrimBtn.setFrame_([0, 0, rect[2], rect[3]]);
    scrimBtn.setHidden_(!spec.fullscreenScrim);
    shellView.setFrame_([0, 0, rect[2], Math.min(rect[3], spec.h + 24)]);
    contentHost.setFrame_([0, 0, rect[2], Math.min(rect[3], spec.h + 4)]);
    if (immediate) applyStaticShape(spec, metrics, winX);
  }

  // ---------------- Core Animation spring morph ----------------
  function animateSpringLayer(layer, keyPath, fromVal, toVal, spring, key) {
    const AnimCls = cls("CASpringAnimation");
    if (!AnimCls) return;
    const anim = AnimCls.animationWithKeyPath_(keyPath);
    anim.setMass_(spring.mass);
    anim.setStiffness_(spring.stiffness);
    anim.setDamping_(spring.damping);
    anim.setInitialVelocity_(0);
    if (fromVal !== undefined && fromVal !== null) anim.setFromValue_(fromVal);
    anim.setToValue_(toVal);
    const settling = read(anim, "settlingDuration");
    anim.setDuration_(settling && Number(settling) > 0.1 ? Math.min(0.9, Number(settling)) : spring.duration);
    try { anim.setFillMode_("both"); } catch (e) {}
    anim.setRemovedOnCompletion_(true);
    layer.addAnimation_forKey_(anim, key || keyPath);
  }

  function morphTo(nextMode, forceContentRebuild) {
    if (!on) return;
    if (!ensureWindow()) return;

    const metrics = currentMetrics();
    const nextSpec = coveStateSpec(nextMode, metrics);
    const prevSpec = currentSpec || coveStateSpec("idle", metrics);
    const sameMode = prevSpec.mode === nextSpec.mode;

    if (state.landscape && boolPref("hideLandscape", true)) {
      state.mode = nextMode;
      currentSpec = nextSpec;
      win.setHidden_(true);
      return;
    }

    const token = ++morphGen;
    shrinkToken++;
    const expanding = (nextSpec.w * nextSpec.h) >= (prevSpec.w * prevSpec.h);
    const spring = coveSpringParams(prefVal("feel", "Fluid"), expanding);

    // During any animated transition, work in full-width window space so the
    // Bezier curve never gets clipped mid-spring; shrink tightly once settled.
    const transH = nextSpec.fullscreenScrim
      ? metrics.screenH
      : Math.max(prevSpec.h, nextSpec.h) + 32;
    const prevWinX = currentWindowRect ? currentWindowRect[0] : 0;

    // Sample current visual geometry before resizing the window so interruptions
    // start from the live shape without a single frame of jump.
    const startW = prevSpec.w;
    const startH = prevSpec.h;
    const startEar = prevSpec.ear;
    const startR = prevSpec.r;

    const useFullWidth = nextSpec.fullscreenScrim || !sameMode;
    const activeRect = useFullWidth
      ? [0, 0, metrics.screenW, transH]
      : windowRectForSpec(nextSpec, metrics);
    const activeWinX = activeRect[0];
    const localCx = metrics.cx - activeWinX;

    // Prepare window before starting spring
    win.setHidden_(false);
    win.setFrame_(activeRect);
    currentWindowRect = activeRect;
    win.setUserInteractionEnabled_(
      nextSpec.mode === "idle" ? (boolPref("idleShelf", true) && hasInteractiveTarget) : !!nextSpec.interactive
    );
    scrimBtn.setFrame_([0, 0, activeRect[2], activeRect[3]]);
    scrimBtn.setHidden_(!nextSpec.fullscreenScrim);
    shellView.setFrame_([0, 0, activeRect[2], Math.min(activeRect[3], Math.max(startH, nextSpec.h) + 24)]);
    contentHost.setFrame_([0, 0, activeRect[2], Math.min(activeRect[3], Math.max(startH, nextSpec.h) + 4)]);

    const fromBodyBezier = bezierFromSegments(covePathSegments(localCx, startW, startH, startEar, startR));
    const toBodyBezier = bezierFromSegments(covePathSegments(localCx, nextSpec.w, nextSpec.h, nextSpec.ear, nextSpec.r));
    const fromRimBezier = bezierFromSegments(coveRimSegments(localCx, startW, startH, startEar, startR));
    const toRimBezier = bezierFromSegments(coveRimSegments(localCx, nextSpec.w, nextSpec.h, nextSpec.ear, nextSpec.r));

    // If interrupting mid-flight in the same coordinate space, prefer live presentation path.
    let liveFromBody = fromBodyBezier.CGPath();
    let liveFromRim = fromRimBezier.CGPath();
    if (prevWinX === activeWinX) {
      safely("presentation path", () => {
        const pb = read(bodyLayer, "presentationLayer");
        const pr = read(rimLayer, "presentationLayer");
        if (pb) { const p = read(pb, "path"); if (p) liveFromBody = p; }
        if (pr) { const p = read(pr, "path"); if (p) liveFromRim = p; }
      });
    }

    retained.prevBodyBezier = fromBodyBezier;
    retained.bodyBezier = toBodyBezier;
    retained.prevRimBezier = fromRimBezier;
    retained.rimBezier = toRimBezier;

    const toBodyCG = toBodyBezier.CGPath();
    const toRimCG = toRimBezier.CGPath();
    const targetShadow = nextSpec.mode === "idle" ? 0 : nextSpec.fullscreenScrim ? 0.55 : 0.34;

    const tx = cls("CATransaction");
    if (tx) { tx.begin(); tx.setDisableActions_(true); }
    bodyLayer.setPath_(toBodyCG);
    rimLayer.setPath_(toRimCG);
    rimLayer.setOpacity_(nextSpec.rimOpacity);
    bodyLayer.setShadowOpacity_(targetShadow);
    if (contentMask) contentMask.setPath_(toBodyCG);
    if (tx) tx.commit();

    if (!sameMode) {
      animateSpringLayer(bodyLayer, "path", liveFromBody, toBodyCG, spring, "coveMorphBody");
      animateSpringLayer(rimLayer, "path", liveFromRim, toRimCG, spring, "coveMorphRim");
      animateSpringLayer(rimLayer, "opacity", prevSpec.rimOpacity, nextSpec.rimOpacity, spring, "coveMorphRimOp");
      animateSpringLayer(bodyLayer, "shadowOpacity",
        prevSpec.mode === "idle" ? 0 : 0.34, targetShadow, spring, "coveMorphShadow");
      if (contentMask) {
        animateSpringLayer(contentMask, "path", liveFromBody, toBodyCG, spring, "coveMorphMask");
      }
    }

    state.mode = nextMode;
    currentSpec = nextSpec;

    // Rebuild interior content when mode or signature changes
    renderContent(nextSpec, metrics, localCx, !sameMode, forceContentRebuild);

    // After the spring settles, shrink the window frame tightly around non-fullscreen
    // states so apps and status bar stay 100% pass-through.
    if (!nextSpec.fullscreenScrim) {
      const sTok = ++shrinkToken;
      const settle = sameMode ? 0.02 : (spring.duration + 0.08);
      after(settle, () => {
        if (!on || token !== morphGen || sTok !== shrinkToken) return;
        const m = currentMetrics();
        const cur = currentSpec;
        if (!cur || cur.fullscreenScrim) return;
        const tight = windowRectForSpec(cur, m);
        if (tight[0] !== activeWinX || tight[2] !== activeRect[2] || tight[3] !== activeRect[3] || cur.mode === "idle") {
          const tx2 = cls("CATransaction");
          if (tx2) { tx2.begin(); tx2.setDisableActions_(true); }
          updateWindowBoundsForSpec(cur, m, true);
          if (cur.mode !== "idle") {
            renderContent(cur, m, m.cx - tight[0], false, true);
          }
          if (tx2) tx2.commit();
        }
      });
    }
  }

  // ---------------- UI element builders ----------------
  function clearContentHost() {
    liveProgressFill = null;
    liveElapsedLabel = null;
    liveRemainLabel = null;
    liveSpeedLabel = null;
    liveBatteryLabel = null;
    if (!contentHost) return;
    const subs = safely("subviews", () => read(contentHost, "subviews")) || [];
    for (let i = subs.length - 1; i >= 0; i--) {
      safely("remove subview", () => subs[i].removeFromSuperview());
    }
  }

  function addLabel(parent, frame, text, size, weight, color, align, lines) {
    const lbl = cls("UILabel").alloc().initWithFrame_(frame);
    lbl.setText_(String(text || ""));
    lbl.setFont_(makeFont(size, weight));
    lbl.setTextColor_(color || cls("UIColor").whiteColor());
    if (align !== undefined) lbl.setTextAlignment_(align);
    lbl.setNumberOfLines_(lines === undefined ? 1 : lines);
    try { lbl.setLineBreakMode_(4); } catch (e) {} // TruncatingTail
    parent.addSubview_(lbl);
    return lbl;
  }

  function addSymbolView(parent, frame, name, ptSize, weightCode, tintColor) {
    const iv = cls("UIImageView").alloc().initWithFrame_(frame);
    iv.setContentMode_(1); // ScaleAspectFit
    const img = symbolImage(name, ptSize, weightCode);
    if (img) iv.setImage_(img);
    if (tintColor) iv.setTintColor_(tintColor);
    parent.addSubview_(iv);
    return iv;
  }

  function addRoundedView(parent, frame, bgColor, radius, borderAlpha) {
    const v = cls("UIView").alloc().initWithFrame_(frame);
    if (bgColor) v.setBackgroundColor_(bgColor);
    const L = v.layer();
    if (radius > 0) {
      L.setCornerRadius_(radius);
      try { if (supports(L, "setCornerCurve:")) L.setCornerCurve_("continuous"); } catch (e) {}
    }
    if (borderAlpha > 0) {
      const bc = rgba(1, 1, 1, borderAlpha);
      retained.colors.push(bc);
      L.setBorderColor_(bc.CGColor());
      L.setBorderWidth_(0.66);
    }
    parent.addSubview_(v);
    return v;
  }

  function addPillButton(parent, frame, tag, title, symbolName, bgColor, fgColor, radius) {
    const btn = cls("UIButton").alloc().initWithFrame_(frame);
    btn.setBackgroundColor_(bgColor || rgba(1, 1, 1, 0.12));
    const L = btn.layer();
    L.setCornerRadius_(radius !== undefined ? radius : frame[3] / 2);
    try { if (supports(L, "setCornerCurve:")) L.setCornerCurve_("continuous"); } catch (e) {}
    if (symbolName) {
      const img = symbolImage(symbolName, title ? 14 : Math.round(frame[3] * 0.44), 6);
      if (img) {
        btn.setImage_forState_(img, 0);
        btn.setTintColor_(fgColor || cls("UIColor").whiteColor());
      }
    }
    if (title) {
      btn.setTitle_forState_(symbolName ? (" " + title) : title, 0);
      btn.setTitleColor_forState_(fgColor || cls("UIColor").whiteColor(), 0);
      const tl = read(btn, "titleLabel");
      if (tl) tl.setFont_(makeFont(13, "semibold"));
    }
    wireButton(btn, tag);
    parent.addSubview_(btn);
    return btn;
  }

  // GPU-driven animated equalizer waveform (zero JS timer cost!)
  function addWaveform(parent, x, y, w, h, accentArr, playing) {
    const host = cls("UIView").alloc().initWithFrame_([x, y, w, h]);
    host.setBackgroundColor_(cls("UIColor").clearColor());
    host.setUserInteractionEnabled_(false);
    parent.addSubview_(host);

    const bars = 5;
    const gap = Math.max(1.8, w * 0.09);
    const barW = Math.max(2, (w - gap * (bars - 1)) / bars);
    const colorUI = rgbArr(accentArr, playing ? 1 : 0.45);
    retained.colors.push(colorUI);
    const cg = colorUI.CGColor();

    const patterns = [
      [0.28, 0.86, 0.42, 0.98, 0.34, 0.28],
      [0.52, 0.30, 0.96, 0.46, 0.82, 0.52],
      [0.88, 0.40, 0.64, 0.95, 0.32, 0.88],
      [0.36, 0.94, 0.38, 0.72, 0.90, 0.36],
      [0.62, 0.28, 0.84, 0.36, 0.68, 0.62]
    ];
    const durs = [0.76, 0.68, 0.84, 0.72, 0.80];

    for (let i = 0; i < bars; i++) {
      const bar = cls("CALayer").layer();
      const bx = i * (barW + gap);
      bar.setFrame_([bx, 0, barW, h]);
      bar.setCornerRadius_(barW / 2);
      bar.setBackgroundColor_(cg);
      if (playing) {
        const anim = cls("CAKeyframeAnimation").animationWithKeyPath_("transform.scale.y");
        anim.setValues_(patterns[i]);
        anim.setKeyTimes_([0, 0.22, 0.44, 0.66, 0.84, 1]);
        anim.setDuration_(durs[i]);
        anim.setRepeatCount_(1e9);
        anim.setRemovedOnCompletion_(false);
        bar.addAnimation_forKey_(anim, "wave" + i);
      } else {
        bar.setValue_forKeyPath_(0.22, "transform.scale.y");
      }
      host.layer().addSublayer_(bar);
    }
    return host;
  }

  function addArtworkView(parent, frame, radius, accentArr) {
    const box = addRoundedView(parent, frame, rgbArr(accentArr, 0.28), radius, 0.14);
    box.setClipsToBounds_(true);
    if (state.media.hasArtwork && retained.artworkImage) {
      const iv = cls("UIImageView").alloc().initWithFrame_([0, 0, frame[2], frame[3]]);
      iv.setContentMode_(2); // ScaleAspectFill
      iv.setImage_(retained.artworkImage);
      box.addSubview_(iv);
    } else {
      const pad = Math.round(frame[2] * 0.24);
      addSymbolView(
        box,
        [pad, pad, frame[2] - pad * 2, frame[3] - pad * 2],
        "music.note",
        Math.round(frame[2] * 0.46),
        6,
        rgbArr(accentArr, 1)
      );
    }
    return box;
  }

  function addGrabber(parent, localCx, totalH) {
    addRoundedView(parent, [localCx - 18, totalH - 9, 36, 3.5], rgba(1, 1, 1, 0.22), 1.75, 0);
  }

  function addBellShake(view) {
    safely("bell shake", () => {
      const anim = cls("CAKeyframeAnimation").animationWithKeyPath_("transform.rotation.z");
      anim.setValues_([0, -0.32, 0.28, -0.20, 0.14, -0.06, 0]);
      anim.setKeyTimes_([0, 0.15, 0.32, 0.50, 0.68, 0.84, 1]);
      anim.setDuration_(0.55);
      view.layer().addAnimation_forKey_(anim, "bellShake");
    });
  }

  function animateContentReveal(wrap) {
    safely("content reveal", () => {
      const layer = wrap.layer();
      const op = cls("CAKeyframeAnimation").animationWithKeyPath_("opacity");
      op.setValues_([0, 1]);
      op.setKeyTimes_([0, 1]);
      op.setDuration_(0.22);
      layer.addAnimation_forKey_(op, "fadeIn");

      const sc = cls("CASpringAnimation").animationWithKeyPath_("transform.scale");
      sc.setMass_(1.0);
      sc.setStiffness_(360);
      sc.setDamping_(28);
      sc.setFromValue_(0.90);
      sc.setToValue_(1.0);
      sc.setDuration_(0.36);
      layer.addAnimation_forKey_(sc, "scaleIn");
    });
  }

  // ---------------- content signature & renderers ----------------
  function computeContentSig(spec) {
    const parts = [spec.mode, Math.round(spec.w), Math.round(spec.h)];
    if (spec.mode === "compact" || spec.mode === "expanded-media") {
      parts.push(
        state.mediaActive ? 1 : 0,
        state.media.playing ? 1 : 0,
        state.media.title,
        state.media.artist,
        state.media.bundleId,
        state.media.artworkKey,
        state.flashlightLevel
      );
    } else if (spec.mode === "expanded-flashlight") {
      parts.push(state.flashlightLevel);
    } else if (spec.mode === "banner" || spec.mode === "expanded-notification") {
      const b = state.banner;
      parts.push(b ? [b.id, b.title, b.message, b.bundleId].join(":") : "");
    } else if (spec.mode === "hud" || spec.mode === "hud-compact") {
      const h = state.hud;
      parts.push(h ? [h.kind, h.title, h.subtitle, h.badge, h.icon].join(":") : "");
    } else if (spec.mode === "expanded-shelf") {
      parts.push(
        state.flashlightLevel,
        state.ringerMuted ? 1 : 0,
        state.batteryPct,
        state.batteryState,
        state.media.hasTrack ? state.media.title : ""
      );
    }
    return parts.join("|");
  }

  function renderContent(spec, metrics, localCx, animateReveal, force) {
    if (!contentHost) return;
    const sig = computeContentSig(spec);
    if (!force && sig === currentContentSig) return;
    currentContentSig = sig;
    retained.colors = retained.colors.slice(0, 1); // keep rim color

    clearContentHost();
    if (spec.mode === "idle") return;

    const x0 = localCx - spec.w / 2;
    const y0 = metrics.contentTop;
    const w = spec.w;
    const h = spec.h;
    const wrap = cls("UIView").alloc().initWithFrame_([0, 0, contentHost.bounds()[2], h]);
    wrap.setBackgroundColor_(cls("UIColor").clearColor());
    contentHost.addSubview_(wrap);

    if (spec.mode === "compact") {
      renderCompact(wrap, x0, y0, w, h);
    } else if (spec.mode === "hud-compact") {
      renderHudCompact(wrap, x0, y0, w, h);
    } else if (spec.mode === "hud") {
      renderHudWide(wrap, x0, y0, w, h);
    } else if (spec.mode === "banner") {
      renderBanner(wrap, x0, y0, w, h);
    } else if (spec.mode === "expanded-media") {
      renderExpandedMedia(wrap, x0, y0, w, h, localCx);
    } else if (spec.mode === "expanded-flashlight") {
      renderExpandedFlashlight(wrap, x0, y0, w, h, localCx);
    } else if (spec.mode === "expanded-notification") {
      renderExpandedNotification(wrap, x0, y0, w, h, localCx);
    } else if (spec.mode === "expanded-shelf") {
      renderExpandedShelf(wrap, x0, y0, w, h, localCx);
    }

    if (animateReveal) animateContentReveal(wrap);
  }

  function renderCompact(wrap, x0, y0, w, h) {
    const laneH = Math.max(22, h - y0 - 4);
    const cy = y0 + (laneH - 20) / 2;
    const hasMedia = state.mediaActive;
    const hasTorch = state.flashlightLevel > 0;
    const accent = coveAppAccent(state.media.bundleId);

    if (hasMedia && hasTorch) {
      // Split live activities: mini artwork left, amber torch center, live waveform right
      addArtworkView(wrap, [x0 + 14, cy, 20, 20], 5, accent);
      addSymbolView(wrap, [x0 + w / 2 - 9, cy + 1, 18, 18], "flashlight.on.fill", 14, 6, rgba(1, 0.78, 0.25, 1));
      addWaveform(wrap, x0 + w - 36, cy + 3, 22, 14, accent, state.media.playing);
      return;
    }

    if (hasMedia) {
      addArtworkView(wrap, [x0 + 13, cy, 20, 20], 5, accent);
      const titleX = x0 + 39;
      const titleW = Math.max(40, w - 78);
      addLabel(
        wrap,
        [titleX, cy + 1, titleW, 18],
        state.media.title || "Now Playing",
        11.5,
        "semibold",
        rgba(1, 1, 1, 0.92),
        0,
        1
      );
      addWaveform(wrap, x0 + w - 35, cy + 3, 22, 14, accent, state.media.playing);
      return;
    }

    // Flashlight-only compact chin
    addSymbolView(wrap, [x0 + 15, cy + 1, 18, 18], "flashlight.on.fill", 14, 6, rgba(1, 0.78, 0.25, 1));
    addLabel(wrap, [x0 + 37, cy + 1, w - 84, 18], "Flashlight", 12, "semibold", rgba(1, 1, 1, 0.92), 0, 1);
    // 4 subtle brightness dots on right
    for (let i = 0; i < 4; i++) {
      const lit = i < state.flashlightLevel;
      addRoundedView(
        wrap,
        [x0 + w - 42 + i * 7, cy + 7.5, 4.5, 4.5],
        lit ? rgba(1, 0.78, 0.25, 1) : rgba(1, 1, 1, 0.22),
        2.25,
        0
      );
    }
  }

  function renderHudCompact(wrap, x0, y0, w, h) {
    const hud = state.hud;
    if (!hud) return;
    const laneH = Math.max(22, h - y0 - 4);
    const cy = y0 + (laneH - 18) / 2;
    const accent = hud.accent || [0.30, 0.85, 0.45];
    addSymbolView(wrap, [x0 + 22, cy, 18, 18], hud.icon || "lock.open.fill", 14, 6, rgbArr(accent, 1));
    addLabel(wrap, [x0 + 46, cy, w - 62, 18], hud.title || "Unlocked", 12.5, "semibold", rgba(1, 1, 1, 0.94), 0, 1);
  }

  function renderHudWide(wrap, x0, y0, w, h) {
    const hud = state.hud;
    if (!hud) return;
    const accent = hud.accent || [0.22, 0.84, 0.42];
    const rowY = y0 + Math.max(0, (h - y0 - 34) / 2);

    // Left icon badge
    const iconBadge = addRoundedView(wrap, [x0 + 16, rowY + 1, 32, 32], rgbArr(accent, 0.20), 16, 0);
    const sym = addSymbolView(iconBadge, [7, 7, 18, 18], hud.icon || "bolt.fill", 16, 6, rgbArr(accent, 1));
    if (hud.shake) addBellShake(sym);

    // Middle title / optional subtitle
    const rightReserve = hud.progress !== undefined ? 96 : 86;
    const textX = x0 + 58;
    const textW = Math.max(80, w - 58 - rightReserve);
    if (hud.subtitle) {
      addLabel(wrap, [textX, rowY + 1, textW, 17], hud.title, 13.5, "semibold", rgba(1, 1, 1, 0.96), 0, 1);
      addLabel(wrap, [textX, rowY + 18, textW, 15], hud.subtitle, 11.5, "regular", rgba(1, 1, 1, 0.58), 0, 1);
    } else {
      addLabel(wrap, [textX, rowY + 7, textW, 20], hud.title, 14.5, "semibold", rgba(1, 1, 1, 0.96), 0, 1);
    }

    // Right status pill / battery progress capsule
    if (hud.progress !== undefined) {
      const pct = coveClamp(Number(hud.progress) || 0, 0, 1);
      addLabel(wrap, [x0 + w - 92, rowY + 1, 74, 16], hud.badge || (Math.round(pct * 100) + "%"),
        12.5, "mono", rgbArr(accent, 1), 2, 1);
      const trackW = 64;
      const track = addRoundedView(wrap, [x0 + w - 18 - trackW, rowY + 21, trackW, 6], rgba(1, 1, 1, 0.16), 3, 0);
      track.setClipsToBounds_(true);
      const fillW = Math.max(6, Math.round(trackW * pct));
      addRoundedView(track, [0, 0, fillW, 6], rgbArr(accent, 1), 3, 0);
    } else if (hud.badge) {
      const badgeW = 70;
      const pill = addRoundedView(wrap, [x0 + w - 16 - badgeW, rowY + 5, badgeW, 24], rgbArr(accent, 0.22), 12, 0);
      addLabel(pill, [4, 0, badgeW - 8, 24], hud.badge, 12, "semibold", rgbArr(accent, 1), 1, 1);
    }
  }

  function renderBanner(wrap, x0, y0, w, h) {
    const b = state.banner;
    if (!b) return;
    const accent = coveAppAccent(b.bundleId);
    const iconY = y0 + Math.max(4, Math.round((h - y0 - 40) / 2));

    // App icon
    const iconBox = addRoundedView(wrap, [x0 + 16, iconY, 40, 40], rgbArr(accent, 0.24), 11, 0.12);
    iconBox.setClipsToBounds_(true);
    const appImg = appIconImage(b.bundleId);
    if (appImg) {
      const iv = cls("UIImageView").alloc().initWithFrame_([0, 0, 40, 40]);
      iv.setContentMode_(2);
      iv.setImage_(appImg);
      iconBox.addSubview_(iv);
    } else {
      addSymbolView(iconBox, [10, 10, 20, 20], "bell.badge.fill", 18, 6, rgbArr(accent, 1));
    }

    const textX = x0 + 66;
    const textW = Math.max(100, w - 118);
    addLabel(wrap, [textX, iconY - 1, textW, 18], b.title || b.appName || "Notification", 14, "semibold", rgba(1, 1, 1, 0.96), 0, 1);
    addLabel(wrap, [x0 + w - 50, iconY, 34, 16], b.timeLabel || "now", 11.5, "regular", rgba(1, 1, 1, 0.45), 2, 1);
    addLabel(wrap, [textX, iconY + 18, w - 82, 32], b.message || b.appName || "", 12.5, "regular", rgba(1, 1, 1, 0.78), 0, 2);
  }

  function renderExpandedMedia(wrap, x0, y0, w, h, localCx) {
    const m = state.media;
    const accent = coveAppAccent(m.bundleId);
    const topY = y0 + 6;

    // Album artwork & metadata (tappable across row to open playing app)
    addArtworkView(wrap, [x0 + 20, topY, 56, 56], 14, accent);
    const metaW = Math.max(100, w - 150);
    addLabel(wrap, [x0 + 88, topY + 7, metaW, 21], m.title || "Now Playing", 16, "semibold", rgba(1, 1, 1, 0.97), 0, 1);
    addLabel(wrap, [x0 + 88, topY + 30, metaW, 18], m.artist || "Music", 13.5, "regular", rgba(1, 1, 1, 0.60), 0, 1);
    const artTap = cls("UIButton").alloc().initWithFrame_([x0 + 20, topY, w - 88, 56]);
    artTap.setBackgroundColor_(cls("UIColor").clearColor());
    wireButton(artTap, BTN_OPEN_MEDIA);
    wrap.addSubview_(artTap);

    // Right live waveform
    addWaveform(wrap, x0 + w - 50, topY + 17, 30, 20, accent, m.playing);

    // Progress bar row
    const progY = topY + 68;
    const live = livePlaybackProgress();
    liveElapsedLabel = addLabel(wrap, [x0 + 20, progY, 40, 14], coveFormatDuration(live.elapsed),
      11, "mono", rgba(1, 1, 1, 0.50), 0, 1);
    const trackX = x0 + 64;
    liveProgressTrackW = Math.max(80, w - 128);
    const track = addRoundedView(wrap, [trackX, progY + 5, liveProgressTrackW, 4], rgba(1, 1, 1, 0.16), 2, 0);
    track.setClipsToBounds_(true);
    const fillW = Math.max(4, Math.round(liveProgressTrackW * live.ratio));
    liveProgressFill = addRoundedView(track, [0, 0, fillW, 4], rgba(1, 1, 1, 0.92), 2, 0);
    liveRemainLabel = addLabel(wrap, [x0 + w - 60, progY, 40, 14],
      live.duration > 0 ? ("-" + coveFormatDuration(Math.max(0, live.duration - live.elapsed))) : "--:--",
      11, "mono", rgba(1, 1, 1, 0.50), 2, 1);

    // Transport controls row
    const ctrlY = progY + 24;
    // Left utility: jump to Flashlight if ON, otherwise subtle audio route indicator
    if (state.flashlightLevel > 0) {
      addPillButton(wrap, [x0 + 20, ctrlY + 6, 40, 40], BTN_TO_FLASH, null, "flashlight.on.fill",
        rgba(1, 0.78, 0.25, 0.22), rgba(1, 0.78, 0.25, 1), 20);
    } else {
      const routeIcon = coveAudioRouteIcon(state.audioRouteKey, state.audioRouteKey);
      const badge = addRoundedView(wrap, [x0 + 20, ctrlY + 6, 40, 40], rgba(1, 1, 1, 0.08), 20, 0);
      addSymbolView(badge, [10, 10, 20, 20], routeIcon, 16, 5, rgba(1, 1, 1, 0.65));
    }

    // Center transport buttons
    addPillButton(wrap, [localCx - 84, ctrlY + 4, 46, 44], BTN_PREV, null, "backward.fill",
      rgba(1, 1, 1, 0.06), rgba(1, 1, 1, 0.94), 22);
    addPillButton(wrap, [localCx - 27, ctrlY, 54, 52], BTN_PLAY, null, m.playing ? "pause.fill" : "play.fill",
      rgba(1, 1, 1, 0.14), rgba(1, 1, 1, 1), 26);
    addPillButton(wrap, [localCx + 38, ctrlY + 4, 46, 44], BTN_NEXT, null, "forward.fill",
      rgba(1, 1, 1, 0.06), rgba(1, 1, 1, 0.94), 22);

    // Right open app button
    addPillButton(wrap, [x0 + w - 60, ctrlY + 6, 40, 40], BTN_OPEN_MEDIA, null, "arrow.up.forward",
      rgba(1, 1, 1, 0.10), rgba(1, 1, 1, 0.85), 20);

    addGrabber(wrap, localCx, h);
  }

  function renderExpandedFlashlight(wrap, x0, y0, w, h, localCx) {
    const topY = y0 + 8;
    const lvl = state.flashlightLevel;
    const amber = rgba(1, 0.76, 0.22, 1);

    const emblem = addRoundedView(wrap, [x0 + 20, topY, 38, 38], rgba(1, 0.76, 0.22, 0.20), 19, 0);
    addSymbolView(emblem, [9, 9, 20, 20], "flashlight.on.fill", 18, 6, amber);

    addLabel(wrap, [x0 + 68, topY + 1, 140, 19], "Flashlight", 15.5, "semibold", rgba(1, 1, 1, 0.96), 0, 1);
    addLabel(wrap, [x0 + 68, topY + 21, 140, 16], lvl > 0 ? ((lvl * 25) + "% Brightness") : "Off",
      12.5, "regular", rgba(1, 1, 1, 0.58), 0, 1);

    addPillButton(wrap, [x0 + w - 102, topY + 4, 82, 30], BTN_FLASH_OFF, "Turn Off", null,
      rgba(1, 0.27, 0.23, 0.24), rgba(1, 0.42, 0.38, 1), 15);

    // 4 stepped tactile brightness pills
    const barY = topY + 52;
    const gap = 8;
    const segW = Math.floor((w - 40 - gap * 3) / 4);
    const labels = ["25%", "50%", "75%", "100%"];
    for (let i = 1; i <= 4; i++) {
      const lit = i <= lvl;
      addPillButton(
        wrap,
        [x0 + 20 + (i - 1) * (segW + gap), barY, segW, 38],
        BTN_FLASH_LVL_BASE + i,
        labels[i - 1],
        null,
        lit ? rgba(1, 0.76, 0.22, 0.92) : rgba(1, 1, 1, 0.10),
        lit ? rgba(0.08, 0.06, 0.02, 1) : rgba(1, 1, 1, 0.72),
        14
      );
    }

    if (state.mediaActive) {
      addPillButton(wrap, [x0 + w - 140, topY + 4, 32, 30], BTN_TO_MEDIA, null, "music.note",
        rgba(1, 1, 1, 0.10), rgba(1, 1, 1, 0.85), 15);
    }
    addGrabber(wrap, localCx, h);
  }

  function renderExpandedNotification(wrap, x0, y0, w, h, localCx) {
    const b = state.banner;
    if (!b) return;
    const accent = coveAppAccent(b.bundleId);
    const topY = y0 + 6;

    const iconBox = addRoundedView(wrap, [x0 + 18, topY, 38, 38], rgbArr(accent, 0.24), 10, 0.12);
    iconBox.setClipsToBounds_(true);
    const appImg = appIconImage(b.bundleId);
    if (appImg) {
      const iv = cls("UIImageView").alloc().initWithFrame_([0, 0, 38, 38]);
      iv.setContentMode_(2);
      iv.setImage_(appImg);
      iconBox.addSubview_(iv);
    } else {
      addSymbolView(iconBox, [9, 9, 20, 20], "bell.badge.fill", 18, 6, rgbArr(accent, 1));
    }

    addLabel(wrap, [x0 + 66, topY + 1, w - 122, 18], b.title || b.appName || "Notification",
      15, "semibold", rgba(1, 1, 1, 0.97), 0, 1);
    addLabel(wrap, [x0 + 66, topY + 20, w - 122, 15], b.appName || "",
      12, "regular", rgba(1, 1, 1, 0.52), 0, 1);
    addLabel(wrap, [x0 + w - 52, topY + 2, 34, 15], b.timeLabel || "now",
      11.5, "regular", rgba(1, 1, 1, 0.45), 2, 1);

    addLabel(wrap, [x0 + 18, topY + 46, w - 36, 46], b.message || "",
      13.5, "regular", rgba(1, 1, 1, 0.86), 0, 3);

    const btnY = h - 46;
    const halfW = Math.floor((w - 46) / 2);
    addPillButton(wrap, [x0 + 18, btnY, halfW, 32], BTN_NOTIF_OPEN, "Open", "arrow.up.forward",
      rgba(1, 1, 1, 0.16), rgba(1, 1, 1, 0.98), 16);
    addPillButton(wrap, [x0 + 28 + halfW, btnY, halfW, 32], BTN_NOTIF_DISMISS, "Dismiss", "xmark",
      rgba(1, 1, 1, 0.08), rgba(1, 1, 1, 0.78), 16);

    addGrabber(wrap, localCx, h);
  }

  function renderExpandedShelf(wrap, x0, y0, w, h, localCx) {
    const topY = y0 + 6;

    // Top live telemetry strip: Battery left, Live network speed right
    const pct = state.batteryPct >= 0 ? state.batteryPct : 100;
    const charging = state.batteryState === 2 || state.batteryState === 3;
    const batColor = charging ? rgba(0.20, 0.84, 0.42, 1)
      : state.lowPower ? rgba(1, 0.80, 0.18, 1)
      : pct <= 20 ? rgba(1, 0.30, 0.25, 1)
      : rgba(1, 1, 1, 0.88);
    const batSym = charging ? "bolt.fill" : pct > 75 ? "battery.100" : pct > 40 ? "battery.50" : "battery.25";
    addSymbolView(wrap, [x0 + 20, topY + 2, 18, 16], batSym, 13, 6, batColor);
    liveBatteryLabel = addLabel(wrap, [x0 + 42, topY + 1, 76, 18], pct + "%", 12.5, "mono", batColor, 0, 1);

    const speedTxt = "↑ " + coveFormatSpeed(state.netUp) + "  ↓ " + coveFormatSpeed(state.netDown);
    liveSpeedLabel = addLabel(wrap, [x0 + 118, topY + 1, w - 138, 18], speedTxt,
      11.5, "mono", rgba(1, 1, 1, 0.56), 2, 1);

    // 4 quick action tiles
    const tileY = topY + 28;
    const gap = 9;
    const tileW = Math.floor((w - 40 - gap * 3) / 4);
    const tileH = 62;
    const tiles = [
      {
        tag: BTN_SHELF_TORCH,
        label: "Torch",
        icon: state.flashlightLevel > 0 ? "flashlight.on.fill" : "flashlight.off.fill",
        active: state.flashlightLevel > 0,
        activeBg: rgba(1, 0.76, 0.22, 0.24),
        activeFg: rgba(1, 0.80, 0.28, 1)
      },
      {
        tag: BTN_SHELF_SILENT,
        label: state.ringerMuted ? "Silent" : "Ring",
        icon: state.ringerMuted ? "bell.slash.fill" : "bell.fill",
        active: state.ringerMuted,
        activeBg: rgba(1, 0.27, 0.23, 0.24),
        activeFg: rgba(1, 0.42, 0.38, 1)
      },
      {
        tag: BTN_SHELF_SHOT,
        label: "Shot",
        icon: "camera.viewfinder",
        active: false
      },
      {
        tag: BTN_SHELF_LOCK,
        label: "Lock",
        icon: "lock.fill",
        active: false
      }
    ];

    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      const tx = x0 + 20 + i * (tileW + gap);
      const bg = t.active ? t.activeBg : rgba(1, 1, 1, 0.09);
      const fg = t.active ? t.activeFg : rgba(1, 1, 1, 0.90);
      const tile = cls("UIButton").alloc().initWithFrame_([tx, tileY, tileW, tileH]);
      tile.setBackgroundColor_(bg);
      const L = tile.layer();
      L.setCornerRadius_(17);
      try { if (supports(L, "setCornerCurve:")) L.setCornerCurve_("continuous"); } catch (e) {}
      wireButton(tile, t.tag);
      wrap.addSubview_(tile);

      const sym = addSymbolView(tile, [Math.round((tileW - 22) / 2), 12, 22, 22], t.icon, 19, 5, fg);
      sym.setUserInteractionEnabled_(false);
      const cap = addLabel(tile, [2, 39, tileW - 4, 15], t.label, 11, "medium", fg, 1, 1);
      cap.setUserInteractionEnabled_(false);
    }

    // Optional resume music footer if a paused track exists
    const footY = tileY + tileH + 10;
    if (state.media.hasTrack && state.media.title) {
      addPillButton(
        wrap,
        [x0 + 20, footY, w - 40, 26],
        BTN_SHELF_RESUME,
        "Resume · " + state.media.title,
        "play.fill",
        rgba(1, 1, 1, 0.09),
        rgba(1, 1, 1, 0.88),
        13
      );
    } else {
      addLabel(wrap, [x0 + 20, footY + 4, w - 40, 15], "Cove · Swipe up to close",
        11, "regular", rgba(1, 1, 1, 0.36), 1, 1);
    }

    addGrabber(wrap, localCx, h);
  }

  // ---------------- state reconciliation & transient triggers ----------------
  function refreshView(forceRebuild) {
    if (!on) return;
    const next = covePriorityMode(state);
    morphTo(next, !!forceRebuild);
  }

  function showHud(cfg, durationSec) {
    if (!on) return;
    if (!boolPref("systemHuds", true) && !cfg.isPreview) return;
    // Do not yank an interactive expanded card out from under the user's finger.
    if (state.expandedMode && !cfg.isPreview) return;
    const token = ++hudToken;
    state.hud = cfg;
    debugLog("HUD", cfg.kind, cfg.title);
    refreshView(true);
    after(durationSec || 2.3, () => {
      if (!on || token !== hudToken) return;
      state.hud = null;
      refreshView(false);
    });
  }

  function showBanner(payload, durationSec) {
    if (!on) return;
    const token = ++bannerToken;
    state.banner = payload;
    if (state.expandedMode === "expanded-shelf") state.expandedMode = null;
    debugLog("Banner", payload.bundleId, payload.title);
    refreshView(true);
    const secs = durationSec || numPref("bannerSeconds", 4.5, 2, 8);
    after(secs, () => {
      if (!on || token !== bannerToken) return;
      if (state.expandedMode === "expanded-notification") return;
      state.banner = null;
      refreshView(false);
    });
  }

  function collapseExpanded() {
    if (!state.expandedMode) return;
    haptic(0);
    if (state.expandedMode === "expanded-notification") state.banner = null;
    state.expandedMode = null;
    refreshView(false);
  }

  // ---------------- gesture & button handlers ----------------
  function handleCoveTap() {
    if (state.mode === "idle") {
      if (!boolPref("idleShelf", true)) return;
      haptic(0);
      sampleTraffic();
      state.expandedMode = "expanded-shelf";
      refreshView(true);
      return;
    }
    if (state.mode === "compact") {
      haptic(0);
      state.expandedMode = state.mediaActive ? "expanded-media" : "expanded-flashlight";
      refreshView(true);
      return;
    }
    if (state.mode === "banner" && state.banner) {
      haptic(0);
      const bundle = state.banner.bundleId;
      state.banner = null;
      bannerToken++;
      refreshView(false);
      if (bundle) launchApp(bundle);
      return;
    }
  }

  function handleCoveLongPress() {
    if (state.mode === "banner" && state.banner) {
      haptic(1);
      bannerToken++; // Pause auto-dismiss while reading full notification
      state.expandedMode = "expanded-notification";
      refreshView(true);
      return;
    }
    if (state.mode === "compact") {
      haptic(1);
      if (state.mediaActive) togglePlayPause();
      else if (state.flashlightLevel > 0) setFlashlightLevel(0);
      return;
    }
    if (state.mode === "idle" && boolPref("idleShelf", true)) {
      haptic(1);
      sampleTraffic();
      state.expandedMode = "expanded-shelf";
      refreshView(true);
    }
  }

  function handleSwipeUp() {
    if (state.expandedMode) {
      collapseExpanded();
      return;
    }
    if (state.banner) {
      haptic(0);
      state.banner = null;
      bannerToken++;
      refreshView(false);
      return;
    }
    if (state.hud) {
      haptic(0);
      state.hud = null;
      hudToken++;
      refreshView(false);
    }
  }

  function handleButtonTag(tag) {
    haptic(0);
    if (tag === BTN_PREV) { changeTrack(-1); return; }
    if (tag === BTN_PLAY) { togglePlayPause(); return; }
    if (tag === BTN_NEXT) { changeTrack(1); return; }
    if (tag === BTN_OPEN_MEDIA) {
      const b = state.media.bundleId;
      state.expandedMode = null;
      refreshView(false);
      if (b) launchApp(b);
      return;
    }
    if (tag === BTN_TO_FLASH) {
      state.expandedMode = "expanded-flashlight";
      refreshView(true);
      return;
    }
    if (tag === BTN_TO_MEDIA) {
      state.expandedMode = "expanded-media";
      refreshView(true);
      return;
    }
    if (tag === BTN_FLASH_OFF) {
      demoFlashUntil = 0;
      setFlashlightLevel(0);
      state.expandedMode = null;
      refreshView(false);
      return;
    }
    if (tag >= BTN_FLASH_LVL_BASE + 1 && tag <= BTN_FLASH_LVL_BASE + 4) {
      setFlashlightLevel(tag - BTN_FLASH_LVL_BASE);
      refreshView(true);
      return;
    }
    if (tag === BTN_NOTIF_OPEN) {
      const b = state.banner ? state.banner.bundleId : "";
      state.banner = null;
      state.expandedMode = null;
      refreshView(false);
      if (b) launchApp(b);
      return;
    }
    if (tag === BTN_NOTIF_DISMISS) {
      state.banner = null;
      state.expandedMode = null;
      refreshView(false);
      return;
    }
    if (tag === BTN_SHELF_TORCH) {
      setFlashlightLevel(state.flashlightLevel > 0 ? 0 : 4);
      refreshView(true);
      return;
    }
    if (tag === BTN_SHELF_SILENT) {
      toggleSilentMode();
      after(0.08, () => { pollRinger(true); refreshView(true); });
      return;
    }
    if (tag === BTN_SHELF_SHOT) {
      state.expandedMode = null;
      refreshView(false);
      after(0.45, () => safely("screenshot", () => {
        const app = cls("UIApplication").sharedApplication();
        if (supports(app, "takeScreenshot")) app.takeScreenshot();
      }));
      return;
    }
    if (tag === BTN_SHELF_LOCK) {
      state.expandedMode = null;
      refreshView(false);
      after(0.18, () => safely("lock", () => {
        const app = cls("UIApplication").sharedApplication();
        if (supports(app, "_simulateLockButtonPress")) app._simulateLockButtonPress();
      }));
      return;
    }
    if (tag === BTN_SHELF_RESUME) {
      togglePlayPause();
      state.expandedMode = "expanded-media";
      refreshView(true);
    }
  }

  // ---------------- system actions ----------------
  function launchApp(bundleId) {
    if (!bundleId) return;
    safely("launch app", () => {
      const app = cls("UIApplication").sharedApplication();
      if (supports(app, "launchApplicationWithIdentifier:suspended:")) {
        app.launchApplicationWithIdentifier_suspended_(String(bundleId), false);
      }
    });
  }

  function mediaController() {
    const c = cls("SBMediaController");
    return c ? read(c, "sharedInstance") : null;
  }

  function togglePlayPause() {
    if (Date.now() < demoMediaUntil) {
      state.media.playing = !state.media.playing;
      refreshView(true);
      return;
    }
    safely("togglePlayPause", () => {
      const mc = mediaController();
      if (!mc) return;
      if (supports(mc, "togglePlayPauseForEventSource:")) mc.togglePlayPauseForEventSource_(0);
      else if (supports(mc, "togglePlayPause")) mc.togglePlayPause();
      state.media.playing = !state.media.playing;
      refreshView(true);
      after(0.25, () => pollMedia(true));
    });
  }

  function changeTrack(dir) {
    if (Date.now() < demoMediaUntil) {
      state.media.elapsed = 0;
      refreshView(true);
      return;
    }
    safely("changeTrack", () => {
      const mc = mediaController();
      if (!mc) return;
      if (supports(mc, "changeTrack:eventSource:")) mc.changeTrack_eventSource_(dir, 0);
      else if (supports(mc, "changeTrack:")) mc.changeTrack_(dir);
      after(0.30, () => pollMedia(true));
    });
  }

  function setFlashlightLevel(level) {
    const lvl = coveClamp(Math.round(level), 0, 4);
    safely("flashlight set", () => {
      const c = cls("SBUIFlashlightController");
      const ctrl = c ? read(c, "sharedInstance") : null;
      if (ctrl && supports(ctrl, "setLevel:")) ctrl.setLevel_(lvl);
    });
    state.flashlightLevel = lvl;
  }

  function toggleSilentMode() {
    safely("ringer toggle", () => {
      const app = cls("UIApplication").sharedApplication();
      const rc = read(app, "ringerControl");
      if (!rc) return;
      const muted = !!read(rc, "_accessibilityIsRingerMuted");
      if (supports(rc, "setRingerMuted:withFeedback:reason:clientType:")) {
        rc.setRingerMuted_withFeedback_reason_clientType_(!muted, true, "Cove", 0);
      } else if (supports(rc, "setRingerMuted:")) {
        rc.setRingerMuted_(!muted);
      }
      state.ringerMuted = !muted;
    });
  }

  // ---------------- telemetry & live pollers ----------------
  function livePlaybackProgress() {
    const m = state.media;
    const dur = Math.max(0, Number(m.duration) || 0);
    let el = Math.max(0, Number(m.elapsed) || 0);
    if (m.playing && m.timestamp > 0) {
      const dt = Math.max(0, (Date.now() / 1000) - m.timestamp);
      el = Math.min(dur > 0 ? dur : el + dt, el + dt * (m.rate > 0 ? m.rate : 1));
    }
    const ratio = dur > 0 ? coveClamp(el / dur, 0, 1) : 0;
    return { elapsed: el, duration: dur, ratio };
  }

  function pollMedia(forceUi) {
    if (!on || !boolPref("media", true)) {
      if (state.mediaActive) {
        state.mediaActive = false;
        if (state.expandedMode === "expanded-media") state.expandedMode = null;
        refreshView(false);
      }
      return;
    }
    if (Date.now() < demoMediaUntil) return;

    const mc = mediaController();
    if (!mc) return;

    const hasTrack = !!read(mc, "hasTrack");
    const playing = !!read(mc, "isPlaying");
    let title = String(read(mc, "nowPlayingTitle") || "");
    let artist = String(read(mc, "nowPlayingArtist") || "");
    let duration = 0, elapsed = 0, rate = playing ? 1 : 0, timestamp = Date.now() / 1000;
    let artData = null;

    const info = safely("nowPlayingInfo", () => read(mc, "_nowPlayingInfo"));
    if (info && typeof info === "object") {
      if (!title && info.kMRMediaRemoteNowPlayingInfoTitle) title = String(info.kMRMediaRemoteNowPlayingInfoTitle);
      if (!artist && info.kMRMediaRemoteNowPlayingInfoArtist) artist = String(info.kMRMediaRemoteNowPlayingInfoArtist);
      if (info.kMRMediaRemoteNowPlayingInfoDuration) duration = Number(info.kMRMediaRemoteNowPlayingInfoDuration) || 0;
      if (info.kMRMediaRemoteNowPlayingInfoElapsedTime !== undefined) {
        elapsed = Number(info.kMRMediaRemoteNowPlayingInfoElapsedTime) || 0;
      }
      if (info.kMRMediaRemoteNowPlayingInfoPlaybackRate !== undefined) {
        rate = Number(info.kMRMediaRemoteNowPlayingInfoPlaybackRate) || 0;
      }
      if (info.kMRMediaRemoteNowPlayingInfoTimestamp) {
        const tsObj = info.kMRMediaRemoteNowPlayingInfoTimestamp;
        const tsVal = read(tsObj, "timeIntervalSince1970");
        if (tsVal) timestamp = Number(tsVal);
      }
      if (info.kMRMediaRemoteNowPlayingInfoArtworkData) {
        artData = info.kMRMediaRemoteNowPlayingInfoArtworkData;
      }
    }

    let bundleId = "";
    const appObj = read(mc, "nowPlayingApplication");
    if (appObj) bundleId = String(read(appObj, "bundleIdentifier") || "");

    const prevPlaying = state.media.playing;
    if (playing) state.media.pausedAt = 0;
    else if (prevPlaying && hasTrack) state.media.pausedAt = Date.now();

    // Keep compact pill alive for 15 s after pausing so user can easily hit resume.
    const recentlyPaused = hasTrack && state.media.pausedAt > 0 && (Date.now() - state.media.pausedAt < 15000);
    const active = (hasTrack && (playing || recentlyPaused)) ||
      (state.expandedMode === "expanded-media" && hasTrack);

    const artKey = title + "|" + artist + "|" + (artData ? Number(read(artData, "length")) || 1 : 0);
    if (artKey !== state.media.artworkKey) {
      state.media.artworkKey = artKey;
      if (artData) {
        const img = safely("art image", () => cls("UIImage").imageWithData_(artData));
        retained.artworkImage = img || null;
        state.media.hasArtwork = !!img;
      } else {
        retained.artworkImage = null;
        state.media.hasArtwork = false;
      }
    }

    const changed = state.mediaActive !== active ||
      state.media.playing !== playing ||
      state.media.title !== title ||
      state.media.artist !== artist ||
      state.media.bundleId !== bundleId;

    state.media.hasTrack = hasTrack;
    state.media.playing = playing;
    state.media.title = title;
    state.media.artist = artist;
    state.media.bundleId = bundleId;
    state.media.duration = duration;
    state.media.elapsed = elapsed;
    state.media.rate = rate;
    state.media.timestamp = timestamp;
    state.mediaActive = active;

    if (!active && state.expandedMode === "expanded-media") state.expandedMode = null;
    if (changed || forceUi) refreshView(false);
  }

  function pollFlashlight() {
    if (!on) return;
    if (Date.now() < demoFlashUntil) return;
    if (!boolPref("flashlight", true)) {
      if (state.flashlightLevel !== 0) {
        state.flashlightLevel = 0;
        if (state.expandedMode === "expanded-flashlight") state.expandedMode = null;
        refreshView(false);
      }
      return;
    }
    const c = cls("SBUIFlashlightController");
    const ctrl = c ? read(c, "sharedInstance") : null;
    if (!ctrl) return;
    const lvl = Number(read(ctrl, "level")) || 0;
    if (lvl !== state.flashlightLevel) {
      state.flashlightLevel = lvl;
      if (lvl === 0 && state.expandedMode === "expanded-flashlight") state.expandedMode = null;
      refreshView(false);
    }
  }

  let batteryInit = false;
  function pollBattery() {
    if (!on) return;
    safely("battery", () => {
      const dev = cls("UIDevice") ? read(cls("UIDevice"), "currentDevice") : null;
      if (!dev) return;
      if (!batteryInit) {
        batteryInit = true;
        if (supports(dev, "setBatteryMonitoringEnabled:")) dev.setBatteryMonitoringEnabled_(true);
      }
      const st = Number(read(dev, "batteryState")) || 0;
      const lvlRaw = Number(read(dev, "batteryLevel"));
      const pct = lvlRaw >= 0 ? Math.round(lvlRaw * 100) : state.batteryPct;

      const prevState = state.batteryState;
      state.batteryState = st;
      if (pct >= 0) state.batteryPct = pct;

      if (prevState > 0 && prevState === 1 && (st === 2 || st === 3)) {
        haptic(0);
        showHud({
          kind: "charging",
          icon: "bolt.fill",
          title: st === 3 ? "Fully Charged" : "Charging",
          subtitle: null,
          badge: (pct >= 0 ? pct : 100) + "%",
          progress: pct >= 0 ? pct / 100 : 1,
          accent: [0.20, 0.85, 0.42]
        }, 2.6);
        state.lowBatteryAlerted = 0;
      } else if (st === 1 && pct > 0 && pct <= 20) {
        const tier = pct <= 10 ? 10 : 20;
        if (state.lowBatteryAlerted !== tier) {
          state.lowBatteryAlerted = tier;
          showHud({
            kind: "lowBattery",
            icon: pct <= 10 ? "battery.0" : "battery.25",
            title: "Low Battery",
            subtitle: pct <= 10 ? "Connect power soon" : null,
            badge: pct + "%",
            progress: pct / 100,
            accent: pct <= 10 ? [1.0, 0.27, 0.23] : [1.0, 0.72, 0.16]
          }, 2.6);
        }
      }
    });
  }

  let lpmInit = false;
  function pollLowPowerMode() {
    if (!on) return;
    safely("lpm", () => {
      const info = cls("NSProcessInfo") ? read(cls("NSProcessInfo"), "processInfo") : null;
      if (!info || !supports(info, "isLowPowerModeEnabled")) return;
      const lpm = !!info.isLowPowerModeEnabled();
      if (!lpmInit) {
        lpmInit = true;
        state.lowPower = lpm;
        return;
      }
      if (lpm !== state.lowPower) {
        state.lowPower = lpm;
        showHud({
          kind: "lowPower",
          icon: "bolt.circle.fill",
          title: "Low Power Mode",
          badge: lpm ? "On" : "Off",
          accent: lpm ? [1.0, 0.80, 0.18] : [0.68, 0.72, 0.78]
        }, 2.2);
      }
    });
  }

  let ringerInit = false;
  function pollRinger(silentUpdate) {
    if (!on) return;
    safely("ringer", () => {
      const app = cls("UIApplication").sharedApplication();
      const rc = read(app, "ringerControl");
      if (!rc) return;
      const muted = !!read(rc, "_accessibilityIsRingerMuted");
      if (!ringerInit) {
        ringerInit = true;
        state.ringerMuted = muted;
        return;
      }
      if (muted !== state.ringerMuted) {
        state.ringerMuted = muted;
        if (!silentUpdate) triggerRingerHud(muted);
      }
    });
  }

  function triggerRingerHud(muted) {
    haptic(muted ? 1 : 0);
    showHud({
      kind: "ringer",
      icon: muted ? "bell.slash.fill" : "bell.fill",
      title: muted ? "Silent Mode" : "Ring Mode",
      badge: muted ? "Silent" : "Ring",
      accent: muted ? [1.0, 0.27, 0.23] : [0.95, 0.96, 0.98],
      shake: true
    }, 2.1);
  }

  let audioInit = false;
  function pollAudioRoute() {
    if (!on) return;
    safely("audio route", () => {
      let AV = cls("AVAudioSession");
      if (!AV) {
        const b = cls("NSBundle").bundleWithPath_("/System/Library/Frameworks/AVFAudio.framework");
        if (b) b.load();
        AV = cls("AVAudioSession");
      }
      if (!AV) return;
      const sess = read(AV, "sharedInstance");
      const route = sess ? read(sess, "currentRoute") : null;
      const outputs = route ? read(route, "outputs") : null;
      if (!outputs || !outputs.length) return;
      const out = outputs[0];
      const portType = String(read(out, "portType") || "");
      const portName = String(read(out, "portName") || "");
      const key = portType + "|" + portName;

      if (!audioInit) {
        audioInit = true;
        state.audioRouteKey = key;
        return;
      }
      if (key !== state.audioRouteKey) {
        state.audioRouteKey = key;
        const external = /bluetooth|headphone|airplay|car/i.test(portType);
        if (external && portName) {
          haptic(0);
          showHud({
            kind: "audioRoute",
            icon: coveAudioRouteIcon(portType, portName),
            title: portName,
            subtitle: "Audio Connected",
            badge: "On",
            accent: [0.22, 0.84, 0.48]
          }, 2.8);
        }
      }
    });
  }

  function sampleTraffic() {
    if (typeof traffic !== "function") return;
    safely("traffic", () => {
      const pair = traffic();
      if (!Array.isArray(pair) || pair.length < 2) return;
      const now = Date.now();
      if (state.lastTraffic && now > state.lastTrafficAt) {
        const dt = (now - state.lastTrafficAt) / 1000;
        if (dt >= 0.25) {
          state.netDown = Math.max(0, (pair[0] - state.lastTraffic[0]) / dt);
          state.netUp = Math.max(0, (pair[1] - state.lastTraffic[1]) / dt);
        }
      }
      state.lastTraffic = pair;
      state.lastTrafficAt = now;
    });
  }

  function updateLiveExpandedLabels() {
    if (state.mode === "expanded-media" && liveProgressFill && liveProgressTrackW > 0) {
      const live = livePlaybackProgress();
      const fillW = Math.max(4, Math.round(liveProgressTrackW * live.ratio));
      safely("prog fill", () => liveProgressFill.setFrame_([0, 0, fillW, 4]));
      if (liveElapsedLabel) safely("prog el", () => liveElapsedLabel.setText_(coveFormatDuration(live.elapsed)));
      if (liveRemainLabel && live.duration > 0) {
        safely("prog rem", () => liveRemainLabel.setText_("-" + coveFormatDuration(Math.max(0, live.duration - live.elapsed))));
      }
    }
    if (state.mode === "expanded-shelf" && liveSpeedLabel) {
      sampleTraffic();
      safely("speed text", () => liveSpeedLabel.setText_(
        "↑ " + coveFormatSpeed(state.netUp) + "  ↓ " + coveFormatSpeed(state.netDown)
      ));
      if (liveBatteryLabel && state.batteryPct >= 0) {
        safely("bat text", () => liveBatteryLabel.setText_(state.batteryPct + "%"));
      }
    }
  }

  // ---------------- notification intake ----------------
  function receiveNotification(request) {
    if (!on || !request || !boolPref("notifications", true)) return false;
    const now = Date.now();
    const stamp = Number(read(read(request, "timestamp"), "timeIntervalSince1970"));
    if (stamp && now - stamp * 1000 > 12000) return false;

    const id = read(request, "notificationIdentifier");
    for (const [k, t] of seenNotifs) if (now - t > 12000) seenNotifs.delete(k);
    if (id && seenNotifs.has(String(id))) return false;
    if (id) seenNotifs.set(String(id), now);
    else if (now - prevNotificationAt < 250) return false;
    prevNotificationAt = now;

    const bundleId = String(read(request, "sectionIdentifier") || "");
    const content = read(request, "content");
    const appName = String((content && read(content, "defaultHeader")) || "");
    let title = String((content && read(content, "title")) || appName || "Notification");
    const subtitle = String((content && read(content, "subtitle")) || "");
    let message = String((content && read(content, "message")) || "");
    if (subtitle && message) message = subtitle + " — " + message;
    else if (subtitle && !message) message = subtitle;

    const locked = isDeviceLocked();
    if (locked && !boolPref("lockPreview", false)) {
      title = appName || "Notification";
      message = "New Notification";
    }

    after(0.03, () => {
      if (!on) return;
      showBanner({
        id: id ? String(id) : String(now),
        bundleId,
        appName: appName || title,
        title,
        message,
        timeLabel: "now"
      });
    });
    return !locked && boolPref("suppressBanner", false);
  }

  // ---------------- preview demo runner ----------------
  function runPreviewDemo() {
    const pick = String(prefVal("previewMode", "Now Playing"));
    debugLog("Preview", pick);
    if (pick === "Charging") {
      showHud({
        kind: "charging",
        icon: "bolt.fill",
        title: "Charging",
        badge: "84%",
        progress: 0.84,
        accent: [0.20, 0.85, 0.42],
        isPreview: true
      }, 3.2);
      return;
    }
    if (pick === "Silent Mode") {
      showHud({
        kind: "ringer",
        icon: "bell.slash.fill",
        title: "Silent Mode",
        badge: "Silent",
        accent: [1.0, 0.27, 0.23],
        shake: true,
        isPreview: true
      }, 3.0);
      return;
    }
    if (pick === "AirPods") {
      showHud({
        kind: "audioRoute",
        icon: "airpodspro",
        title: "Aiden’s AirPods Pro",
        subtitle: "Audio Connected",
        badge: "On",
        accent: [0.22, 0.84, 0.48],
        isPreview: true
      }, 3.4);
      return;
    }
    if (pick === "Notification") {
      showBanner({
        id: "preview-" + Date.now(),
        bundleId: "com.apple.MobileSMS",
        appName: "Messages",
        title: "Messages",
        message: "Cove morphs straight out of the iPhone 14 notch. Tap to open or swipe up.",
        timeLabel: "now"
      }, 5.0);
      return;
    }
    if (pick === "Flashlight") {
      demoFlashUntil = Date.now() + 10000;
      const prev = state.flashlightLevel;
      state.flashlightLevel = prev > 0 ? prev : 3;
      state.expandedMode = "expanded-flashlight";
      refreshView(true);
      return;
    }
    if (pick === "Quick Shelf") {
      sampleTraffic();
      state.expandedMode = "expanded-shelf";
      refreshView(true);
      return;
    }
    // Now Playing demo: briefly shows compact chin then blooms into expanded card
    demoMediaUntil = Date.now() + 12000;
    state.media.hasTrack = true;
    state.media.playing = true;
    state.media.title = "Midnight City";
    state.media.artist = "M83 · Hurry Up, We’re Dreaming";
    state.media.bundleId = "com.apple.Music";
    state.media.duration = 244;
    state.media.elapsed = 98;
    state.media.rate = 1;
    state.media.timestamp = Date.now() / 1000;
    state.mediaActive = true;
    state.expandedMode = null;
    refreshView(true);
    const tok = morphGen;
    after(1.35, () => {
      if (!on || Date.now() > demoMediaUntil) return;
      if (state.mode === "compact" && morphGen === tok) {
        state.expandedMode = "expanded-media";
        refreshView(true);
      }
    });
  }

  // ---------------- SpringBoard hooks ----------------
  // Only methods with object or primitive arguments are hooked (no ObjC blocks).
  function installHooks() {
    const hBanner = hook("SBNotificationBannerDestination", "postNotificationRequest:", (self, orig, req) => {
      let suppress = false;
      try { suppress = receiveNotification(req); } catch (e) { debugLog("banner hook err", e); }
      if (suppress) return;
      return orig(req);
    });

    const hMedia1 = hook("SBMediaController", "_mediaRemoteNowPlayingInfoDidChange:", (self, orig, note) => {
      const r = orig(note);
      after(0.04, () => pollMedia(false));
      return r;
    });
    const hMedia2 = hook("SBMediaController", "_mediaRemoteNowPlayingApplicationIsPlayingDidChange:", (self, orig, note) => {
      const r = orig(note);
      after(0.04, () => pollMedia(false));
      return r;
    });

    const hRinger = hook("SBRingerControl", "setRingerMuted:withFeedback:reason:clientType:", (self, orig, muted, fb, reason, client) => {
      const r = orig(muted, fb, reason, client);
      if (on) {
        const nextMuted = !!muted;
        if (!ringerInit || nextMuted !== state.ringerMuted) {
          ringerInit = true;
          state.ringerMuted = nextMuted;
          if (fb !== false) after(0.02, () => triggerRingerHud(nextMuted));
        }
      }
      return r;
    });

    // Safe lock/unlock transition observer (mirrors DriftLive & Snowfall)
    function onUnlockCheck(self, orig) {
      const r = orig.apply(null, Array.prototype.slice.call(arguments, 2));
      after(0.05, () => checkLockTransition());
      return r;
    }
    for (const sel of [
      "coverSheetSlidingViewControllerDidEndTransition:toPresented:",
      "_cleanupDismissalTransition",
      "coverSheetSlidingViewControllerCleanupDismissalTransition:"
    ]) {
      try { hook("SBCoverSheetPresentationManager", sel, onUnlockCheck); } catch (e) {}
    }

    log(TAG + " " + COVE_VERSION + " • banner:" + hBanner + " media:" + (hMedia1 || hMedia2) + " ringer:" + hRinger + " touch:" + hasInteractiveTarget);
  }

  let lockInit = false;
  function checkLockTransition() {
    if (!on) return;
    const nowLocked = isDeviceLocked();
    if (!lockInit) {
      lockInit = true;
      state.locked = nowLocked;
      return;
    }
    if (state.locked && !nowLocked) {
      state.locked = false;
      if (!state.banner && !state.expandedMode && !state.hud) {
        showHud({
          kind: "unlock",
          icon: "lock.open.fill",
          title: "Unlocked",
          accent: [0.28, 0.86, 0.48],
          compact: true
        }, 1.2);
      }
    } else if (!state.locked && nowLocked) {
      state.locked = true;
      if (state.expandedMode) {
        state.expandedMode = null;
        refreshView(false);
      }
    }
  }

  // ---------------- periodic lightweight tick ----------------
  function tick() {
    if (!on) return;
    if (!screenIsOn()) return;

    const orient = currentOrientation();
    const isLand = orient >= 3;
    if (isLand !== state.landscape) {
      state.landscape = isLand;
      refreshView(false);
    }
    if (state.landscape && boolPref("hideLandscape", true)) return;

    checkLockTransition();
    pollMedia(false);
    pollFlashlight();
    pollBattery();
    pollLowPowerMode();
    pollRinger(false);
    pollAudioRoute();
    if (state.expandedMode === "expanded-media" || state.expandedMode === "expanded-shelf") {
      updateLiveExpandedLabels();
    }
  }

  // ---------------- teardown & lifecycle ----------------
  function teardown() {
    morphGen++;
    hudToken++;
    bannerToken++;
    shrinkToken++;
    demoMediaUntil = 0;
    demoFlashUntil = 0;
    state.expandedMode = null;
    state.banner = null;
    state.hud = null;
    state.mediaActive = false;
    state.flashlightLevel = 0;
    currentContentSig = "";
    clearContentHost();
    if (win) {
      safely("hide win", () => {
        win.setUserInteractionEnabled_(false);
        win.setHidden_(true);
      });
    }
    coverSheetRef = null;
    coverSheetMethods = null;
  }

  previewFlag = boolPref("preview", false);
  ensureWindow();
  installHooks();

  onPrefs(() => {
    if (!on) return;
    const nextPreview = boolPref("preview", false);
    if (nextPreview !== previewFlag) {
      previewFlag = nextPreview;
      runPreviewDemo();
      return;
    }
    // Re-apply geometry/visibility if user adjusted notch profile, sliders or feature switches
    currentContentSig = "";
    refreshView(true);
  });

  onSwitch(active => {
    on = !!active;
    if (!on) {
      teardown();
    } else {
      previewFlag = boolPref("preview", false);
      ensureWindow();
      tick();
      refreshView(true);
    }
  });

  after(0.35, () => { if (on) tick(); });
  every(1, tick);
}

if (typeof hook === "function" && typeof cls === "function") {
  installCove();
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    COVE_VERSION,
    COVE_TAG,
    coveClamp,
    coveMetrics,
    coveStateSpec,
    covePathSegments,
    coveRimSegments,
    coveSegmentsToSvg,
    coveSpringParams,
    coveAppAccent,
    coveAudioRouteIcon,
    coveFormatDuration,
    coveFormatSpeed,
    covePriorityMode
  };
}
