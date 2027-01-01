const fs = require("node:fs"), assert = require("node:assert/strict");
const vm = require("node:vm"), crypto = require("node:crypto");
const [entry] = require("./repo.json").packages;
const file = fs.readFileSync(entry.file);
assert.equal(crypto.createHash("sha256").update(file).digest("hex"),entry.sha256);
const pkg = JSON.parse(file);
assert.equal(pkg.script,fs.readFileSync("source/tweaks/Bloom/tweak.js","utf8"));
const settings = Object.fromEntries(pkg.prefs.map(p=>[p.key,p.default]));
let time=100000, toggle, change, plays=0, hidden=true, originals=0;
const hooks=[], timers=[], errors=[], anims=[], events=[];
const stub = new Proxy({}, {get:(_,k)=> (...args)=>{
  if(k==="call") return args[0]==="respondsToSelector:" ? true : args[0]==="_displayCornerRadius" ? 47 : stub;
  if(k==="bounds") return [0,0,390,844];
  if(k==="safeAreaInsets") return [47,0,34,0];
  if(k==="setHidden_") { hidden=args[0]; if(!hidden) { plays++; events.push("show"); } }
  if(k==="addSubview_") events.push("addSubview");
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
  hook:(c,s,f)=>!!hooks.push(f), onSwitch:f=>toggle=f,onPrefs:f=>change=f,
  pref:k=>settings[k],Date:{now:()=>time},after:(d,f)=>timers.push(f),
  log:(...args)=>{if(args.join(" ").includes("error")) errors.push(args)}
};
vm.runInNewContext(pkg.script,env);
for(const style of ["Trace","Echo","Pulse"]){
  for(const [w,h] of [[390,844],[430,932],[844,390]]){
    const paths=env.lightPaths(w,h,47,w===390,style,2);
    assert.equal(paths.length,style==="Echo"?6:2);
    for(const path of paths){
      assert.ok(path.times.every((t,i,a)=>i===0 || t>a[i-1]));
      for(const segment of path.path)
        segment.forEach((v,i)=>assert.ok(v>=0 && v<=(i%2?h:w)));
    }
  }
}
function receive(index,id,age=0){
  const request={call(key){
    if(key==="respondsToSelector:") return true;
    if(key==="timestamp") return {call:s=>s==="respondsToSelector:"?true:time/1000-age};
    return id;
  }};
  assert.equal(hooks[index](null,r=>{assert.equal(r,request);originals++;return 42},request),42);
}
receive(0,"A"); receive(1,"A"); receive(1,"B"); receive(1,"old",30);
assert.equal(timers.length,1);
timers.shift()(); assert.equal(plays,1);
time+=1000; receive(1,"A"); receive(1,"C");
assert.equal(timers.length,2);
timers.pop()(); timers.shift()(); assert.equal(hidden,false);
toggle(false); assert.equal(hidden,true); timers.shift()();
toggle(true); settings.preview=true; change(); timers.shift()();
assert.equal(plays,3); timers.shift()(); assert.equal(hidden,true);
assert.equal(originals,6); assert.deepEqual(errors,[]);
console.log("Package, geometry, event forwarding, coalescing, preview and cleanup passed.");
assert.equal(settings.style,"Bloom");
for (const style of ["Bloom","Blossom","Halo"]) {
  for (const camera of ["Island","Notch","Flat"]) {
    const parts=env.cameraArt(390,camera,style,2);
    assert.equal(parts.length,{Bloom:20,Blossom:12,Halo:4}[style]);
    for(const part of parts) {
      assert.ok(part.times.every((t,i,a)=>!i || t>a[i-1]));
      assert.equal(part.times.at(-1),1);
      for (const values of Object.values(part.tracks)){
        assert.equal(values.length,part.times.length);
        assert.ok(values.every(Number.isFinite));
      }
      assert.equal(part.tracks.opacity.at(-1),0);
    }
    anims.length=0; events.length=0;
    Object.assign(settings,{style,camera,preview:!settings.preview});
    change(); timers.shift()(); assert.equal(hidden,false);
    assert.ok(anims.length > 0);
    assert.ok(anims.every(a => a.removed === false && a.fillMode === "both"));
    const showIdx=events.lastIndexOf("show"), attachIdx=events.lastIndexOf("addSubview");
    assert.ok(showIdx >= 0 && attachIdx === showIdx + 1);
    assert.ok(events.lastIndexOf("addAnimation") < showIdx);
    timers.shift()(); assert.equal(hidden,true);
  }
}
assert.deepEqual(errors,[]);
console.log("Camera effects and layout variants passed.");
