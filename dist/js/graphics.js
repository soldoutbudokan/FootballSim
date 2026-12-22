// Following racer2: physical-pixel budgets, warmup, sustained-load sampling.
// The simulation always runs at 120 Hz, independently of these visual budgets.
//   shadow: sun shadow-map size (0 = no shadow maps; contact shadows only)
//   props:  environment detail level 0..3 (trees, small sideline props, turf detail)
//   grass:  grass tufts around the camera (0 = none)
//   detail: small animated details (goal-post ribbons) and athlete detail
//   hero:   yards from the camera inside which the nearest few athletes are
//           drawn from finer close-up bodies (0 = never)
//   post:   the post-processing pipeline (env/post.js), or null to draw
//           straight to the canvas. When set, the scene is rendered in HDR and
//           tone mapped, graded, vignetted and dithered in one composite pass;
//           the fields below add passes on top of that:
//             msaa:  samples of the HDR scene target
//             bloom: levels of the bloom pyramid (0 = none)
//             ao:    ambient-occlusion samples per pixel at half resolution (0 = none)
//             dof:   depth of field on the replay and title cameras
//             sharpen: luminance sharpening in the composite
//             streak:  horizontal lens streaks across lamps, sun and glints
//             motion:  taps of the camera motion blur (0 = none)
//             air:     steps through the lit haze: sun shafts, lamp beams (0 = none)
//             fringe:  lateral colour at the frame edge (replay and title)
export const PROFILES = [
  { id:'performance', label:'Performance', pixels:800000, dpr:.85, shadow:0, props:0, grass:0, detail:false, hero:0, post:null },
  { id:'balanced', label:'Balanced', pixels:1500000, dpr:1.15, shadow:1024, props:1, grass:9000, detail:true, hero:0, post:{ msaa:4, bloom:4, ao:0, dof:false, sharpen:true, streak:true, motion:0, air:0, fringe:false } },
  { id:'high', label:'High', pixels:2500000, dpr:1.5, shadow:2048, props:2, grass:22000, detail:true, hero:9, post:{ msaa:4, bloom:5, ao:8, dof:true, sharpen:true, streak:true, motion:8, air:10, fringe:true } },
  { id:'ultra', label:'Ultra', pixels:4200000, dpr:2, shadow:4096, props:3, grass:45000, detail:true, hero:12, post:{ msaa:4, bloom:6, ao:12, dof:true, sharpen:true, streak:true, motion:12, air:16, fringe:true } },
];
export function pixelRatio(w,h,dpr,profile,scale=1) {
  return Math.max(1/Math.max(1,w,h), Math.min(dpr,profile.dpr,Math.sqrt(profile.pixels/Math.max(1,w*h)))*scale);
}
// Where Auto starts on a device it has not been on before, from what the
// browser calls its graphics chip: a software renderer at the bottom, a chip
// known to be quick at High, anything else (a work laptop's) at Balanced.
export function startingLevel(renderer='') {
  if(/swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer)) return 0;
  if(/apple m\d|\brtx\b|gtx 1[06]\d\d|radeon(\(tm\))? (rx|pro)|\barc(\(tm\))? [ab]\d/i.test(renderer)) return 2;
  return 1;
}

// Auto keeps play at the display's rate (60 a second at most) and spends what
// is left on the picture. It looks at whole seconds of play:
//   - two slow ones in a row and it draws fewer pixels, as many fewer as the
//     time it is over by, down to three quarters each way; then it goes down a
//     tier. Half the rate it should have, and it goes down a tier at once.
//   - `patience` good ones in a row (twelve at first) and it goes back up. A
//     rate capped at the display's cannot show how much is to spare, so a step
//     up is a trial: one that does not hold is taken back whole, and the next
//     waits twice as long (five minutes at most). A device between two
//     settings stays on the lower instead of going up and down all game.
//   - where fewer pixels win no time (the processor is the limit, not the
//     graphics chip) it gives them back, and goes down a tier instead.
// Changes wait for the end of a play, but for the resolution when a play is
// really struggling. `remember` is told where it is, for the next visit.
const FLOOR = [.6, .75, .75, .75];
const SLOW = 1.12, STRUGGLING = 1.6, GOOD = 1.05;
export class AdaptiveGraphics {
  constructor(apply,mode='auto',{ start=null, remember=null }={}) {
    this.apply=apply; this.remember=remember; this.target=1000/60; this.raw=[];
    const level=Number.isInteger(start?.level)?Math.min(3,Math.max(0,start.level)):1;
    this.start={ level, scale:Number.isFinite(start?.scale)?Math.min(1,Math.max(FLOOR[level],start.scale)):1 };
    this.select(mode);
  }
  select(mode) {
    this.mode=['auto',...PROFILES.map(p=>p.id)].includes(mode)?mode:'auto';
    const auto=this.mode==='auto';
    this.level=auto?this.start.level:PROFILES.findIndex(p=>p.id===this.mode);
    this.scale=auto?this.start.scale:1; this.patience=12; this.trial=null; this.last=0; this.held=0;
    this.reset(); this.apply(PROFILES[this.level],this.scale);
  }
  reset(warmup=2) { this.warmup=warmup; this.elapsed=0; this.count=0; this.bad=0; this.good=0; this.pending=null; }
  // Every callback of the display, drawn or not: how often it can show a
  // picture at all. (The quicker quarter of them: a slow frame delays some.)
  display(ms) {
    if(!(ms>4&&ms<60)) return;
    this.raw.push(ms);
    if(this.raw.length<90) return;
    this.raw.sort((a,b)=>a-b);
    this.target=Math.min(1000/29,Math.max(1000/60,this.raw[this.raw.length>>2]));
    this.raw.length=0;
  }
  sample(ms,active=true,safeToChange=true) {
    if(this.mode!=='auto') return;
    if(!active) {this.reset(); return;}
    if(!Number.isFinite(ms)||ms<=0||ms>250) {this.elapsed=0; this.count=0; return;}
    if(this.warmup>0){this.warmup-=ms/1000;return;}
    this.elapsed+=Math.min(ms,150); this.count++;
    if(this.elapsed>=1000) {
      const ratio=this.elapsed/this.count/this.target;
      this.elapsed=0;this.count=0;
      if(this.held>0) this.held--;
      if(this.trial&&ratio<=SLOW&&++this.trial.seconds>10) this.trial=null;
      this.bad=ratio>SLOW?this.bad+1:0; this.good=ratio<GOOD?this.good+1:0;
      if(this.bad>=2) this.pending=this.down(ratio);
      else if(this.good>=this.patience) this.pending=this.up();
      else if(this.pending&&(this.pending.up?!this.good:this.good)) this.pending=null;
    }
    const p=this.pending;
    if(p&&(safeToChange||p.now)) {
      if(p.failed) this.patience=Math.min(300,this.patience*2);
      this.trial=p.up?{ level:this.level, scale:this.scale, seconds:0 }:null;
      this.last=p.up?0:p.ratio; if(p.held) this.held=p.held;
      const tier=p.level!==this.level;
      this.level=p.level; this.scale=p.scale;
      this.reset(tier?2:.5); this.apply(PROFILES[this.level],this.scale);
      this.start={ level:this.level, scale:this.scale };
      this.remember?.(this.start);
    }
  }
  down(ratio) {
    const { level, scale, trial }=this, floor=FLOOR[level];
    if(trial) return { level:trial.level, scale:trial.scale, ratio, failed:true };
    // The last step down won nothing: pixels are not what takes the time.
    if(this.last&&this.scale<1&&ratio>this.last*.97) return level>0?{ level:level-1, scale:1, ratio }:{ level, scale:1, ratio:0, held:60 };
    if(level>0&&(ratio>1.9||scale<=floor)) return { level:level-1, scale:1, ratio };
    if(scale<=floor||this.held>0) return null;
    const next=Math.min(scale-.05,Math.max(scale*.78,scale*Math.sqrt(1/ratio)*.98));
    return { level, scale:Math.max(floor,Math.round(next*20)/20), ratio, now:ratio>STRUGGLING };
  }
  up() {
    if(this.scale<1) return { up:true, level:this.level, scale:Math.min(1,Math.round((this.scale+.1)*20)/20) };
    return this.level<3?{ up:true, level:this.level+1, scale:1 }:null;
  }
  get profile(){return PROFILES[this.level];}
}
