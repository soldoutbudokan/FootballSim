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
// Auto: two slow 2 s windows in a row step down; `patience` fast ones in a row
// step up (six at first, 12 s). A frame rate capped at the display's cannot
// show how much is to spare, so a step up is a trial, and one that does not
// hold costs a hitch and a visible change of picture. Each step down
// therefore doubles the patience (to five minutes at most): a device between
// two tiers settles on the lower one instead of going up and down all game.
export class AdaptiveGraphics {
  constructor(apply,mode='auto') { this.apply=apply; this.select(mode); }
  select(mode) {
    this.mode=['auto',...PROFILES.map(p=>p.id)].includes(mode)?mode:'auto';
    this.level=this.mode==='auto'?1:PROFILES.findIndex(p=>p.id===this.mode);
    this.scale=1; this.pending=null; this.patience=6; this.reset(); this.apply(PROFILES[this.level],this.scale);
  }
  reset() { this.warmup=2; this.elapsed=0; this.count=0; this.bad=0; this.good=0; }
  sample(ms,active=true,safeToChange=true) {
    if(this.mode!=='auto') return;
    if(!active) {this.reset(); return;}
    if(!Number.isFinite(ms)||ms<=0||ms>250) {this.elapsed=0; this.count=0; return;}
    if(this.warmup>0){this.warmup-=ms/1000;return;}
    this.elapsed+=Math.min(ms,100); this.count++;
    if(this.elapsed>=2000) {
      const avg=this.elapsed/this.count;
      this.bad=avg>24?this.bad+1:0; this.good=avg<18?this.good+1:0;
      if(this.bad>=2) this.pending=-1;
      if(this.good>=this.patience && this.level<3) this.pending=1;
      this.elapsed=0;this.count=0;
    }
    if(this.pending!==null&&safeToChange) {
      if(this.pending<0) { if(this.level>0)this.level--; else this.scale=Math.max(.65,this.scale-.1); this.patience=Math.min(150,this.patience*2); }
      else if(this.scale<1)this.scale=Math.min(1,this.scale+.1); else this.level=Math.min(3,this.level+1);
      this.pending=null;this.reset();this.apply(PROFILES[this.level],this.scale);
    }
  }
  get profile(){return PROFILES[this.level];}
}
