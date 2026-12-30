import { useFrame, useThree } from '@react-three/fiber'
import { use, useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import type { BorderStyle } from '../../hooks/useGraphicsSettings'
import { BORDER_STEP, loadBorders } from '../../lib/borders'
import { loadElevation } from '../../lib/elevation'
import { GLOBE_RADIUS } from '../../lib/geo'
import { HEX_SPACING } from '../../lib/hexGrid'
import { runSliced } from '../../lib/slices'
import { BORDER_LIFT, buildBorders } from './borderGeometry'
import { approachLevel, zoneLevel } from './borderZone'
import { dotLod, RELIEF_FADE_GLSL } from './dotShading'

// Frontières, en trois styles :
// - perles : points lumineux posés sur le tracé, plus serrés de près ;
// - grille : les points des continents qui suivent le tracé s'illuminent, en une chaîne
//   large d'un seul point ;
// - dense : même chaîne, sur une grille qui se resserre autour des frontières (DotField).
//
// Apparition : une vague part du centre de la vue et chaque tracé s'écrit sur son
// passage, avec un éclat au front.

/** Disparition (secondes). */
const FADE_OUT = 0.45
/** Style dense : le tracé s'écrit juste après le resserrement de la grille (secondes). */
const DENSE_DELAY = 0.5

const vertex = /* glsl */ `
  attribute vec3 aPosition;
  attribute vec2 aInfo;   // niveau, avancée le long du tracé
  uniform vec3 uOrigin;   // centre de la vue à l'activation
  uniform float uReveal;  // secondes depuis l'activation
  uniform float uOpacity;
  uniform float uStrength; // intensité selon le zoom
  uniform float uLevels[5]; // présence de chaque niveau
  uniform float uSize;    // rayon d'un point (rad)
  varying vec2 vPos;
  varying float vAlpha;
  varying float vFlash;

  ${RELIEF_FADE_GLSL}

  void main() {
    vec3 n = normalize(aPosition);
    vec3 center = n * mix(${(GLOBE_RADIUS * BORDER_LIFT).toFixed(4)}, length(aPosition), reliefFade(n));
    float facing = dot(n, normalize(cameraPosition - center));

    // Vague d'apparition, qui parcourt chaque tracé d'un bout à l'autre.
    float wait = acos(clamp(dot(n, uOrigin), -1.0, 1.0)) + aInfo.y * 0.45;
    float t = clamp((uReveal * 0.62 - wait) / 0.2, 0.0, 1.0);
    vFlash = sin(3.14159 * t);

    float level = uLevels[int(aInfo.x + 0.5)];
    vAlpha = uOpacity * level * smoothstep(0.0, 0.35, t) * smoothstep(0.08, 0.35, facing);
    vAlpha *= clamp(uStrength + vFlash * 0.5, 0.0, 1.0);
    if (vAlpha <= 0.004) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // hors champ
      return;
    }

    vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), n) + vec3(1e-5));
    vec3 north = cross(n, east);
    // Croissance avec un léger dépassement.
    float pop = 1.0 - pow(1.0 - t, 3.0) + 0.7 * vFlash;
    vPos = position.xy * 2.6;
    vec3 world = center + (east * vPos.x + north * vPos.y) * uSize * pop * mix(0.5, 1.0, level);
    // Profondeur avancée vers la caméra, pour ne pas être coupé par une pente.
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
    vec4 front = projectionMatrix * viewMatrix * vec4(world + normalize(cameraPosition - world) * 0.007, 1.0);
    gl_Position.z = front.z / front.w * gl_Position.w;
  }
`

const fragment = /* glsl */ `
  varying vec2 vPos;
  varying float vAlpha;
  varying float vFlash;
  void main() {
    float d = length(vPos);
    float edge = clamp(length(vec2(dFdx(d), dFdy(d))) * 0.75, 0.02, 1.0);
    float core = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, d);
    float falloff = max(1.0 - d / 2.6, 0.0);
    float halo = 0.35 * falloff * falloff * (1.0 - core);
    // Crème, plus blanc au passage de la vague.
    vec3 color = mix(vec3(1.0, 0.84, 0.6), vec3(1.0, 0.97, 0.92), clamp(vFlash, 0.0, 1.0));
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
    gl_FragColor = vec4(gl_FragColor.rgb * (core + halo), core) * vAlpha;
  }
`

function createUniforms() {
  return {
    uOrigin: { value: new THREE.Vector3(0, 0, 1) },
    uReveal: { value: 0 },
    uOpacity: { value: 1 },
    uStrength: { value: 1 },
    uLevels: { value: [1, 0, 0, 0, 0] },
    uSize: { value: 0.001 },
  }
}

interface Props {
  /** Style affiché, ou null si les frontières sont masquées. */
  style: BorderStyle | null
  /** Style dense : la grille resserrée (DotField) est prête. */
  denseReady: boolean
}

/** Frontières : laisse l'ancien style s'éteindre avant de faire apparaître le nouveau. */
export function Borders({ style, denseReady }: Props) {
  const [shown, setShown] = useState(style)
  if (shown === null && style !== null) setShown(style)
  if (shown === null) return null
  return <BorderLayer key={shown} style={shown} visible={shown === style} denseReady={denseReady} onGone={() => setShown(style)} />
}

interface LayerProps {
  style: BorderStyle
  visible: boolean
  denseReady: boolean
  onGone: () => void
}

function BorderLayer({ style, visible, denseReady, onGone }: LayerProps) {
  const elevation = use(loadElevation())
  const size = useThree((s) => s.size)
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const [geometry, setGeometry] = useState<THREE.BufferGeometry | null>(null)
  const [uniforms] = useState(createUniforms)
  const opacity = useRef(1)
  const gone = useRef(false)
  const revealed = useRef(0)
  /** Chaîne affichée (style grille), de 0 (trame large) à 2 (trame fine). */
  const chain = useRef<number | null>(null)

  useEffect(() => {
    let cancelled = false
    let stop = () => {}
    let built: THREE.BufferGeometry | null = null
    loadBorders()
      .then((lines) => {
        if (!cancelled) stop = runSliced(buildBorders(lines, elevation, style), (result) => setGeometry((built = result)))
      })
      .catch((error: unknown) => console.error('Frontières indisponibles', error))
    return () => {
      cancelled = true
      stop()
      built?.dispose()
    }
  }, [elevation, style])

  useFrame(({ camera, gl }, delta) => {
    const dt = Math.min(delta, 0.1)
    opacity.current = THREE.MathUtils.clamp(opacity.current + (visible ? dt : -dt) / FADE_OUT, 0, 1)
    if (!visible && !gone.current && (opacity.current === 0 || !geometry)) {
      gone.current = true
      onGone()
    }
    const u = materialRef.current?.uniforms
    if (!u) return
    // Le tracé attend la grille resserrée.
    if (style === 'dense' && revealed.current === 0) {
      if (!denseReady) return
      revealed.current = -DENSE_DELAY
    }
    if (revealed.current <= 0) (u.uOrigin.value as THREE.Vector3).copy(camera.position).normalize()
    revealed.current += dt
    u.uReveal.value = Math.max(0, revealed.current)
    u.uOpacity.value = opacity.current

    const pixelRatio = gl.getPixelRatio()
    const lod = dotLod(camera, size.height, pixelRatio)
    // Écart entre deux perles à l'écran, en pixels CSS.
    const gap = BORDER_STEP / (lod.pixel * pixelRatio * Math.max(camera.position.length() - GLOBE_RADIUS, 0.01))
    const smooth = THREE.MathUtils.smoothstep
    const levels = u.uLevels.value as number[]
    // Discrètes sur le globe entier, affirmées de près.
    u.uStrength.value = 0.3 + 0.6 * smooth(gap, 0.4, 2.4)
    if (style === 'beads') {
      const middle = smooth(gap, 0.6, 1.1)
      const fine = smooth(gap, 2.4, 3.8)
      levels.splice(0, 3, 1, middle, fine)
      u.uSize.value = BORDER_STEP * 0.27 * (4 - 2 * middle - 0.75 * fine)
    } else {
      // Une seule chaîne visible à la fois, celle de la trame affichée le long du tracé.
      const base = lod.fine > 0.6 ? 2 : lod.middle > 0.5 ? 1 : 0
      const target = style === 'dense' ? Math.max(base, zoneLevel(lod, camera, pixelRatio)) : base
      const now = approachLevel(chain.current, target, dt)
      chain.current = now
      levels.forEach((_, level) => (levels[level] = Math.max(0, 1 - Math.abs(now - level))))
      // Assez gros pour couvrir le point du continent, sans toucher le voisin.
      const chainSpacing = (HEX_SPACING * 2) / 2 ** now
      u.uSize.value = Math.min(lod.spacing * 0.32, chainSpacing * 0.41)
    }
  })

  if (!geometry) return null
  return (
    // Après les points des continents (-1), avant les arcs et les nuages.
    <mesh geometry={geometry} frustumCulled={false} renderOrder={-0.5}>
      <shaderMaterial
        ref={materialRef}
        vertexShader={vertex}
        fragmentShader={fragment}
        uniforms={uniforms}
        side={THREE.DoubleSide}
        transparent
        depthWrite={false}
        blending={THREE.CustomBlending}
        blendSrc={THREE.OneFactor}
        blendDst={THREE.OneMinusSrcAlphaFactor}
      />
    </mesh>
  )
}
