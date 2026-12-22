import * as THREE from '../../vendor/three.module.js';

// The environment's light, cheaper to read.
//
// three.js keeps an environment map as six faces of a cube at falling sizes,
// packed in one texture. Every lit pixel reads it twice, for what the surface
// scatters and what it mirrors, and each read finds the face and the place on
// it for two sizes: four times that arithmetic a pixel, a fifth of a frame on
// a slow machine, over grass, concrete, cloth and crowd that only ever mirror
// a blur. But everything blurrier than a polish (a roughness of 0.21) comes
// from faces sixteen texels wide. So each of those blurs is laid out
// once more, unfolded from an octahedron into a square tile in a corner of
// the texture that three.js leaves empty: found with a division and read
// with one tap. Glossier surfaces (visors, glass, a helmet's lacquer) read
// the cube as before.

const TILE = 48;   // texels
// The blurs kept, in the cube's own count from -2 (all round) up. The first
// two steps, a roughness of 1 to 0.67, are kept by quarters: the nearest
// one is near enough. Between the others two are read and mixed.
const FINE = 4, BLURS = [...Array.from({ length: 2 * FINE }, (_, i) => i / FINE - 2), 0, 1, 2, 3, 4], ROW = 8, TILES = BLURS.length;
// The empty corner, for a cube of 256 or more: right of the second size's faces.
const corner = size => [1.5 * size, 2 * size];

function replaceOnce(source, search, replacement) {
  if (source.split(search).length !== 2) throw new Error('Environment chunk not found: ' + search);
  return source.replace(search, () => replacement);
}

const chunk = THREE.ShaderChunk;
const CUBE = chunk.cube_uv_reflection_fragment;
chunk.cube_uv_reflection_fragment = replaceOnce(CUBE, 'vec4 textureCubeUV( sampler2D envMap, vec3 sampleDir, float roughness ) {', /* glsl */`
#define SOFT_ENV ( CUBEUV_MAX_MIP > 7.5 )
// Where a direction lies on the unfolded octahedron, -1 to 1 each way.
vec2 softEnvAt( vec3 d ) {
  d /= abs( d.x ) + abs( d.y ) + abs( d.z );
  return d.y >= 0.0 ? d.xz : ( 1.0 - abs( d.zx ) ) * vec2( d.x < 0.0 ? - 1.0 : 1.0, d.z < 0.0 ? - 1.0 : 1.0 );
}
vec3 softEnvTile( sampler2D envMap, vec2 at, float tile ) {
  float size = exp2( CUBEUV_MAX_MIP );
  vec2 texel = vec2( 1.5 * size, 2.0 * size ) + ( vec2( mod( tile, ${ROW}.0 ), floor( tile / ${ROW}.0 ) ) + 0.5 ) * ${TILE}.0 + at * ${TILE / 2 - 1}.0;
  return textureLod( envMap, texel * vec2( CUBEUV_TEXEL_WIDTH, CUBEUV_TEXEL_HEIGHT ), 0.0 ).rgb;
}
vec4 textureCubeUV( sampler2D envMap, vec3 sampleDir, float roughness ) {
  if ( SOFT_ENV && roughness >= cubeUV_r6 ) {
    float blur = roughnessToMip( min( roughness, 1.0 ) ) + 2.0;
    vec2 at = softEnvAt( sampleDir );
    if ( blur < 2.0 ) return vec4( softEnvTile( envMap, at, floor( blur * ${FINE}.0 + 0.5 ) ), 1.0 );
    float tile = floor( blur );
    vec3 soft = softEnvTile( envMap, at, tile + ${2 * FINE - 2}.0 );
    if ( blur > tile ) soft = mix( soft, softEnvTile( envMap, at, tile + ${2 * FINE - 1}.0 ), blur - tile );
    return vec4( soft, 1.0 );
  }`);
chunk.envmap_physical_pars_fragment = replaceOnce(chunk.envmap_physical_pars_fragment, 'vec4 envMapColor = textureCubeUV( envMap, envMapRotation * worldNormal, 1.0 );', /* glsl */`
vec4 envMapColor = SOFT_ENV ? vec4( softEnvTile( envMap, softEnvAt( envMapRotation * worldNormal ), 0.0 ), 1.0 ) : textureCubeUV( envMap, envMapRotation * worldNormal, 1.0 );`);

// Draws the tiles into an environment map three.js has just made: from the
// cube into a small texture, then from that into the corner (a texture
// cannot be read and drawn to at once).
let baker = null;
function bake(renderer, target, size) {
  if (size < 256) return;
  if (!baker) {
    const vertexShader = 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }';
    const make = (uniforms, defines, fragmentShader) => new THREE.ShaderMaterial({ uniforms, defines, vertexShader, fragmentShader, depthTest: false, depthWrite: false, blending: THREE.NoBlending });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    mesh.frustumCulled = false;
    baker = {
      mesh, camera: new THREE.Camera(),
      strip: new THREE.WebGLRenderTarget(TILE * ROW, TILE * Math.ceil(TILES / ROW), { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false }),
      unfold: make({ envMap: { value: null } }, {}, /* glsl */`
        #define ENVMAP_TYPE_CUBE_UV
        uniform sampler2D envMap;
        ${CUBE}
        void main() {
          vec2 cell = floor(gl_FragCoord.xy / ${TILE}.0), at = (gl_FragCoord.xy - (cell + 0.5) * ${TILE}.0) / ${TILE / 2 - 1}.0;
          float tile = cell.x + cell.y * ${ROW}.0, blur = tile < ${2 * FINE}.0 ? tile / ${FINE}.0 - 2.0 : tile - ${2 * FINE}.0, whole = floor(blur);
          // The rim, a texel wide, holds what lies beyond the fold.
          if (abs(at.x) > 1.0) at = vec2(sign(at.x) * 2.0 - at.x, -at.y);
          if (abs(at.y) > 1.0) at = vec2(-at.x, sign(at.y) * 2.0 - at.y);
          vec3 d = vec3(at.x, 1.0 - abs(at.x) - abs(at.y), at.y);
          if (d.y < 0.0) d.xz = (1.0 - abs(d.zx)) * vec2(d.x < 0.0 ? -1.0 : 1.0, d.z < 0.0 ? -1.0 : 1.0);
          d = normalize(d);
          gl_FragColor = vec4(mix(bilinearCubeUV(envMap, d, whole), bilinearCubeUV(envMap, d, whole + 1.0), blur - whole), 1.0);
        }`),
      copy: make({ strip: { value: null }, from: { value: new THREE.Vector2() } }, {}, 'uniform sampler2D strip; uniform vec2 from; void main() { gl_FragColor = texelFetch(strip, ivec2(gl_FragCoord.xy - from), 0); }'),
    };
    baker.copy.uniforms.strip.value = baker.strip.texture;
  }
  const { mesh, camera, strip, unfold, copy } = baker, [x, y] = corner(size), autoClear = renderer.autoClear;
  const defines = { CUBEUV_TEXEL_WIDTH: 1 / target.width, CUBEUV_TEXEL_HEIGHT: 1 / target.height, CUBEUV_MAX_MIP: Math.log2(size).toFixed(1) };
  if (unfold.defines.CUBEUV_MAX_MIP !== defines.CUBEUV_MAX_MIP) { unfold.defines = defines; unfold.needsUpdate = true; }
  renderer.autoClear = false;
  unfold.uniforms.envMap.value = target.texture;
  mesh.material = unfold;
  renderer.setRenderTarget(strip);
  renderer.render(mesh, camera);
  unfold.uniforms.envMap.value = null;
  copy.uniforms.from.value.set(x, y);
  mesh.material = copy;
  target.viewport.set(x, y, strip.width, strip.height);
  target.scissor.set(x, y, strip.width, strip.height);
  target.scissorTest = true;
  renderer.setRenderTarget(target);
  renderer.render(mesh, camera);
  renderer.autoClear = autoClear;
}

const applyBlurs = THREE.PMREMGenerator.prototype._applyPMREM;
if (typeof applyBlurs !== 'function') throw new Error('PMREMGenerator has changed');
THREE.PMREMGenerator.prototype._applyPMREM = function (target) {
  applyBlurs.call(this, target);
  bake(this._renderer, target, this._cubeSize);
};
