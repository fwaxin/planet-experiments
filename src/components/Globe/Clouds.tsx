import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { QUALITY_LEVEL, type Quality } from '../../hooks/useGraphicsSettings'
import { GLOBE_RADIUS } from '../../lib/geo'
import { CLOUD_INNER, CLOUD_OUTER, CLOUD_UV_GLSL, cloudUniforms, setCloudQuality, stepClouds, syncCloudUniforms } from './cloudMap'
import { createCloudNoise } from './cloudNoise'
import { CloudPass, type CloudDetail, type CloudLight } from './cloudPass'
import { CLOUD_SHAPE_GLSL } from './cloudShape'
import { type Palette, usePalette } from './palettes'
import { SUN_VIEW_DIR, THEME } from './theme'

// Nuages, en trois niveaux qui partagent la même météo (cloudMap.ts), le même bruit
// (cloudShape.ts) et la même lumière :
// 0. léger : une seule couche, ombrée d'après son relief ;
// 1. équilibré : volume calculé hors écran (cloudPass.ts), à pas larges ;
// 2. réaliste : même volume, à pas fins et ombres plus précises.

const vertex = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldPos = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`

/** Affichage : hautes lumières compressées en douceur, les sommets gardent leur modelé. */
const OUTPUT_GLSL = /* glsl */ `
    gl_FragColor = vec4(1.0 - exp(-col), 1.0);
    #include <colorspace_fragment>
    gl_FragColor = vec4(gl_FragColor.rgb * alpha, alpha);
`

const displayFragment = /* glsl */ `
  uniform sampler2D uClouds;
  void main() {
    vec4 c = texelFetch(uClouds, ivec2(gl_FragCoord.xy), 0);
    float alpha = c.a;
    if (alpha < 0.002) discard;
    vec3 col = c.rgb / alpha;
    ${OUTPUT_GLSL}
  }
`

const layerFragment = /* glsl */ `
  precision highp sampler3D;
  uniform vec3 uSunDir;
  uniform vec3 uSunCol;
  uniform vec3 uAmbient;
  uniform vec3 uHaze;
  uniform float uPixelAngle;
  varying vec3 vWorldPos;
  ${CLOUD_UV_GLSL}
  ${CLOUD_SHAPE_GLSL}

  // Densité (x, 0 = ciel clair) et hauteur du sommet (y) en un point de la couche.
  vec2 column(vec3 p, vec4 map, float lod) {
    float shape = cloudMass(p, lod);
    float d = remap01(map.r, (1.0 - shape) * mix(0.66, 0.84, map.g));
    return vec2(d, d * cloudCeiling(map) * mix(0.4, 1.0, shape));
  }

  void main() {
    vec3 rd = normalize(vWorldPos - cameraPosition);
    // Couche unique, à mi-hauteur des nuages.
    float b = dot(cameraPosition, rd);
    float h = b * b - dot(cameraPosition, cameraPosition) + LAYER * LAYER;
    if (h < 0.0) discard;
    float dist = -b - sqrt(h);
    vec3 p = cameraPosition + rd * dist;
    vec3 n = p / LAYER;
    vec4 map = cloudMap(n);
    if (max(map.r, map.b) < 0.02) discard;

    float day = smoothstep(-0.2, 0.35, dot(n, uSunDir));
    float alpha = 0.0;
    vec3 col = vec3(0.0);
    if (map.r > 0.02) {
      float lod = cloudLod(dist * uPixelAngle);
      vec2 here = column(p, map, lod);
      float d = cloudErode(here.x, p, lod, 0.3);
      if (d > 0.0) {
        // Relief : le nuage voisin, côté soleil, est-il plus haut (ombre) ou plus bas ?
        vec3 sunT = uSunDir - n * dot(uSunDir, n);
        vec3 toSun = sunT / max(length(sunT), 0.001);
        float rise = column(p + toSun * 0.007, map, lod + 0.5).y - here.y;
        float lit = clamp(0.6 - rise * 2.6 + (here.y - 0.25) * 0.5, 0.12, 1.0);
        col = uSunCol * day * lit * 1.15 + uAmbient * mix(0.6, 1.1, here.y);
        // Opacité selon l'épaisseur traversée : cœur opaque, bords et nappes translucides.
        alpha = 1.0 - exp(-d * here.y / here.x * mix(8.0, 22.0, map.g));
      }
    }
    if (map.b > 0.01) {
      float a = cirrusAlpha(p, map.b);
      float under = alpha * (1.0 - a);
      col = ((uSunCol * 0.85 * day + uAmbient) * a + col * under) / max(a + under, 0.001);
      alpha = a + under;
    }
    if (alpha < 0.002) discard;

    // Voile atmosphérique vers le bord du disque.
    float facing = clamp(dot(-rd, n), 0.0, 1.0);
    col = mix(col, uHaze, pow(1.0 - facing, 3.0) * 0.6);
    alpha *= mix(0.3, 1.0, smoothstep(0.0, 0.35, facing));
    ${OUTPUT_GLSL}
  }
`

const white = new THREE.Color(1, 1, 1)
const sky = new THREE.Color(THEME.sky)
const tmp = new THREE.Color()

const createLight = (): CloudLight => ({
  sunDir: new THREE.Vector3(),
  sun: new THREE.Color(),
  ambient: new THREE.Color(),
  haze: new THREE.Color(),
})

/** Blanc naturel : soleil à peine réchauffé par la palette, ombres gris-bleu. */
function updateLight(light: CloudLight, palette: Palette, camera: THREE.Camera) {
  light.sunDir.copy(SUN_VIEW_DIR).applyQuaternion(camera.quaternion)
  light.sun.set(palette.glowWarm).lerp(white, 0.82).multiplyScalar(1.1)
  light.ambient.set(palette.atmosphere).lerp(tmp.set('#8fa3bd'), 0.6).multiplyScalar(0.42)
  light.haze.copy(sky).lerp(tmp.set(palette.atmosphere), 0.5).multiplyScalar(1.2)
}

const DETAIL: Record<'medium' | 'high', CloudDetail> = {
  medium: { steps: 11, sunTaps: 1 },
  high: { steps: 22, sunTaps: 3 },
}

/** Couleur déjà multipliée par l'opacité (prémultipliée). */
const BLENDING = {
  transparent: true,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
} as const

/** Nuages autour de la planète. */
export function Clouds({ quality }: { quality: Quality }) {
  useEffect(() => setCloudQuality(QUALITY_LEVEL[quality]), [quality])
  // Clé = niveau : le calcul hors écran est recréé avec la bonne finesse.
  return quality === 'low' ? <CloudLayer /> : <VolumeClouds key={quality} detail={DETAIL[quality]} />
}

/** Niveaux équilibré et réaliste : le maillage affiche l'image calculée par CloudPass, ce
 * qui garde l'ordre de profondeur avec les arcs et les marqueurs. */
function VolumeClouds({ detail }: { detail: CloudDetail }) {
  const palette = usePalette()
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const passRef = useRef<CloudPass | null>(null)
  const uniforms = useMemo(() => ({ uClouds: { value: null as THREE.Texture | null } }), [])
  const light = useMemo(() => createLight(), [])

  useEffect(
    () => () => {
      passRef.current?.dispose()
      passRef.current = null
    },
    [],
  )

  useFrame(({ camera, clock, gl }) => {
    const u = materialRef.current?.uniforms
    if (!u) return
    // Une bande de la carte des nuages par image (coût faible et régulier).
    stepClouds(gl, clock.elapsedTime)
    updateLight(light, palette, camera)
    passRef.current ??= new CloudPass(gl, detail)
    u.uClouds.value = passRef.current.render(gl, camera as THREE.PerspectiveCamera, clock.elapsedTime, light)
  })

  return (
    <mesh renderOrder={2}>
      <sphereGeometry args={[CLOUD_OUTER * GLOBE_RADIUS, 96, 48]} />
      <shaderMaterial ref={materialRef} vertexShader={vertex} fragmentShader={displayFragment} uniforms={uniforms} {...BLENDING} />
    </mesh>
  )
}

/** Niveau léger : une seule couche, dessinée directement dans la scène. */
function CloudLayer() {
  const palette = usePalette()
  const size = useThree((s) => s.size)
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const noiseRef = useRef<THREE.WebGL3DRenderTarget | null>(null)
  const light = useMemo(() => createLight(), [])
  const uniforms = useMemo(
    () => ({
      ...cloudUniforms,
      uNoise: { value: null as THREE.Texture | null },
      uTime: { value: 0 },
      uPixelAngle: { value: 0 },
      uSunDir: { value: new THREE.Vector3() },
      uSunCol: { value: new THREE.Color() },
      uAmbient: { value: new THREE.Color() },
      uHaze: { value: new THREE.Color() },
    }),
    [],
  )
  const defines = useMemo(() => ({ LAYER: (THREE.MathUtils.lerp(CLOUD_INNER, CLOUD_OUTER, 0.35) * GLOBE_RADIUS).toFixed(5) }), [])

  useEffect(
    () => () => {
      noiseRef.current?.dispose()
      noiseRef.current = null
    },
    [],
  )

  useFrame(({ camera, clock, gl }) => {
    const u = materialRef.current?.uniforms
    if (!u) return
    stepClouds(gl, clock.elapsedTime)
    syncCloudUniforms(u)
    updateLight(light, palette, camera)
    noiseRef.current ??= createCloudNoise(gl)
    u.uNoise.value = noiseRef.current.texture
    u.uTime.value = clock.elapsedTime
    const fov = THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov)
    u.uPixelAngle.value = (2 * Math.tan(fov / 2)) / (size.height * gl.getPixelRatio())
    ;(u.uSunDir.value as THREE.Vector3).copy(light.sunDir)
    ;(u.uSunCol.value as THREE.Color).copy(light.sun)
    ;(u.uAmbient.value as THREE.Color).copy(light.ambient)
    ;(u.uHaze.value as THREE.Color).copy(light.haze)
  })

  return (
    <mesh renderOrder={2}>
      <sphereGeometry args={[CLOUD_OUTER * GLOBE_RADIUS, 96, 48]} />
      <shaderMaterial
        ref={materialRef}
        vertexShader={vertex}
        fragmentShader={layerFragment}
        uniforms={uniforms}
        defines={defines}
        {...BLENDING}
      />
    </mesh>
  )
}
