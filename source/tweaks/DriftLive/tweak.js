// DriftLive - shows the wallpaper selected in Drift on the lock screen
// and/or home screen. Drift writes:
//
//   Library/Application Support/Drift/Active/manifest.json
//
// in its own container. The manifest lists the files to show. Video is played
// by AVQueuePlayer/AVPlayerLayer; HTML and layered scenes are rendered by a
// WKWebView. The files are staged to /var/mobile/Media because SpringBoard
// cannot read the app's container.
//
// This script runs inside the jinsb app (through its SpringBoard bridge), so
// the app must stay injected in the background.

const TAG = 934527;
const CLIPS_TAG = 934528;
const APP_ID = "dev.aiden.Drift";
const ACTIVE_REL = "Library/Application Support/Drift/Active";
const MANIFEST_REL = ACTIVE_REL + "/manifest.json";
const CACHE_BASE = "/var/mobile/Media/jinsb_drift";
const TILT_INTERVAL = 1 / 20;
// Older systems kept the home screen wallpaper in a PBUIWallpaperView / SBFWallpaperView.
// iOS 26/27 replaced that with a PosterBoard scene (PBUIPosterSceneLayerHostView in
// _SBWallpaperSecureWindow); see posterSceneTarget() below. The SBF/SB names are kept
// for older systems.
const HOME_VIEWS = [
  "PBUIWallpaperView",
  "SBFWallpaperView",
  "SBHomeScreenWallpaperView",
  "SBWallpaperView",
  "SBFStaticWallpaperView"
];
const GRAVITY = {
  fill: "AVLayerVideoGravityResizeAspectFill",
  fit: "AVLayerVideoGravityResizeAspect",
  stretch: "AVLayerVideoGravityResize"
};

let on = true;
let container = null;
let manifest = null;
let currentRaw = "";
let manifestStamp = "";
let retryAt = 0;
let nextScan = 0;
let asleep = false;
let batteryMonitoringInit = false;
const players = { lock: null, home: null };
const loopers = { lock: null, home: null };
const playerRunning = { lock: false, home: false };
const playerAppliedRate = { lock: 1, home: 1 };
const prerollUntil = { lock: 0, home: 0 };
let playlistIndex = 0;
let playlistChangedAt = 0;
let wasLockedForPlaylist = false;
let frontBundle = null;
let tiltMotion = null, tiltMode = "", tiltRunning = false, tiltRetryAt = 0;
let tiltX = 0, tiltY = 0;
let tiltToken = 0, tiltLoopActive = false, tiltTimerStop = null;
let cachedTiltTarget = null;
let unifiedActive = false;
let homePosterSibling = null;
let homeTargetIsPosterScene = false;
let homeAppliedY = 0;
let homeLastKidCount = -1;
let lockPosterSibling = null;
let lockTargetIsPosterScene = false;
let lockAppliedY = 0;
let lockLastKidCount = -1;
let lockHostIsMainPage = false;
let lastHookStateKey = "";
let webNavDelegate = null;
const shown = { lock: null, home: null };
const shownKind = { lock: null, home: null };
const playerLayers = { lock: null, home: null };
const blurViews = { lock: null, home: null };
const dimViews = { lock: null, home: null };
const webLoadMeta = { lock: null, home: null };
const webPaused = { lock: null, home: null };
const lastTiltSent = { lock: null, home: null };
const said = {};

function say(key, msg) {
  if (said[key] !== msg) {
    said[key] = msg;
    log("DriftLive:", msg);
  }
}

function prefValue(key, fallback) {
  try {
    if (typeof pref === "function") {
      const value = pref(key);
      if (value !== undefined && value !== null) return value;
    }
  } catch (e) {}
  return fallback;
}
function boolPref(key, fallback) {
  const value = prefValue(key, fallback);
  return !(value === false || value === 0 || value === "0" || value === "false" || value === "");
}
function smartPauseEnabled() {
  return boolPref("smartPause", true);
}
function thermalPauseEnabled() {
  return boolPref("thermalPause", true);
}
function lowBatteryPauseEnabled() {
  return boolPref("lowBatteryPause", true);
}
function lowBatteryThreshold() {
  const raw = Number(prefValue("lowBatteryPercent", 15));
  if (!Number.isFinite(raw)) return 15;
  return Math.max(5, Math.min(40, raw));
}
function lowPowerMode() {
  try {
    const clsInfo = cls("NSProcessInfo");
    if (!clsInfo) return false;
    const info = clsInfo.processInfo();
    if (!info) return false;
    if (info.respondsToSelector_ && !info.respondsToSelector_("isLowPowerModeEnabled")) return false;
    if (typeof info.isLowPowerModeEnabled !== "function") return false;
    return !!info.isLowPowerModeEnabled();
  } catch (e) { return false; }
}
function thermalThrottled() {
  if (!thermalPauseEnabled()) return false;
  try {
    const clsInfo = cls("NSProcessInfo");
    if (!clsInfo) return false;
    const info = clsInfo.processInfo();
    if (!info) return false;
    if (info.respondsToSelector_ && !info.respondsToSelector_("thermalState")) return false;
    if (typeof info.thermalState !== "function") return false;
    // NSProcessInfoThermalStateSerious = 2, NSProcessInfoThermalStateCritical = 3
    return Number(info.thermalState()) >= 2;
  } catch (e) { return false; }
}
function lowBatteryPaused() {
  if (!lowBatteryPauseEnabled()) return false;
  try {
    const devClass = cls("UIDevice");
    if (!devClass || typeof devClass.currentDevice !== "function") return false;
    const dev = devClass.currentDevice();
    if (!dev) return false;
    if (!batteryMonitoringInit) {
      batteryMonitoringInit = true;
      try {
        if ((!dev.respondsToSelector_ || dev.respondsToSelector_("setBatteryMonitoringEnabled:")) &&
            typeof dev.setBatteryMonitoringEnabled_ === "function") {
          dev.setBatteryMonitoringEnabled_(true);
        }
      } catch (e) {}
    }
    if ((!dev.respondsToSelector_ || dev.respondsToSelector_("batteryState")) &&
        typeof dev.batteryState === "function") {
      const st = Number(dev.batteryState());
      // UIDeviceBatteryStateCharging = 2, UIDeviceBatteryStateFull = 3
      if (st === 2 || st === 3) return false;
    }
    if ((dev.respondsToSelector_ && !dev.respondsToSelector_("batteryLevel")) ||
        typeof dev.batteryLevel !== "function") {
      return false;
    }
    const level = Number(dev.batteryLevel());
    if (!Number.isFinite(level) || level < 0) return false;
    // Round to 0.1% so IEEE-754 Float32 values like 0.15000000596 match <= 15%.
    return Math.round(level * 1000) / 10 <= lowBatteryThreshold();
  } catch (e) { return false; }
}
function powerAwake(screenOnOverride) {
  if (thermalThrottled() || lowBatteryPaused()) return false;
  const onScreen = screenOnOverride === undefined ? screenIsOn() : !!screenOnOverride;
  if (smartPauseEnabled() && (lowPowerMode() || !onScreen)) return false;
  return true;
}
function screenIsOn() {
  try {
    const controllerClass = cls("SBBacklightController");
    if (!controllerClass) return true;
    let controller = null;
    for (const name of ["sharedInstanceForMainDisplay", "sharedInstance"]) {
      try {
        const known = typeof controllerClass.respondsToSelector_ === "function";
        if (!known || controllerClass.respondsToSelector_(name)) {
          controller = controllerClass[name]();
          if (controller) break;
        }
      } catch (e) {}
    }
    if (!controller) return true;
    if (controller.respondsToSelector_ && !controller.respondsToSelector_("screenIsOn")) return true;
    return !!controller.screenIsOn();
  } catch (e) { return true; }
}

let sbAppRef = null;
let sbHasFrontMost = null;

function queryFrontMostApp() {
  try {
    if (sbHasFrontMost === false) return null;
    if (!sbAppRef) {
      const sbClass = cls("SpringBoard");
      if (!sbClass) return null;
      const known = typeof sbClass.respondsToSelector_ === "function";
      if (known && !sbClass.respondsToSelector_("sharedApplication")) {
        sbHasFrontMost = false;
        return null;
      }
      if (typeof sbClass.sharedApplication !== "function") {
        sbHasFrontMost = false;
        return null;
      }
      sbAppRef = sbClass.sharedApplication();
      if (!sbAppRef) return null;
    }
    if (sbHasFrontMost === null) {
      const known = typeof sbAppRef.respondsToSelector_ === "function";
      sbHasFrontMost = known
        ? !!sbAppRef.respondsToSelector_("_accessibilityFrontMostApplication")
        : typeof sbAppRef._accessibilityFrontMostApplication === "function";
      if (!sbHasFrontMost) return null;
    }
    const app = sbAppRef._accessibilityFrontMostApplication();
    if (!app) return null;
    if (app.respondsToSelector_ && !app.respondsToSelector_("bundleIdentifier")) return null;
    const id = app.bundleIdentifier ? app.bundleIdentifier() : null;
    if (!id) return null;
    const str = String(id);
    return str && str !== "com.apple.springboard" ? str : null;
  } catch (e) { return null; }
}

function noteFrontDisplay(display) {
  try {
    if (!display) { frontBundle = null; return; }
    if (display.respondsToSelector_ && !display.respondsToSelector_("bundleIdentifier")) {
      frontBundle = null;
      return;
    }
    const id = display.bundleIdentifier ? display.bundleIdentifier() : null;
    const str = id ? String(id) : null;
    frontBundle = str && str !== "com.apple.springboard" ? str : null;
  } catch (e) { frontBundle = null; }
}

function frontAppBundle() {
  if (frontBundle) return frontBundle;
  return queryFrontMostApp();
}

// ---------------- local helpers (jinsb app process) ----------------
function fm() {
  try { return cls("NSFileManager").defaultManager(); } catch (e) { return null; }
}
function exists(path) {
  try { const f = fm(); return !!(f && f.fileExistsAtPath_(path)); } catch (e) { return false; }
}
function remove(path) {
  try { const f = fm(); if (f && f.fileExistsAtPath_(path)) f.removeItemAtPath_error_(path, null); } catch (e) {}
}
function ensureDir(path) {
  try { const f = fm(); if (f) f.createDirectoryAtPath_withIntermediateDirectories_attributes_error_(path, true, null, null); } catch (e) {}
}
function parent(path) { const i = path.lastIndexOf("/"); return i > 0 ? path.slice(0, i) : path; }
function sizeOf(path) {
  try {
    const f = fm();
    const a = f && f.attributesOfItemAtPath_error_(path, null);
    return a ? Number(a.NSFileSize) || 0 : 0;
  } catch (e) { return 0; }
}
// Returns "" when the file is missing, "<mtime>:<size>" when both attributes
// are available, or null when attributes cannot be relied on (caller falls
// back to readLocalText).
function fileStamp(path) {
  try {
    const f = fm();
    if (!f) return null;
    if (!f.fileExistsAtPath_(path)) return "";
    const a = f.attributesOfItemAtPath_error_(path, null);
    if (!a) return null;
    const size = a.NSFileSize !== undefined && a.NSFileSize !== null ? String(a.NSFileSize) : null;
    const d = a.NSFileModificationDate;
    let mtime = null;
    if (d !== undefined && d !== null) {
      if (typeof d === "number") mtime = String(d);
      else if (typeof d.timeIntervalSince1970 === "function") mtime = String(d.timeIntervalSince1970());
      else mtime = String(d);
    }
    if (size !== null && mtime !== null) return mtime + ":" + size;
    return null;
  } catch (e) { return null; }
}
function readLocalText(path) {
  try {
    const s = cls("NSString").stringWithContentsOfFile_encoding_error_(path, 4, null);
    return s === null || s === undefined ? null : String(s);
  } catch (e) { return null; }
}
function readPlist(path) {
  try {
    const d = cls("NSDictionary").dictionaryWithContentsOfFile_(path);
    return d && typeof d === "object" ? d : null;
  } catch (e) { return null; }
}
function screenSize() {
  const b = cls("UIScreen").mainScreen().bounds();
  return [b[2], b[3]];
}
function setFlexibleMask(view) {
  try {
    if (view.respondsToSelector_ && !view.respondsToSelector_("setAutoresizingMask:")) return;
    if (typeof view.setAutoresizingMask_ === "function") view.setAutoresizingMask_(18);
  } catch (e) {}
}
function setFixedMask(view) {
  try {
    if (view.respondsToSelector_ && !view.respondsToSelector_("setAutoresizingMask:")) return;
    if (typeof view.setAutoresizingMask_ === "function") view.setAutoresizingMask_(0);
  } catch (e) {}
}

// ---------------- audio session ----------------
// AVPlayer activates SpringBoard's shared audio session as soon as it starts
// playing, even when the player is muted. The default category does not mix
// with other apps, so a silent video wallpaper interrupts whatever is playing
// elsewhere: music pauses and a Picture in Picture video (YouTube) stops as
// soon as the Home Screen wallpaper appears. Keep the session in
// Ambient + MixWithOthers while DriftLive has a video, so the loop joins other
// playback as a secondary source, and put the previous category back when the
// video goes away.
let savedAudioCategory = null;
let savedAudioOptions = 0;

function audioSessionClass() {
  let k = cls("AVAudioSession");
  if (!k) {
    try {
      const b = cls("NSBundle").bundleWithPath_("/System/Library/Frameworks/AVFAudio.framework");
      if (b) b.load();
    } catch (e) {}
    k = cls("AVAudioSession");
  }
  return k;
}
function audioSession() {
  const k = audioSessionClass();
  if (!k) return null;
  try { return k.sharedInstance(); } catch (e) { return null; }
}
function audioCategory(session) {
  try {
    if (session.respondsToSelector_ && !session.respondsToSelector_("category")) return null;
    const value = session.category();
    return value ? String(value) : null;
  } catch (e) { return null; }
}
function audioOptions(session) {
  try {
    if (session.respondsToSelector_ && !session.respondsToSelector_("categoryOptions")) return 0;
    return Number(session.categoryOptions()) || 0;
  } catch (e) { return 0; }
}
function setAudioCategory(session, category, options) {
  try {
    if (session.respondsToSelector_ && session.respondsToSelector_("setCategory:mode:options:error:")) {
      return !!session.setCategory_mode_options_error_(category, "AVAudioSessionModeDefault", options, null);
    }
    if (session.respondsToSelector_ && session.respondsToSelector_("setCategory:withOptions:error:")) {
      return !!session.setCategory_withOptions_error_(category, options, null);
    }
  } catch (e) {}
  return false;
}
// Make SpringBoard's audio session a mixing (secondary) source. Safe to call
// before every play: it does nothing while the session is already Ambient.
function mixAudioSession() {
  const session = audioSession();
  if (!session) return false;
  const category = audioCategory(session);
  if (category === "AVAudioSessionCategoryAmbient") return true;
  if (category && !savedAudioCategory) {
    savedAudioCategory = category;
    savedAudioOptions = audioOptions(session);
  }
  // Ambient mixes with other audio by definition and still honours the
  // Ring/Silent switch (AVAudioSessionCategoryOptionMixWithOthers = 1).
  const ok = setAudioCategory(session, "AVAudioSessionCategoryAmbient", 1);
  if (!ok) {
    savedAudioCategory = null;
    savedAudioOptions = 0;
    say("audio", "could not set the mixing audio category");
  }
  return ok;
}
function restoreAudioSession() {
  if (!savedAudioCategory) return;
  const category = savedAudioCategory, options = savedAudioOptions;
  savedAudioCategory = null;
  savedAudioOptions = 0;
  const session = audioSession();
  if (session) setAudioCategory(session, category, options);
}

// ---------------- where the active wallpaper comes from ----------------
function findContainer() {
  // LSApplicationProxy is available in SpringBoard and gives the container
  // path without walking every installed app's metadata.
  try {
    const proxy = cls("LSApplicationProxy");
    if (proxy) {
      const app = proxy.applicationProxyForIdentifier_(APP_ID);
      if (app) {
        const url = app.dataContainerURL();
        if (url) {
          let p = String(url.path());
          if (p.indexOf("/var/") === 0) p = "/private" + p;
          if (p && p[0] === "/") return p;
        }
      }
    }
  } catch (e) {}
  // Fallback: scan app container metadata for the bundle identifier.
  try {
    const base = "/private/var/mobile/Containers/Data/Application";
    const list = fm() && fm().contentsOfDirectoryAtPath_error_(base, null);
    if (list) {
      for (let i = 0; i < list.length; i++) {
        const dir = base + "/" + list[i];
        const meta = readPlist(dir + "/.com.apple.mobile_container_manager.metadata.plist");
        if (meta && String(meta.MCMMetadataIdentifier) === APP_ID) return dir;
      }
    }
  } catch (e) {}
  return null;
}

// ---------------- staging files & cache pruning ----------------
function stageFile(src, dst) {
  const sourceSize = sizeOf(src);
  if (sourceSize > 0 && exists(dst) && sizeOf(dst) === sourceSize) return true;
  ensureDir(parent(dst));
  remove(dst);
  // Fast path: SpringBoard's file manager can reach the Drift container.
  try {
    const f = fm();
    if (f && f.copyItemAtPath_toPath_error_(src, dst, null)) return true;
  } catch (e) {}
  // Fallback: read in this app (the kernel session gives it the data volume)
  // and hand the bytes to SpringBoard.
  try {
    const data = cls("NSData").dataWithContentsOfFile_(src);
    if (data && data.length()) {
      const f = fm();
      if (f && f.createFileAtPath_contents_attributes_(dst, data, null)) return true;
    }
  } catch (e) {}
  return false;
}

function topLevelSegment(relPath) {
  if (typeof relPath !== "string" || !relPath.length || relPath[0] === "/") return null;
  const slash = relPath.indexOf("/");
  const seg = slash >= 0 ? relPath.slice(0, slash) : relPath;
  if (!seg || seg === "." || seg === "..") return null;
  return seg;
}

function pruneCache(keepFiles) {
  try {
    const f = fm();
    if (!f || !exists(CACHE_BASE)) return;
    const entries = f.contentsOfDirectoryAtPath_error_(CACHE_BASE, null);
    if (!entries || !entries.length) return;
    const keep = {};
    if (Array.isArray(keepFiles)) {
      for (let i = 0; i < keepFiles.length; i++) {
        const seg = topLevelSegment(keepFiles[i]);
        if (seg) keep[seg] = true;
      }
    }
    for (let i = 0; i < entries.length; i++) {
      const name = String(entries[i]);
      if (!name || name === "." || name === "..") continue;
      if (!keep[name]) remove(CACHE_BASE + "/" + name);
    }
  } catch (e) {}
}

// ---------------- lock screen & reachability managers ----------------
let coverSheetRef = null;
let coverSheetMethods = null;
let lockScreenRef = null;
let lockScreenMethods = null;
let reachabilityRef = null;
let reachabilityMethods = null;

function coverSheetManager() {
  if (coverSheetRef) return coverSheetRef;
  try {
    const managerClass = cls("SBCoverSheetPresentationManager");
    if (!managerClass) return null;
    // iOS 27 has sharedInstanceForMainDisplay; older systems have sharedInstance.
    for (const name of ["sharedInstanceForMainDisplay", "sharedInstance", "sharedInstanceForMainDisplayIfExists", "sharedInstanceIfExists"]) {
      try {
        if (managerClass.respondsToSelector_(name)) {
          const manager = managerClass[name]();
          if (manager) { coverSheetRef = manager; return manager; }
        }
      } catch (e) {}
    }
  } catch (e) {}
  return null;
}

// Which state questions this system's manager understands, asked once.
function coverSheetInfo(manager) {
  if (coverSheetMethods) return coverSheetMethods;
  const found = {};
  for (const name of ["isVisible", "isVisibleAndNotDisappearing", "isDismissGestureActive", "dismissingCoverSheet", "preparingToDismissCoverSheet"]) {
    try { found[name] = !!manager.respondsToSelector_(name); } catch (e) { found[name] = false; }
  }
  coverSheetMethods = found;
  return found;
}

function lockScreenManager() {
  if (lockScreenRef) return lockScreenRef;
  try {
    const managerClass = cls("SBLockScreenManager");
    if (!managerClass) return null;
    for (const name of ["sharedInstanceForMainDisplay", "sharedInstance", "sharedInstanceForMainDisplayIfExists", "sharedInstanceIfExists"]) {
      try {
        const known = typeof managerClass.respondsToSelector_ === "function";
        if (!known || managerClass.respondsToSelector_(name)) {
          const manager = typeof managerClass[name] === "function" ? managerClass[name]() : null;
          if (manager) { lockScreenRef = manager; return manager; }
        }
      } catch (e) {}
    }
  } catch (e) {}
  return null;
}

function lockScreenInfo(manager) {
  if (lockScreenMethods) return lockScreenMethods;
  const found = {};
  for (const name of ["isUILocked", "isLockScreenVisible", "coverSheetViewController"]) {
    try {
      found[name] = typeof manager.respondsToSelector_ === "function"
        ? !!manager.respondsToSelector_(name)
        : typeof manager[name] === "function";
    } catch (e) { found[name] = false; }
  }
  lockScreenMethods = found;
  return found;
}

function lockScreenLocked() {
  const mgr = lockScreenManager();
  if (!mgr) return null;
  const has = lockScreenInfo(mgr);
  let saw = false;
  let result = false;
  if (has.isUILocked) {
    try { saw = true; if (mgr.isUILocked()) result = true; } catch (e) {}
  }
  if (!result && has.isLockScreenVisible) {
    try { saw = true; if (mgr.isLockScreenVisible()) result = true; } catch (e) {}
  }
  return saw ? result : null;
}

function reachabilityManager() {
  if (reachabilityRef) return reachabilityRef;
  try {
    const managerClass = cls("SBReachabilityManager");
    if (!managerClass) return null;
    for (const name of ["sharedInstance", "sharedInstanceIfExists"]) {
      try {
        const known = typeof managerClass.respondsToSelector_ === "function";
        if (!known || managerClass.respondsToSelector_(name)) {
          const manager = typeof managerClass[name] === "function" ? managerClass[name]() : null;
          if (manager) { reachabilityRef = manager; return manager; }
        }
      } catch (e) {}
    }
  } catch (e) {}
  return null;
}

function reachabilityInfo(manager) {
  if (reachabilityMethods) return reachabilityMethods;
  const found = {};
  for (const name of ["reachabilityModeActive", "effectiveReachabilityYOffset", "reachabilityYOffset"]) {
    try {
      found[name] = typeof manager.respondsToSelector_ === "function"
        ? !!manager.respondsToSelector_(name)
        : typeof manager[name] === "function";
    } catch (e) { found[name] = false; }
  }
  reachabilityMethods = found;
  return found;
}

function reachabilityOffset() {
  const manager = reachabilityManager();
  if (!manager) return 0;
  const has = reachabilityInfo(manager);
  try {
    if (has.reachabilityModeActive && !manager.reachabilityModeActive()) return 0;
    let y = 0;
    if (has.effectiveReachabilityYOffset) y = Number(manager.effectiveReachabilityYOffset()) || 0;
    else if (has.reachabilityYOffset) y = Number(manager.reachabilityYOffset()) || 0;
    return Number.isFinite(y) && y > 0 ? y : 0;
  } catch (e) { return 0; }
}

// ---------------- players and views ----------------
function sameView(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try { return a.isEqual_(b) === true; } catch (e) { return false; }
}

function coversScreen(v) {
  try {
    const size = screenSize();
    const f = v.frame();
    if (!f) return false;
    return Number(f[2]) >= size[0] * 0.8 && Number(f[3]) >= size[1] * 0.8;
  } catch (e) { return false; }
}

function findDescendantByClass(root, className) {
  if (!root) return null;
  let level = [root];
  for (let depth = 0; depth < 8 && level.length; depth++) {
    const next = [];
    for (let i = 0; i < level.length; i++) {
      const v = level[i];
      let cname = "";
      try { cname = String(v.class()); } catch (e) {}
      if (cname === className) return v;
      let kids = null;
      try { kids = v.subviews(); } catch (e) {}
      if (kids) {
        for (let j = 0; j < kids.length; j++) next.push(kids[j]);
      }
    }
    level = next;
  }
  return null;
}

function coverSheet() {
  try {
    const m = lockScreenManager();
    if (m && lockScreenInfo(m).coverSheetViewController) {
      const c = m.coverSheetViewController();
      const v = c ? c.viewIfLoaded() : null;
      if (v && String(v.class()) === "CSCoverSheetView") return v;
    }
  } catch (e) {}
  return views("CSCoverSheetView")[0] || null;
}

function isLockBackdrop(v) {
  let n = "";
  try { n = String(v.class()).toLowerCase(); } catch (e) {}
  return n.indexOf("wallpaper") >= 0 || n.indexOf("poster") >= 0 || n.indexOf("background") >= 0;
}

// Keep the Lock Screen overlay at index 0 of CSCoverSheetView by default so it
// stays strictly behind the clock, date, widgets, notifications, and quick
// actions (on iOS 26/27 CSMainPageView sits ABOVE the Lock Screen clock!).
// When the user enables "Unified wallpaper layer" (manifest.unifiedLayer) and
// iOS 26/27's PosterBoard wallpaper window is available, place Lock overlays
// inside _SBWallpaperSecureWindow instead of CSCoverSheetView.
function lockTarget() {
  if (unifiedActive) {
    const poster = posterSceneTarget();
    if (poster) return poster;
  }
  const cs = coverSheet();
  if (!cs) return null;
  try {
    const kids = cs.subviews() || [];
    const names = [];
    for (let i = 0; i < kids.length; i++) {
      let tag = 0;
      try { tag = typeof kids[i].tag === "function" ? Number(kids[i].tag()) || 0 : Number(kids[i]._tag) || 0; } catch (e) {}
      if (tag === TAG || tag === CLIPS_TAG) continue;
      let cname = "?";
      try { cname = String(kids[i].class()); } catch (e) {}
      names.push(i + ":" + cname);
    }
    if (names.length) say("lockTree", "CSCoverSheetView subviews: " + names.join(", "));
  } catch (e) {}
  return { host: cs, isMainPage: false };
}

// Finds the view whose next responder is a controller of this class name.
// Older poster layouts (iOS 17-25) host the Home Screen wallpaper in a
// PBUIPosterHomeViewController inside SBWallpaperController's private
// wallpaper window. On iOS 26/27 that singleton window is gone; the poster
// lives in _SBWallpaperSecureWindow and is found by posterSceneTarget().
function viewOfController(root, name) {
  let level = [root];
  for (let depth = 0; depth < 8 && level.length; depth++) {
    const next = [];
    for (let i = 0; i < level.length; i++) {
      const v = level[i];
      let responder = null;
      try { responder = v.nextResponder(); } catch (e) {}
      if (responder) {
        let cname = "";
        try { cname = String(responder.class()); } catch (e) {}
        if (cname === name) return v;
      }
      let children = null;
      try { children = v.subviews(); } catch (e) {}
      if (children) {
        for (let j = 0; j < children.length; j++) next.push(children[j]);
      }
    }
    level = next;
  }
  return null;
}

function homePosterHost() {
  try {
    const controllerClass = cls("SBWallpaperController");
    if (!controllerClass) return null;
    let controller = null;
    if (controllerClass.respondsToSelector_("sharedInstance")) controller = controllerClass.sharedInstance();
    else if (controllerClass.respondsToSelector_("sharedInstanceIfExists")) controller = controllerClass.sharedInstanceIfExists();
    if (!controller) return null;
    for (const key of ["wallpaperWindow", "_wallpaperWindow"]) {
      try {
        const win = controller.valueForKey_(key);
        if (!win) continue;
        const view = viewOfController(win, "PBUIPosterHomeViewController");
        if (view) return view;
      } catch (e) {}
    }
  } catch (e) {}
  return null;
}

// Walks every PBUIPosterSceneLayerHostView inside `win` up to its top-level
// ancestor under `root` and returns the one with the highest subview index.
function highestPosterAncestor(root, win, listOverride) {
  let list = listOverride;
  if (!list) {
    list = [];
    try {
      if (cls("PBUIPosterSceneLayerHostView")) list = views("PBUIPosterSceneLayerHostView") || [];
    } catch (e) { list = []; }
  }
  if (!list.length) return null;
  let kids = [];
  try { kids = root.subviews() || []; } catch (e) { kids = []; }
  let above = null, aboveIndex = -1;
  for (let k = 0; k < list.length; k++) {
    let otherWin = null;
    try { otherWin = list[k].window(); } catch (e) {}
    if (win && !sameView(otherWin, win)) continue;
    let top = list[k], sup = null, underRoot = false;
    for (let n = 0; n < 16; n++) {
      try { sup = top.superview(); } catch (e) { sup = null; }
      if (!sup) break;
      if (sameView(sup, root)) { underRoot = true; break; }
      top = sup;
    }
    if (!underRoot) continue;
    let index = -1;
    for (let j = 0; j < kids.length; j++) if (sameView(kids[j], top)) { index = j; break; }
    if (index > aboveIndex) { aboveIndex = index; above = top; }
  }
  return above;
}

// A home target says where the Home Screen overlay is inserted:
//   host          the view that receives it
//   above/below   a sibling to put it above/below (otherwise it goes on top)
//
// iOS 26/27 (the stock wallpaper on iPhone 14, iOS 27.0.1): the wallpaper is
// a PosterBoard scene. Its host views (PBUIPosterSceneLayerHostView) live in
// _SBWallpaperSecureWindow (window level below 0), not in a PBUIWallpaperView
// in SBHomeScreenWindow, and SBWallpaperController no longer hands out a
// singleton wallpaper window. The overlay goes into that window's root view,
// right above the view that holds the poster and below the views after it
// (floating layers and cover-sheet dimming), so it stays under the icons.
function posterSceneTarget() {
  let list = [];
  try {
    if (cls("PBUIPosterSceneLayerHostView")) list = views("PBUIPosterSceneLayerHostView") || [];
  } catch (e) { list = []; }
  let fallback = null;
  for (let i = 0; i < list.length; i++) {
    const host = list[i];
    let win = null, winClass = "";
    try { win = host.window(); winClass = win ? String(win.class()) : ""; } catch (e) {}
    if (!win) continue;
    // Only the private wallpaper window: never the cover sheet, the home
    // screen window with the icons, or a snapshot/preview replica.
    let wallpaperWindow = winClass.indexOf("Wallpaper") >= 0 || winClass.indexOf("Poster") >= 0;
    if (!wallpaperWindow) { try { wallpaperWindow = Number(win.windowLevel()) < 0; } catch (e) { wallpaperWindow = false; } }
    if (!wallpaperWindow) continue;
    let root = null;
    try { const subs = win.subviews(); root = subs && subs.length ? subs[0] : null; } catch (e) {}
    if (!root) continue;
    const above = highestPosterAncestor(root, win, list);
    if (above) {
      const target = { host: root, above: above, isPosterScene: true };
      if (winClass.indexOf("Wallpaper") >= 0) return target;
      if (!fallback) fallback = target;
    } else {
      let sup = null;
      try { sup = host.superview(); } catch (e) {}
      if (sup && !fallback) fallback = { host: sup, isPosterScene: true };
    }
  }
  return fallback;
}

// Last resort (any iOS): put the overlay directly behind the home screen's
// icon layer (SBRootFolderView), above a wallpaper/poster view sitting beside
// it when there is one.
function homeAnchorTarget() {
  let anchor = null;
  for (const name of ["SBRootFolderView", "SBIconListView"]) {
    let list = [];
    try { list = views(name) || []; } catch (e) { list = []; }
    if (list.length) { anchor = list[0]; break; }
  }
  if (!anchor) return null;
  const isWallpaper = (v) => {
    let n = "";
    try { n = String(v.class()).toLowerCase(); } catch (e) {}
    return n.indexOf("wallpaper") >= 0 || n.indexOf("poster") >= 0;
  };
  let cur = anchor;
  for (let n = 0; n < 16 && cur; n++) {
    let sup = null;
    try { sup = cur.superview(); } catch (e) {}
    if (!sup) break;
    let kids = [];
    try { kids = sup.subviews() || []; } catch (e) { kids = []; }
    for (let i = 0; i < kids.length; i++) {
      const s = kids[i];
      if (sameView(s, cur)) break;
      if (isWallpaper(s) && coversScreen(s)) return { host: sup, above: s };
    }
    cur = sup;
  }
  let sv = null;
  try { sv = anchor.superview(); } catch (e) {}
  if (sv) return { host: sv, below: anchor };
  return null;
}

function homeWallpaperTarget() {
  const poster = posterSceneTarget();
  if (poster) return poster;
  const legacy = homePosterHost();
  if (legacy) return { host: legacy };
  let fallback = null;
  for (const name of HOME_VIEWS) {
    if (!cls(name)) continue;
    const list = views(name);
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      let windowClass = "";
      try {
        const win = v.window();
        if (win) windowClass = String(win.class());
      } catch (e) {}
      if (windowClass === "SBHomeScreenWindow") return { host: v };
      // Anything outside the cover sheet is a better home candidate than a
      // lock-screen poster view. (PBUIWallpaperView is used by both.)
      if (windowClass.indexOf("CoverSheet") >= 0) continue;
      if (windowClass.indexOf("SBHomeScreen") >= 0) return { host: v };
      if (!fallback) fallback = { host: v };
    }
  }
  if (fallback) return fallback;
  return homeAnchorTarget();
}

// Classic Lock screen keeps the overlay at index 0 of CSCoverSheetView so the
// clock stays strictly visible above it.
// PosterBoard / Home Screen inserts above/below the target sibling (between
// poster and floating/dimming views), or on top of host.
function insertOverlay(box, host, place, target) {
  if (place === "lock" && !(target && target.isPosterScene)) {
    if (target && target.above) {
      try { host.insertSubview_aboveSubview_(box, target.above); } catch (e) {}
      let attached = false;
      try { attached = !!box.superview(); } catch (e) {}
      if (attached) return;
    }
    host.call("insertSubview:atIndex:", box, 0);
    return;
  }
  const tries = [];
  if (place === "lock" && target && target.isPosterScene && shown.home) {
    try {
      if (sameView(shown.home.superview(), host)) {
        tries.push(() => host.insertSubview_aboveSubview_(box, shown.home));
      }
    } catch (e) {}
  }
  if (target && target.above) tries.push(() => host.insertSubview_aboveSubview_(box, target.above));
  if (target && target.below) tries.push(() => host.insertSubview_belowSubview_(box, target.below));
  tries.push(() => host.addSubview_(box));
  for (let i = 0; i < tries.length; i++) {
    try { tries[i](); } catch (e) {}
    let attached = false;
    try { attached = !!box.superview(); } catch (e) {}
    if (attached) return;
  }
}

// Keep a PosterBoard / Home overlay above all PosterBoard scene layers and
// mirror any Reachability Y-offset smoothly without running a global views()
// tree scan on every 1 s tick when host subviews haven't changed.
function syncPosterOverlayLayout(place) {
  const box = shown[place];
  if (!box) return;
  let host = null;
  try { host = box.superview(); } catch (e) { host = null; }
  if (!host) return;

  const isPoster = place === "home" ? homeTargetIsPosterScene : lockTargetIsPosterScene;
  let posterSibling = place === "home" ? homePosterSibling : lockPosterSibling;
  let appliedY = place === "home" ? homeAppliedY : lockAppliedY;
  const lastKidCount = place === "home" ? homeLastKidCount : lockLastKidCount;

  let kids = [];
  try { kids = host.subviews() || []; } catch (e) { kids = []; }
  let boxIndex = -1, posterIndex = -1;
  for (let i = 0; i < kids.length; i++) {
    if (sameView(kids[i], box)) boxIndex = i;
    if (posterSibling && sameView(kids[i], posterSibling)) posterIndex = i;
  }

  // Only rescan PBUIPosterSceneLayerHostView if the cached poster sibling
  // disappeared or host gained/changed subviews (avoids a full SpringBoard
  // view-tree walk every second during steady state).
  if (isPoster && (!posterSibling || posterIndex < 0 || kids.length !== lastKidCount)) {
    let win = null;
    try { win = host.window(); } catch (e) {}
    const topPoster = highestPosterAncestor(host, win, null);
    if (topPoster) {
      posterSibling = topPoster;
      posterIndex = -1;
      for (let i = 0; i < kids.length; i++) {
        if (sameView(kids[i], posterSibling)) { posterIndex = i; break; }
      }
    }
  }

  if (posterSibling && posterIndex >= 0 && boxIndex >= 0 && boxIndex < posterIndex) {
    try {
      host.insertSubview_aboveSubview_(box, posterSibling);
      kids = host.subviews() || kids;
    } catch (e) {}
  }

  // In unified separate-slot mode, keep the Lock overlay stacked above Home
  // inside the shared wallpaper window.
  if (place === "lock" && isPoster && shown.home) {
    try {
      let lockIdx = -1, homeIdx = -1;
      for (let i = 0; i < kids.length; i++) {
        if (sameView(kids[i], box)) lockIdx = i;
        if (sameView(kids[i], shown.home)) homeIdx = i;
      }
      if (homeIdx >= 0 && lockIdx >= 0 && lockIdx < homeIdx) {
        host.insertSubview_aboveSubview_(box, shown.home);
        kids = host.subviews() || kids;
      }
    } catch (e) {}
  }

  if (place === "home") {
    homePosterSibling = posterSibling;
    homeLastKidCount = kids.length;
  } else {
    lockPosterSibling = posterSibling;
    lockLastKidCount = kids.length;
  }

  let targetY = reachabilityOffset();
  if (!targetY && posterSibling) {
    try {
      const pf = posterSibling.frame();
      if (pf && Number.isFinite(Number(pf[1])) && Number(pf[1]) > 0) {
        targetY = Number(pf[1]);
      }
    } catch (e) {}
  }

  let curFrame = null;
  try { curFrame = box.frame(); } catch (e) {}
  const size = screenSize();
  const x = curFrame ? Number(curFrame[0]) || 0 : 0;
  const curY = curFrame ? Number(curFrame[1]) || 0 : appliedY;
  const w = curFrame && Number(curFrame[2]) > 0 ? Number(curFrame[2]) : size[0];
  const h = curFrame && Number(curFrame[3]) > 0 ? Number(curFrame[3]) : size[1];
  if (Math.abs(targetY - curY) > 0.5 || Math.abs(targetY - appliedY) > 0.5) {
    try {
      box.setFrame_([x, targetY, w, h]);
      if (place === "home") homeAppliedY = targetY;
      else lockAppliedY = targetY;
    } catch (e) {}
  }
}

function syncHomeLayout() {
  syncPosterOverlayLayout("home");
}

// ---------------- per-place specs & playlist helpers ----------------
function isValidKind(k) {
  return k === "video" || k === "web";
}
function clamp01(v) {
  return Math.min(1, Math.max(0, Number(v) || 0));
}
function clampRate(v) {
  if (v === undefined || v === null) return 1;
  const r = Number(v);
  if (!Number.isFinite(r) || r <= 0) return 1;
  return Math.max(0.25, Math.min(2.0, r));
}
function boolFlag(v) {
  return v === true || v === 1 || v === "1" || v === "true";
}
function pickField(primary, fallback, key) {
  if (primary && primary[key] !== undefined && primary[key] !== null) return primary[key];
  if (fallback && fallback[key] !== undefined && fallback[key] !== null) return fallback[key];
  return undefined;
}
function hasPlaylist(m) {
  return !!(m && m.playlist && Array.isArray(m.playlist.items) && m.playlist.items.length >= 2);
}
function playlistMode(pl) {
  const m = String((pl && pl.mode) || "interval").toLowerCase();
  if (m === "daynight") return "dayNight";
  if (m === "unlock") return "unlock";
  return "interval";
}
function playlistIntervalMs(pl) {
  const raw = Number(pl && pl.intervalMinutes);
  const mins = Number.isFinite(raw) ? Math.max(1, Math.min(1440, raw)) : 30;
  return mins * 60000;
}
function clampHour(v, fallback) {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(23, n));
}
function currentHour() {
  try {
    if (typeof Date === "function") {
      const d = new Date();
      if (d && typeof d.getHours === "function") return d.getHours();
    }
  } catch (e) {}
  try {
    const ms = Number(Date.now());
    if (Number.isFinite(ms)) return Math.floor((((ms % 86400000) + 86400000) % 86400000) / 3600000);
  } catch (e) {}
  return 12;
}
function dayNightIndex(pl) {
  const dayStart = clampHour(pl && pl.dayStartHour, 7);
  const nightStart = clampHour(pl && pl.nightStartHour, 19);
  const hour = currentHour();
  const isDay = dayStart < nightStart
    ? (hour >= dayStart && hour < nightStart)
    : (dayStart > nightStart ? (hour >= dayStart || hour < nightStart) : true);
  return isDay ? 0 : 1;
}
function nextPlaylistIndex(pl, currentIdx) {
  const len = pl.items.length;
  if (len < 2) return 0;
  if (boolFlag(pl.shuffle)) {
    const offset = 1 + Math.floor(Math.random() * (len - 1));
    return (currentIdx + offset) % len;
  }
  return (currentIdx + 1) % len;
}
function activePlaylistItem(m) {
  if (!hasPlaylist(m)) return null;
  const items = m.playlist.items;
  const idx = ((playlistIndex % items.length) + items.length) % items.length;
  const item = items[idx];
  if (item && typeof item === "object" && isValidKind(item.kind) && item.entry) return item;
  return null;
}
function baseSpec() {
  if (!manifest) return null;
  const item = activePlaylistItem(manifest);
  const kind = pickField(item, manifest, "kind");
  const entry = pickField(item, manifest, "entry");
  if (!isValidKind(kind) || !entry) return null;
  const root = (item && item.entry) ? (item.root || null) : (manifest.root || null);
  const preview = (item && item.entry) ? (item.preview || null) : (manifest.preview || null);
  let tilt = false;
  if (item && item.tiltParallax !== undefined) tilt = boolFlag(item.tiltParallax);
  else if (item && item.tilt !== undefined) tilt = boolFlag(item.tilt);
  else if (manifest.tiltParallax !== undefined) tilt = boolFlag(manifest.tiltParallax);
  else if (manifest.tilt !== undefined) tilt = boolFlag(manifest.tilt);
  let homeSlot = null;
  if (item && item.homeSlot && item.homeSlot.entry && isValidKind(item.homeSlot.kind)) {
    homeSlot = item.homeSlot;
  } else if (manifest.homeSlot && manifest.homeSlot.entry && isValidKind(manifest.homeSlot.kind)) {
    homeSlot = manifest.homeSlot;
  }
  return {
    kind: kind,
    entry: String(entry),
    root: root ? String(root) : null,
    preview: preview ? String(preview) : null,
    fill: String(pickField(item, manifest, "fill") || "fill").toLowerCase(),
    dim: clamp01(pickField(item, manifest, "dim")),
    homeDim: pickField(item, manifest, "homeDim"),
    homeBlur: pickField(item, manifest, "homeBlur"),
    rate: clampRate(pickField(item, manifest, "rate")),
    sound: boolFlag(pickField(item, manifest, "sound")),
    interactive: boolFlag(pickField(item, manifest, "interactive")),
    tiltParallax: tilt,
    homeSlot: homeSlot
  };
}
function slotFor(place) {
  const base = baseSpec();
  if (!base) return null;
  if (place === "home" && base.homeSlot) {
    const hs = base.homeSlot;
    const hsDim = hs.dim !== undefined && hs.dim !== null
      ? clamp01(hs.dim)
      : (base.homeDim !== undefined && base.homeDim !== null ? clamp01(base.homeDim) : 0);
    const hsBlur = hs.blur !== undefined && hs.blur !== null
      ? clamp01(hs.blur)
      : (base.homeBlur !== undefined && base.homeBlur !== null ? clamp01(base.homeBlur) : 0);
    const hsTilt = hs.tiltParallax !== undefined
      ? boolFlag(hs.tiltParallax)
      : (hs.tilt !== undefined ? boolFlag(hs.tilt) : false);
    return {
      kind: hs.kind,
      entry: String(hs.entry),
      root: hs.root ? String(hs.root) : null,
      preview: hs.preview ? String(hs.preview) : null,
      fill: String(hs.fill || base.fill || "fill").toLowerCase(),
      dim: hsDim,
      blur: hsBlur,
      rate: hs.rate !== undefined && hs.rate !== null ? clampRate(hs.rate) : 1,
      sound: hs.sound !== undefined && hs.sound !== null ? boolFlag(hs.sound) : false,
      interactive: hs.interactive !== undefined && hs.interactive !== null ? boolFlag(hs.interactive) : false,
      tiltParallax: hsTilt
    };
  }
  if (place === "home") {
    const homeDimVal = base.homeDim !== undefined && base.homeDim !== null
      ? clamp01(base.homeDim)
      : base.dim;
    const homeBlurVal = base.homeBlur !== undefined && base.homeBlur !== null
      ? clamp01(base.homeBlur)
      : 0;
    return {
      kind: base.kind,
      entry: base.entry,
      root: base.root,
      preview: base.preview,
      fill: base.fill,
      dim: homeDimVal,
      blur: homeBlurVal,
      rate: base.rate,
      sound: base.sound,
      interactive: base.interactive,
      tiltParallax: base.tiltParallax
    };
  }
  return {
    kind: base.kind,
    entry: base.entry,
    root: base.root,
    preview: base.preview,
    fill: base.fill,
    dim: base.dim,
    blur: 0,
    rate: base.rate,
    sound: base.sound,
    interactive: base.interactive,
    tiltParallax: base.tiltParallax
  };
}
function unifiedRequested() {
  return !!(manifest && boolFlag(manifest.unifiedLayer));
}
function isUnifiedSharedBoth() {
  if (!unifiedActive || !manifest) return false;
  const where = String(manifest.where || "both").toLowerCase();
  if (where !== "both") return false;
  const lockSpec = slotFor("lock");
  const homeSpec = slotFor("home");
  if (!lockSpec || !homeSpec) return false;
  return lockSpec.kind === homeSpec.kind &&
    lockSpec.entry === homeSpec.entry &&
    lockSpec.root === homeSpec.root &&
    lockSpec.fill === homeSpec.fill &&
    lockSpec.sound === homeSpec.sound &&
    lockSpec.interactive === homeSpec.interactive &&
    lockSpec.tiltParallax === homeSpec.tiltParallax &&
    Math.abs(lockSpec.rate - homeSpec.rate) < 1e-6;
}
function wanted(place) {
  if (!manifest) return false;
  if (isUnifiedSharedBoth()) {
    return place === "home" ? !!slotFor("home") : false;
  }
  const where = String(manifest.where || "both").toLowerCase();
  if (where !== "both" && where !== (place === "lock" ? "lock" : "home")) return false;
  return !!slotFor(place);
}
function videosSharePlayer() {
  if (!manifest || isUnifiedSharedBoth()) return false;
  if (!wanted("lock") || !wanted("home")) return false;
  const lockSpec = slotFor("lock");
  const homeSpec = slotFor("home");
  if (!lockSpec || !homeSpec) return false;
  return lockSpec.kind === "video" &&
    homeSpec.kind === "video" &&
    lockSpec.entry === homeSpec.entry &&
    lockSpec.sound === homeSpec.sound &&
    Math.abs(lockSpec.rate - homeSpec.rate) < 1e-6;
}

// On iOS 26/27 the Home Screen overlay lives in the same wallpaper window that
// shows the lock screen wallpaper, so a Home-only or distinct Home overlay
// must stay hidden while the cover sheet is fully up (otherwise it would show
// under the clock).
//
// The cover sheet does not leave in one step, though: it stays visible for the
// whole swipe-up animation. Waiting for it to report "not visible" leaves the
// stock poster on screen in the meantime, which is the flash this tweak used
// to show. Instead the overlay changes as soon as the cover sheet starts to
// leave (see homeHidesUnderLock and watchCoverSheet()).
//
// A shared "both" video is the exception: the lock overlay is driven by the
// same player, so it shows exactly the same frame. Keeping the Home overlay
// drawn underneath the cover sheet costs nothing visually and means the live
// wallpaper is already there the moment the cover sheet starts to move.
function homeHidesUnderLock(state) {
  if (!shown.home || !manifest) return false;
  if (videosSharePlayer() || isUnifiedSharedBoth()) return false;
  const current = state || lockState();
  return current.locked && !current.leaving;
}

function syncLockVisibility(state) {
  const box = shown.lock;
  if (!box || !lockTargetIsPosterScene) return;
  const current = state || lockState();
  const hide = !current.locked || current.leaving;
  try { if (!!box.isHidden() !== hide) box.setHidden_(hide); } catch (e) {}
}

function syncHomeVisibility(state) {
  const current = state || lockState();
  syncLockVisibility(current);
  const box = shown.home;
  if (!box) return;
  const hide = homeHidesUnderLock(current);
  try { if (!!box.isHidden() !== hide) box.setHidden_(hide); } catch (e) {}
  if (isUnifiedSharedBoth()) {
    const lockedOverlay = current.locked && !current.leaving;
    if (blurViews.home) {
      try { if (!!blurViews.home.isHidden() !== lockedOverlay) blurViews.home.setHidden_(lockedOverlay); } catch (e) {}
    }
    if (dimViews.home) {
      const lockSpec = slotFor("lock");
      const homeSpec = slotFor("home");
      const targetDim = lockedOverlay ? (lockSpec ? lockSpec.dim : 0) : (homeSpec ? homeSpec.dim : 0);
      try { dimViews.home.setAlpha_(targetDim); } catch (e) {}
    }
  }
}

function webClass() {
  let k = cls("WKWebView");
  if (!k) {
    try {
      const b = cls("NSBundle").bundleWithPath_("/System/Library/Frameworks/WebKit.framework");
      if (b) b.load();
    } catch (e) {}
    k = cls("WKWebView");
  }
  return k;
}

function evaluateJS(web, code) {
  try {
    if (typeof web.evaluateJavaScript_completionHandler_ === "function") {
      web.evaluateJavaScript_completionHandler_(code, null);
      return;
    }
  } catch (e) {}
  try { web.call("evaluateJavaScript:completionHandler:", code, null); return; } catch (e) {}
  try { if (typeof web.evaluateJavaScript_ === "function") web.evaluateJavaScript_(code); } catch (e) {}
}

function suspendWebMedia(web, suspended) {
  try {
    if (typeof web.setAllMediaPlaybackSuspended_completionHandler_ === "function" &&
        (!web.respondsToSelector_ || web.respondsToSelector_("setAllMediaPlaybackSuspended:completionHandler:"))) {
      web.setAllMediaPlaybackSuspended_completionHandler_(!!suspended, null);
      return;
    }
  } catch (e) {}
  if (suspended) {
    try {
      if (typeof web.pauseAllMediaPlaybackWithCompletionHandler_ === "function" &&
          (!web.respondsToSelector_ || web.respondsToSelector_("pauseAllMediaPlaybackWithCompletionHandler:"))) {
        web.pauseAllMediaPlaybackWithCompletionHandler_(null);
      }
    } catch (e) {}
  }
}

function resetHookState() {
  lastHookStateKey = "";
}

function removeAt(place) {
  const item = shown[place];
  const kind = shownKind[place];
  shown[place] = null;
  shownKind[place] = null;
  playerLayers[place] = null;
  blurViews[place] = null;
  dimViews[place] = null;
  webLoadMeta[place] = null;
  webPaused[place] = null;
  lastTiltSent[place] = null;
  if (place === "home") {
    homePosterSibling = null;
    homeTargetIsPosterScene = false;
    homeAppliedY = 0;
    homeLastKidCount = -1;
  } else if (place === "lock") {
    lockPosterSibling = null;
    lockTargetIsPosterScene = false;
    lockAppliedY = 0;
    lockLastKidCount = -1;
    lockHostIsMainPage = false;
  }
  if (!item) return;
  if (kind === "web") {
    evaluateJS(item, "window.driftDispose&&window.driftDispose()");
    try { if (typeof item.stopLoading === "function") item.stopLoading(); } catch (e) {}
    try {
      if (typeof item.loadHTMLString_baseURL_ === "function") item.loadHTMLString_baseURL_("", null);
    } catch (e) {}
  }
  try { item.removeFromSuperview(); } catch (e) {}
}

function disposeVideoInstance(p, l) {
  if (l) {
    try {
      if (!l.respondsToSelector_ || l.respondsToSelector_("disableLooping")) {
        if (typeof l.disableLooping === "function") l.disableLooping();
      }
    } catch (e) {}
  }
  if (p) {
    try { cls("AVQueuePlayer").cancelPreviousPerformRequestsWithTarget_(p); } catch (e) {}
    try { p.pause(); } catch (e) {}
    try {
      if (!p.respondsToSelector_ || p.respondsToSelector_("removeAllItems")) {
        if (typeof p.removeAllItems === "function") p.removeAllItems();
      }
    } catch (e) {}
    try {
      if (!p.respondsToSelector_ || p.respondsToSelector_("replaceCurrentItemWithPlayerItem:")) {
        if (typeof p.replaceCurrentItemWithPlayerItem_ === "function") p.replaceCurrentItemWithPlayerItem_(null);
      }
    } catch (e) {}
  }
}

function disposeAllPlayers() {
  const pLock = players.lock, lLock = loopers.lock;
  const pHome = players.home, lHome = loopers.home;
  players.lock = null;
  players.home = null;
  loopers.lock = null;
  loopers.home = null;
  playerRunning.lock = false;
  playerRunning.home = false;
  playerAppliedRate.lock = 1;
  playerAppliedRate.home = 1;
  prerollUntil.lock = 0;
  prerollUntil.home = 0;
  if (pLock || lLock) disposeVideoInstance(pLock, lLock);
  if ((pHome && pHome !== pLock) || (lHome && lHome !== lLock)) {
    disposeVideoInstance(pHome !== pLock ? pHome : null, lHome !== lLock ? lHome : null);
  }
}

function teardownActiveViews() {
  removeAt("lock");
  removeAt("home");
  stopTilt();
  disposeAllPlayers();
  resetHookState();
}

function clearVisuals(purgeCache) {
  teardownActiveViews();
  manifest = null;
  unifiedActive = false;
  playlistIndex = 0;
  playlistChangedAt = 0;
  wasLockedForPlaylist = false;
  restoreAudioSession();
  if (purgeCache) pruneCache([]);
}

function makeBlurOverlay(frame, blurAlpha) {
  if (!(blurAlpha > 0)) return null;
  try {
    const effectClass = cls("UIBlurEffect");
    const viewClass = cls("UIVisualEffectView");
    if (!effectClass || !viewClass) return null;
    let effect = null;
    // 11 = UIBlurEffectStyleSystemUltraThinMaterialDark; 2 = UIBlurEffectStyleDark fallback
    for (const style of [11, 2]) {
      try {
        if (typeof effectClass.effectWithStyle_ === "function") {
          effect = effectClass.effectWithStyle_(style);
        } else if (typeof effectClass.call === "function") {
          effect = effectClass.call("effectWithStyle:", style);
        }
        if (effect) break;
      } catch (e) { effect = null; }
    }
    if (!effect) return null;
    let blurView = null;
    try {
      const allocated = viewClass.alloc();
      if (allocated && typeof allocated.initWithEffect_ === "function") {
        blurView = allocated.initWithEffect_(effect);
      } else if (allocated && typeof allocated.call === "function") {
        blurView = allocated.call("initWithEffect:", effect);
      }
    } catch (e) { blurView = null; }
    if (!blurView) return null;
    blurView.setFrame_(frame);
    setFlexibleMask(blurView);
    blurView.setUserInteractionEnabled_(false);
    blurView.setAlpha_(blurAlpha);
    return blurView;
  } catch (e) { return null; }
}

function animateFadeIn(view) {
  try {
    const animClass = cls("CAKeyframeAnimation");
    if (!animClass || typeof animClass.animationWithKeyPath_ !== "function") return;
    const layer = view && typeof view.layer === "function" ? view.layer() : null;
    if (!layer || typeof layer.addAnimation_forKey_ !== "function") return;
    const fade = animClass.animationWithKeyPath_("opacity");
    if (!fade) return;
    fade.setDuration_(0.25);
    fade.setKeyTimes_([0, 1]);
    fade.setValues_([0, 1]);
    layer.addAnimation_forKey_(fade, "driftFadeIn");
  } catch (e) {}
}

function createVideoPlayer(spec, label) {
  if (!cls("AVQueuePlayer") || !cls("AVPlayerLayer")) {
    say("video", "AVFoundation is not available in SpringBoard");
    return null;
  }
  try {
    const path = CACHE_BASE + "/" + spec.entry;
    const url = cls("NSURL").fileURLWithPath_(path);
    const item = cls("AVPlayerItem").playerItemWithURL_(url);
    const p = cls("AVQueuePlayer").alloc().init();
    p.setMuted_(!spec.sound);
    try { p.setPreventsDisplaySleepDuringVideoPlayback_(false); } catch (e) {}
    try {
      if (!p.respondsToSelector_ || p.respondsToSelector_("setAutomaticallyWaitsToMinimizeStalling:")) {
        if (typeof p.setAutomaticallyWaitsToMinimizeStalling_ === "function") {
          p.setAutomaticallyWaitsToMinimizeStalling_(false);
        }
      }
    } catch (e) {}
    try {
      if (!p.respondsToSelector_ || p.respondsToSelector_("setAllowsExternalPlayback:")) {
        if (typeof p.setAllowsExternalPlayback_ === "function") {
          p.setAllowsExternalPlayback_(false);
        }
      }
    } catch (e) {}
    whenGone(p, "pause", 0);
    let l = null;
    try {
      l = cls("AVPlayerLooper").call("playerLooperWithPlayer:templateItem:", p, item);
    } catch (e) {
      l = null;
      try { p.call("insertItem:afterItem:", item, null); } catch (e2) {}
      say("video", "looping is not available (" + e + ")");
    }
    say("video_" + label, "ready " + path);
    return { player: p, looper: l };
  } catch (e) {
    say("video", "failed: " + e);
    return null;
  }
}

function prepareVideos() {
  disposeAllPlayers();
  if (!manifest) return;
  const nowMs = Date.now();
  if (videosSharePlayer()) {
    const spec = slotFor("lock");
    const created = createVideoPlayer(spec, "shared");
    if (created) {
      players.lock = created.player;
      loopers.lock = created.looper;
      players.home = created.player;
      loopers.home = created.looper;
      // Let a Home-only or hidden video decode its first frame while hidden
      // under the lock screen (playOrPause pauses it once this window passes).
      prerollUntil.lock = nowMs + 1200;
      prerollUntil.home = nowMs + 1200;
    }
    return;
  }
  for (const place of ["lock", "home"]) {
    if (!wanted(place)) continue;
    const spec = slotFor(place);
    if (!spec || spec.kind !== "video") continue;
    const created = createVideoPlayer(spec, place);
    if (created) {
      players[place] = created.player;
      loopers[place] = created.looper;
      prerollUntil[place] = nowMs + 1200;
    }
  }
}

function overlayFrame(host, place, target) {
  const size = screenSize();
  let w = size[0], h = size[1];
  // CSCoverSheetView (Lock Screen & Notification Center) can have bounds taller
  // than the display (e.g., 2x screen height for its vertical slide container).
  // Always pin classic Lock Screen overlays to the display size so AVPlayerLayer
  // and WKWebView never zoom in when locking or pulling down Notification Center.
  if (place === "lock" && !(target && target.isPosterScene)) return [0, 0, w, h];
  try {
    if (host && typeof host.bounds === "function") {
      const b = host.bounds();
      const bw = b ? Number(b[2]) : 0;
      const bh = b ? Number(b[3]) : 0;
      // Adopt modest Home/Poster parallax overscan (<= 25% over screen size),
      // but ignore multi-screen container/scroll bounds.
      if (bw > 0 && bh > 0 && bw <= w * 1.25 && bh <= h * 1.25) {
        if (bw > w) w = bw;
        if (bh > h) h = bh;
      }
    }
  } catch (e) {}
  return [0, 0, w, h];
}

function syncLockLayout() {
  const view = shown.lock;
  if (!view) return;
  if (lockTargetIsPosterScene) {
    syncPosterOverlayLayout("lock");
    return;
  }
  const size = screenSize();
  const w = size[0], h = size[1];
  let cur = null;
  try { cur = typeof view.frame === "function" ? view.frame() : null; } catch (e) {}
  const needsFrame = !cur ||
    Math.abs(Number(cur[0]) || 0) > 0.5 ||
    Math.abs(Number(cur[1]) || 0) > 0.5 ||
    Math.abs((Number(cur[2]) || 0) - w) > 0.5 ||
    Math.abs((Number(cur[3]) || 0) - h) > 0.5;
  if (needsFrame) {
    try { view.setFrame_([0, 0, w, h]); } catch (e) {}
  }
  const layer = playerLayers.lock;
  if (layer) {
    let lf = null;
    try { lf = typeof layer.frame === "function" ? layer.frame() : null; } catch (e) {}
    const needsLayer = needsFrame || (lf && (
      Math.abs(Number(lf[0]) || 0) > 0.5 ||
      Math.abs(Number(lf[1]) || 0) > 0.5 ||
      Math.abs((Number(lf[2]) || 0) - w) > 0.5 ||
      Math.abs((Number(lf[3]) || 0) - h) > 0.5
    ));
    if (needsLayer) {
      try { layer.setFrame_([0, 0, w, h]); } catch (e) {}
    }
  }
}

function makePreviewImageView(bounds, spec) {
  if (!spec || !spec.preview) return null;
  try {
    const path = CACHE_BASE + "/" + spec.preview;
    if (!exists(path)) return null;
    const imgCls = cls("UIImage");
    const ivCls = cls("UIImageView");
    if (!imgCls || !ivCls) return null;
    const img = typeof imgCls.imageWithContentsOfFile_ === "function"
      ? imgCls.imageWithContentsOfFile_(path)
      : null;
    if (!img) return null;
    const iv = ivCls.alloc().init();
    iv.setFrame_(bounds);
    setFlexibleMask(iv);
    iv.setUserInteractionEnabled_(false);
    if (typeof iv.setImage_ === "function") iv.setImage_(img);
    const fill = String(spec.fill || "fill").toLowerCase();
    // UIViewContentModeScaleToFill = 0, ScaleAspectFit = 1, ScaleAspectFill = 2
    const mode = fill === "fit" ? 1 : (fill === "stretch" ? 0 : 2);
    if (typeof iv.setContentMode_ === "function") iv.setContentMode_(mode);
    if (typeof iv.setClipsToBounds_ === "function") iv.setClipsToBounds_(true);
    return iv;
  } catch (e) { return null; }
}

function getWebNavDelegate() {
  if (webNavDelegate) return webNavDelegate;
  if (typeof newClass !== "function") return null;
  try {
    const clsName = "DriftLiveWebNavDelegate";
    let DelCls = cls(clsName);
    if (!DelCls) {
      DelCls = newClass(clsName, "NSObject", {
        "webViewWebContentProcessDidTerminate:": function (self, webView) {
          try {
            for (const place of ["lock", "home"]) {
              if (shownKind[place] === "web" && sameView(shown[place], webView)) {
                const meta = webLoadMeta[place];
                if (meta) {
                  webView.loadFileURL_allowingReadAccessToURL_(
                    cls("NSURL").fileURLWithPath_(meta.entry),
                    cls("NSURL").fileURLWithPath_(meta.root)
                  );
                } else if (typeof webView.reload === "function") {
                  webView.reload();
                }
                webPaused[place] = null;
                say("webRecover", "reloaded " + place + " web view after WebContent termination");
                break;
              }
            }
          } catch (e) {}
        }
      });
    }
    if (DelCls) webNavDelegate = DelCls.alloc().init();
  } catch (e) { webNavDelegate = null; }
  return webNavDelegate;
}

function attachVideo(host, place, frame, target, spec) {
  const p = players[place];
  if (!p) return;
  const bounds = [0, 0, frame[2], frame[3]];
  const isPosterLock = place === "lock" && !!(target && target.isPosterScene);
  const unifiedShared = place === "home" && isUnifiedSharedBoth();
  const lockSpec = unifiedShared ? slotFor("lock") : null;
  const box = cls("UIView").alloc().init();
  box.setFrame_(frame);
  if (place === "lock" && !isPosterLock) setFixedMask(box);
  else setFlexibleMask(box);
  box.setTag_(TAG);
  box.setUserInteractionEnabled_(false);
  try { box.setBackgroundColor_(cls("UIColor").blackColor()); } catch (e) {}

  // Place a zero-flash preview frame underneath AVPlayerLayer when available
  // so cold starts and playlist switches show frame 0 immediately while decoding.
  const previewView = makePreviewImageView(bounds, spec);
  if (previewView) box.addSubview_(previewView);

  const layer = cls("AVPlayerLayer").alloc().init();
  layer.setPlayer_(p);
  layer.setFrame_(bounds);
  layer.setVideoGravity_(GRAVITY[String(spec.fill || "fill").toLowerCase()] || GRAVITY.fill);
  box.layer().addSublayer_(layer);

  let blurView = null;
  if (place === "home" && spec.blur > 0) {
    blurView = makeBlurOverlay(bounds, spec.blur);
    if (blurView) box.addSubview_(blurView);
  }

  let dimView = null;
  const needsDim = spec.dim > 0 || (unifiedShared && lockSpec && lockSpec.dim > 0);
  if (needsDim) {
    dimView = cls("UIView").alloc().init();
    dimView.setFrame_(bounds);
    setFlexibleMask(dimView);
    dimView.setUserInteractionEnabled_(false);
    dimView.setBackgroundColor_(cls("UIColor").blackColor());
    dimView.setAlpha_(spec.dim);
    box.addSubview_(dimView);
  }

  // Keep full-bleed square corners (no _displayCornerRadius mask) so the stock
  // wallpaper behind never peeks through the four corners on-screen or in
  // screenshots; the physical display bezel clips the screen itself.
  box.setClipsToBounds_(true);
  animateFadeIn(box);
  whenGone(box, "setHidden:", 1);
  insertOverlay(box, host, place, target);
  shown[place] = box;
  shownKind[place] = "video";
  playerLayers[place] = layer;
  blurViews[place] = blurView;
  dimViews[place] = dimView;
}

function attachWeb(host, place, frame, target, spec) {
  const WK = webClass();
  if (!WK) {
    say("web", "WebKit is not available in SpringBoard");
    return;
  }
  const config = cls("WKWebViewConfiguration").alloc().init();
  try {
    if (!config.respondsToSelector_ || config.respondsToSelector_("setAllowsInlineMediaPlayback:")) {
      if (typeof config.setAllowsInlineMediaPlayback_ === "function") config.setAllowsInlineMediaPlayback_(true);
    }
  } catch (e) {}
  try {
    if (!config.respondsToSelector_ || config.respondsToSelector_("setMediaTypesRequiringUserActionForPlayback:")) {
      if (typeof config.setMediaTypesRequiringUserActionForPlayback_ === "function") {
        // WKAudiovisualMediaTypeNone (0) when Play sound is enabled;
        // WKAudiovisualMediaTypeAudio (1) when muted so silent web wallpapers
        // never autoplay unsolicited audio while still allowing muted video.
        config.setMediaTypesRequiringUserActionForPlayback_(spec.sound ? 0 : 1);
      }
    }
  } catch (e) {}
  try {
    const storeClass = cls("WKWebsiteDataStore");
    if (storeClass && (!storeClass.respondsToSelector_ || storeClass.respondsToSelector_("nonPersistentDataStore"))) {
      const store = typeof storeClass.nonPersistentDataStore === "function" ? storeClass.nonPersistentDataStore() : null;
      if (store && (!config.respondsToSelector_ || config.respondsToSelector_("setWebsiteDataStore:"))) {
        if (typeof config.setWebsiteDataStore_ === "function") config.setWebsiteDataStore_(store);
      }
    }
  } catch (e) {}

  const bounds = [0, 0, frame[2], frame[3]];
  const isPosterLock = place === "lock" && !!(target && target.isPosterScene);
  const unifiedShared = place === "home" && isUnifiedSharedBoth();
  const lockSpec = unifiedShared ? slotFor("lock") : null;
  const web = WK.alloc().call("initWithFrame:configuration:", frame, config);
  if (place === "lock" && !isPosterLock) setFixedMask(web);
  else setFlexibleMask(web);
  web.setTag_(TAG);
  web.setUserInteractionEnabled_(!!spec.interactive);
  web.setOpaque_(false);
  web.setBackgroundColor_(cls("UIColor").clearColor());
  const scroll = web.scrollView();
  if (scroll) {
    scroll.setScrollEnabled_(false);
    scroll.setBackgroundColor_(cls("UIColor").clearColor());
    scroll.setContentInsetAdjustmentBehavior_(2);
  }
  const del = getWebNavDelegate();
  if (del) {
    try {
      if ((!web.respondsToSelector_ || web.respondsToSelector_("setNavigationDelegate:")) &&
          typeof web.setNavigationDelegate_ === "function") {
        web.setNavigationDelegate_(del);
      }
    } catch (e) {}
  }

  let blurView = null;
  if (place === "home" && spec.blur > 0) {
    blurView = makeBlurOverlay(bounds, spec.blur);
    if (blurView) web.addSubview_(blurView);
  }

  let dimView = null;
  const needsDim = spec.dim > 0 || (unifiedShared && lockSpec && lockSpec.dim > 0);
  if (needsDim) {
    dimView = cls("UIView").alloc().init();
    dimView.setFrame_(bounds);
    setFlexibleMask(dimView);
    dimView.setUserInteractionEnabled_(false);
    dimView.setBackgroundColor_(cls("UIColor").blackColor());
    dimView.setAlpha_(spec.dim);
    web.addSubview_(dimView);
  }

  // Keep full-bleed square corners so the stock wallpaper behind never peeks
  // through the four corners on-screen or in screenshots.
  try { web.setClipsToBounds_(true); } catch (e) {}
  animateFadeIn(web);
  whenGone(web, "setHidden:", 1);
  insertOverlay(web, host, place, target);
  shown[place] = web;
  shownKind[place] = "web";
  playerLayers[place] = null;
  blurViews[place] = blurView;
  dimViews[place] = dimView;
  webPaused[place] = null;
  lastTiltSent[place] = null;

  const entry = CACHE_BASE + "/" + spec.entry;
  const slash = spec.entry.lastIndexOf("/");
  const rootRel = spec.root || (slash > 0 ? spec.entry.substring(0, slash) : "");
  const root = rootRel ? (CACHE_BASE + "/" + rootRel) : CACHE_BASE;
  webLoadMeta[place] = { entry: entry, root: root };
  try {
    web.loadFileURL_allowingReadAccessToURL_(
      cls("NSURL").fileURLWithPath_(entry),
      cls("NSURL").fileURLWithPath_(root)
    );
    say(place, "web " + entry);
  } catch (e) {
    say(place, "could not load the page: " + e);
  }
}

function clearOrphans(host, keepView) {
  if (!host) return;
  try {
    const kids = host.subviews() || [];
    for (let i = kids.length - 1; i >= 0; i--) {
      const child = kids[i];
      if (keepView && sameView(child, keepView)) continue;
      let tag = 0;
      try { tag = typeof child.tag === "function" ? Number(child.tag()) || 0 : Number(child._tag) || 0; } catch (e) {}
      if (tag === TAG) {
        try { child.removeFromSuperview(); } catch (e) {}
      }
    }
  } catch (e) {}
  if (!keepView) {
    for (let i = 0; i < 8; i++) {
      let old = null;
      try { old = host.viewWithTag_(TAG); } catch (e) { old = null; }
      if (!old) break;
      try { old.removeFromSuperview(); } catch (e) {}
    }
  }
}

function attach(place) {
  const spec = slotFor(place);
  if (!spec) return;
  const target = place === "lock" ? lockTarget() : homeWallpaperTarget();
  const host = target ? target.host : null;
  if (!host) {
    say(place, "no " + place + " screen view found yet");
    return;
  }
  // Remove what an earlier run left without disturbing the sibling slot when
  // Lock and Home both live inside _SBWallpaperSecureWindow.
  const other = place === "lock" ? shown.home : shown.lock;
  clearOrphans(host, other);
  const frame = overlayFrame(host, place, target);
  if (spec.kind === "video") attachVideo(host, place, frame, target, spec);
  else attachWeb(host, place, frame, target, spec);
  if (place === "lock") {
    lockHostIsMainPage = false;
    lockPosterSibling = target.isPosterScene ? (target.above || null) : null;
    lockTargetIsPosterScene = !!target.isPosterScene;
    lockAppliedY = 0;
    lockLastKidCount = -1;
    syncLockVisibility();
    syncLockLayout();
  } else if (place === "home") {
    homePosterSibling = target.above || null;
    homeTargetIsPosterScene = !!target.isPosterScene;
    homeAppliedY = 0;
    homeLastKidCount = -1;
    syncHomeVisibility();
    syncHomeLayout();
  }
}

// Where the cover sheet is right now.
//   locked   the cover sheet is still on screen. It keeps reporting isVisible
//            for the whole dismissal, including the swipe-up animation.
//   leaving  it has started to leave (under the user's finger, or in an
//            animated unlock), or it is in the middle of doing so.
// Cross-checks SBLockScreenManager (isUILocked / isLockScreenVisible) so
// locking over a full-screen app can never be misread as unlocked.
function lockState() {
  const manager = coverSheetManager();
  if (manager) {
    const has = coverSheetInfo(manager);
    let visible = null;
    if (has.isVisible) {
      try { visible = !!manager.isVisible(); } catch (e) { visible = null; }
    }
    if (visible !== null) {
      if (!visible) {
        if (lockScreenLocked() === true) return { locked: true, leaving: false };
        return { locked: false, leaving: false };
      }
      let leaving = false;
      try { if (has.isDismissGestureActive && manager.isDismissGestureActive()) leaving = true; } catch (e) {}
      try { if (!leaving && has.dismissingCoverSheet && manager.dismissingCoverSheet()) leaving = true; } catch (e) {}
      try { if (!leaving && has.preparingToDismissCoverSheet && manager.preparingToDismissCoverSheet()) leaving = true; } catch (e) {}
      try { if (!leaving && has.isVisibleAndNotDisappearing && !manager.isVisibleAndNotDisappearing()) leaving = true; } catch (e) {}
      return { locked: true, leaving: leaving };
    }
  }
  const fallbackLocked = lockScreenLocked();
  if (fallbackLocked !== null) return { locked: fallbackLocked, leaving: false };
  return { locked: true, leaving: false };
}

function syncWebPlayback(state, screenOnOverride) {
  if (!manifest) return;
  if (shownKind.lock !== "web" && shownKind.home !== "web") return;
  const current = state || lockState();
  const smart = smartPauseEnabled();
  const awakePower = powerAwake(screenOnOverride);
  const frontApp = (smart && !current.locked) ? frontAppBundle() : null;
  const unifiedShared = isUnifiedSharedBoth();

  for (const place of ["lock", "home"]) {
    const web = shownKind[place] === "web" ? shown[place] : null;
    if (!web) { webPaused[place] = null; continue; }
    let viewVisible = true;
    try { viewVisible = !web.isHidden(); } catch (e) { viewVisible = true; }
    let shouldRun = false;
    if (unifiedShared && place === "home") {
      shouldRun = viewVisible && awakePower && (current.locked || !frontApp);
    } else if (place === "lock") {
      shouldRun = viewVisible && awakePower && current.locked;
    } else {
      shouldRun = viewVisible && awakePower && (!current.locked || current.leaving) && !frontApp;
    }
    const wantPaused = !shouldRun;
    if (webPaused[place] === wantPaused) continue;
    const wasPaused = webPaused[place] === true;
    webPaused[place] = wantPaused;
    // Recover from background WebContent process jetsam kills on resume.
    if (!wantPaused && wasPaused) {
      try {
        if (typeof web.URL === "function" && !web.URL() && webLoadMeta[place]) {
          const meta = webLoadMeta[place];
          web.loadFileURL_allowingReadAccessToURL_(
            cls("NSURL").fileURLWithPath_(meta.entry),
            cls("NSURL").fileURLWithPath_(meta.root)
          );
          say("webRecover", "reloaded " + place + " web view after empty URL");
        }
      } catch (e) {}
    }
    evaluateJS(web, "window.driftSetPaused&&window.driftSetPaused(" + (wantPaused ? "true" : "false") + ")");
    suspendWebMedia(web, wantPaused);
  }
}

function drivePlayer(place, p, spec, shouldRun) {
  if (!p) return;
  if (!shouldRun) {
    if (playerRunning[place]) {
      try { cls("AVQueuePlayer").cancelPreviousPerformRequestsWithTarget_(p); } catch (e) {}
      p.pause();
      playerRunning[place] = false;
    }
    return;
  }
  try { cls("AVQueuePlayer").cancelPreviousPerformRequestsWithTarget_(p); } catch (e) {}
  // A muted AVPlayer still activates SpringBoard's audio session on play;
  // make it mix first so the loop never interrupts music or a PiP video.
  mixAudioSession();
  const rate = spec ? spec.rate : 1;
  let stalled = false;
  if (playerRunning[place] && typeof p.rate === "function") {
    try {
      const actual = Number(p.rate());
      if (Number.isFinite(actual) && actual <= 0) stalled = true;
    } catch (e) {}
  }
  if (!playerRunning[place] || stalled) {
    p.play();
    if (rate !== 1) {
      try {
        if (!p.respondsToSelector_ || p.respondsToSelector_("setRate:")) {
          if (typeof p.setRate_ === "function") p.setRate_(rate);
        }
      } catch (e) {}
    }
    playerAppliedRate[place] = rate;
  } else if (Math.abs((playerAppliedRate[place] || 1) - rate) > 1e-6) {
    try {
      if (!p.respondsToSelector_ || p.respondsToSelector_("setRate:")) {
        if (typeof p.setRate_ === "function") p.setRate_(rate);
      }
    } catch (e) {}
    playerAppliedRate[place] = rate;
  }
  playerRunning[place] = true;
  // Deadman pause while running: if the display goes dark and ticks stop,
  // SpringBoard pauses the video itself after 3 seconds.
  p.call("performSelector:withObject:afterDelay:", "pause", null, 3);
}

function playOrPause(state, screenOnOverride) {
  if (!manifest) return;
  const current = state || lockState();
  syncWebPlayback(current, screenOnOverride);
  if (!players.lock && !players.home) return;

  const smart = smartPauseEnabled();
  const awakePower = powerAwake(screenOnOverride);
  const frontApp = (smart && !current.locked) ? frontAppBundle() : null;
  const nowMs = Date.now();

  if (isUnifiedSharedBoth() && players.home) {
    let visible = false;
    if (shown.home) {
      try { visible = !shown.home.isHidden(); } catch (e) { visible = true; }
    }
    const awake = awakePower && (current.locked || !frontApp);
    let run = visible && awake;
    if (run) prerollUntil.home = 0;
    else if (awake && nowMs < prerollUntil.home) run = true;
    drivePlayer("home", players.home, slotFor("home"), run);
    return;
  }

  if (videosSharePlayer() && players.lock && players.lock === players.home) {
    // Shared player follows whichever overlay is in front. While the cover
    // sheet is fully up that is the lock overlay; once it starts to leave (or
    // is gone) it is the Home overlay, which is already visible by then.
    const lockedOverlay = current.locked && !current.leaving;
    const front = lockedOverlay ? shown.lock : shown.home;
    let visible = false;
    if (front) {
      try { visible = !front.isHidden(); } catch (e) { visible = true; }
    }
    const awake = awakePower && !frontApp;
    let run = visible && awake;
    if (run) prerollUntil.lock = 0;
    else if (awake && nowMs < prerollUntil.lock) run = true;
    drivePlayer("lock", players.lock, slotFor("lock"), run);
    playerRunning.home = playerRunning.lock;
    playerAppliedRate.home = playerAppliedRate.lock;
    return;
  }

  // Independent video player(s) for lock and/or home.
  if (players.lock) {
    let visible = false;
    if (shown.lock) {
      try { visible = !shown.lock.isHidden(); } catch (e) { visible = true; }
    }
    let run = visible && awakePower && current.locked;
    if (run) prerollUntil.lock = 0;
    else if (awakePower && nowMs < prerollUntil.lock) run = true;
    drivePlayer("lock", players.lock, slotFor("lock"), run);
  }
  if (players.home) {
    let visible = false;
    if (shown.home) {
      try { visible = !shown.home.isHidden(); } catch (e) { visible = true; }
    }
    const homeAwake = awakePower && !frontApp;
    let run = visible && homeAwake && (!current.locked || current.leaving);
    if (run) prerollUntil.home = 0;
    else if (homeAwake && nowMs < prerollUntil.home) run = true;
    drivePlayer("home", players.home, slotFor("home"), run);
  }
}

// ---------------- tilt parallax (CoreMotion -> WKWebView) ----------------
function slotTiltEnabled(place) {
  const spec = slotFor(place);
  return !!(spec && spec.kind === "web" && spec.tiltParallax);
}
function tiltEnabled() {
  return (wanted("lock") && slotTiltEnabled("lock")) ||
    (wanted("home") && slotTiltEnabled("home"));
}
function clampTilt(value) {
  const number = Number(value) || 0;
  return Math.max(-1, Math.min(1, number));
}
function tiltTarget(state, screenOnOverride) {
  if (!on || !manifest) return null;
  const onScreen = screenOnOverride === undefined ? screenIsOn() : !!screenOnOverride;
  if (!onScreen || lowPowerMode() || thermalThrottled() || lowBatteryPaused()) return null;
  const current = state || lockState();
  if (!current.locked && frontAppBundle()) return null;
  const place = isUnifiedSharedBoth()
    ? "home"
    : ((current.locked && !current.leaving) ? "lock" : "home");
  if (!slotTiltEnabled(place)) return null;
  const web = shownKind[place] === "web" ? shown[place] : null;
  if (!web) return null;
  try { if (web.isHidden()) return null; } catch (e) {}
  return { place: place, view: web };
}
function startTiltLoop() {
  if (tiltTimerStop || tiltLoopActive) return;
  if (typeof after === "function") {
    tiltLoopActive = true;
    const token = ++tiltToken;
    function step() {
      if (!tiltLoopActive || tiltToken !== token) return;
      tiltTick();
      if (tiltLoopActive && tiltToken === token) {
        try { after(TILT_INTERVAL, step); } catch (e) { tiltLoopActive = false; }
      }
    }
    try { after(TILT_INTERVAL, step); } catch (e) { tiltLoopActive = false; }
    return;
  }
  const stop = every(TILT_INTERVAL, tiltTick);
  tiltTimerStop = typeof stop === "function" ? stop : (() => {});
}
function stopTiltLoop() {
  tiltLoopActive = false;
  tiltToken++;
  if (tiltTimerStop) {
    try { tiltTimerStop(); } catch (e) {}
    tiltTimerStop = null;
  }
}
function startTiltMotion() {
  try {
    if (!tiltMotion) {
      const managerClass = cls("CMMotionManager");
      if (!managerClass) return false;
      tiltMotion = managerClass.alloc().init();
    }
    if (!tiltMotion) return false;
  } catch (e) { tiltMotion = null; return false; }
  try {
    if (tiltMotion.isDeviceMotionAvailable()) {
      try { tiltMotion.setDeviceMotionUpdateInterval_(TILT_INTERVAL); } catch (e) {}
      tiltMotion.startDeviceMotionUpdates();
      tiltMode = "device";
      return true;
    }
  } catch (e) {}
  try {
    if (tiltMotion.isAccelerometerAvailable()) {
      try { tiltMotion.setAccelerometerUpdateInterval_(TILT_INTERVAL); } catch (e) {}
      tiltMotion.startAccelerometerUpdates();
      tiltMode = "accel";
      return true;
    }
  } catch (e) {}
  return false;
}
function stopTilt() {
  stopTiltLoop();
  cachedTiltTarget = null;
  lastTiltSent.lock = null;
  lastTiltSent.home = null;
  if (!tiltRunning && !tiltMode) return;
  try {
    if (tiltMotion) {
      if (tiltMode === "device") tiltMotion.stopDeviceMotionUpdates();
      else if (tiltMode === "accel") tiltMotion.stopAccelerometerUpdates();
    }
  } catch (e) {}
  tiltRunning = false;
  tiltMode = "";
  tiltX = 0;
  tiltY = 0;
  tiltRetryAt = 0;
}
function syncTilt(state, screenOnOverride) {
  const target = tiltTarget(state, screenOnOverride);
  cachedTiltTarget = target;
  if (!target) {
    stopTilt();
    return false;
  }
  startTiltLoop();
  return true;
}
function readTilt() {
  if (!tiltMotion) return null;
  if (tiltMode === "device") {
    let data = null, attitude = null;
    try { data = tiltMotion.deviceMotion(); } catch (e) { data = null; }
    if (!data) { try { data = tiltMotion.deviceMotionData(); } catch (e) { data = null; } }
    if (!data) return null;
    try { attitude = data.attitude(); } catch (e) { attitude = null; }
    if (!attitude) return null;
    let roll = 0, pitch = 0;
    try { roll = Number(attitude.roll()) || 0; } catch (e) {}
    try { pitch = Number(attitude.pitch()) || 0; } catch (e) {}
    // About ±32 degrees reaches the edge of the parallax travel.
    return [clampTilt(roll / 0.55), clampTilt(pitch / 0.55)];
  }
  if (tiltMode === "accel") {
    let data = null, acceleration = null;
    try { data = tiltMotion.accelerometerData(); } catch (e) { data = null; }
    if (!data) return null;
    try { acceleration = data.acceleration(); } catch (e) { acceleration = null; }
    if (!acceleration) return null;
    return [clampTilt((Number(acceleration[0]) || 0) / 0.65),
            clampTilt((Number(acceleration[2]) || 0) / 0.65)];
  }
  return null;
}
function evaluateTilt(web, x, y) {
  evaluateJS(web, "window.driftTilt&&window.driftTilt(" + x + "," + y + ")");
}
function tiltTick() {
  // Use the target cached by hooks and the 1 s tick instead of polling
  // backlight/LPM/thermal/battery/frontApp across the bridge 20 times/sec.
  const target = on ? cachedTiltTarget : null;
  if (!target || shown[target.place] !== target.view) { stopTilt(); return; }
  if (!tiltRunning) {
    if (Date.now() < tiltRetryAt) return;
    if (!startTiltMotion()) { tiltRetryAt = Date.now() + 5000; return; }
    tiltRunning = true;
  }
  const raw = readTilt();
  if (!raw) return;
  tiltX += (raw[0] - tiltX) * 0.3;
  tiltY += (raw[1] - tiltY) * 0.3;
  if (Math.abs(tiltX) < 0.0005) tiltX = 0;
  if (Math.abs(tiltY) < 0.0005) tiltY = 0;
  const x = Math.round(clampTilt(tiltX) * 1000) / 1000;
  const y = Math.round(clampTilt(tiltY) * 1000) / 1000;
  const prev = lastTiltSent[target.place];
  if (prev && prev.x === x && prev.y === y) return;
  lastTiltSent[target.place] = { x: x, y: y };
  evaluateTilt(target.view, x, y);
}

function isViewMounted(place, view) {
  if (!view) return false;
  let sup = null;
  try { sup = view.superview(); } catch (e) { sup = null; }
  if (!sup) return false;
  if (place === "lock" && lockHostIsMainPage) {
    let grand = null;
    try { grand = sup.superview(); } catch (e) { grand = null; }
    if (!grand) return false;
  }
  return true;
}

function update() {
  if (!manifest) return;
  for (const place of ["lock", "home"]) {
    try {
      if (!wanted(place)) { removeAt(place); continue; }
      const view = shown[place];
      if (isViewMounted(place, view)) {
        if (place === "lock") {
          syncLockLayout();
        } else if (place === "home") {
          syncHomeLayout();
        }
        continue;
      }
      removeAt(place);
      attach(place);
    } catch (e) {
      say(place, place + " screen failed: " + e);
    }
  }
}

// ---------------- playlist rotation ----------------
function switchPlaylistItem(newIndex, state) {
  if (!manifest || !hasPlaylist(manifest)) return;
  playlistIndex = newIndex;
  playlistChangedAt = Date.now();
  teardownActiveViews();
  prepareVideos();
  if (!players.lock && !players.home) restoreAudioSession();
  update();
  const current = state || lockState();
  syncHomeVisibility(current);
  playOrPause(current);
  syncTilt(current);
  const item = activePlaylistItem(manifest);
  say("playlist", "switched to #" + newIndex + " " + String((item && (item.title || item.entry)) || ""));
}

function syncPlaylist(state) {
  if (!manifest || !hasPlaylist(manifest)) return false;
  const pl = manifest.playlist;
  const mode = playlistMode(pl);
  const current = state || lockState();

  if (mode === "dayNight") {
    const desired = dayNightIndex(pl);
    if (desired !== playlistIndex && desired < pl.items.length) {
      switchPlaylistItem(desired, current);
      return true;
    }
    return false;
  }

  if (mode === "interval") {
    const intervalMs = playlistIntervalMs(pl);
    if (Date.now() - playlistChangedAt >= intervalMs) {
      const next = nextPlaylistIndex(pl, playlistIndex);
      if (next !== playlistIndex) {
        switchPlaylistItem(next, current);
        return true;
      }
      playlistChangedAt = Date.now();
    }
    return false;
  }

  if (mode === "unlock") {
    if (current.locked) {
      wasLockedForPlaylist = true;
      return false;
    }
    if (wasLockedForPlaylist && !current.locked) {
      wasLockedForPlaylist = false;
      const next = nextPlaylistIndex(pl, playlistIndex);
      if (next !== playlistIndex) {
        switchPlaylistItem(next, current);
        return true;
      }
    }
    return false;
  }

  return false;
}

// ---------------- loading a manifest ----------------
function isSafeRelPath(p) {
  return typeof p === "string" && p.length > 0 && p[0] !== "/" && p.indexOf("..") < 0;
}

function loadManifest(raw) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) {
    say("manifest", "could not read the Drift manifest: " + e);
    return false;
  }
  clearVisuals(false);
  const hasTopSlot = !!(parsed && isValidKind(parsed.kind) && parsed.entry);
  const hasValidPlaylist = !!(hasPlaylist(parsed) &&
    parsed.playlist.items.some(it => it && typeof it === "object" && isValidKind(it.kind) && it.entry));
  if (!parsed || (!hasTopSlot && !hasValidPlaylist)) {
    say("manifest", "Drift has no active wallpaper");
    return false;
  }

  const toStage = [];
  const seenStage = {};
  const optionalStage = [];
  const keepFiles = [];
  function addStageFile(p) {
    if (!isSafeRelPath(p)) {
      say("manifest", "invalid file path: " + p);
      return false;
    }
    if (!seenStage[p]) {
      seenStage[p] = true;
      toStage.push(p);
      keepFiles.push(p);
    }
    return true;
  }
  function addOptionalFile(p) {
    if (!p || !isSafeRelPath(p)) return;
    if (!seenStage[p]) {
      seenStage[p] = true;
      optionalStage.push(p);
      keepFiles.push(p);
    }
  }
  function addKeepRoot(p) {
    if (p === undefined || p === null || p === "") return true;
    if (!isSafeRelPath(p)) {
      say("manifest", "invalid file path: " + p);
      return false;
    }
    keepFiles.push(p);
    return true;
  }
  function collectSlotFiles(slot) {
    if (!slot || typeof slot !== "object") return true;
    if (slot.entry && !addStageFile(slot.entry)) return false;
    if (!addKeepRoot(slot.root)) return false;
    addOptionalFile(slot.preview);
    if (Array.isArray(slot.files)) {
      for (const f of slot.files) {
        if (!addStageFile(f)) return false;
      }
    }
    return true;
  }

  if (Array.isArray(parsed.files)) {
    for (const f of parsed.files) {
      if (!addStageFile(f)) return false;
    }
  }
  if (parsed.entry && !addStageFile(parsed.entry)) return false;
  if (!addKeepRoot(parsed.root)) return false;
  addOptionalFile(parsed.preview);
  if (parsed.homeSlot && typeof parsed.homeSlot === "object") {
    if (!collectSlotFiles(parsed.homeSlot)) return false;
  }
  if (parsed.playlist && Array.isArray(parsed.playlist.items)) {
    for (const item of parsed.playlist.items) {
      if (!collectSlotFiles(item)) return false;
      if (item && item.homeSlot && typeof item.homeSlot === "object") {
        if (!collectSlotFiles(item.homeSlot)) return false;
      }
    }
  }
  if (!toStage.length) {
    say("manifest", "Drift has no active wallpaper");
    return false;
  }

  const base = container + "/" + ACTIVE_REL;
  for (const file of toStage) {
    if (!stageFile(base + "/" + file, CACHE_BASE + "/" + file)) {
      say("manifest", "could not stage " + file);
      return false;
    }
  }
  for (const file of optionalStage) {
    try { stageFile(base + "/" + file, CACHE_BASE + "/" + file); } catch (e) {}
  }
  if (parsed.clips && typeof parsed.clips === "object") {
    if (typeof parsed.clips.unlock === "string") keepFiles.push(parsed.clips.unlock);
    if (typeof parsed.clips.lock === "string") keepFiles.push(parsed.clips.lock);
  }
  pruneCache(keepFiles);

  manifest = parsed;
  manifest._files = toStage;
  unifiedActive = !!(boolFlag(parsed.unifiedLayer) && posterSceneTarget());
  playlistChangedAt = Date.now();
  wasLockedForPlaylist = !!lockState().locked;
  if (hasPlaylist(manifest)) {
    playlistIndex = playlistMode(manifest.playlist) === "dayNight"
      ? dayNightIndex(manifest.playlist)
      : 0;
  } else {
    playlistIndex = 0;
  }

  prepareVideos();
  if (!players.lock && !players.home) restoreAudioSession();
  const lockSpec = slotFor("lock");
  const homeSpec = slotFor("home");
  const kindSummary = lockSpec && homeSpec && lockSpec.kind !== homeSpec.kind
    ? (lockSpec.kind + "+" + homeSpec.kind)
    : String((lockSpec && lockSpec.kind) || (homeSpec && homeSpec.kind) || parsed.kind);
  say("apply", String(parsed.title || "wallpaper") + " (" + kindSummary + (unifiedActive ? ", unified" : "") + ")");
  update();
  return true;
}

// ---------------- lock -> home hand-off ----------------
// SBCoverSheetPresentationManager runs these around the cover sheet's
// dismissal and presentation (names taken from the iOS 27 runtime; the older
// iOS names simply do not exist and are skipped by hook()). Each hook runs
// the original first so the state it reads is already up to date.
//
// Only methods whose arguments are objects, booleans or numbers are hooked:
// jinsb's bridge cannot pass a block argument back to the original method
// (such as the completion block of setCoverSheetPresented:animated:...).
function coverSheetChanged(force) {
  if (!on || !manifest) return;
  const state = lockState();
  const front = !state.locked ? (frontAppBundle() || "") : "";
  const key = (state.locked ? "1" : "0") + "|" + (state.leaving ? "1" : "0") + "|" + front + "|" + playlistIndex;
  if (!force && key === lastHookStateKey) return;
  lastHookStateKey = key;
  let rotated = false;
  try { rotated = !!syncPlaylist(state); } catch (e) {}
  if (rotated) {
    lastHookStateKey = (state.locked ? "1" : "0") + "|" + (state.leaving ? "1" : "0") + "|" + front + "|" + playlistIndex;
    return;
  }
  try { syncLockLayout(); } catch (e) {}
  try { syncHomeVisibility(state); } catch (e) {}
  try { playOrPause(state); } catch (e) {}
  try { syncTilt(state); } catch (e) {}
}

function watchCoverSheet() {
  const manager = "SBCoverSheetPresentationManager";
  const events = [
    // Swipe up / dismissal beginning.
    "coverSheetSlidingViewControllerUserDismissGestureBegan:",
    "coverSheetSlidingViewController:prepareForDismissalTransitionForReversingTransition:forUserGesture:",
    "coverSheetSlidingViewController:committingToEndPresented:",
    "coverSheetSlidingViewController:isTransitioning:",
    "_prepareForDismissalTransition",
    "setPreparingToDismissCoverSheet:",
    "setDismissingCoverSheet:",
    // Dismissal ending (the tick below still catches anything missed here).
    "coverSheetSlidingViewControllerDidEndTransition:toPresented:",
    "coverSheetSlidingViewControllerCleanupDismissalTransition:",
    "_cleanupDismissalTransition",
    // Locking again / cover sheet coming back.
    "coverSheetSlidingViewControllerUserPresentGestureBegan:",
    "coverSheetSlidingViewController:prepareForPresentationTransitionForUserGesture:",
    "_prepareForPresentationTransitionForUserGesture:",
    "coverSheetSlidingViewControllerCleanupPresentationTransition:",
    "_cleanupPresentationTransition"
  ];
  function changed(self, orig) {
    const result = orig.apply(null, Array.prototype.slice.call(arguments, 2));
    coverSheetChanged(false);
    return result;
  }
  for (const sel of events) {
    try { hook(manager, sel, changed); } catch (e) {}
  }
  // Lifecycle fallback for systems whose presentation manager methods differ.
  for (const sel of ["viewWillAppear:", "viewWillDisappear:"]) {
    try { hook("CSCoverSheetViewController", sel, changed); } catch (e) {}
  }
  for (const sel of ["_lockStateChanged", "lockScreenViewControllerDidPresent", "lockScreenViewControllerDidDismiss"]) {
    try { hook("SBLockScreenManager", sel, changed); } catch (e) {}
  }
}
watchCoverSheet();

function watchEnvironment() {
  // Hook the front-display change and safe Reachability observers only.
  // Low Power Mode, backlight, thermal state and battery level are polled
  // cleanly on the 1 s tick (never hooking SBBacklightController,
  // SBLowPowerModeAlwaysOnPolicy, SBFLockScreenDateViewController, or any
  // thermal/battery SpringBoard callbacks).
  try {
    hook("SpringBoard", "frontDisplayDidChange:", function (self, orig, display) {
      const result = orig.apply(null, Array.prototype.slice.call(arguments, 2));
      noteFrontDisplay(display);
      try { coverSheetChanged(false); } catch (e) {}
      return result;
    });
  } catch (e) {}
  for (const sel of ["handleReachabilityYOffsetDidChange", "_notifyObserversReachabilityModeActive:"]) {
    try {
      hook("SBReachabilityManager", sel, function (self, orig) {
        const result = orig.apply(null, Array.prototype.slice.call(arguments, 2));
        try { if (on && shown.home) syncHomeLayout(); } catch (e) {}
        return result;
      });
    } catch (e) {}
  }
}
watchEnvironment();

if (typeof onPrefs === "function") {
  onPrefs(() => {
    resetHookState();
    asleep = false;
    try {
      const state = lockState();
      playOrPause(state);
      syncTilt(state);
    } catch (e) {}
  });
}

function tick() {
  if (!on) return;
  try {
    const smart = smartPauseEnabled();
    const screenOnNow = screenIsOn();
    if (smart && !screenOnNow) {
      if (!asleep) {
        asleep = true;
        resetHookState();
        const state = lockState();
        playOrPause(state);
        syncTilt(state);
      }
      return;
    }
    if (asleep) {
      asleep = false;
      resetHookState();
    }

    if (!container) {
      if (Date.now() < nextScan) return;
      container = findContainer();
      if (!container) {
        nextScan = Date.now() + 3000;
        if (currentRaw) { clearVisuals(true); currentRaw = ""; manifestStamp = ""; }
        return;
      }
    }

    const manifestPath = container + "/" + MANIFEST_REL;
    const stamp = fileStamp(manifestPath);
    if (stamp === "") {
      manifestStamp = "";
      if (currentRaw) { clearVisuals(true); currentRaw = ""; }
      return;
    }
    if (stamp === null || stamp !== manifestStamp || !currentRaw || retryAt > 0) {
      const raw = readLocalText(manifestPath);
      if (raw === null) {
        manifestStamp = "";
        if (currentRaw) { clearVisuals(true); currentRaw = ""; }
        return;
      }
      if (raw !== currentRaw) {
        if (Date.now() < retryAt) return;
        if (loadManifest(raw)) {
          currentRaw = raw;
          manifestStamp = stamp || "";
          retryAt = 0;
        } else {
          currentRaw = "";
          manifestStamp = "";
          retryAt = Date.now() + 1500;
        }
      } else if (stamp !== null) {
        manifestStamp = stamp;
      }
    }

    const state = lockState();
    // If unified layer was requested before PosterBoard finished coming up,
    // upgrade cleanly once _SBWallpaperSecureWindow is available.
    if (manifest && unifiedRequested() && !unifiedActive && posterSceneTarget()) {
      unifiedActive = true;
      teardownActiveViews();
      prepareVideos();
      if (!players.lock && !players.home) restoreAudioSession();
      update();
      syncHomeVisibility(state);
      playOrPause(state, screenOnNow);
      syncTilt(state, screenOnNow);
      return;
    }
    if (!syncPlaylist(state)) {
      const coveredByApp = smart && !state.locked && !!frontAppBundle();
      const alreadyMounted = (!wanted("lock") || isViewMounted("lock", shown.lock)) &&
        (!wanted("home") || isViewMounted("home", shown.home));
      if (!(coveredByApp && alreadyMounted)) {
        update();
      }
      syncHomeVisibility(state);
      playOrPause(state, screenOnNow);
      syncTilt(state, screenOnNow);
    }
  } catch (e) {
    say("tick", "failed: " + e);
  }
}

log("DriftLive 1.3.0: start on", device.model, "iOS", device.system);
tick();
every(1, tick);
onSwitch(state => {
  on = !!state;
  coverSheetRef = null;
  coverSheetMethods = null;
  lockScreenRef = null;
  lockScreenMethods = null;
  reachabilityRef = null;
  reachabilityMethods = null;
  sbAppRef = null;
  sbHasFrontMost = null;
  manifestStamp = "";
  asleep = false;
  retryAt = 0;
  nextScan = 0;
  resetHookState();
  if (on) {
    container = null;
    currentRaw = "";
    tick();
  } else {
    clearVisuals(false);
    currentRaw = "";
  }
});
