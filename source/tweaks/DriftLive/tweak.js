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
const APP_ID = "dev.aiden.Drift";
const ACTIVE_REL = "Library/Application Support/Drift/Active";
const MANIFEST_REL = ACTIVE_REL + "/manifest.json";
const CACHE_BASE = "/var/mobile/Media/jinsb_drift";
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

let on = true, turns = 0;
let container = null;
let manifest = null;
let currentRaw = "";
let retryAt = 0;
let nextScan = 0;
let player = null, looper = null;
const shown = { lock: null, home: null };
const said = {};

function say(key, msg) {
  if (said[key] !== msg) {
    said[key] = msg;
    log("DriftLive:", msg);
  }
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

// ---------------- staging files for SpringBoard ----------------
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

// ---------------- players and views ----------------
function coverSheet() {
  try {
    const m = cls("SBLockScreenManager").sharedInstance();
    if (m && m.respondsToSelector_("coverSheetViewController")) {
      const c = m.coverSheetViewController();
      const v = c ? c.viewIfLoaded() : null;
      if (v && String(v.class()) === "CSCoverSheetView") return v;
    }
  } catch (e) {}
  return views("CSCoverSheetView")[0] || null;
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

function sameView(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  try { return a.isEqual_(b) === true; } catch (e) { return false; }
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
    // A wallpaper window can hold more than one poster host (lock and home).
    // Walk every host of this window up to its top-level ancestor under the
    // window's root view and keep the last one, so the overlay ends up above
    // all posters and below the views that come after them.
    let above = null, aboveIndex = -1;
    for (let k = 0; k < list.length; k++) {
      let otherWin = null;
      try { otherWin = list[k].window(); } catch (e) {}
      if (!sameView(otherWin, win)) continue;
      let top = list[k], parent = null, underRoot = false;
      for (let n = 0; n < 16; n++) {
        try { parent = top.superview(); } catch (e) { parent = null; }
        if (!parent) break;
        if (sameView(parent, root)) { underRoot = true; break; }
        top = parent;
      }
      if (!underRoot) continue;
      let kids = [];
      try { kids = root.subviews() || []; } catch (e) { kids = []; }
      let index = -1;
      for (let j = 0; j < kids.length; j++) if (sameView(kids[j], top)) { index = j; break; }
      if (index > aboveIndex) { aboveIndex = index; above = top; }
    }
    if (above) {
      const target = { host: root, above: above };
      if (winClass.indexOf("Wallpaper") >= 0) return target;
      if (!fallback) fallback = target;
    } else {
      let sup = null;
      try { sup = host.superview(); } catch (e) {}
      if (sup && !fallback) fallback = { host: sup };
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
  const size = screenSize();
  const minWidth = size[0] * 0.8, minHeight = size[1] * 0.8;
  const isWallpaper = (v) => {
    let n = "";
    try { n = String(v.class()).toLowerCase(); } catch (e) {}
    return n.indexOf("wallpaper") >= 0 || n.indexOf("poster") >= 0;
  };
  const coversScreen = (v) => {
    try { const f = v.frame(); return f[2] >= minWidth && f[3] >= minHeight; } catch (e) { return false; }
  };
  let cur = anchor;
  for (let n = 0; n < 16 && cur; n++) {
    let parent = null;
    try { parent = cur.superview(); } catch (e) {}
    if (!parent) break;
    let kids = [];
    try { kids = parent.subviews() || []; } catch (e) { kids = []; }
    for (let i = 0; i < kids.length; i++) {
      const s = kids[i];
      if (sameView(s, cur)) break;
      if (isWallpaper(s) && coversScreen(s)) return { host: parent, above: s };
    }
    cur = parent;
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

// Lock screen keeps the overlay at the back of CSCoverSheetView. The Home
// Screen overlay is inserted above/below the sibling the target names (so it
// lands between the poster and the floating/dimming views), or on top of host.
function insertOverlay(box, host, place, target) {
  if (place === "lock") {
    host.call("insertSubview:atIndex:", box, 0);
    return;
  }
  const tries = [];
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

// On iOS 26/27 the Home Screen overlay lives in the same wallpaper window that
// shows the lock screen wallpaper, so it must stay hidden while the cover
// sheet is up (otherwise a "Home screen only" wallpaper would show on the lock
// screen too, under the clock).
function syncHomeVisibility() {
  const box = shown.home;
  if (!box) return;
  const hide = lockShowing();
  try { if (!!box.isHidden() !== hide) box.setHidden_(hide); } catch (e) {}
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
function wanted(place) {
  const where = String((manifest && manifest.where) || "both").toLowerCase();
  return (manifest && manifest.kind) &&
    (where === "both" || where === (place === "lock" ? "lock" : "home"));
}

function removeAt(place) {
  const item = shown[place];
  shown[place] = null;
  if (!item) return;
  try { item.removeFromSuperview(); } catch (e) {}
}

function clearVisuals() {
  removeAt("lock");
  removeAt("home");
  if (player) { try { player.pause(); } catch (e) {} }
  player = null;
  looper = null;
  manifest = null;
}

function prepareVideo() {
  if (!cls("AVQueuePlayer") || !cls("AVPlayerLayer")) {
    say("video", "AVFoundation is not available in SpringBoard");
    return;
  }
  try {
    const path = CACHE_BASE + "/" + manifest.entry;
    const url = cls("NSURL").fileURLWithPath_(path);
    const item = cls("AVPlayerItem").playerItemWithURL_(url);
    player = cls("AVQueuePlayer").alloc().init();
    player.setMuted_(!manifest.sound);
    try { player.setPreventsDisplaySleepDuringVideoPlayback_(false); } catch (e) {}
    whenGone(player, "pause", 0);
    try {
      looper = cls("AVPlayerLooper").call("playerLooperWithPlayer:templateItem:", player, item);
    } catch (e) {
      looper = null;
      try { player.call("insertItem:afterItem:", item, null); } catch (e2) {}
      say("video", "looping is not available (" + e + ")");
    }
    say("video", "ready " + path);
  } catch (e) {
    say("video", "failed: " + e);
    player = null;
    looper = null;
  }
}

function attachVideo(host, place, frame, target) {
  if (!player) return;
  const box = cls("UIView").alloc().init();
  box.setFrame_(frame);
  box.setTag_(TAG);
  box.setUserInteractionEnabled_(false);

  const layer = cls("AVPlayerLayer").alloc().init();
  layer.setPlayer_(player);
  layer.setFrame_(frame);
  layer.setVideoGravity_(GRAVITY[String(manifest.fill || "fill").toLowerCase()] || GRAVITY.fill);
  box.layer().addSublayer_(layer);

  const dim = cls("UIView").alloc().init();
  dim.setFrame_(frame);
  dim.setBackgroundColor_(cls("UIColor").blackColor());
  dim.setAlpha_(Math.min(1, Math.max(0, Number(manifest.dim) || 0)));
  box.addSubview_(dim);

  try { box.layer().setCornerRadius_(cls("UIScreen").mainScreen()._displayCornerRadius()); } catch (e) {}
  box.setClipsToBounds_(true);
  whenGone(box, "setHidden:", 1);
  insertOverlay(box, host, place, target);
  shown[place] = box;
}

function attachWeb(host, place, frame, target) {
  const WK = webClass();
  if (!WK) {
    say("web", "WebKit is not available in SpringBoard");
    return;
  }
  const config = cls("WKWebViewConfiguration").alloc().init();
  const web = WK.alloc().call("initWithFrame:configuration:", frame, config);
  web.setTag_(TAG);
  web.setUserInteractionEnabled_(!!manifest.interactive);
  web.setOpaque_(false);
  web.setBackgroundColor_(cls("UIColor").clearColor());
  const scroll = web.scrollView();
  if (scroll) {
    scroll.setScrollEnabled_(false);
    scroll.setBackgroundColor_(cls("UIColor").clearColor());
    scroll.setContentInsetAdjustmentBehavior_(2);
  }
  try {
    web.layer().setCornerRadius_(cls("UIScreen").mainScreen()._displayCornerRadius());
    web.setClipsToBounds_(true);
  } catch (e) {}
  whenGone(web, "setHidden:", 1);
  insertOverlay(web, host, place, target);
  shown[place] = web;

  const entry = CACHE_BASE + "/" + manifest.entry;
  const rootRel = manifest.root || manifest.entry.substring(0, manifest.entry.lastIndexOf("/"));
  const root = CACHE_BASE + "/" + rootRel;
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

function attach(place) {
  const target = place === "lock" ? { host: coverSheet() } : homeWallpaperTarget();
  const host = target ? target.host : null;
  if (!host) {
    say(place, "no " + place + " screen view found yet");
    return;
  }
  // What an earlier run of the app may have left in this host.
  for (let i = 0; i < 8; i++) {
    const old = host.viewWithTag_(TAG);
    if (!old) break;
    old.removeFromSuperview();
  }
  const size = screenSize();
  const frame = [0, 0, size[0], size[1]];
  if (manifest.kind === "video") attachVideo(host, place, frame, target);
  else attachWeb(host, place, frame, target);
  if (place === "home" && lockShowing()) {
    try { shown.home.setHidden_(true); } catch (e) {}
  }
}

function lockShowing() {
  try {
    const manager = cls("SBCoverSheetPresentationManager");
    if (manager && manager.respondsToSelector_("sharedInstance")) {
      const m = manager.sharedInstance();
      if (m && m.respondsToSelector_("isVisible")) return !!m.isVisible();
    }
  } catch (e) {}
  try { return !!cls("SBLockScreenManager").sharedInstance().isUILocked(); } catch (e) { return true; }
}
function playOrPause() {
  if (!player || !manifest || manifest.kind !== "video") return;
  const lock = lockShowing();
  const run = !!(lock ? shown.lock : shown.home);
  cls("AVQueuePlayer").cancelPreviousPerformRequestsWithTarget_(player);
  if (!run) { player.pause(); return; }
  player.play();
  // When the display goes dark SpringBoard pauses the video itself.
  player.call("performSelector:withObject:afterDelay:", "pause", null, 3);
}

function update() {
  if (!manifest) return;
  for (const place of ["lock", "home"]) {
    try {
      if (!wanted(place)) { removeAt(place); continue; }
      const view = shown[place];
      if (view && view.superview()) continue;
      removeAt(place);
      attach(place);
    } catch (e) {
      say(place, place + " screen failed: " + e);
    }
  }
}

// ---------------- loading a manifest ----------------
function loadManifest(raw) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) {
    say("manifest", "could not read the Drift manifest: " + e);
    return false;
  }
  clearVisuals();
  if (!parsed || (parsed.kind !== "video" && parsed.kind !== "web") || !parsed.entry) {
    say("manifest", "Drift has no active wallpaper");
    return false;
  }
  const files = Array.isArray(parsed.files) && parsed.files.length ? parsed.files : [parsed.entry];
  const base = container + "/" + ACTIVE_REL;
  for (const file of files) {
    if (!file || file[0] === "/" || file.indexOf("..") >= 0) {
      say("manifest", "invalid file path: " + file);
      return false;
    }
    if (!stageFile(base + "/" + file, CACHE_BASE + "/" + file)) {
      say("manifest", "could not stage " + file);
      return false;
    }
  }
  manifest = parsed;
  manifest._files = files;
  if (parsed.kind === "video") prepareVideo();
  say("apply", String(parsed.title || "wallpaper") + " (" + parsed.kind + ")");
  update();
  return true;
}

function tick() {
  if (!on) return;
  try {
    if (!container) {
      if (Date.now() < nextScan) return;
      container = findContainer();
      if (!container) {
        nextScan = Date.now() + 3000;
        if (currentRaw) { clearVisuals(); currentRaw = ""; }
        return;
      }
    }
    const raw = readLocalText(container + "/" + MANIFEST_REL);
    if (raw === null) {
      if (currentRaw) { clearVisuals(); currentRaw = ""; }
      return;
    }
    if (raw !== currentRaw) {
      if (Date.now() < retryAt) return;
      if (loadManifest(raw)) currentRaw = raw;
      else { currentRaw = ""; retryAt = Date.now() + 1500; }
    }
    update();
    syncHomeVisibility();
    playOrPause();
  } catch (e) {
    say("tick", "failed: " + e);
  }
}

log("DriftLive 1.0: start on", device.model, "iOS", device.system);
tick();
every(1, tick);
onSwitch(state => {
  on = !!state;
  if (on) { container = null; currentRaw = ""; tick(); }
  else { clearVisuals(); currentRaw = ""; }
});
