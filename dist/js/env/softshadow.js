import * as THREE from '../../vendor/three.module.js';

// The soft edge of a shadow map, for a third of the reads.
//
// three.js's soft filter reads sixteen texels of the map for every pixel
// inside it, lit field and all. Here a pixel looks at the texel it falls in
// and at that one's four corners first: where the five agree, as they do
// nearly everywhere but along an edge, that is the answer. Where they do not,
// it reads the other four of the nine and weighs them all by a quadratic
// spline, whose sum moves without a step as the pixel crosses the texels.

const START = '#elif defined( SHADOWMAP_TYPE_PCF_SOFT )', END = '#elif defined( SHADOWMAP_TYPE_VSM )';
const chunk = THREE.ShaderChunk.shadowmap_pars_fragment, from = chunk.indexOf(START), to = chunk.indexOf(END, from);
if (from < 0 || to < 0) throw new Error('Soft shadow filter not found');
export const SOFT_SHADOW = /* glsl */`
    vec2 at = shadowCoord.xy * shadowMapSize, f = fract( at ) - 0.5;
    ivec2 t = ivec2( floor( at ) ), most = ivec2( shadowMapSize ) - 1;
    #define SHADOW_LIT( x, y ) step( shadowCoord.z, unpackRGBAToDepth( texelFetch( shadowMap, clamp( t + ivec2( x, y ), ivec2( 0 ), most ), 0 ) ) )
    float mid = SHADOW_LIT( 0, 0 );
    vec4 corners = vec4( SHADOW_LIT( -1, -1 ), SHADOW_LIT( 1, -1 ), SHADOW_LIT( -1, 1 ), SHADOW_LIT( 1, 1 ) );
    float lit = mid + dot( corners, vec4( 1.0 ) );
    if ( lit < 0.5 || lit > 4.5 ) shadow = mid;
    else {
      vec2 low = 0.5 * ( 0.5 - f ) * ( 0.5 - f ), high = 0.5 * ( 0.5 + f ) * ( 0.5 + f ), middle = 0.75 - f * f;
      shadow = low.y * ( low.x * corners.x + middle.x * SHADOW_LIT( 0, -1 ) + high.x * corners.y )
        + middle.y * ( low.x * SHADOW_LIT( -1, 0 ) + middle.x * mid + high.x * SHADOW_LIT( 1, 0 ) )
        + high.y * ( low.x * corners.z + middle.x * SHADOW_LIT( 0, 1 ) + high.x * corners.w );
    }
    #undef SHADOW_LIT
`;
THREE.ShaderChunk.shadowmap_pars_fragment = chunk.slice(0, from) + START + SOFT_SHADOW + '  ' + chunk.slice(to);
