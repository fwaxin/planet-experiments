import * as THREE from 'three'
import { GLOBE_RADIUS } from '../../lib/geo'
import { HEX_SPACING } from '../../lib/hexGrid'

/** Luminosité des points (0 à 1). */
export const DOT_INTENSITY = 0.55

/** Finesse de la grille selon le zoom, partagée avec le sol (DottedEarth). */
export interface DotLod {
  /** Présence des niveaux 1 et 2 (0 à 1). Le niveau 0 est toujours là. */
  middle: number
  fine: number
  /** Espacement apparent (rad), entre les trois niveaux. */
  spacing: number
  /** Taille d'un pixel à une distance de 1. */
  pixel: number
}

export function dotLod(camera: THREE.Camera, height: number, pixelRatio: number): DotLod {
  const cam = camera as THREE.PerspectiveCamera
  const pixel = (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / height
  // Espacement à l'écran, en pixels CSS, au point de la surface le plus proche.
  const gap = HEX_SPACING / (pixel * Math.max(cam.position.length() - GLOBE_RADIUS, 0.01))
  const middle = THREE.MathUtils.smoothstep(gap, 1.9, 3)
  const fine = THREE.MathUtils.smoothstep(gap, 10, 17)
  return { middle, fine, spacing: HEX_SPACING * (2 - middle) * (1 - 0.42 * fine), pixel: pixel / pixelRatio }
}

/**
 * Part du relief conservée selon l'angle de vue. Le relief est très exagéré : de profil,
 * au bord du globe, il dépasserait dans l'atmosphère, calculée pour une sphère lisse, et
 * semblerait transparent. Il s'aplatit donc en approchant du bord.
 * n : direction du point (sphère unité), partagée par le sol et les points.
 */
export const RELIEF_FADE_GLSL = /* glsl */ `
  float reliefFade(vec3 n) {
    return smoothstep(0.04, 0.42, dot(n, normalize(cameraPosition - n)));
  }
`

/**
 * Couleur des points, partagée avec le sol : quand ils deviennent trop fins pour
 * l'écran, le sol prend leur teinte moyenne au lieu d'un moiré.
 */
export const DOT_GLSL = /* glsl */ `
  uniform vec3 uDotColor;
  uniform vec3 uDotShade;
  uniform float uDotSpacing;
  uniform float uDotPixel;

  // relief : normale du terrain, inclinée par la pente.
  vec3 dotColor(vec3 n, vec3 relief, vec3 v, vec3 sunDir) {
    float facing = clamp(dot(n, v), 0.0, 1.0);
    float sun = max(dot(n, sunDir), 0.0);
    vec3 col = mix(uDotShade, uDotColor, smoothstep(0.2, 0.95, sun * 0.55 + facing * 0.5));
    float spec = pow(max(dot(relief, normalize(sunDir + v)), 0.0), 24.0);
    col += vec3(1.0, 0.95, 0.85) * spec * 0.3;
    // Versants au soleil plus clairs, versants opposés plus sombres.
    float slope = clamp(1.0 + (dot(relief, sunDir) - dot(n, sunDir)) * 1.05, 0.62, 1.35);
    return col * (0.6 + 0.4 * sun) * slope * ${DOT_INTENSITY.toFixed(3)};
  }

  // 1 : points distincts ; 0 : plus fins que l'écran.
  float dotVisibility(float facing, float dist) {
    return smoothstep(1.5, 3.4, uDotSpacing * sqrt(max(facing, 0.0)) / (uDotPixel * dist));
  }
`

/** Uniforms de DOT_GLSL. */
export const createDotUniforms = () => ({
  uDotColor: { value: new THREE.Color() },
  uDotShade: { value: new THREE.Color() },
  uDotSpacing: { value: HEX_SPACING },
  uDotPixel: { value: 0.001 },
})

export function syncDotUniforms(u: Record<string, THREE.IUniform>, lod: DotLod, accent: string, shade: string) {
  ;(u.uDotColor.value as THREE.Color).set(accent)
  ;(u.uDotShade.value as THREE.Color).set(shade)
  u.uDotSpacing.value = lod.spacing
  u.uDotPixel.value = lod.pixel
}
