const fs = require("node:fs"), assert = require("node:assert/strict");
const vm = require("node:vm"), crypto = require("node:crypto");
const [entry] = require("./repo.json").packages;
const file = fs.readFileSync(entry.file);
assert.equal(crypto.createHash("sha256").update(file).digest("hex"),entry.sha256);
const pkg = JSON.parse(file);
assert.equal(pkg.script,fs.readFileSync("source/tweaks/Bloom/tweak.js","utf8"));
const settings = Object.fromEntries(pkg.prefs.map(p=>[p.key,p.default]));
assert.equal(settings.style,"Bloom");
assert.equal(settings.tone,"App Icon");

let time=100000, toggle, change, plays=0, hidden=true, originals=0;
let lockedState=false, screenOnState=true, winInteractive=false, secured=false;
let clippedRoot=false, lastDelay=0, dismissHandler=null, mockIconB64=null;
let sublayerCount=0, islandPillFrames=[];
const hooks=[], timers=[], errors=[], anims=[], events=[], rgbColors=[];
const stub = new Proxy({}, {get:(_,k)=> (...args)=>{
  if(k==="call") {
    const sel = args[0];
    if(sel==="respondsToSelector:") return true;
    if(sel==="_displayCornerRadius") return 47;
    if(sel==="isVisible" || sel==="isUILocked" || sel==="isLockScreenVisible") return lockedState;
    if(sel==="isDismissGestureActive" || sel==="dismissingCoverSheet") return false;
    if(sel==="screenIsOn") return screenOnState;
    if(sel==="CGImage") return mockIconB64 ? 0x1234 : null;
    if(sel==="extent") return [0,0,60,60];
    if(sel==="mutableBytes") return 0x5678;
    if(sel==="colorSpace") return 0x9abc;
    if(sel==="pui_averageColor" || sel==="sbf_averageColor" || sel==="averageColor") return null;
    if(sel==="_applicationIconImageForBundleIdentifier:format:scale:") return mockIconB64 ? stub : null;
    return stub;
  }
  if(k==="bounds") return [0,0,390,844];
  if(k==="safeAreaInsets") return [47,0,34,0];
  if(k==="_setSecure_") { secured=!!args[0]; return stub; }
  if(k==="setClipsToBounds_") { clippedRoot=!!args[0]; return stub; }
  if(k==="setUserInteractionEnabled_") { winInteractive=!!args[0]; return stub; }
  if(k==="setHidden_") { hidden=args[0]; if(!hidden) { plays++; events.push("show"); } else events.push("hide"); }
  if(k==="addSubview_") events.push("addSubview");
  if(k==="addSublayer_") { sublayerCount++; return stub; }
  if(k==="setFrame_") { if (Array.isArray(args[0]) && args[0][2] === 124 && args[0][3] === 35) islandPillFrames.push(args[0]); return stub; }
  if(k==="addTarget_action_forControlEvents_") { events.push("tapTarget:"+args[1]); return stub; }
  if(k==="base64EncodedStringWithOptions_") return mockIconB64;
  if(k==="colorWithRed_green_blue_alpha_") { rgbColors.push(args.slice(0,3)); return stub; }
  if(k==="animationWithKeyPath_") { const rec={keyPath:args[0],removed:true,fillMode:null}; anims.push(rec);
    return new Proxy({}, {get:(__,ak)=>(...a)=>{
      if(ak==="setRemovedOnCompletion_") rec.removed=a[0];
      if(ak==="setFillMode_") rec.fillMode=a[0];
      return stub;
    }});
  }
  if(k==="addAnimation_forKey_") events.push("addAnimation");
  return stub;
}});
const env={
  cls:()=>stub, device:{model:"iPhone14,7"}, whenGone(){},
  newClass:(name,sup,methods)=>{ dismissHandler=methods["bl_dismiss:"][1]; return stub; },
  hook:(c,s,f)=>!!hooks.push(f), onSwitch:f=>toggle=f,onPrefs:f=>change=f,
  pref:k=>settings[k],Date:{now:()=>time},after:(d,f)=>{ lastDelay=d; timers.push(f); },
  log:(...args)=>{if(args.join(" ").includes("error")) errors.push(args)}
};
vm.runInNewContext(pkg.script,env);

// ---- OG Border animations (Pulse, Outline, Symmetric, Contrary + legacy aliases) ----
const expectedBorderCounts = { Pulse: 1, Outline: 1, Symmetric: 2, Contrary: 2, Trace: 2, Echo: 2 };
for(const style of Object.keys(expectedBorderCounts)){
  for(const [w,h] of [[390,844],[430,932],[844,390]]){
    for(const wide of [false, true]){
      const paths=env.lightPaths(w,h,47,w===390,style,2.5,wide);
      assert.equal(paths.length,expectedBorderCounts[style],`${style} path count`);
      for(const path of paths){
        assert.ok(path.times.every((t,i,a)=>i===0 || t>a[i-1]),`${style} times strictly increasing`);
        assert.equal(path.times[0],0);
        assert.equal(path.times.at(-1),1);
        assert.equal(path.opacity[0],0);
        assert.equal(path.opacity.at(-1),0);
        if(path.start){
          assert.equal(path.start.length,path.times.length);
          assert.equal(path.end.length,path.times.length);
          for(let i=0;i<path.start.length;i++){
            assert.ok(path.start[i]>=0 && path.start[i]<=1);
            assert.ok(path.end[i]>=0 && path.end[i]<=1);
            assert.ok(path.end[i]>=path.start[i]);
          }
        }
        for(const segment of path.path)
          segment.forEach((v,i)=>assert.ok(v>=0 && v<=(i%2?h:w),`${style} out of bounds: ${v}`));
      }
      // Contrary arcs must stay exactly 180° (0.25 of 2-lap path) apart at every keyframe.
      if(style==="Contrary" || style==="Echo"){
        for(let i=0;i<paths[0].start.length;i++){
          assert.ok(Math.abs((paths[1].start[i]-paths[0].start[i]) - 0.25) < 1e-9);
          assert.ok(Math.abs((paths[1].end[i]-paths[0].end[i]) - 0.25) < 1e-9);
        }
      }
      // Symmetric must fill 100% of the perimeter before retracting from notch center.
      if(style==="Symmetric" || style==="Trace"){
        assert.ok(paths[0].end.includes(1) && paths[0].start[2] === 0);
        assert.equal(paths[0].start.at(-1), 1);
      }
    }
  }
}

function receive(index,id,age=0,bundleId="com.apple.MobileSMS"){
  const request={call(key){
    if(key==="respondsToSelector:") return true;
    if(key==="timestamp") return {call:s=>s==="respondsToSelector:"?true:time/1000-age};
    if(key==="sectionIdentifier") return bundleId;
    if(key==="content" || key==="bulletin") return null;
    return id;
  }};
  assert.equal(hooks[index](null,r=>{assert.equal(r,request);originals++;return 42},request),42);
}
receive(0,"A"); receive(1,"A"); receive(1,"B"); receive(1,"old",30);
assert.equal(timers.length,1);
timers.shift()(); assert.equal(plays,1); assert.equal(secured,true); assert.equal(clippedRoot,true);
time+=1000; receive(1,"A"); receive(1,"C");
assert.equal(timers.length,2);
timers.pop()(); timers.shift()(); assert.equal(hidden,false);
toggle(false); assert.equal(hidden,true); timers.shift()();
toggle(true); settings.preview=true; change(); timers.shift()();
assert.equal(plays,3); timers.shift()(); assert.equal(hidden,true);
assert.equal(originals,6); assert.deepEqual(errors,[]);
console.log("Package, border geometry, event forwarding, coalescing, preview and cleanup passed.");

// ---- Camera effects (Bloom OG notch wave, Blossom, Halo) ----
for (const style of ["Bloom","Blossom","Halo"]) {
  for (const camera of ["Island","Notch","Flat"]) {
    for (const wide of [false, true]) {
      const parts=env.cameraArt(390,camera,style,2.5,wide);
      assert.equal(parts.length,{Bloom:24,Blossom:12,Halo:4}[style]);
      const { nh } = env.notchMetrics(390, camera, wide);
      for(let pi=0; pi<parts.length; pi++) {
        const part = parts[pi];
        assert.ok(part.times.every((t,i,a)=>!i || t>a[i-1]),`${style}/${camera} times monotonic`);
        assert.equal(part.times[0],0);
        assert.equal(part.times.at(-1),1);
        for (const values of Object.values(part.tracks)){
          assert.equal(values.length,part.times.length);
          assert.ok(values.every(Number.isFinite));
        }
        assert.equal(part.tracks.opacity[0],0);
        assert.equal(part.tracks.opacity.at(-1),0);
        if (style === "Bloom") {
          // Starts at center beneath notch, sweeps outward past notch corner into ear,
          // and dissipates UP past the top bezel (final y < 0).
          assert.equal(part.tracks["position.x"][0], 195);
          assert.ok(Math.abs(part.tracks["position.x"].at(-1) - 195) > nh, "Bloom sweeps past notch corner into ear");
          assert.ok(part.tracks["position.y"].at(-1) < 0, "Bloom dissipates up past the top bezel");
          // Mirror symmetry: even/odd pairs are exact left/right reflections.
          if (pi % 2 === 1) {
            const left = parts[pi - 1];
            assert.deepEqual(part.times, left.times);
            assert.deepEqual(part.tracks["position.y"], left.tracks["position.y"]);
            assert.deepEqual(part.tracks.opacity, left.tracks.opacity);
            for (let k = 0; k < part.times.length; k++) {
              assert.ok(Math.abs((part.tracks["position.x"][k] + left.tracks["position.x"][k]) - 390) < 1e-9);
            }
          }
        }
      }
    }
    anims.length=0; events.length=0; islandPillFrames.length=0;
    Object.assign(settings,{style,camera,preview:!settings.preview});
    change(); timers.shift()(); assert.equal(hidden,false);
    assert.ok(anims.length > 0);
    assert.ok(anims.every(a => a.removed === false && a.fillMode === "both"));
    const showIdx=events.lastIndexOf("show"), attachIdx=events.lastIndexOf("addSubview");
    assert.ok(showIdx >= 0 && attachIdx === showIdx + 1);
    assert.ok(events.lastIndexOf("addAnimation") < showIdx);
    if (style === "Bloom" && camera === "Island") {
      assert.equal(islandPillFrames.length, 1, "Dynamic Island occluder added for Island Bloom");
    } else {
      assert.equal(islandPillFrames.length, 0);
    }
    timers.shift()(); assert.equal(hidden,true);
  }
}

// Verify all border styles run end-to-end through illuminate() without error.
for (const style of ["Pulse","Outline","Symmetric","Contrary","Trace","Echo"]) {
  anims.length=0; events.length=0;
  Object.assign(settings,{style,camera:"Notch",preview:!settings.preview});
  change(); timers.shift()(); assert.equal(hidden,false);
  assert.ok(anims.length > 0);
  assert.ok(anims.every(a => a.removed === false && a.fillMode === "both"));
  timers.shift()(); assert.equal(hidden,true);
}
settings.style = "Bloom"; settings.camera = "Auto";
assert.deepEqual(errors,[]);
console.log("Camera effects, OG border styles and layout variants passed.");

// ---- App Icon color matching tests ----
assert.equal(env.boostAppColor(0.5, 0.5, 0.5), null);
assert.equal(env.boostAppColor(0.05, 0.05, 0.05), null);
assert.equal(env.boostAppColor(0.95, 0.95, 0.95), null);
const redBoost = env.boostAppColor(0.95, 0.1, 0.1);
assert.ok((redBoost >> 16) > 200 && ((redBoost >> 8) & 255) < 120);
// Dominant pixel extraction on a 2x2 white+red grid ignores white background.
const whiteRed = Buffer.from([255,255,255,255, 255,255,255,255, 250,20,20,255, 240,15,15,255]);
const domRed = env.dominantRgbFromBytes(env.decodeBase64(whiteRed.toString("base64")));
assert.ok((domRed >> 16) > 210 && ((domRed >> 8) & 255) < 110);
assert.equal(env.paletteAppColor("com.apple.MobileSMS"), 0x30D158);
assert.equal(env.paletteAppColor("com.google.ios.youtube"), 0xFF2828);
assert.equal(env.paletteAppColor("com.airbnb.app"), 0xFF5A5F);
assert.equal(env.hashAppColor("com.example.demo"), env.hashAppColor("com.example.demo"));

// Live App Icon mode: palette lookup, live CoreImage icon sampling, and test cycling.
settings.tone = "App Icon";
rgbColors.length = 0;
time += 2000; receive(0, "msg1", 0, "com.apple.MobileSMS");
timers.shift()();
const smsRgb = rgbColors[0];
assert.ok(smsRgb[1] > smsRgb[0] && smsRgb[1] > smsRgb[2], "Messages resolves green");
timers.shift()(); assert.equal(hidden, true);

// Simulated CoreImage 6x6 purple icon overrides palette/hash for an unknown app.
const purpleGrid = Buffer.alloc(6 * 6 * 4);
for (let i = 0; i < 36; i++) { purpleGrid[i*4]=145; purpleGrid[i*4+1]=40; purpleGrid[i*4+2]=245; purpleGrid[i*4+3]=255; }
mockIconB64 = purpleGrid.toString("base64");
rgbColors.length = 0;
time += 2000; receive(0, "cust1", 0, "com.example.purpleapp");
timers.shift()();
const purpRgb = rgbColors[0];
assert.ok(purpRgb[2] > 0.8 && purpRgb[0] > 0.45 && purpRgb[1] < 0.45, "CoreImage extracts custom icon color");
timers.shift()(); assert.equal(hidden, true);
mockIconB64 = null;

// Test flip with App Icon cycles through distinct sample app colors.
const seenTestColors = new Set();
for (let i = 0; i < 3; i++) {
  rgbColors.length = 0;
  settings.preview = !settings.preview; change();
  timers.shift()();
  seenTestColors.add(rgbColors[0].map(c => Math.round(c * 255)).join(","));
  timers.shift()();
}
assert.equal(seenTestColors.size, 3, "test flips cycle distinct app colors");

// ---- Black lock screen (dim) tests ----
settings.dim = true;
// Unlocked: dim stays off and window stays non-interactive.
lockedState = false; screenOnState = true; events.length = 0;
time += 2000; receive(0, "unlk1", 0, "com.apple.MobileSMS");
timers.shift()();
assert.equal(hidden, false);
assert.equal(winInteractive, false);
assert.ok(!events.includes("tapTarget:bl_dismiss:"));
timers.shift()(); assert.equal(hidden, true);

// Locked: fast 0.02s start, solid black curtain with tap-to-dismiss, holds past animation until sleep/unlock/tap.
lockedState = true; screenOnState = true; events.length = 0;
time += 2000; receive(1, "lk1", 0, "com.google.ios.youtube");
assert.equal(lastDelay, 0.02, "locked blackout skips 0.28s list delay");
timers.shift()();
assert.equal(hidden, false);
assert.equal(winInteractive, true);
assert.ok(events.includes("tapTarget:bl_dismiss:"));
// Watch tick while still locked & screen on keeps black screen active.
time += 250; timers.shift()();
assert.equal(hidden, false);
// Back-to-back locked notification swaps cleanly without hiding window.
events.length = 0;
time += 1000; receive(1, "lk2", 0, "com.apple.mobilemail");
timers.shift()();
assert.ok(!events.includes("hide"), "no Lock Screen flash between back-to-back blackout alerts");
assert.equal(hidden, false);
// Tap anywhere immediately dismisses blackout and restores pass-through.
dismissHandler();
assert.equal(hidden, true);
assert.equal(winInteractive, false);

// Screen turning off automatically clears blackout so next wake is normal.
timers.length = 0;
time += 2000; receive(1, "lk3", 0, "com.apple.MobileSMS");
timers.shift()(); assert.equal(hidden, false);
screenOnState = false;
time += 250; timers.shift()();
assert.equal(hidden, true);
assert.equal(winInteractive, false);

// Unlocking automatically clears blackout.
screenOnState = true; timers.length = 0;
time += 2000; receive(1, "lk4", 0, "com.apple.MobileSMS");
timers.shift()(); assert.equal(hidden, false);
lockedState = false;
time += 250; timers.shift()();
assert.equal(hidden, true);

assert.deepEqual(errors,[]);
console.log("App Icon color matching and Black lock screen passed.");
