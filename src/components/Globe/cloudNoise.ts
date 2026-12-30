import type * as THREE from 'three'
import { PERIODIC_HASH_GLSL, renderVolume } from './volumeTexture'

/** Côté (voxels) de la texture de bruit 3D ; elle se répète sans couture. */
export const NOISE_SIZE = 128

/**
 * Bruit 3D répétable, calculé une fois sur le GPU puis simplement lu par le
 * raymarching (une lecture au lieu de dizaines de hachages par échantillon) :
 * - R : Perlin-Worley, masses bourgeonnantes (forme des nuages) ;
 * - G : Worley fin, sur trois échelles (érosion des bords) ;
 * - B : Perlin doux (filaments des cirrus, variations).
 */
const fragment = /* glsl */ `
  uniform float uSlice;
  varying vec2 vUv;

  ${PERIODIC_HASH_GLSL}
  // 1 au cœur des cellules, 0 entre elles.
  float worley(vec3 p, int period) {
    p *= float(period);
    ivec3 i = ivec3(floor(p));
    vec3 f = fract(p);
    float d = 1.0;
    for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
      ivec3 o = ivec3(x, y, z);
      vec3 r = vec3(o) + hash33(i + o, period) - f;
      d = min(d, dot(r, r));
    }
    return 1.0 - sqrt(d);
  }
  float perlinFbm(vec3 p, int period) {
    float s = 0.0;
    float a = 0.55;
    for (int i = 0; i < 4; i++) {
      s += a * perlin(p, period);
      period *= 2;
      a *= 0.5;
    }
    return clamp(s * 0.9 + 0.5, 0.0, 1.0);
  }
  void main() {
    vec3 p = vec3(vUv, uSlice);
    float soft = perlinFbm(p, 4);
    float cells = worley(p, 5) * 0.6 + worley(p, 10) * 0.27 + worley(p, 20) * 0.13;
    // Perlin-Worley : le Perlin relie les masses, le Worley les fait bourgeonner.
    float puffy = clamp((soft - (cells - 1.0)) / (2.0 - cells), 0.0, 1.0);
    puffy = mix(cells, puffy, 0.45);
    float fine = worley(p, 8) * 0.55 + worley(p, 16) * 0.3 + worley(p, 32) * 0.15;
    gl_FragColor = vec4(smoothstep(0.2, 0.85, puffy), fine, soft, 1.0);
  }
`

/** Calcule la texture de bruit. À libérer avec `dispose()`. */
export const createCloudNoise = (gl: THREE.WebGLRenderer) => renderVolume(gl, NOISE_SIZE, fragment)
