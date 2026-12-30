import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { getCoastMask, maskSampler } from '../../lib/dots'
import { groundSampler, RELIEF_LIFT, type Elevation } from '../../lib/elevation'
import { GLOBE_RADIUS } from '../../lib/geo'
import { HEX_LEVELS, HEX_SPACING, hexDots } from '../../lib/hexGrid'
import { createDotUniforms, DOT_GLSL, DOT_INTENSITY, dotLod, syncDotUniforms } from './dotShading'
import { usePalette } from './palettes'
import { SUN_VIEW_DIR } from './theme'

/** Rayon d'un point, en fraction de l'espacement. */
const DOT_FILL = 0.28
/** Le carré qui porte un point déborde pour contenir son halo. */
const QUAD = 2.4

// Points des continents, qui réagissent à la caméra et au soleil (qui suit la caméra) :
// - apparition : chaque point a son propre seuil ; en entrant dans la zone visible,
//   ils éclosent un à un (croissance avec léger dépassement + petit éclat), et une
//   vague part du centre de la vue au premier affichage ;
// - dégradé de couleur : accent au centre et côté soleil, teinte secondaire vers
//   le bord et côté ombre ;
// - relief : chaque point est éclairé selon la pente du terrain ;
// - ondulation lente de la luminosité, pour que la surface vive un peu.
const vertex = /* glsl */ `
  attribute vec3 aPosition; // longueur = altitude, direction = normale
  attribute vec4 aDot;      // taille, luminosité, pente vers l'est, pente vers le nord
  uniform vec3 uSunDir;
  uniform float uRadius;
  uniform float uPresence;
  uniform float uTime;
  uniform float uIntro;    // secondes depuis le premier affichage
  varying vec3 vColor;
  varying vec2 vPos;
  varying float vAlpha;

  ${DOT_GLSL}

  float rand(vec3 p) {
    return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
  }

  void main() {
    vec3 n = normalize(aPosition);
    vec3 toCamera = cameraPosition - aPosition;
    float dist = length(toCamera);
    vec3 v = toCamera / dist;
    float facing = clamp(dot(n, v), 0.0, 1.0);

    // Apparition : seuil propre à chaque point, vague d'ouverture (~2 s).
    float r = rand(n * 50.0);
    float intro = uIntro * 0.45 - (1.0 - facing) - r * 0.25;
    float t = clamp(min((facing - 0.12 - 0.4 * r) / 0.12, intro / 0.35), 0.0, 1.0);
    float pop = 1.0 - pow(1.0 - t, 3.0) + 0.35 * sin(3.14159 * t) * (1.0 - t);
    float flash = sin(3.14159 * t) * 0.5;

    vAlpha = uPresence * dotVisibility(facing, dist);
    if (t <= 0.0 || vAlpha <= 0.003) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // hors champ
      return;
    }

    vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), n) + vec3(1e-5));
    vec3 north = cross(n, east);
    vec3 relief = normalize(n - east * aDot.z - north * aDot.w);

    float wave = 0.92 + 0.08 * sin(uTime * 0.7 + dot(n, vec3(9.0, 6.0, 7.5)));
    vColor = dotColor(n, relief, v, uSunDir) * aDot.y * wave + uDotColor * flash * ${DOT_INTENSITY.toFixed(3)};

    // Un peu plus petits vers le bord du globe (profondeur).
    float size = uRadius * aDot.x * pop * mix(0.5, 1.0, smoothstep(0.05, 0.85, facing)) * mix(0.4, 1.0, uPresence);
    vPos = position.xy * ${QUAD.toFixed(1)};
    vec3 world = aPosition + (east * vPos.x + north * vPos.y) * size;
    gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
    // Profondeur avancée vers la caméra (sans déplacer le point à l'écran) : une
    // pente raide ne coupe pas le disque.
    vec4 front = projectionMatrix * viewMatrix * vec4(world + v * 0.006, 1.0);
    gl_Position.z = front.z / front.w * gl_Position.w;
  }
`

const fragment = /* glsl */ `
  varying vec3 vColor;
  varying vec2 vPos;
  varying float vAlpha;
  void main() {
    float d = length(vPos);
    // Bord lissé sur un pixel, quelle que soit la taille du point.
    float edge = clamp(length(vec2(dFdx(d), dFdy(d))) * 0.75, 0.02, 1.0);
    float core = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, d);
    // Cœur plus lumineux, et halo discret autour.
    float falloff = max(1.0 - d / ${QUAD.toFixed(1)}, 0.0);
    float halo = 0.2 * falloff * falloff * (1.0 - core);
    gl_FragColor = vec4(vColor * (0.85 + 0.45 * max(1.0 - d * d, 0.0)), 1.0);
    #include <colorspace_fragment>
    // Alpha prémultiplié : le cœur recouvre le sol, le halo s'y ajoute.
    gl_FragColor = vec4(gl_FragColor.rgb * (core + halo), core) * vAlpha;
  }
`

const corners = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0])

function createGeometry(position: number[], dot: number[]): THREE.InstancedBufferGeometry {
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(corners, 3))
  geometry.setIndex([0, 1, 2, 0, 2, 3])
  geometry.setAttribute('aPosition', new THREE.InstancedBufferAttribute(new Float32Array(position), 3))
  geometry.setAttribute('aDot', new THREE.InstancedBufferAttribute(new Float32Array(dot), 4))
  geometry.instanceCount = position.length / 3
  return geometry
}

/** Prépare les points des niveaux demandés, face par face ; renvoie une géométrie par niveau. */
function* buildDots(elevation: Elevation, from: number, to: number): Generator<void, THREE.InstancedBufferGeometry[]> {
  // Masque flouté des terres : ~0,5 sur le littoral, ~1 loin à l'intérieur.
  const coast = maskSampler(getCoastMask())
  const positions: number[][] = Array.from({ length: HEX_LEVELS }, () => [])
  const dots: number[][] = Array.from({ length: HEX_LEVELS }, () => [])
  const reach = 0.5 // degrés : pente moyenne autour du point, sans le détail trop heurté
  const ground = groundSampler(elevation)
  yield* hexDots(from, to, (p, lat, lng, level) => {
    // Racine : les reliefs moyens (Alpes, Rocheuses) ressortent, pas seulement l'Himalaya.
    const h = Math.sqrt(elevation.sample(lat, lng))
    // Posé juste au-dessus du sol affiché.
    const r = GLOBE_RADIUS * (1.0012 + ground(lat, lng) * RELIEF_LIFT)
    positions[level].push(p.x * r, p.y * r, p.z * r)
    const reachLng = reach / Math.max(Math.cos(THREE.MathUtils.degToRad(lat)), 0.1)
    const wrap = (x: number) => ((x + 540) % 360) - 180
    const slopeEast = elevation.sample(lat, wrap(lng + reachLng)) - elevation.sample(lat, wrap(lng - reachLng))
    const slopeNorth = elevation.sample(Math.min(90, lat + reach), lng) - elevation.sample(Math.max(-90, lat - reach), lng)
    // Plus petits le long des côtes, ce qui affine le tracé du littoral.
    const inland = THREE.MathUtils.smoothstep(coast(lat, lng), 0.5, 0.72)
    // Légère variation par point (stable d'un chargement à l'autre), plus d'éclat en altitude.
    const noise = Math.sin(p.x * 1271 + p.y * 3117 + p.z * 747) * 43758.5453
    const random = noise - Math.floor(noise)
    dots[level].push(
      (0.85 + 0.4 * h) * (0.55 + 0.45 * inland),
      (0.85 + 0.15 * random) * (0.85 + 0.38 * h),
      slopeEast * 3.5,
      slopeNorth * 3.5,
    )
  })
  return positions.slice(from, to + 1).map((position, i) => createGeometry(position, dots[from + i]))
}

function finish<T>(work: Generator<void, T>): T {
  for (;;) {
    const step = work.next()
    if (step.done) return step.value
  }
}

/** Continents en points : trois niveaux emboîtés, plus fins quand on s'approche. */
export function DotField({ elevation }: { elevation: Elevation }) {
  const palette = usePalette()
  const size = useThree((s) => s.size)
  const groupRef = useRef<THREE.Group>(null)
  const startRef = useRef<number | null>(null)
  const fineRef = useRef<THREE.InstancedBufferGeometry | null>(null)

  const coarse = useMemo(() => finish(buildDots(elevation, 0, 1)), [elevation])
  useEffect(() => () => coarse.forEach((g) => g.dispose()), [coarse])

  // Niveau fin (trois fois plus de points) : préparé après l'affichage, par petites étapes.
  useEffect(() => {
    const work = buildDots(elevation, 2, 2)
    let timer = 0
    const next = () => {
      const step = work.next()
      if (step.done) fineRef.current = step.value[0]
      else timer = window.setTimeout(next, 30)
    }
    timer = window.setTimeout(next, 1500)
    return () => {
      window.clearTimeout(timer)
      fineRef.current?.dispose()
      fineRef.current = null
    }
  }, [elevation])

  const empty = useMemo(() => createGeometry([], []), [])
  const uniforms = useMemo(
    () =>
      Array.from({ length: HEX_LEVELS }, () => ({
        ...createDotUniforms(),
        uSunDir: { value: SUN_VIEW_DIR.clone() },
        uRadius: { value: 0 },
        uPresence: { value: 1 },
        uTime: { value: 0 },
        uIntro: { value: 0 },
      })),
    [],
  )

  // Progression du niveau fin : il entre en fondu, même s'il est prêt alors qu'on est déjà près.
  const fineReady = useRef(0)
  useFrame(({ camera, clock, gl }, delta) => {
    startRef.current ??= clock.elapsedTime
    const lod = dotLod(camera, size.height, gl.getPixelRatio())
    fineReady.current = fineRef.current ? Math.min(1, fineReady.current + Math.min(delta, 0.1) * 2) : 0
    const fine = lod.fine * fineReady.current
    const spacing = HEX_SPACING * (2 - lod.middle) * (1 - 0.42 * fine)
    groupRef.current?.children.forEach((child, level) => {
      const mesh = child as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>
      if (level === 2) mesh.geometry = fineRef.current ?? empty
      const presence = level === 0 ? 1 : level === 1 ? lod.middle : fine
      mesh.visible = presence > 0.003
      const u = mesh.material.uniforms
      syncDotUniforms(u, lod, palette.accent, palette.shade)
      u.uRadius.value = spacing * DOT_FILL * GLOBE_RADIUS
      u.uPresence.value = presence
      u.uTime.value = clock.elapsedTime
      u.uIntro.value = clock.elapsedTime - startRef.current!
      ;(u.uSunDir.value as THREE.Vector3).copy(SUN_VIEW_DIR).applyQuaternion(camera.quaternion)
    })
  })

  return (
    <group ref={groupRef}>
      {uniforms.map((levelUniforms, level) => (
        // Juste après le sol, avant les autres objets transparents (arcs, nuages…).
        <mesh key={level} geometry={coarse[level] ?? empty} frustumCulled={false} renderOrder={-1}>
          <shaderMaterial
            vertexShader={vertex}
            fragmentShader={fragment}
            uniforms={levelUniforms}
            transparent
            depthWrite={false}
            blending={THREE.CustomBlending}
            blendSrc={THREE.OneFactor}
            blendDst={THREE.OneMinusSrcAlphaFactor}
          />
        </mesh>
      ))}
    </group>
  )
}
