// DriftClips - one-shot unlock / lock transition clips for Drift wallpapers.
//
// This is a separate jinsb tweak from DriftLive. It reads the same manifest
// that Drift writes:
//
//   Library/Application Support/Drift/Active/manifest.json
//
// and plays optional `clips.unlock` / `clips.lock` video files once over the
// DriftLive loop when the cover sheet starts leaving or when the device locks.
// With no clips in the manifest, or when DriftLive is not active, it does
// nothing.

const TAG = 934528;
const DRIFT_TAG = 934527;
const APP_ID = "dev.aiden.Drift";
const ACTIVE_REL = "Library/Application Support/Drift/Active";
const MANIFEST_REL = ACTIVE_REL + "/manifest.json";
const CACHE_BASE = "/var/mobile/Media/jinsb_drift";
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
let retryAt = 0, nextScan = 0;
let lastState = null;
let leaveHandled = false;
let clip = null;
let pending = null;
let clipPollToken = 0;
let clipPollActive = false;
let clipPollStop = null;
const said = {};

function say(key, msg) {
  if (said[key] !== msg) {
    said[key] = msg;
    log("DriftClips:", msg);
  }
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
function overlayFrame(parent) {
  // CSCoverSheetView bounds can be 2x screen height for its vertical slide
  // container. Pin Cover Sheet clips to display size, and only adopt modest
  // overscan (<= 25%) when mounted in the unified PosterBoard wallpaper window.
  const size = screenSize();
  let w = size[0], h = size[1];
  let parentName = "";
  try { parentName = parent ? String(parent.class()) : ""; } catch (e) {}
  if (!parent || parentName === "CSCoverSheetView" || parentName === "CSMainPageView") {
    return [0, 0, w, h];
  }
  try {
    if (typeof parent.bounds === "function") {
      const b = parent.bounds();
      const bw = b ? Number(b[2]) : 0;
      const bh = b ? Number(b[3]) : 0;
      if (bw > 0 && bh > 0 && bw <= w * 1.25 && bh <= h * 1.25) {
        if (bw > w) w = bw;
        if (bh > h) h = bh;
      }
    }
  } catch (e) {}
  return [0, 0, w, h];
}
function setFixedMask(view) {
  try {
    if (view.respondsToSelector_ && !view.respondsToSelector_("setAutoresizingMask:")) return;
    if (typeof view.setAutoresizingMask_ === "function") view.setAutoresizingMask_(0);
  } catch (e) {}
}

// ---------------- audio session ----------------
// Clips are muted, but AVPlayer activates SpringBoard's shared audio session
// as soon as it starts playing, even when muted. Without mixing, a lock or
// unlock clip would pause music or a Picture in Picture video. Join other
// playback as a secondary source for the length of the clip, then restore.
let savedAudioCategory = null;
let savedAudioOptions = 0;

function audioSession() {
  let k = cls("AVAudioSession");
  if (!k) {
    try {
      const b = cls("NSBundle").bundleWithPath_("/System/Library/Frameworks/AVFAudio.framework");
      if (b) b.load();
    } catch (e) {}
    k = cls("AVAudioSession");
  }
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
function mixAudioSession() {
  const session = audioSession();
  if (!session) return false;
  const category = audioCategory(session);
  if (category === "AVAudioSessionCategoryAmbient") return true;
  if (category && !savedAudioCategory) {
    savedAudioCategory = category;
    savedAudioOptions = audioOptions(session);
  }
  // Ambient + AVAudioSessionCategoryOptionMixWithOthers (1).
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

function findContainer() {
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

function stageFile(src, dst) {
  const sourceSize = sizeOf(src);
  if (sourceSize > 0 && exists(dst) && sizeOf(dst) === sourceSize) return true;
  ensureDir(parent(dst));
  remove(dst);
  try {
    const f = fm();
    if (f && f.copyItemAtPath_toPath_error_(src, dst, null)) return true;
  } catch (e) {}
  try {
    const data = cls("NSData").dataWithContentsOfFile_(src);
    if (data && data.length()) {
      const f = fm();
      if (f && f.createFileAtPath_contents_attributes_(dst, data, null)) return true;
    }
  } catch (e) {}
  return false;
}

// ---------------- lock state ----------------
let coverSheetRef = null;
let coverSheetMethods = null;
let lockScreenRef = null;
let lockScreenMethods = null;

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

function coverSheetManager() {
  if (coverSheetRef) return coverSheetRef;
  try {
    const managerClass = cls("SBCoverSheetPresentationManager");
    if (!managerClass) return null;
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

function coverSheetInfo(manager) {
  if (coverSheetMethods) return coverSheetMethods;
  const found = {};
  for (const name of ["isVisible", "isVisibleAndNotDisappearing", "isDismissGestureActive", "dismissingCoverSheet", "preparingToDismissCoverSheet"]) {
    try { found[name] = !!manager.respondsToSelector_(name); } catch (e) { found[name] = false; }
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

// ---------------- manifest and staging ----------------
function validClip(path) {
  return typeof path === "string" && path.length > 0 && path[0] !== "/" && path.indexOf("..") < 0;
}

function loadManifest(raw) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) {
    say("manifest", "could not read the Drift manifest: " + e);
    return false;
  }
  clearClip();
  pending = null;
  if (!parsed || !parsed.clips || typeof parsed.clips !== "object") {
    manifest = null;
    return true;
  }
  const unlock = validClip(parsed.clips.unlock) ? parsed.clips.unlock : null;
  const lock = validClip(parsed.clips.lock) ? parsed.clips.lock : null;
  if (!unlock && !lock) {
    manifest = null;
    return true;
  }
  manifest = parsed;
  manifest._clips = { unlock: unlock, lock: lock };
  manifest._staged = { unlock: false, lock: false };
  // Pre-stage clips up front so the first unlock/lock swipe has zero disk-copy lag.
  if (unlock) ensureClipStaged("unlock");
  if (lock) ensureClipStaged("lock");
  say("clips", "ready");
  return true;
}

function ensureClipStaged(kind) {
  if (!manifest || !manifest._clips) return false;
  const rel = manifest._clips[kind];
  if (!rel) return false;
  if (manifest._staged && manifest._staged[kind]) return true;
  if (!container) return false;
  const src = container + "/" + ACTIVE_REL + "/" + rel;
  const dst = CACHE_BASE + "/" + rel;
  if (!stageFile(src, dst)) {
    say(kind + "Clip", "could not stage " + rel);
    return false;
  }
  manifest._staged[kind] = true;
  return true;
}

function driftOverlay() {
  const host = coverSheet();
  if (host) {
    try {
      const found = host.viewWithTag_(DRIFT_TAG);
      if (found) return found;
    } catch (e) {}
  }
  try {
    const pages = views("CSMainPageView") || [];
    for (let i = 0; i < pages.length; i++) {
      try {
        const found = pages[i].viewWithTag_(DRIFT_TAG);
        if (found) return found;
      } catch (e) {}
    }
  } catch (e) {}
  // Unified wallpaper layer mode mounts DriftLive inside _SBWallpaperSecureWindow.
  try {
    if (cls("PBUIPosterSceneLayerHostView")) {
      const list = views("PBUIPosterSceneLayerHostView") || [];
      for (let i = 0; i < list.length; i++) {
        let win = null, winClass = "";
        try { win = list[i].window(); winClass = win ? String(win.class()) : ""; } catch (e) {}
        if (!win) continue;
        let wallpaperWindow = winClass.indexOf("Wallpaper") >= 0 || winClass.indexOf("Poster") >= 0;
        if (!wallpaperWindow) { try { wallpaperWindow = Number(win.windowLevel()) < 0; } catch (e) { wallpaperWindow = false; } }
        if (!wallpaperWindow) continue;
        const subs = win.subviews && win.subviews();
        const root = subs && subs.length ? subs[0] : null;
        if (!root) continue;
        const found = root.viewWithTag_ ? root.viewWithTag_(DRIFT_TAG) : null;
        if (found) return found;
      }
    }
  } catch (e) {}
  return null;
}

// ---------------- one-shot clip player ----------------
function timeSeconds(value) {
  if (Array.isArray(value) && value.length >= 2) {
    const scale = Number(value[1]) || 0;
    return scale ? (Number(value[0]) || 0) / scale : 0;
  }
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return 0;
}

function startClipPoll() {
  if (clipPollStop || clipPollActive) return;
  if (typeof after === "function") {
    clipPollActive = true;
    const token = ++clipPollToken;
    function step() {
      if (!clipPollActive || clipPollToken !== token) return;
      pollClip();
      if (clipPollActive && clipPollToken === token && clip) {
        try { after(0.05, step); } catch (e) { clipPollActive = false; }
      } else if (clipPollToken === token) {
        clipPollActive = false;
      }
    }
    try { after(0.05, step); } catch (e) { clipPollActive = false; }
    return;
  }
  const stop = every(0.05, pollClip);
  clipPollStop = typeof stop === "function" ? stop : (() => {});
}

function stopClipPoll() {
  clipPollActive = false;
  clipPollToken++;
  if (clipPollStop) {
    try { clipPollStop(); } catch (e) {}
    clipPollStop = null;
  }
}

function clearClip() {
  stopClipPoll();
  if (!clip) return;
  const current = clip;
  clip = null;
  try { current.player.pause(); } catch (e) {}
  try {
    if (!current.player.respondsToSelector_ || current.player.respondsToSelector_("removeAllItems")) {
      if (typeof current.player.removeAllItems === "function") current.player.removeAllItems();
    }
  } catch (e) {}
  try {
    if (!current.player.respondsToSelector_ || current.player.respondsToSelector_("replaceCurrentItemWithPlayerItem:")) {
      if (typeof current.player.replaceCurrentItemWithPlayerItem_ === "function") {
        current.player.replaceCurrentItemWithPlayerItem_(null);
      }
    }
  } catch (e) {}
  try { current.box.removeFromSuperview(); } catch (e) {}
  restoreAudioSession();
}

function insertClipView(host, drift, box) {
  const parent = (drift && typeof drift.superview === "function" && drift.superview()) || host;
  if (!parent) return false;
  try { parent.insertSubview_aboveSubview_(box, drift); } catch (e) {}
  let attached = false;
  try { attached = !!box.superview(); } catch (e) {}
  if (!attached) {
    try { parent.call("insertSubview:atIndex:", box, 1); } catch (e) {}
    try { attached = !!box.superview(); } catch (e) {}
  }
  return attached;
}

function playClip(kind) {
  const host = coverSheet();
  const drift = driftOverlay();
  if (!drift) return false;                 // DriftLive is not active
  if (!manifest || !manifest._clips || !manifest._clips[kind]) return false;
  if (!ensureClipStaged(kind)) return false;
  if (!cls("AVQueuePlayer") || !cls("AVPlayerLayer")) {
    say("clips", "AVFoundation is not available in SpringBoard");
    return false;
  }
  clearClip();
  const rel = manifest._clips[kind];
  let player = null, box = null;
  try {
    const url = cls("NSURL").fileURLWithPath_(CACHE_BASE + "/" + rel);
    const item = cls("AVPlayerItem").playerItemWithURL_(url);
    player = cls("AVQueuePlayer").alloc().init();
    player.setMuted_(true);
    try { player.setPreventsDisplaySleepDuringVideoPlayback_(false); } catch (e) {}
    try {
      if (!player.respondsToSelector_ || player.respondsToSelector_("setAutomaticallyWaitsToMinimizeStalling:")) {
        if (typeof player.setAutomaticallyWaitsToMinimizeStalling_ === "function") {
          player.setAutomaticallyWaitsToMinimizeStalling_(false);
        }
      }
    } catch (e) {}
    try {
      if (!player.respondsToSelector_ || player.respondsToSelector_("setAllowsExternalPlayback:")) {
        if (typeof player.setAllowsExternalPlayback_ === "function") {
          player.setAllowsExternalPlayback_(false);
        }
      }
    } catch (e) {}
    try { player.call("insertItem:afterItem:", item, null); } catch (e) {}
    whenGone(player, "pause", 0);

    const parent = (drift && typeof drift.superview === "function" && drift.superview()) || host;
    const frame = overlayFrame(parent);
    const bounds = [0, 0, frame[2], frame[3]];
    box = cls("UIView").alloc().init();
    box.setFrame_(frame);
    setFixedMask(box);
    box.setTag_(TAG);
    box.setUserInteractionEnabled_(false);
    try { box.setBackgroundColor_(cls("UIColor").blackColor()); } catch (e) {}
    const layer = cls("AVPlayerLayer").alloc().init();
    layer.setPlayer_(player);
    layer.setFrame_(bounds);
    layer.setVideoGravity_(GRAVITY[String(manifest.fill || "fill").toLowerCase()] || GRAVITY.fill);
    box.layer().addSublayer_(layer);
    // Avoid flashing a solid black rectangle while frame 0 decodes if
    // AVPlayerLayer reports isReadyForDisplay.
    let awaitingFirstFrame = false;
    try {
      if (typeof layer.isReadyForDisplay === "function" &&
          (!layer.respondsToSelector_ || layer.respondsToSelector_("isReadyForDisplay")) &&
          !layer.isReadyForDisplay()) {
        box.setHidden_(true);
        awaitingFirstFrame = true;
      }
    } catch (e) {}
    // Keep full-bleed square corners so the stock wallpaper behind never peeks
    // through the four corners during lock/unlock transitions or screenshots.
    box.setClipsToBounds_(true);
    whenGone(box, "setHidden:", 1);
    if (!insertClipView(host, drift, box)) {
      try { box.removeFromSuperview(); } catch (e) {}
      try { player.pause(); } catch (e) {}
      return false;
    }
    clip = {
      kind: kind, box: box, layer: layer, player: player,
      startedAt: Date.now(), played: false, duration: 0,
      awaitingFirstFrame: awaitingFirstFrame
    };
    mixAudioSession();
    try { player.play(); } catch (e) {}
    startClipPoll();
    say("clips", "playing " + kind + " " + rel);
    return true;
  } catch (e) {
    try { if (player) player.pause(); } catch (e2) {}
    try { if (box) box.removeFromSuperview(); } catch (e2) {}
    restoreAudioSession();
    say("clips", "failed: " + e);
    return false;
  }
}

function pollClip() {
  if (!clip) { stopClipPoll(); return; }
  const elapsed = Date.now() - clip.startedAt;
  if (clip.awaitingFirstFrame) {
    let ready = elapsed >= 250;
    if (!ready && clip.layer && typeof clip.layer.isReadyForDisplay === "function") {
      try { ready = !!clip.layer.isReadyForDisplay(); } catch (e) { ready = true; }
    }
    if (ready) {
      clip.awaitingFirstFrame = false;
      try { clip.box.setHidden_(false); } catch (e) {}
    }
  }
  let done = false;
  let rate = 0;
  try { if (typeof clip.player.rate === "function") rate = Number(clip.player.rate()) || 0; } catch (e) {}
  if (rate > 0) clip.played = true;
  try {
    const item = clip.player.currentItem ? clip.player.currentItem() : null;
    if (item) {
      const duration = timeSeconds(item.duration ? item.duration() : null);
      if (duration > 0) clip.duration = duration;
      const status = item.status ? Number(item.status()) || 0 : 0;
      if (status === 2 && elapsed > 250) done = true;
    }
  } catch (e) {}
  try {
    const current = timeSeconds(clip.player.currentTime ? clip.player.currentTime() : null);
    if (clip.duration > 0 && current >= clip.duration - 0.04) done = true;
  } catch (e) {}
  if (clip.played && rate <= 0 && elapsed > 120) done = true;
  if (clip.duration > 0 && elapsed > clip.duration * 1000 + 1000) done = true;
  if (elapsed > 15000) done = true;
  if (done) clearClip();
}

function triggerClip(kind) {
  if (!manifest || !manifest._clips || !manifest._clips[kind]) return;
  // DriftLive is not active (no overlay): do nothing and queue nothing.
  if (!driftOverlay()) { pending = null; return; }
  if (playClip(kind)) { pending = null; return; }
  pending = { kind: kind, at: Date.now() };
}

function retryPending() {
  if (!pending) return;
  if (Date.now() - pending.at > 2500) { pending = null; return; }
  if (!driftOverlay()) return;
  if (playClip(pending.kind)) pending = null;
}

// ---------------- cover-sheet transitions + tick fallback ----------------
function sync() {
  if (!on) return;
  retryPending();
  const state = lockState();
  const prev = lastState;
  lastState = { locked: state.locked, leaving: state.leaving };
  if (!prev) return;
  const prevLocked = prev.locked && !prev.leaving;
  if (state.locked && state.leaving) {
    if (prevLocked && !leaveHandled) {
      leaveHandled = true;
      triggerClip("unlock");
    }
    return;
  }
  if (!state.locked) {
    if (prev.locked && !leaveHandled) triggerClip("unlock");
    leaveHandled = false;
    return;
  }
  // Locked and settled.
  if (!prev.locked && !leaveHandled) triggerClip("lock");
  leaveHandled = false;
}

function watchCoverSheet() {
  const manager = "SBCoverSheetPresentationManager";
  const events = [
    "coverSheetSlidingViewControllerUserDismissGestureBegan:",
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
    try { sync(); } catch (e) {}
    return result;
  }
  for (const sel of events) {
    try { hook(manager, sel, changed); } catch (e) {}
  }
  for (const sel of ["viewWillAppear:", "viewWillDisappear:"]) {
    try { hook("CSCoverSheetViewController", sel, changed); } catch (e) {}
  }
  for (const sel of ["_lockStateChanged", "lockScreenViewControllerDidPresent", "lockScreenViewControllerDidDismiss"]) {
    try { hook("SBLockScreenManager", sel, changed); } catch (e) {}
  }
}
watchCoverSheet();

function tick() {
  if (!on) return;
  try {
    if (!screenIsOn()) {
      if (clip) pollClip();
      return;
    }
    if (!container) {
      if (Date.now() < nextScan) return;
      container = findContainer();
      if (!container) {
        nextScan = Date.now() + 3000;
        if (currentRaw) { currentRaw = ""; manifestStamp = ""; manifest = null; clearClip(); pending = null; }
        return;
      }
    }
    const manifestPath = container + "/" + MANIFEST_REL;
    const stamp = fileStamp(manifestPath);
    if (stamp === "") {
      manifestStamp = "";
      if (currentRaw) {
        currentRaw = "";
        manifest = null;
        clearClip();
        pending = null;
      }
      sync();
      if (clip) pollClip();
      return;
    }
    if (stamp === null || stamp !== manifestStamp || !currentRaw || retryAt > 0) {
      const raw = readLocalText(manifestPath);
      if (raw === null) {
        manifestStamp = "";
        if (currentRaw) {
          currentRaw = "";
          manifest = null;
          clearClip();
          pending = null;
        }
        sync();
        if (clip) pollClip();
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
    sync();
    if (clip) pollClip();
  } catch (e) {
    say("tick", "failed: " + e);
  }
}

log("DriftClips 1.2.0: start on", device.model, "iOS", device.system);
tick();
every(1, tick);
onSwitch(state => {
  on = !!state;
  coverSheetRef = null;
  coverSheetMethods = null;
  lockScreenRef = null;
  lockScreenMethods = null;
  manifestStamp = "";
  retryAt = 0;
  nextScan = 0;
  if (on) {
    container = null;
    currentRaw = "";
    manifest = null;
    lastState = null;
    leaveHandled = false;
    pending = null;
    tick();
  } else {
    clearClip();
    pending = null;
    manifest = null;
    currentRaw = "";
    lastState = null;
    leaveHandled = false;
  }
});
