import type * as THREE from 'three'
import { PERIODIC_HASH_GLSL, renderVolume } from './volumeTexture'

/** Côté (voxels) de la texture de houle. */
export const WAVE_SIZE = 128

/**
 * Houle précalculée : pente du bruit dans RVB (codée 0,5 + 0,2 × pente, par
 * cellule), hauteur dans A (0 à 1). Une lecture donne la pente, qui demandait
 * sinon d'évaluer quatre fois un bruit à plusieurs échelles. Deux échelles
 * (14 et 29 cellules) par lecture.
 */
const fragment = /* glsl */ `
  uniform float uSlice;
  varying vec2 vUv;
  ${PERIODIC_HASH_GLSL}
  float waves(vec3 p) {
    return perlin(p, 14) + 0.5 * perlin(p, 29);
  }
  void main() {
    vec3 p = vec3(vUv, uSlice);
    const float e = 0.0035;
    vec3 slope = vec3(
      waves(p + vec3(e, 0.0, 0.0)) - waves(p - vec3(e, 0.0, 0.0)),
      waves(p + vec3(0.0, e, 0.0)) - waves(p - vec3(0.0, e, 0.0)),
      waves(p + vec3(0.0, 0.0, e)) - waves(p - vec3(0.0, 0.0, e))
    ) / (2.0 * e * 14.0);
    gl_FragColor = vec4(clamp(slope * 0.2 + 0.5, 0.0, 1.0), clamp(waves(p) * 0.7 + 0.5, 0.0, 1.0));
  }
`

/** Calcule la texture de houle. À libérer avec `dispose()`. */
export const createWaveNoise = (gl: THREE.WebGLRenderer) => renderVolume(gl, WAVE_SIZE, fragment)
