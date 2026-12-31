import { NOISE_SIZE } from './cloudNoise'

/**
 * Forme des nuages, commune à tous les niveaux : la carte (cloudMap.ts) donne la
 * couverture, le bruit 3D sculpte. Le bruit n'est pas transporté par le vent : il ne
 * peut donc pas s'étirer. À inclure après `CLOUD_UV_GLSL`.
 */
export const CLOUD_SHAPE_GLSL = /* glsl */ `
  uniform sampler3D uNoise;
  uniform float uTime;
  const float SHAPE_FREQ = 9.0;
  const float DETAIL_FREQ = 37.0;

  float remap01(float x, float lo) { return clamp((x - lo) / (1.0 - lo), 0.0, 1.0); }
  vec3 cloudDrift() { return vec3(uTime * 0.0006, 0.0, -uTime * 0.0004); }

  // Finesse de lecture du bruit pour un pixel de cette taille (unités monde).
  float cloudLod(float pixel) { return log2(max(pixel * SHAPE_FREQ * ${NOISE_SIZE.toFixed(1)}, 1.0)); }

  // Sommet : nappes basses et plates, ou tours convectives.
  float cloudCeiling(vec4 map) { return mix(0.42, 1.0, map.g) * mix(0.45, 1.0, map.r); }
  float cloudMass(vec3 p, float lod) {
    return textureLod(uNoise, (p + cloudDrift()) * SHAPE_FREQ, max(lod, 0.0)).r;
  }
  // Bords rongés par le bruit fin : filaments à la base, bourgeons au sommet.
  float cloudErode(float d, vec3 p, float lod, float hf) {
    float dl = lod + 2.0; // log2(DETAIL_FREQ / SHAPE_FREQ)
    float worley = textureLod(uNoise, (p - cloudDrift()) * DETAIL_FREQ, max(dl, 0.0)).g;
    float erode = mix(worley, 1.0 - worley, smoothstep(0.1, 0.45, hf));
    return remap01(d, erode * 0.5 * (1.0 - smoothstep(2.5, 5.0, dl)));
  }

  // Cirrus : voile de glace au-dessus de la couche, lu une seule fois. Fibres
  // étirées, déformées par un bruit large pour qu'elles ondulent.
  float cirrusAlpha(vec3 p, float veil) {
    vec3 q = p * vec3(2.6, 9.0, 2.6);
    q += (textureLod(uNoise, p * 2.0, 0.0).b - 0.5) * 0.7;
    float strands = texture(uNoise, q).b * 0.5 + texture(uNoise, q * 2.7).b * 0.3 + texture(uNoise, q * 7.1).b * 0.2;
    return veil * smoothstep(0.46, 0.68, strands) * 0.26;
  }
`
