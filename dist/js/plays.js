// Distances and route landmarks are in yards, relative to the line of scrimmage.
// `speed` is each player's top speed in yards/s (sim.js adds the rest of the
// physical model by role).
export const RECEIVERS = ['X', 'Y', 'A', 'B', 'R'];
// Receivers 1-5: sky, gold, pink, lavender, coral. Five hues well apart and
// none of them green, so route art reads on the turf (contrast 2.7-4.4 against
// #3f6b3a-#4a7a42 grass) and badges read on navy.
export const ROUTE_COLORS = ['#7ad7ff', '#ffd45e', '#ffa3da', '#cdb8ff', '#ffab85'];
export const FORMATION = [
  { id:'QB', number:12, role:'qb', x:0, z:-5, speed:7.6 },
  { id:'LT', number:72, role:'ol', x:-3.2, z:-.35, speed:7.0 },
  { id:'LG', number:66, role:'ol', x:-1.6, z:-.35, speed:6.8 },
  { id:'C', number:60, role:'ol', x:0, z:-.25, speed:6.8 },
  { id:'RG', number:68, role:'ol', x:1.6, z:-.35, speed:6.8 },
  { id:'RT', number:75, role:'ol', x:3.2, z:-.35, speed:7.0 },
  { id:'X', number:11, role:'wr', x:-21, z:0, speed:9.3 },
  { id:'Y', number:18, role:'wr', x:-10, z:-1.1, speed:9.2 },
  { id:'A', number:87, role:'te', x:6.4, z:-1.1, speed:8.3 },
  { id:'B', number:1, role:'wr', x:21, z:0, speed:9.4 },
  { id:'R', number:26, role:'rb', x:-2.4, z:-5.6, speed:9.0 },
];
// The men off the bench. The IDs above are positions, so the receiver buttons
// stay put whoever plays them; `man` is who he is (his own ID when he is the
// starter), and `id` here is the position he comes on for. `frame` is a body
// of another role (the fullback is a back with a tight end's mass).
export const BENCH = [
  { id:'Y', man:'TE2', number:85, role:'te', speed:8.1 },
  { id:'Y', man:'RB2', number:28, role:'rb', speed:8.8 },
  { id:'A', man:'FB', number:45, role:'rb', speed:8.1, frame:'te' },
  { id:'A', man:'WR4', number:14, role:'wr', speed:9.1 },
];
const MEN = Object.fromEntries([...FORMATION.map(p => ({ id:p.id, man:p.id, number:p.number, role:p.role, speed:p.speed })), ...BENCH].map(p => [p.man, p]));
// An alignment changes the actual snap locations, not just the play-card
// label; `subs` are the men it brings on, by man.
function alignment(overrides, ...subs) {
  return FORMATION.map(player => ({ ...player, ...(subs.map(man => MEN[man]).find(p => p.id === player.id) || {}), ...(overrides[player.id] || {}) }));
}
// Personnel is named the usual way: backs, then tight ends (the rest of the
// five are wide receivers). 11 is the base; 10 puts a fourth receiver in for
// the tight end, 12 a second tight end for the slot receiver, 21 a second
// back for him, and 20 a fullback for the tight end.
export function personnelOf(players) {
  const count = role => players.filter(p => RECEIVERS.includes(p.id) && p.role === role).length;
  return `${count('rb')}${count('te')}`;
}
// The men a play's formation asks for, { position: man }.
export function unitFor(play) {
  return Object.fromEntries(formationFor(play).filter(p => RECEIVERS.includes(p.id)).map(p => [p.id, p.man || p.id]));
}
// The play's formation lined up by the men in `unit`, whoever they are.
export function lineUp(play, unit) {
  return formationFor(play).map(({ frame, man, ...spot }) => ({ ...spot, ...(unit?.[spot.id] ? MEN[unit[spot.id]] : { man: spot.id }) }));
}
export const FORMATIONS = {
  doubles: { id:'doubles', label:'GUN · DOUBLES', personnel:'11', players:FORMATION },
  trips: { id:'trips', label:'GUN · TRIPS', personnel:'11', players:alignment({
    Y:{x:12,z:-1.2}, A:{x:6,z:-1.2},
  }) },
  bunch: { id:'bunch', label:'GUN · BUNCH', personnel:'11', players:alignment({
    Y:{x:8,z:-1.6}, A:{x:12,z:-1.6}, B:{x:10,z:0},
  }) },
  empty: { id:'empty', label:'GUN · EMPTY', personnel:'10', players:alignment({
    Y:{x:-7,z:-1.2}, A:{x:9,z:-1.2}, R:{x:-14,z:-1.2},
  }, 'WR4') },
  pistol: { id:'pistol', label:'PISTOL · SLOT', personnel:'11', players:alignment({
    QB:{x:0,z:-4}, A:{x:5,z:-1.2}, R:{x:0,z:-7},
  }) },
  tight: { id:'tight', label:'GUN · TIGHT', personnel:'12', players:alignment({
    X:{x:-8,z:0}, Y:{x:-5.5,z:-1.2}, A:{x:5.5,z:-1.2}, B:{x:8,z:0},
  }, 'TE2') },
  singleback: { id:'singleback', label:'SINGLEBACK · TE', personnel:'11', players:alignment({
    QB:{x:0,z:-1.4}, A:{x:5,z:0}, B:{x:21,z:-1.2}, R:{x:0,z:-6.6},
  }) },
  // Two by two with a fourth receiver in the right slot.
  spread: { id:'spread', label:'GUN · SPREAD', personnel:'10', players:alignment({
    A:{x:11,z:-1.2},
  }, 'WR4') },
  // Three by one with the tight end as #3 off the right tackle and the back
  // offset to the trips side.
  trey: { id:'trey', label:'GUN · TREY', personnel:'11', players:alignment({
    Y:{x:13,z:-1.2}, A:{x:4.8,z:-1.1}, R:{x:2.4,z:-5.6},
  }) },
  // Two by two with the outside receivers split inside the numbers, which
  // buys them the room to break out.
  reduced: { id:'reduced', label:'GUN · REDUCED', personnel:'11', players:alignment({
    X:{x:-15,z:0}, Y:{x:-8,z:-1.2}, B:{x:15,z:0},
  }) },
  // A stack on each side: the man behind has a free release.
  stack: { id:'stack', label:'GUN · STACK', personnel:'10', players:alignment({
    X:{x:-17.5,z:0}, Y:{x:-15.7,z:-1.7}, A:{x:15.7,z:-1.7}, B:{x:17.5,z:0},
  }, 'WR4') },
  // Three wide receivers to the right of the tackle, spread to the numbers.
  wide: { id:'wide', label:'GUN · TRIPS WIDE', personnel:'10', players:alignment({
    Y:{x:15.5,z:-1.2}, A:{x:10,z:-1.2},
  }, 'WR4') },
  // Nobody in the backfield, three to the tight end's side.
  emptytrey: { id:'emptytrey', label:'GUN · EMPTY TREY', personnel:'11', players:alignment({
    Y:{x:13,z:-1.2}, A:{x:5.2,z:-1.2}, R:{x:-11,z:-1.2},
  }) },
  // A second back beside the first, for the slot receiver.
  split: { id:'split', label:'GUN · SPLIT BACKS', personnel:'21', players:alignment({
    Y:{x:2.6,z:-5.4}, A:{x:4.9,z:0}, B:{x:21,z:-1.2}, R:{x:-2.6,z:-5.4},
  }, 'RB2') },
  // A fullback for the tight end.
  iform: { id:'iform', label:'I · SLOT', personnel:'20', players:alignment({
    QB:{x:0,z:-1.4}, A:{x:0,z:-4.4}, R:{x:0,z:-7.2},
  }, 'FB') },
  // Under centre with everybody close to the ball, a second tight end on the left.
  close: { id:'close', label:'SINGLEBACK · CLOSE', personnel:'12', players:alignment({
    QB:{x:0,z:-1.4}, X:{x:-10,z:0}, Y:{x:-5.6,z:-1.2}, A:{x:4.9,z:0}, B:{x:10,z:-1.2}, R:{x:0,z:-6.6},
  }, 'TE2') },
  // Under centre, a second tight end on the first one's hip.
  wing: { id:'wing', label:'SINGLEBACK · WING', personnel:'12', players:alignment({
    QB:{x:0,z:-1.4}, X:{x:-10,z:0}, Y:{x:6.8,z:-1.4}, A:{x:4.9,z:0}, B:{x:13.5,z:-1.2}, R:{x:0,z:-6.6},
  }, 'TE2') },
};
export function formationFor(play) {
  return (FORMATIONS[play?.formationId] || FORMATIONS.doubles).players;
}

// Original implementations of common coaching concepts. Names describe the
// route combinations; no team playbook pages or licensed diagrams are bundled.
// References for the concepts (coordinates and coaching tips below are original):
// https://www.xandolabs.com/the-lab/offense/pass-game/quick-game-pass-concepts/spread-passing-study-snag-concept/
// https://www.samfleener.com/football/offense-fundamentals/plays-concepts/pass-concepts
// Each `read` is the coaching cue. {X} names a receiver by ID; the cue shows
// him by his pass key (passKey below: X A, Y W, A S, B D, R Space; X and B
// swap keys when the play flips). Pass cues name the key defender and the
// progression.
//
// What a call can carry besides its routes:
//   delay    { id: s }: he holds his spot like a blocker, then goes
//   roll     1 or -1: the quarterback sprints out to that side at the snap
//   screen   { to, x, at, men, lead }: a screen to `to`, caught about `x` yd
//            across; the linemen `men` let their rushers go `at` s after the
//            snap and get out in front, the receivers `lead` block from the
//            snap
//   endzone  landmarks 40 yd or deeper move with the goal line (routeFor)
//   keeper   the quarterback keeps it
//   blocks   { id: job } on a run: 'end' kicks out the end man, 'lead' goes
//            through the hole ahead of the back, 'backside' cuts off the end
//            man away from it
//   doubles  pairs of linemen drawn as double teams
//   trap     the puller traps the first man past the center
const CALLS = [
  { id:'mesh', name:'Mesh concept', formation:'GUN · DOUBLES', type:'pass', tag:'SHORT', read:'Read the linebackers as {X} and {A} mesh. Against man, hit the crosser running away; against zone, find {Y} sitting behind them.', routes:{ X:[[-21,5],[-6,5],[19,5]], Y:[[-10,10],[-4,10]], A:[[6.4,4],[-7,4],[-22,4]], B:[[21,12],[10,24]], R:[[-9,-2],[-16,2],[-21,9]] } },
  { id:'flood', name:'PA flood', formation:'GUN · DOUBLES', type:'pa', tag:'PLAY ACTION', read:'Let the fake develop, then flood the sideline: {B} clears deep, {Y} sails under him and {A} runs the flat. Throw off the flat defender.', routes:{ X:[[-21,12],[-3,24],[12,30]], Y:[[-10,7],[2,13],[18,15]], A:[[12,0],[22,2]], B:[[21,18],[21,42]], R:[[0,-4],[-4,-1],[-9,3]] } },
  { id:'verts', name:'Four verticals', formation:'GUN · DOUBLES', type:'pass', tag:'DEEP', read:'Read the safeties. Hold them with your eyes, then hit the open seam, {Y} or {A}, before the deep zones close, with {R} as the checkdown.', routes:{ X:[[-21,15],[-21,45]], Y:[[-10,14],[-9,42]], A:[[6.4,14],[9,42]], B:[[21,15],[21,45]], R:[[-6,-1],[-10,3],[-10,7]] } },
  { id:'slants', name:'Quick slants', formation:'GUN · DOUBLES', type:'pass', tag:'QUICK GAME', read:'Three-step read off the outside linebackers. As {Y} and {R} widen them, throw {X} or {B} on the break inside, or {A} sitting over the ball.', routes:{ X:[[-21,3],[-13,8.5],[-4,15]], Y:[[-11,2],[-22,3]], A:[[6.4,5],[4,5]], B:[[21,3],[13,8.5],[4,15]], R:[[2,-2],[11,1],[21,3]] } },
  { id:'drive', name:'Dagger', formation:'GUN · DOUBLES', type:'pass', tag:'INTERMEDIATE', read:'Read the deep middle: {Y}’s seam pulls the safety and opens the window for {X}’s dig. The checkdown is {A} on the drag.', routes:{ X:[[-21,15],[-5,15],[16,15]], Y:[[-10,15],[-5,42]], A:[[6.4,3],[-6,3],[-22,3]], B:[[21,12],[21,9]], R:[[-8,-1],[-13,5]] } },
  { id:'corners', name:'Smash', formation:'GUN · DOUBLES', type:'pass', tag:'ZONE BEATER', read:'High-low the cornerback: hit {B}’s hitch if he sinks, or {A}’s corner over him if he sits. {X} and {Y} run the same pair on the other side.', routes:{ X:[[-21,6],[-21,4]], Y:[[-10,10],[-22,22]], A:[[6.4,10],[21,23]], B:[[21,6],[21,4]], R:[[0,-2],[0,5]] } },
  { id:'zone', name:'Inside zone', formation:'GUN · DOUBLES', type:'run', tag:'RUN', blocking:'zone', lane:1.7, read:'Follow the right guard, press the gap, then cut into daylight. Sprint after the line opens.', routes:{ X:[[-21,7]], Y:[[-10,5]], A:[[5,4]], B:[[21,7]], R:[[0,-3],[1.7,1],[2,10],[2,40]] } },
  { id:'stretch', name:'HB stretch', formation:'GUN · DOUBLES', type:'run', tag:'RUN', blocking:'stretch', lane:8, read:'Stretch the defense to the right. Take the handoff across the quarterback, then cut upfield off the tight end’s outside shoulder.', routes:{ X:[[-21,7]], Y:[[-7,3]], A:[[9,3]], B:[[21,7]], R:[[4.5,-3.4],[8,-1],[9,6],[9.5,40]] } },

  { id:'stick', name:'Trips stick', formationId:'trips', type:'pass', family:'quick', tag:'QUICK GAME',
    read:'Read the flat defender on the trips side: {A} settles inside him while {Y} widens to the flat. {B} clears the sideline.',
    routes:{ X:[[-21,5],[-11,14]], Y:[[16,1],[24,3]], A:[[6,6],[8,5]], B:[[21,18],[21,43]], R:[[-7,-2],[-12,3]] } },
  { id:'snag', name:'Bunch snag', formationId:'bunch', type:'pass', family:'quick', tag:'TRIANGLE READ',
    read:'Read the flat defender: {A} stretches the corner, {B} sits in the snag window and {Y} runs to the flat. Throw where he leaves.',
    routes:{ X:[[-21,12],[-21,9]], Y:[[14,0],[24,2]], A:[[12,9],[24,22]], B:[[6,5],[6,4]], R:[[-7,-1],[-10,5]] } },
  { id:'spacing', name:'Empty spacing', formationId:'empty', type:'pass', family:'quick', tag:'QUICK GAME',
    read:'Read the linebackers: throw {Y} or {A} sitting inside if they widen, or {X}, {B} or {R} on the outside hitches if they stay in.',
    routes:{ X:[[-21,6],[-21,4]], Y:[[-4,6],[-4,5]], A:[[7,6],[7,5]], B:[[21,6],[21,4]], R:[[-14,5],[-14,4]] } },
  { id:'levels', name:'Trips levels', formationId:'trips', type:'pass', tag:'INTERMEDIATE',
    read:'Read the inside linebacker as {A} clears the seam: throw {B}’s shallow in if he drops, or {Y}’s dig behind him if he jumps it.',
    routes:{ X:[[-21,18],[-21,42]], Y:[[12,12],[2,12],[-12,12]], A:[[6,16],[6,40]], B:[[21,5],[8,5],[-12,5]], R:[[-7,-1],[-13,4]] } },
  { id:'ycross', name:'Tight end cross', formationId:'pistol', type:'pass', tag:'CROSSING',
    read:'Watch the safeties as {A} crosses behind the linebackers and {X} clears the sideline. If they squeeze the cross, take {Y} underneath.',
    routes:{ X:[[-21,18],[-21,43]], Y:[[-10,4],[1,4],[20,4]], A:[[5,8],[-8,15],[-23,20]], B:[[21,13],[21,10]], R:[[-5,-3],[-12,1],[-19,3]] } },
  { id:'shallow', name:'Shallow cross', formationId:'tight', type:'pass', tag:'MAN BEATER',
    read:'Read the middle linebacker as {X} runs under {A}’s dig. Throw the shallow against man, or the dig behind him if he drives down.',
    routes:{ X:[[-8,3],[5,3],[24,3]], Y:[[-5.5,16],[-15,35]], A:[[5.5,11],[-8,11],[-22,11]], B:[[8,15],[20,35]], R:[[-8,-1],[-15,2]] } },
  { id:'mills', name:'Mills post-dig', type:'pass', tag:'DEEP SHOT',
    read:'Read the deep safety as {B} runs the post over {A}’s dig. Take the dig if he stays deep; throw the post only when he drives down on it.',
    routes:{ X:[[-21,12],[-21,9]], Y:[[-10,5],[-21,5]], A:[[6.4,13],[-6,13],[-19,13]], B:[[21,16],[9,29],[-3,43]], R:[[-6,-1],[-7,5]] } },
  { id:'scissors', name:'Trips scissors', formationId:'trips', type:'pass', tag:'DEEP SHOT',
    read:'Read the deep safety as {B}’s post and {Y}’s corner cross in front of him. If he stays with the post throw the corner, and the post if he turns to run with it, or go to {A} in the flat if both shots are covered.',
    routes:{ X:[[-21,13],[-7,13]], Y:[[12,10],[24,24]], A:[[11,0],[22,2.5]], B:[[21,15],[6,36]], R:[[-7,-1],[-11,5]] } },
  { id:'postwheel', name:'Post-wheel', formationId:'trips', type:'pass', tag:'DEEP SHOT',
    read:'Read the cornerback as {B} runs the post and {Y} wheels up the sideline. Throw the wheel once it clears its man; {A} is the outlet.',
    routes:{ X:[[-21,10],[-21,7]], Y:[[18,2],[24,6],[24,35]], A:[[6,5],[0,5]], B:[[21,13],[8,28],[-1,39]], R:[[-7,-1],[-15,3]] } },
  { id:'curlflat', name:'Curl-flat', type:'pass', tag:'ZONE BEATER',
    read:'Read either outside linebacker. If he widens, throw the curl behind him, {X} or {B}; if he sinks, hit the flat, {Y} or {A}.',
    routes:{ X:[[-21,12],[-19,9]], Y:[[-16,1],[-24,3]], A:[[14,1],[24,3]], B:[[21,12],[19,9]], R:[[0,-1],[0,5]] } },
  { id:'ohio', name:'Empty Ohio', formationId:'empty', type:'pass', family:'quick', tag:'SIDELINE READ',
    read:'Read the cornerbacks as {X} and {B} fade to clear space for the outs by {R} and {A}. Throw on the break; {Y} sits inside against pressure.',
    routes:{ X:[[-21,16],[-23,40]], Y:[[-7,6],[-5,5]], A:[[9,5],[22,5]], B:[[21,16],[23,40]], R:[[-14,5],[-23,5.5]] } },
  { id:'boot', name:'PA boot flood', formationId:'singleback', type:'pa', tag:'PLAY ACTION',
    read:'After the fake, roll toward {B} if the edge is clear. Read the flat defender: {A} runs the flat, {Y} crosses behind him and {B} clears deep.',
    routes:{ X:[[-21,14],[-5,30]], Y:[[-10,8],[4,11],[21,13]], A:[[12,1],[24,3]], B:[[21,20],[21,43]], R:[[0,-3],[-7,-1],[-14,3]] } },
  { id:'yankee', name:'PA Yankee', formationId:'pistol', type:'pa', tag:'PLAY ACTION',
    read:'After the fake, read the deep safety: {B}’s post clears the middle for {X}’s over route. Take the crossing window, or {A} in the flat.',
    routes:{ X:[[-21,14],[-5,22],[21,25]], Y:[[-10,7],[-14,5]], A:[[5,3],[15,3]], B:[[21,18],[7,33],[-5,45]], R:[[0,-3],[-5,-1],[-8,4]] } },
  { id:'power', name:'Power right', formationId:'tight', type:'run', tag:'GAP RUN', blocking:'power', pullingGuard:'LG', lane:4.5,
    read:'Take the mesh toward the right tackle. Follow the pulling left guard through the gap, then accelerate upfield.',
    routes:{ X:[[-8,6]], Y:[[-5.5,4]], A:[[6,4]], B:[[10,7]], R:[[0,-4],[3,-2],[4.5,2],[5,14],[5,40]] } },
  { id:'counter', name:'Pistol counter', formationId:'pistol', type:'run', tag:'GAP RUN', blocking:'counter', pullingGuard:'RG', blocks:{ A:'lead' }, lane:-4.5,
    read:'The back takes a short step right before coming left. The right guard kicks out the end and {A} wraps behind him to the linebacker. Cut up between them.',
    routes:{ X:[[-21,7]], Y:[[-10,4]], A:[[1,-2],[-3.5,-1.6],[-4.8,4]], B:[[21,7]], R:[[1.2,-5.5],[-.5,-4],[-4.5,-1],[-5,12],[-5,40]] } },
  { id:'widezone', name:'Singleback wide zone', formationId:'singleback', type:'run', tag:'OUTSIDE RUN', blocking:'stretch', lane:-7.5,
    read:'Press the left edge from under center. Keep moving wide if the defense is sealed; plant upfield when a crease opens.',
    routes:{ X:[[-21,7]], Y:[[-12,4]], A:[[2,4]], B:[[21,7]], R:[[0,-2.6],[-4,-2],[-7,0],[-8,8],[-8,40]] } },

  // Quick game.
  { id:'dslant', name:'Trips double slant', formationId:'trips', type:'pass', family:'quick', tag:'QUICK GAME',
    read:'Read the hook defender over the trips. If he widens with {A}’s arrow, throw {Y}’s slant inside him; if he sits, hit {B}’s slant behind him. {X}’s hitch beats press backside.',
    routes:{ X:[[-21,6],[-20,4]], Y:[[12,3],[5,7],[-6,10]], A:[[10,1],[18,2],[24,3]], B:[[21,3],[13,10],[3,17]], R:[[-5,-1],[-6,4]] } },
  { id:'qbdraw', name:'QB draw', formationId:'empty', type:'run', keeper:true, tag:'DRAW', blocking:'draw', lane:.8,
    read:'Nobody is in the backfield, so they rush the passer and cover five. Set as if to throw, let the ends go by, then take it yourself up the middle. Slide or get down with the clock running.',
    routes:{ X:[[-21,12]], Y:[[-7,8]], A:[[9,8]], B:[[21,12]], R:[[-14,8]] } },
  { id:'ystick', name:'Spread stick', formationId:'spread', type:'pass', family:'quick', tag:'QUICK GAME',
    read:'Read the flat defender on {A}’s side: {A} settles inside him at 6 while {R} runs under him to the flat and {B} clears. Backside, {Y}’s stick and {X}’s slant beat man.',
    routes:{ X:[[-21,3],[-12,10],[-3,17]], Y:[[-10,6],[-8,5]], A:[[11,6],[9,5]], B:[[21,16],[22,42]], R:[[2,-3],[9,-1],[18,2]] } },

  // Intermediate.
  { id:'sail', name:'Trips sail', formationId:'trips', type:'pass', tag:'FLOOD',
    read:'Flood the trips sideline: {B} clears the cornerback, {Y} breaks out under him at 14 and {A} runs the flat. Throw off the flat defender; {X}’s dig is the backside answer.',
    routes:{ X:[[-21,12],[-9,12],[2,12]], Y:[[12,11],[17,14],[24,16]], A:[[9,1],[17,2],[24,4]], B:[[21,16],[22,42]], R:[[-6,-2],[-8,4]] } },
  { id:'drivedig', name:'Doubles drive', type:'pass', tag:'INTERMEDIATE',
    read:'Read the middle linebacker: {Y}’s shallow runs under him and {X}’s dig breaks behind him. Throw the one he leaves; {A}’s seam holds the safety and {B} curls backside.',
    routes:{ X:[[-21,12],[-8,12],[6,12]], Y:[[-10,2],[-2,3],[14,4]], A:[[6.4,14],[8,40]], B:[[21,12],[20,9]], R:[[-6,-2],[-14,1],[-21,3]] } },
  { id:'digwheel', name:'Dig-wheel', type:'pass', tag:'HIGH-LOW',
    read:'Read the cornerback over {B}. If he drives on the dig, {A}’s wheel runs past him up the sideline; if he carries the wheel, throw the dig. {Y}’s seam holds the safety; {X} curls backside.',
    routes:{ X:[[-21,12],[-20,9]], Y:[[-10,14],[-10,40]], A:[[12,2],[19,5],[22,12],[22,40]], B:[[21,12],[9,12],[-3,12]], R:[[-6,-1],[-8,5]] } },
  { id:'hank', name:'Spread hank', formationId:'spread', type:'pass', tag:'ZONE BEATER',
    read:'Read the hook defenders: {Y} and {A} sit inside them at 6 while {X} and {B} curl at 8. Throw the hook he widens off, or the curl behind him if he sinks; {R} runs the flat.',
    routes:{ X:[[-21,11],[-20,8]], Y:[[-10,7],[-6,6]], A:[[11,7],[7,6]], B:[[21,11],[20,8]], R:[[-6,-2],[-14,1],[-22,3]] } },
  { id:'switch', name:'Switch verticals', formationId:'spread', type:'pass', tag:'DEEP',
    read:'Read the deep middle: throw the seam away from him, {X} or {A}. {Y} goes under {X} and wheels up the numbers, so the cornerback and the nickel must pass them off; {B} curls under the backside cornerback, and {R} is the checkdown.',
    routes:{ X:[[-17,5],[-10,12],[-9,42]], Y:[[-16,1.5],[-22,8],[-22.5,42]], A:[[11,12],[10,40]], B:[[21,13],[20,10]], R:[[-6,-1],[-8,5]] } },

  // Shots.
  { id:'sluggo', name:'Sluggo', type:'pass', tag:'DOUBLE MOVE',
    read:'Sell the slant, then read the cornerbacks over {X} and {B}: if one jumps the slant, throw the go over him. If both stay deep, take {Y}’s out or {A} sitting over the ball.',
    routes:{ X:[[-21,2],[-18,5],[-18,12],[-19,42]], Y:[[-10,5],[-18,5]], A:[[6.4,6],[5,5]], B:[[21,2],[18,5],[18,12],[19,42]], R:[[2,-2],[6,3]] } },
  { id:'postcorner', name:'Post-corner', formationId:'spread', type:'pass', tag:'DEEP SHOT',
    read:'Read the safety over {Y}: {Y} stems to the post to turn him inside, then breaks to the corner. If the cornerback sinks under it, throw {X}’s dig; {A} sits over the ball against pressure.',
    routes:{ X:[[-21,12],[-9,12],[0,12]], Y:[[-10,10],[-7,14],[-21,27]], A:[[11,8],[9,7]], B:[[21,16],[21,42]], R:[[-6,-1],[-8,5]] } },
  { id:'deepover', name:'Trey deep over', formationId:'trey', type:'pass', tag:'DEEP SHOT',
    read:'Read the deep safety: {Y}’s post and {B}’s go clear the trips side for {X}’s deep over from the backside. Throw it into the window they leave; {A}’s drag is the outlet.',
    routes:{ X:[[-21,10],[-12,16],[6,21],[22,23]], Y:[[13,13],[5,30]], A:[[4.8,3],[-6,4],[-20,5]], B:[[21,16],[21,42]], R:[[6,-3],[13,0],[19,3]] } },

  // Red zone.
  { id:'fadesmash', name:'Fade-smash', type:'pass', tag:'RED ZONE',
    read:'Left, high-low the cornerback: {X}’s hitch if he sinks, {Y}’s corner over him if he sits. Right, throw {B}’s fade against press, or {A} in the flat if the cornerback bails.',
    routes:{ X:[[-21,5],[-21,4]], Y:[[-10,8],[-20,16]], A:[[11,0],[20,2]], B:[[21,3],[23,16],[24,30]], R:[[2,-2],[5,3]] } },
  { id:'shallowmesh', name:'Mesh sit', formationId:'spread', type:'pass', tag:'RED ZONE',
    read:'Against man, {Y} and {A} cross a yard apart to rub their men; throw the one running free. Against zone, {R} sits over the ball behind the linebackers while {X} and {B} hold the cornerbacks.',
    routes:{ X:[[-21,5],[-23,18]], Y:[[-10,2],[0,2],[18,3]], A:[[11,3],[0,3],[-18,4]], B:[[21,6],[21,4]], R:[[-1,-2],[0,6]] } },
  { id:'bootcorner', name:'PA boot corner', formationId:'tight', type:'pa', tag:'PLAY ACTION',
    read:'After the fake, roll toward {A} and {B}. Read the flat defender: {A} runs the flat, {B} the corner over him and {Y} crosses behind. Throw where he leaves, or run if the edge is clear.',
    routes:{ X:[[-8,12],[0,26]], Y:[[-5.5,6],[4,10],[16,12]], A:[[10,1],[20,3]], B:[[9,9],[21,19]], R:[[0,-4],[-5,-1.5],[-9,2]] } },

  // Short-yardage runs.
  { id:'duo', name:'Singleback duo', formationId:'singleback', type:'run', tag:'INSIDE RUN', blocking:'power', lane:-2, doubles:[['LG','C'],['RG','RT']],
    read:'Downhill from under center. Hit the left A gap behind the double teams, read the middle linebacker and cut off his flow.',
    routes:{ X:[[-21,7]], Y:[[-8,3]], A:[[4,3]], B:[[21,7]], R:[[0,-4],[-1.8,-1],[-2.2,8],[-2.2,40]] } },
  { id:'sweep', name:'Trey weak sweep', formationId:'trey', type:'run', tag:'OUTSIDE RUN', blocking:'stretch', pullingGuard:'LG', lane:-11,
    read:'Take the handoff across the quarterback, away from the trips. The left guard pulls to lead the edge; turn upfield behind him once the corner is sealed.',
    routes:{ X:[[-21,6]], Y:[[11,4]], A:[[3,3]], B:[[21,7]], R:[[-5.6,-3.4],[-10,-1],[-13,6],[-13,40]] } },
  // --- The second install: two-minute, red zone, screens, draws. ---------
  // Quick game.
  { id:'hoss', name:'Hoss juke', formationId:'emptytrey', type:'pass', family:'quick', tag:'QUICK GAME',
    read:'Pick the softer cornerback before the snap: {X} and {B} run hitches at 6. If the outside linebacker chases one, throw the seam behind him, {R} or {Y}. {A} works the middle at 5 and is open if both are covered.',
    routes:{ X:[[-21,6],[-21,4.5]], R:[[-11,12],[-11,40]], A:[[2.4,4.5],[1,5.5],[.8,4.5]], Y:[[13,12],[12,40]], B:[[21,6],[21,4.5]] } },
  { id:'ghost', name:'Ghost tosser', type:'pass', family:'quick', tag:'QUICK GAME',
    read:'Two plays in one. Against zone work right: {B} runs the cornerback off and {A} is alone on the out. Against man work left: {Y} slants first and {X} slants into the space behind him.',
    routes:{ X:[[-21,3],[-12,10],[-3,17]], Y:[[-10,2],[-3,7],[5,12]], A:[[7.5,6],[21,6.5]], B:[[21,16],[22.5,42]], R:[[-5,-1],[-6,4]] } },
  { id:'quickouts', name:'Quick outs', formationId:'reduced', type:'pass', family:'quick', tag:'SIDELINE READ',
    read:'Throw to the softer cornerback, on time: {X} and {B} break out at 5 and step out of bounds. If a cornerback squats on it, {Y} or {A} is up the seam behind him.',
    routes:{ X:[[-15,5],[-24.5,5]], Y:[[-8,13],[-8,40]], A:[[6.4,13],[8,40]], B:[[15,5],[24.5,5]], R:[[-4,-2],[-4,4]] } },
  { id:'stackrub', name:'Stack rub', formationId:'stack', type:'pass', family:'quick', tag:'MAN BEATER',
    read:'The front men get in the way for the men behind. Left, {Y} slips out to the flat as {X} slants. Right, {A} breaks out under {B}’s corner. Throw the one whose man gets caught in traffic.',
    routes:{ X:[[-17.5,2],[-9,8],[0,14]], Y:[[-19.5,1.5],[-24.5,4]], A:[[16.5,5],[24.5,5.5]], B:[[17,10],[24,21]], R:[[0,-2],[1,4]] } },
  { id:'whip', name:'Bunch whip', formationId:'bunch', type:'pass', family:'quick', tag:'MAN BEATER',
    read:'{B} starts inside, plants and whips back out: against man nobody can stay with him. {A} takes the top off with the corner route. Against zone, {Y} finds a hole on the shallow.',
    routes:{ X:[[-21,12],[-8,12],[4,12]], Y:[[4,2.5],[-7,3],[-21,4]], A:[[12,10],[23.5,22]], B:[[7,3.5],[4.5,5],[14,5.5],[23,6]], R:[[-7,-1],[-10,5]] } },
  { id:'choice', name:'HB choice', type:'pass', family:'quick', tag:'MAN BEATER',
    read:'It is {R} against a linebacker. He runs at him, then sits if the man plays off and breaks away if he is tight. {Y} and {A} run the inside defenders off; {X} and {B} curl outside if two men take him.',
    routes:{ X:[[-21,12],[-19.5,9.5]], Y:[[-10,9],[-19,21]], A:[[6.4,9],[17,21]], B:[[21,12],[19.5,9.5]], R:[[-2,1],[-1,6],[-.8,5]] } },

  // The sideline.
  { id:'comebacks', name:'Double comebacks', type:'pass', tag:'SIDELINE READ',
    read:'{X} and {B} drive the cornerbacks to 15, then come back to the sideline at 12. Throw it as they plant, low and outside. {Y}’s seam holds the safeties, {A} sits at 6 and {R} is the checkdown.',
    routes:{ X:[[-21,15],[-24.5,12]], Y:[[-10,14],[-9,40]], A:[[6.4,6],[5,5]], B:[[21,15],[24.5,12]], R:[[-7,-2],[-12,2]] } },
  { id:'deepouts', name:'Deep outs', formationId:'reduced', type:'pass', tag:'SIDELINE READ',
    read:'Read the deep safety’s first step and throw away from him: {X} or {B}, breaking out at 12. {Y} and {A} hold the hook defenders up the seams. {R} is the checkdown.',
    routes:{ X:[[-15,12],[-24.5,12.5]], Y:[[-8,14],[-8,40]], A:[[6.4,14],[8,40]], B:[[15,12],[24.5,12.5]], R:[[-5,-1],[-4,4]] } },
  { id:'sprintsmash', name:'Sprint-out smash', formationId:'spread', type:'pass', roll:1, tag:'SIDELINE READ',
    read:'Sprint out and roll toward {B}, low to high: {B} stops at 8 and slides to the sideline, {A} runs the corner over him. {Y} trails across. Nothing there? Run out of bounds.',
    routes:{ X:[[-21,12],[-10,16],[3,19]], Y:[[-10,5],[4,8],[19,9]], A:[[11,12],[22,23]], B:[[21,8],[24.5,6.5]], R:[[2,-4.5],[5,-3]] } },

  // Intermediate.
  { id:'texas', name:'Texas', formationId:'split', type:'pass', tag:'CROSSING',
    read:'{A} takes the safety away on a corner route and {R} starts for the flat, then angles back underneath. Throw {R} as he crosses the linebacker’s face. {Y} is in the other flat and {B} curls.',
    routes:{ X:[[-21,14],[-21.5,42]], Y:[[9,-2],[18,1],[24,3]], A:[[5.6,10],[15,24]], B:[[21,8],[19.5,6]], R:[[-6,-2.5],[-7.5,1],[-1,8],[4,14]] } },
  { id:'divide', name:'Smash divide', formationId:'trips', type:'pass', tag:'HIGH-LOW',
    read:'Three men on two defenders. Read the cornerback: {B}’s hitch if he sinks, {Y}’s corner if he sits. If the safety jumps the corner, {A} divides the field behind him. {X} slants backside.',
    routes:{ X:[[-21,3],[-12,10],[-2,18]], Y:[[12,10],[22.5,22]], A:[[6,12],[1,40]], B:[[21,6],[21,4.5]], R:[[-6,-1],[-7,4]] } },
  { id:'tedelay', name:'TE delay', formationId:'tight', type:'pass', delay:{ A:1 }, tag:'MAN BEATER',
    read:'{A} blocks for a count, then slips over the ball once the linebackers have dropped or blitzed. {X} and {B} take the defense deep to the corners. {Y} is the quick answer in the flat.',
    routes:{ X:[[-8,12],[-18,24]], Y:[[-11,2],[-22,4]], A:[[4,3],[-4,6],[-16,8]], B:[[8,12],[18,24]], R:[[7,-2],[15,2]] } },
  { id:'stackcross', name:'Stack cross', formationId:'stack', type:'pass', tag:'CROSSING',
    read:'{X} and {B} clear deep out of the stacks and {Y} and {A} cross at two depths underneath. Throw {A} at 6 against man; against zone look for {Y} at 11, behind the linebackers.',
    routes:{ X:[[-17.5,16],[-19,42]], Y:[[-15.7,10],[-3,11],[14,12]], A:[[14,5],[2,6],[-16,7]], B:[[17.5,14],[8,30]], R:[[-6,-2],[-13,1],[-20,3]] } },

  // Deep.
  { id:'tripverts', name:'Trips verticals', formationId:'wide', type:'pass', tag:'DEEP',
    read:'Four verticals from three by one. {A} bends across to the far hash: with one safety deep he is behind him, with two he splits them. {Y}’s seam is next, then {X} alone. {R} is the checkdown.',
    routes:{ X:[[-21,15],[-22,45]], Y:[[15.5,14],[14,42]], A:[[10,10],[1,23],[-8,40]], B:[[21,15],[22.5,45]], R:[[-6,-1],[-8,4]] } },
  { id:'hitchgo', name:'Hitch and go', type:'pass', tag:'DOUBLE MOVE',
    read:'You have thrown the hitch all day. {B} shows it again and takes off: if the cornerback bites, put it over his head. If he stays back, {X}’s dig is open behind {A}, who sits at 6.',
    routes:{ X:[[-21,12],[-8,12],[4,12]], Y:[[-10,14],[-9,40]], A:[[6.4,7],[5.4,6]], B:[[21,6],[20.6,4.8],[22.5,12],[22.5,42]], R:[[-6,-1],[-8,5]] } },
  { id:'dino', name:'Dino post', formationId:'spread', type:'pass', tag:'DOUBLE MOVE',
    read:'{B} sells the corner route, then breaks back to the post. Throw it when the safety turns his hips. {X}’s dig is under it if he does not, {Y} sits over the ball and {A} is quick to the flat.',
    routes:{ X:[[-21,12],[-9,12],[1,12]], Y:[[-10,5],[-4,6],[-3,5]], A:[[12,4],[21,5]], B:[[21,8],[23.5,13],[11,28],[3,40]], R:[[-6,-1],[-8,4]] } },
  { id:'hbwheel', name:'HB wheel', type:'pass', tag:'DEEP SHOT',
    read:'{X}’s post pulls the cornerback inside and {R} wheels up the sideline he left, on a linebacker. Let it develop. {A}’s dig is next and {Y} is crossing underneath.',
    routes:{ X:[[-21,11],[-10,26],[-2,40]], Y:[[-10,5],[0,6],[17,7]], A:[[6.4,13],[-5,13],[-16,13]], B:[[21,12],[19.5,9.5]], R:[[-9,-3],[-17,0],[-22,6],[-23,40]] } },
  { id:'hail', name:'Hail Mary', formationId:'wide', type:'pass', family:'hail', endzone:true, tag:'LAST PLAY',
    read:'Everybody to the end zone. Buy what time you can and put it up high to {Y}, who goes up for it. {A} and {B} come down around him for the tip; {X} comes across from the other side.',
    routes:{ X:[[-21,12],[-4,50]], Y:[[14,12],[6,50]], A:[[9,12],[5,48]], B:[[20,12],[10,53]], R:[[-1.5,-4.5]] } },

  // Red zone.
  { id:'slotfade', name:'Slot fade', formationId:'spread', type:'pass', tag:'RED ZONE',
    read:'{A} has the whole corner of the end zone to himself: {B} holds his man inside. Put it high and outside. Left, {X}’s slant and {Y}’s flat are the quick answer.',
    routes:{ X:[[-21,2.5],[-13,8],[-5,13]], Y:[[-15,.5],[-24,2.5]], A:[[12,4],[19,14],[22,25]], B:[[20.5,4],[11,5.5],[6,6]], R:[[0,-2],[0,4]] } },
  { id:'china', name:'China corner', type:'pass', tag:'RED ZONE',
    read:'Both sides are the same. {X} and {B} break in at 5 to hold the outside defender; {Y} and {A} go over him to the corner. Throw the corner if he squats, the in route if he drops.',
    routes:{ X:[[-21,5],[-13,5.5],[-9,5.5]], Y:[[-10,7],[-21.5,16]], A:[[6.4,7],[20,17]], B:[[21,5],[13,5.5],[9,5.5]], R:[[0,-2],[0,5]] } },
  { id:'sprintopt', name:'Sprint right option', formationId:'wing', type:'pass', roll:1, tag:'RED ZONE',
    read:'Roll toward {B} at the snap. {Y} is first, quick to the flat behind {B}’s rub. If he is covered keep going: {X} drags along the back of the end zone. If nobody comes up, run it in.',
    routes:{ X:[[-6,8],[7,10],[21,10.5]], Y:[[12,1],[24,3]], A:[[4,6],[2,8]], B:[[11,4],[11,7.5],[21,14]], R:[[2,-4.5],[6,-3]] } },

  // Play action.
  { id:'leak', name:'PA leak', formationId:'close', type:'pa', tag:'PLAY ACTION',
    read:'{A} blocks down like the run, slides across behind the line and leaks up the far sideline where nobody is looking. Everyone else pulls the coverage right: {X} on the deep cross is next, then {Y} under him.',
    routes:{ X:[[-10,12],[3,20],[21,23]], Y:[[-4,7],[7,11],[21,12]], A:[[3.4,-1.4],[-6,-1.6],[-14,3],[-20,15],[-22,40]], B:[[10,14],[4,30],[0,42]], R:[[.8,-4.4],[5,-3.6],[10,1]] } },
  { id:'banana', name:'PA banana', formationId:'wing', type:'pa', tag:'PLAY ACTION',
    read:'Fake the run inside and look to the flat. {Y} is there first. If the outside linebacker runs with him, {A} bends behind them to the corner. {X} comes across late.',
    routes:{ X:[[-10,6],[0,10],[17,12]], Y:[[12,.5],[24,2.5]], A:[[5.5,7],[10,13],[22,21]], B:[[13.5,12],[4,28]], R:[[.5,-4],[3,-1.5],[5,3]] } },
  { id:'bootslide', name:'PA keeper slide', formationId:'close', type:'pa', tag:'PLAY ACTION',
    read:'Fake right, then keep it and roll toward {X} on the left. {A} slides across behind the line into the flat; {B} is over the ball at 13. {X} takes the deep man away. Run it if they all drop.',
    routes:{ X:[[-10,14],[-19,38]], Y:[[-5.6,9],[2,22],[7,32]], A:[[0,-1.4],[-9,-.6],[-17,2],[-24,3.5]], B:[[8,8],[-5,12],[-21,14]], R:[[.8,-3.8],[5,-2],[9,2]] } },
  { id:'strike', name:'PA strike', formationId:'pistol', type:'pa', tag:'PLAY ACTION',
    read:'The fake pulls the linebackers up and {X} breaks in behind them at 14. Throw it as soon as you look up. {B}’s post holds the safety and {A} leaks to the flat late.',
    routes:{ X:[[-21,14],[-9,15],[4,15.5]], Y:[[-10,14],[-13,40]], A:[[9,1],[18,3]], B:[[21,16],[10,33]], R:[[0,-3],[2,-1],[3,4]] }, delay:{ A:.8 } },
  { id:'fbwheel', name:'PA fullback wheel', formationId:'iform', type:'pa', tag:'PLAY ACTION',
    read:'The lead blocker is the receiver. {A} starts to the flat like the outlet, then turns it up the sideline behind {B}’s post. If they carry him, {Y} is crossing at 12.',
    routes:{ X:[[-21,12],[-20,9.5]], Y:[[-10,8],[2,12],[16,13]], A:[[6,-3],[14,0],[20.5,6],[22.5,38]], B:[[21,12],[10,27],[2,40]], R:[[-.6,-4],[-3,-1.5],[-5,3]] } },

  // Screens.
  { id:'slip', name:'HB slip screen', type:'pass', family:'screen', tag:'SCREEN',
    delay:{ R:.85 }, screen:{ to:'R', x:-8, at:1, men:['LG','C','RG'], lead:['X'] },
    read:'Drop deep and let the rush come. {R} sets to block, then slips out left behind the guards. Dump it over the rushers and follow the big men. If he is covered, throw it at his feet.',
    routes:{ X:[[-21,8]], Y:[[-10,12],[-3,30]], A:[[6.4,14],[9,40]], B:[[21,15],[21,42]], R:[[-5,-5.4],[-8.5,-3.4]] } },
  { id:'tunnel', name:'Tunnel screen', formationId:'trips', type:'pass', family:'screen', tag:'SCREEN',
    screen:{ to:'B', x:14, at:.55, men:['RT','RG','C'], lead:['Y','A'] },
    read:'{B} takes a step up and comes back inside, behind the line’s right side. {Y} and {A} block the men over them. Throw it fast, then cut up the tunnel between them and the linemen.',
    routes:{ X:[[-21,15],[-21,42]], Y:[[15,4]], A:[[9,4]], B:[[20.6,1.2],[16,-1.4],[14,-1.6]], R:[[-7,-3.5],[-14,-1]] } },
  { id:'bubble', name:'Trips bubble', formationId:'trips', type:'pass', family:'screen', tag:'SCREEN',
    screen:{ to:'Y', x:19, at:0, men:[], lead:['B','A'] },
    read:'Count them: if two defenders are over the three receivers, throw it now. {Y} bubbles out behind {B} and {A}’s blocks. If they are all out there, {X}’s slant is one on one.',
    routes:{ X:[[-21,3],[-12,10],[-3,17]], Y:[[14,-2.8],[19,-2.6],[23,-1]], A:[[11,4]], B:[[21,4]], R:[[-6,-1],[-7,4]] } },

  // Runs.
  { id:'draw', name:'Shotgun draw', type:'run', tag:'DRAW', blocking:'draw', delay:{ R:.5 }, lane:1.4,
    read:'It looks like a pass: the rush comes up the field and the linebackers drop. Take the late handoff straight up the middle through the space they leave.',
    routes:{ X:[[-21,12]], Y:[[-10,9]], A:[[6.4,7]], B:[[21,12]], R:[[-1,-4.8],[1,-1.5],[1.4,8],[1.4,40]] } },
  { id:'sneak', name:'QB sneak', formationId:'close', type:'run', tag:'SHORT YARDAGE', blocking:'sneak', keeper:true, lane:.8,
    read:'A yard or less. Take the snap, get behind the center and the right guard, and keep your legs driving. Do not go looking for a hole.',
    routes:{ X:[[-10,5]], Y:[[-5,2]], A:[[4.6,2]], B:[[9,4]], R:[[.4,-2.8],[.7,-.2]] } },
  { id:'iso', name:'I iso', formationId:'iform', type:'run', tag:'INSIDE RUN', blocks:{ A:'lead' }, blocking:'zone', lane:1.7,
    read:'Follow the fullback through the right side. He takes the linebacker in the hole; cut off his back, either way.',
    routes:{ X:[[-21,7]], Y:[[-9,5]], A:[[1.8,0],[2,5]], B:[[21,7]], R:[[.2,-4.6],[1.7,-1],[2,9],[2,40]] } },
  { id:'ipower', name:'I power', formationId:'iform', type:'run', tag:'GAP RUN', blocks:{ A:'end' }, blocking:'power', pullingGuard:'LG', lane:4.4,
    read:'The fullback kicks out the end and the left guard pulls up through the hole. Be patient, let them get in front of you, then go downhill inside the kick-out.',
    routes:{ X:[[-21,7]], Y:[[-9,5]], A:[[4.6,0],[6,4]], B:[[21,7]], R:[[.4,-5],[3,-2.4],[4.4,1],[5,12],[5,40]] } },
  { id:'trap', name:'Guard trap', formationId:'split', type:'run', tag:'INSIDE RUN', trap:true, blocking:'power', pullingGuard:'LG', lane:1.9,
    read:'Let the tackle come through: the left guard hits him from the side. Go straight up the crease he leaves, right now.',
    routes:{ X:[[-21,7]], Y:[[3,1],[4,6]], A:[[5,5]], B:[[21,7]], R:[[-.6,-4.2],[1.6,-1],[1.8,9],[1.8,40]] } },
  { id:'splitzone', name:'Split zone', formationId:'pistol', type:'run', tag:'INSIDE RUN', blocks:{ A:'backside' }, blocking:'zone', lane:1.7,
    read:'The line steps right and {A} comes back across behind it to cut off the left end. Press right, then look for the cutback behind his block.',
    routes:{ X:[[-21,7]], Y:[[-10,5]], A:[[1,-1.6],[-4,-1]], B:[[21,7]], R:[[.2,-4.2],[1.7,-1],[2,9],[2,40]] } },
  { id:'guncounter', name:'Trey counter', formationId:'trey', type:'run', tag:'GAP RUN', blocking:'counter', pullingGuard:'RG', blocks:{ A:'lead' }, lane:-4.4,
    read:'A short step toward the trips to move the linebackers, then come back left. The right guard kicks out the end and {A} wraps behind him to the linebacker. Cut up between them.',
    routes:{ X:[[-21,7]], Y:[[12,5]], A:[[1,-2],[-3.5,-1.6],[-4.8,4]], B:[[21,7]], R:[[3,-5],[.8,-4.2],[-4.2,-1],[-5,11],[-5,40]] } },
  { id:'cracksweep', name:'Crack sweep', formationId:'close', type:'run', tag:'OUTSIDE RUN', blocking:'stretch', pullingGuard:'RG', lane:11,
    read:'The receivers block down on the end and the linebackers, and the right guard runs for the cornerback. Get outside the pile, then turn up behind him.',
    routes:{ X:[[-10,7]], Y:[[-4,4]], A:[[6,3]], B:[[7,3]], R:[[1,-3.2],[6.5,-2.6],[11,0],[13.5,8],[13.5,40]] } },
];

// Preserve the original eight IDs and their order for saved choices/shortcuts;
// new calls go at the end. sim/offense.js profiles every call from its
// routes and cue to call it for the situation.
export const PLAYS = CALLS.map(play => {
  const formationId = play.formationId || 'doubles';
  const family = play.family || (play.type === 'run' ? 'run' : play.type === 'pa' ? 'playaction' : 'dropback');
  return { ...play, formationId, formation:FORMATIONS[formationId].label, personnel:FORMATIONS[formationId].personnel, family };
});
// Keyboard pass keys in slot order. The game camera sits behind the offense,
// so A and D throw to the outside receivers on the left and right of the
// screen, W to the slot, S to the tight end (or whoever is on for them) and
// Space to the back (the checkdown). `code` is the KeyboardEvent code; `label` is what badges show.
export const PASS_KEYS = [
  { code:'KeyA', label:'A' }, { code:'KeyW', label:'W' }, { code:'KeyS', label:'S' },
  { code:'KeyD', label:'D' }, { code:'Space', label:'Space' },
];
// Receiver index (RECEIVERS order) to key slot and back: the same swap both
// ways. A flipped play mirrors X to the right and B to the left, so they swap
// keys and A stays the left outside receiver.
export function passSlot(index, flip=false) {
  return flip && (index === 0 || index === 3) ? 3 - index : index;
}
export function passKey(index, flip=false) { return PASS_KEYS[passSlot(index, flip)]; }
// The cue as segments for the renderer: { text } or { receiver } (0-4, the
// index into RECEIVERS and ROUTE_COLORS). An unknown token stays as text.
export function readParts(play) {
  const parts = [];
  (play?.read || '').split(/\{(\w+)\}/).forEach((piece, i) => {
    const receiver = i % 2 ? RECEIVERS.indexOf(piece) : -1;
    if (receiver >= 0) parts.push({ receiver });
    else if (piece) parts.push({ text: i % 2 ? `{${piece}}` : piece });
  });
  return parts;
}
// The cue as plain text with pass keys: "S settles inside him while W widens".
export function readText(play, flip=false) {
  return readParts(play).map(part => part.text ?? passKey(part.receiver, flip).label).join('');
}
// Coverage families the defense can call (dist/js/sim/defense.js). `rushers`
// is the family's usual count; the call itself decides who comes.
export const COVERAGES = {
  cover3: { label:'Cover 3', description:'Three deep zones · four underneath · sky, buzz or cloud rotation', rushers:4 },
  cover1: { label:'Cover 1', description:'Man across · a free safety deep · a robber, a spy or a fifth rusher', rushers:4 },
  cover2: { label:'Cover 2', description:'Two deep safeties · five underneath · corners in the flats', rushers:4 },
  tampa2: { label:'Tampa 2', description:'Cover 2 with the middle linebacker running the deep middle', rushers:4 },
  cover4: { label:'Cover 4', description:'Quarters: corners carry #1 deep, safeties read #2', rushers:4 },
  cover6: { label:'Cover 6', description:'Quarters to the strength · Cover 2 to the weak side', rushers:4 },
  man: { label:'2-man', description:'Man coverage · two high safeties', rushers:4 },
  blitz: { label:'Cover 0 blitz', description:'Six rushers · man across · no deep help', rushers:6 },
  firezone: { label:'Fire zone', description:'Five rush · a lineman drops · three under, three deep', rushers:5 },
  creeper: { label:'Sim pressure', description:'Pressure look · four rush, a lineman drops, seven cover', rushers:4 },
  random: { label:'Disguised / random', description:'Read the defense after the snap', rushers:4 },
};
// An `endzone` call (the Hail Mary) is drawn as if the goal line were
// ENDZONE.drawn yd away: its deep landmarks land as far past the real one, no
// nearer than `least` yd and no farther than the ball can be thrown.
const ENDZONE = { from:40, drawn:46, least:26, most:60 };
// The ball is spotted on or between the hashes, up to HASH yd from the middle
// of the field (70 ft 9 in from each sideline). Formations, routes and zone
// landmarks are drawn from a ball in the middle; toward the near sideline
// what lies more than SQUEEZE.from yd from the ball is squeezed in by as much
// as the ball is over, so it keeps its order and stays in bounds (SQUEEZE.edge
// yd from the middle). `x` is measured from the ball, at `ballX`.
export const HASH = 3.083333;
const SQUEEZE = { from:12, edge:25.6 };
export function squeeze(x, ballX=0) {
  const side = Math.sign(x), out = Math.abs(x) - SQUEEZE.from, over = side * ballX;
  return out <= 0 || over <= 0 ? x : side * (SQUEEZE.from + out * (1 - over / (SQUEEZE.edge - SQUEEZE.from)));
}
// A formation's players with the ball at `ballX`.
export function spread(players, ballX=0, flip=false) {
  return ballX ? players.map(p => ({ ...p, x:squeeze(p.x, flip?-ballX:ballX) })) : players;
}
// Route points: x from the ball, z from the offense's own end line.
export function routeFor(play, id, spot, flip=false, ballX=0) {
  const shift = play.endzone ? Math.max(ENDZONE.least, Math.min(ENDZONE.most, 110 - spot)) - ENDZONE.drawn : 0;
  return (play.routes[id] || []).map(([x,z]) => ({ x:squeeze(flip?-x:x, ballX), z:Math.min(118, spot+z+(z >= ENDZONE.from ? shift : 0)) }));
}

// The hot-route dialog picks a route with keys 1-8 in this order.
export const HOT_ROUTES = [
  {id:'streak',label:'Streak'}, {id:'slant',label:'Slant'},
  {id:'drag',label:'Drag'}, {id:'in',label:'In'},
  {id:'out',label:'Out'}, {id:'curl',label:'Curl'},
  {id:'flat',label:'Flat'}, {id:'corner',label:'Corner'},
];
export function hotRouteFor(id,kind,play) {
  const p=formationFor(play).find(p=>p.id===id);if(!p||!RECEIVERS.includes(id))return null;
  const x=p.x,inside=x<0?1:-1,outside=-inside,edge=v=>Math.max(-25.5,Math.min(25.5,v));
  const routes={
    streak:[[x,10],[x,42]], slant:[[x,3],[edge(x+inside*10),13],[edge(x+inside*20),23]],
    drag:[[x,3],[edge(x+inside*12),4],[edge(x+inside*25),5]],
    in:[[x,10],[edge(x+inside*13),10]], out:[[x,8],[edge(x+outside*12),8]],
    curl:[[x,11],[x,8]], flat:[[edge(x+outside*7),1],[edge(x+outside*16),3]],
    corner:[[x,11],[edge(x+outside*12),24]],
  };return routes[kind]||null;
}
