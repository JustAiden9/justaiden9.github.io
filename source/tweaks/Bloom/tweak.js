// Shared geometry for Core Animation and the web preview. Each path starts
// near the camera and travels along one half of the display.
function lightPaths(w, h, radius, notch, style, weight) {
  const m = w / 2, output = [];
  for (const sign of [-1, 1]) {
    const x = d => m + sign * d;
    for (let i = 0; i < (style === "Echo" ? 3 : 1); i++) {
      const pad = 3 + weight / 2 + i * 7;
      const r = Math.max(4, radius - pad), edge = m - pad;
      const d = notch ? Math.min(84, m * 0.46) : 0;
      const path = notch
        ? [[m, 34 + pad], [x(d-20), 34 + pad],
           [x(d+6), 34+pad, x(d-8), pad, x(d+11), pad]]
        : [[m,pad]];
      const a = edge - r;
      path.push([x(a),pad], [x(edge-.448*r),pad,x(edge),pad+.448*r,x(edge),pad+r],
        [x(edge),h-pad-r], [x(edge),h-pad-.448*r,x(edge-.448*r),h-pad,x(a),h-pad], [m,h-pad]);
      const pulse = style === "Pulse";
      output.push({path, times:[0,.015+i*.075,.19+i*.075,.53+i*.075,.81+i*.075,1],
        opacity:pulse ? [0,.05,1,.77,.29,0] : [0,0,1,1,.84,0],
        start:pulse ? null : [0,0,0,.13,.79,1],
        end:pulse ? null : [0,0,.23,.88,1,1],
        width:weight*(1-i*.19), strength:1-i*.24});
    }
  }
  return output;
}

function installBloom() {
  let windowRef, current, generation = 0, previous = -Infinity;
  let test = !!pref("preview"), running = true;
  const visited = new Map();
  const supports = (obj, name) => obj && obj.call("respondsToSelector:", name);
  const read = (obj, key) => supports(obj,key) ? obj.call(key) : null;
  const limit = (key, fallback, low, high) =>
    Math.min(high, Math.max(low, Number(pref(key)) || fallback));
  function dismiss() {
    if (windowRef) windowRef.setHidden_(true);
    if (current) current.removeFromSuperview();
    current = null;
  }
  function panel() {
    const app = cls("UIApplication").sharedApplication();
    const scene = read(app,"embeddedDisplayWindowScene") ||
      read(read(app,"windowSceneManager"),"embeddedDisplayWindowScene");
    if (!scene) throw Error("No display scene");
    if (!windowRef) {
      const win = cls("UIWindow").alloc().initWithWindowScene_(scene);
      win.setUserInteractionEnabled_(false);
      win.setBackgroundColor_(cls("UIColor").clearColor());
      win.setWindowLevel_(100000);
      whenGone(win,"setHidden:",1);
      windowRef = win;
    }
    windowRef.setFrame_(scene.coordinateSpace().bounds());
    return windowRef;
  }
  function illuminate(locked, token) {
    dismiss();
    const win = panel(), rect = win.bounds();
    const w = rect[2], h = rect[3], screen = win.windowScene().screen();
    const radius = Number(read(screen,"_displayCornerRadius")) || (w < 500 ? 46 : 22);
    const inset = win.safeAreaInsets()[0];
    const notch = h > w && w < 500 && ((inset >= 40 && inset < 55) ||
      (!inset && /^iPhone1[1-4],/.test(device.model)));
    const seconds = limit("seconds",2.2,1,4), count = Math.round(limit("passes",1,1,3));
    const colors = {Ice:"63EAFF",Orchid:"D08BFF",Citrus:"FFCF45",Custom:pref("custom")};
    const hex = String(colors[pref("tone")] || "").trim().replace(/^#/,"");
    const code = parseInt(/^[\da-f]{6}$/i.test(hex) ? hex : "63EAFF",16);
    const tint = cls("UIColor").colorWithRed_green_blue_alpha_(
      (code >> 16)/255, ((code >> 8)&255)/255, (code&255)/255, 1);
    const root = cls("UIView").alloc().initWithFrame_(rect);
    current = root;
    root.setUserInteractionEnabled_(false);
    function animate(layer, property, times, values, repeats) {
      const motion = cls("CAKeyframeAnimation").animationWithKeyPath_(property);
      motion.setDuration_(repeats ? seconds : seconds * count);
      motion.setRepeatCount_(repeats ? count : 1);
      motion.setKeyTimes_(times);
      motion.setValues_(values);
      layer.addAnimation_forKey_(motion, property);
    }
    if (locked && pref("dim")) {
      const shade = cls("UIView").alloc().initWithFrame_(rect);
      shade.setBackgroundColor_(cls("UIColor").blackColor());
      shade.layer().setOpacity_(0);
      root.addSubview_(shade);
      animate(shade.layer(),"opacity",[0,.06,.83,1],[0,.94,.94,0],false);
    }
    const paths = lightPaths(w,h,radius,notch,pref("style"),limit("weight",2,1,5));
    for (const p of paths) {
      const curve = cls("UIBezierPath").bezierPath();
      curve.moveToPoint_(p.path[0]);
      for (const points of p.path.slice(1)) {
        if (points.length === 2) curve.addLineToPoint_(points);
        else curve.addCurveToPoint_controlPoint1_controlPoint2_(points.slice(4),points.slice(0,2),points.slice(2,4));
      }
      const line = cls("CAShapeLayer").layer();
      line.setFrame_(rect);
      line.setPath_(curve.CGPath());
      line.setFillColor_(null);
      line.setStrokeColor_(tint.CGColor());
      line.setLineWidth_(p.width);
      line.setLineCap_("round");
      line.setShadowColor_(tint.CGColor());
      line.setShadowOffset_([0,0]);
      line.setShadowRadius_(5);
      line.setShadowOpacity_(.95);
      line.setOpacity_(0);
      root.layer().addSublayer_(line);
      animate(line,"opacity",p.times,p.opacity.map(v=>v*p.strength),true);
      if (p.start) {
        animate(line,"strokeStart",p.times,p.start,true);
        animate(line,"strokeEnd",p.times,p.end,true);
      }
    }
    win.addSubview_(root);
    win.setHidden_(false);
    after(seconds*count+.15, () => { if (generation === token) dismiss(); });
  }
  function queue(source, delay) {
    const token = ++generation;
    after(delay, () => {
      if (!running || token !== generation) return;
      try {
        const manager = read(cls("SBLockScreenManager"),"sharedInstanceForMainDisplay");
        illuminate(!!read(manager,"isUILocked"), token);
        if (pref("debug") || source === "test") log("Bloom played",source);
      } catch (e) { log("Bloom display error", String(e)); dismiss(); }
    });
  }
  function receive(request, source) {
    if (!running || !request) return;
    const now = Date.now();
    const stamp = Number(read(read(request,"timestamp"),"timeIntervalSince1970"));
    if (stamp && now - stamp*1000 > 10000) return;
    const id = read(request,"notificationIdentifier");
    for (const [key,time] of visited) if (now-time > 10000) visited.delete(key);
    if (id && visited.has(String(id))) return;
    if (id) visited.set(String(id),now);
    if (now-previous < 600) return;
    previous = now;
    queue(source,source === "list" ? .28 : .045);
  }
  function listen(name, method, source) {
    return hook(name,method,(_self,original,request) => {
      const result = original(request);
      try { receive(request,source); } catch(e) { log("Bloom event error",String(e)); }
      return result;
    });
  }
  const banner = listen("SBNotificationBannerDestination","postNotificationRequest:","banner");
  const list = listen("NCNotificationStructuredListViewController","insertNotificationRequest:","list");
  log("Bloom • banner",banner,"list",list);
  onPrefs(() => {
    const next = !!pref("preview");
    if (running && next !== test) queue("test",.08);
    test = next;
  });
  onSwitch(on => {
    running = !!on;
    if (!running) { generation++; dismiss(); visited.clear(); previous = -Infinity; }
  });
}
if (typeof hook === "function") installBloom();
