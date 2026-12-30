import { Html } from '@react-three/drei'
import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import type { AirTraffic as Traffic, TrafficPlane } from '../../flights'
import { GLOBE_RADIUS, latLngToVector3 } from '../../lib/geo'
import { CRUISE_RADIUS, planeGeometry } from './planeShape'

const EARTH_RADIUS_KM = 6371
/** Au-delà, un avion qui n'est plus capté reste sur place au lieu de filer tout droit. */
const MAX_DRIFT_S = 900
/** Durée du raccord entre l'estimation et un nouveau relevé. */
const GLIDE_S = 3
/** Distance maximale (px) entre le pointeur et l'avion visé. */
const PICK_RADIUS = 14
/** Déplacement (px) au-delà duquel un appui est une rotation du globe, pas un clic. */
const CLICK_SLOP = 5

// Chaque avion avance sur son grand cercle dans le vertex shader : rien à recalculer
// sur le processeur, quel que soit le nombre d'avions.
const vertexShader = /* glsl */ `
  attribute vec3 aUp;
  attribute vec3 aForward;
  attribute vec3 aFrom; // position affichée avant ce relevé
  attribute vec2 aMotion; // vitesse (rad/s), instant de la mesure (s)
  uniform float uTime;
  uniform float uRadius;
  uniform int uHidden;
  varying float vFade;
  void main() {
    float angle = aMotion.x * clamp(uTime - aMotion.y, 0.0, ${MAX_DRIFT_S.toFixed(1)});
    vec3 up = aUp * cos(angle) + aForward * sin(angle);
    vec3 forward = aForward * cos(angle) - aUp * sin(angle);
    // Nouveau relevé : l'avion glisse de l'ancienne estimation à la mesure.
    vec3 center = normalize(mix(aFrom, up, smoothstep(0.0, ${GLIDE_S.toFixed(1)}, uTime))) * uRadius;
    // Taille constante à l'écran, réduite de loin pour garder les zones denses lisibles.
    float size = mix(0.014, 0.0055, smoothstep(1.4, 2.9, length(cameraPosition)));
    if (gl_InstanceID == uHidden) size = 0.0;
    // Vus par la tranche au bord du disque, ils formeraient une traînée blanche.
    vFade = smoothstep(0.08, 0.4, dot(up, normalize(cameraPosition - center)));
    vec2 p = position.xy * size * distance(cameraPosition, center);
    gl_Position = projectionMatrix * viewMatrix * vec4(center + cross(forward, up) * p.x + forward * p.y, 1.0);
  }
`
const fragmentShader = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vFade;
  void main() {
    gl_FragColor = vec4(uColor, uOpacity * vFade);
    #include <colorspace_fragment>
  }
`

interface Fleet {
  geometry: THREE.InstancedBufferGeometry
  up: Float32Array
  forward: Float32Array
  motion: Float32Array
}

function buildFleet({ planes, receivedAt }: Traffic): Fleet {
  const up = new Float32Array(planes.length * 3)
  const forward = new Float32Array(planes.length * 3)
  const from = new Float32Array(planes.length * 3)
  const motion = new Float32Array(planes.length * 2)
  const u = new THREE.Vector3()
  const f = new THREE.Vector3()
  const east = new THREE.Vector3()
  planes.forEach((plane, i) => {
    latLngToVector3(plane.lat, plane.lng, 1, u)
    f.set(0, 1, 0).addScaledVector(u, -u.y).normalize()
    east.crossVectors(f, u)
    const heading = THREE.MathUtils.degToRad(plane.track)
    f.multiplyScalar(Math.cos(heading)).addScaledVector(east, Math.sin(heading))
    u.toArray(up, i * 3)
    f.toArray(forward, i * 3)
    if (plane.from) latLngToVector3(plane.from.lat, plane.from.lng, 1, u)
    u.toArray(from, i * 3)
    motion[i * 2] = plane.speedKmh / 3600 / EARTH_RADIUS_KM
    // Relatif à la réception : un horodatage absolu dépasserait la précision des flottants.
    motion[i * 2 + 1] = (plane.seenAt - receivedAt) / 1000
  })
  const geometry = new THREE.InstancedBufferGeometry()
  geometry.index = planeGeometry.index
  geometry.setAttribute('position', planeGeometry.getAttribute('position'))
  geometry.setAttribute('aUp', new THREE.InstancedBufferAttribute(up, 3))
  geometry.setAttribute('aForward', new THREE.InstancedBufferAttribute(forward, 3))
  geometry.setAttribute('aFrom', new THREE.InstancedBufferAttribute(from, 3))
  geometry.setAttribute('aMotion', new THREE.InstancedBufferAttribute(motion, 2))
  geometry.instanceCount = planes.length
  return { geometry, up, forward, motion }
}

/** Position d'un avion : même calcul que le vertex shader. */
function planePosition({ up, forward, motion }: Fleet, i: number, time: number, target: THREE.Vector3) {
  const angle = motion[i * 2] * THREE.MathUtils.clamp(time - motion[i * 2 + 1], 0, MAX_DRIFT_S)
  const c = Math.cos(angle) * CRUISE_RADIUS
  const s = Math.sin(angle) * CRUISE_RADIUS
  const k = i * 3
  return target.set(
    up[k] * c + forward[k] * s,
    up[k + 1] * c + forward[k + 1] * s,
    up[k + 2] * c + forward[k + 2] * s,
  )
}

/** Cosinus de l'angle (depuis la caméra) au-delà duquel un avion est caché par la planète. */
const horizonCos = (distance: number) =>
  Math.cos(Math.acos(GLOBE_RADIUS / distance) + Math.acos(GLOBE_RADIUS / CRUISE_RADIUS))

const tmp = new THREE.Vector3()

interface Props {
  traffic: Traffic
  /** Indicatif du vol suivi, dessiné à part par LiveFlight ; les autres s'effacent un peu. */
  tracked: string | null
  onSelect: (plane: TrafficPlane) => void
}

/** Tous les avions en vol : survol pour l'indicatif, clic pour suivre. */
export function AirTraffic({ traffic, tracked, onSelect }: Props) {
  const camera = useThree((s) => s.camera)
  const gl = useThree((s) => s.gl)
  const connected = useThree((s) => s.events.connected) as HTMLElement | undefined
  const element = connected ?? gl.domElement

  const fleet = useMemo(() => buildFleet(traffic), [traffic])
  useEffect(() => () => fleet.geometry.dispose(), [fleet])
  const hidden = useMemo(
    () => (tracked ? traffic.planes.findIndex((p) => p.callsign === tracked) : -1),
    [traffic, tracked],
  )

  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const labelRef = useRef<THREE.Group>(null)
  const pointer = useRef<{ x: number; y: number } | null>(null)
  // Par indicatif, pour garder l'étiquette d'un relevé à l'autre.
  const [hovered, setHovered] = useState<string | null>(null)
  const hoveredIndex = useMemo(
    () => (hovered ? traffic.planes.findIndex((p) => p.callsign === hovered) : -1),
    [traffic, hovered],
  )

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uRadius: { value: CRUISE_RADIUS },
      uHidden: { value: -1 },
      uOpacity: { value: 1 },
      uColor: { value: new THREE.Color('#d9f1ff') },
    }),
    [],
  )

  useEffect(() => {
    const pick = (clientX: number, clientY: number): TrafficPlane | null => {
      const rect = gl.domElement.getBoundingClientRect()
      const time = (Date.now() - traffic.receivedAt) / 1000
      const distance = camera.position.length()
      const minDot = horizonCos(distance) * distance * CRUISE_RADIUS
      let best = -1
      let bestSq = PICK_RADIUS ** 2
      for (let i = 0; i < traffic.planes.length; i++) {
        if (i === hidden) continue
        planePosition(fleet, i, time, tmp)
        if (tmp.dot(camera.position) < minDot) continue
        tmp.project(camera)
        const dx = rect.left + ((tmp.x + 1) / 2) * rect.width - clientX
        const dy = rect.top + ((1 - tmp.y) / 2) * rect.height - clientY
        const sq = dx * dx + dy * dy
        if (sq < bestSq) {
          bestSq = sq
          best = i
        }
      }
      return traffic.planes[best] ?? null
    }

    let frame = 0
    let down: { x: number; y: number } | null = null
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return
      pointer.current = { x: e.clientX, y: e.clientY }
      // Une recherche par image au plus, et aucune pendant une rotation.
      frame ||= requestAnimationFrame(() => {
        frame = 0
        const at = pointer.current
        setHovered(at && e.buttons === 0 ? (pick(at.x, at.y)?.callsign ?? null) : null)
      })
    }
    const onLeave = () => {
      pointer.current = null
      setHovered(null)
    }
    const onDown = (e: PointerEvent) => {
      down = e.isPrimary && e.button === 0 ? { x: e.clientX, y: e.clientY } : null
    }
    const onUp = (e: PointerEvent) => {
      if (!down || !e.isPrimary) return
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y)
      down = null
      if (moved > CLICK_SLOP) return
      const plane = pick(e.clientX, e.clientY)
      if (plane) onSelect(plane)
    }
    element.addEventListener('pointermove', onMove)
    element.addEventListener('pointerleave', onLeave)
    element.addEventListener('pointerdown', onDown)
    // Sur window : OrbitControls capture le pointeur pendant l'appui.
    window.addEventListener('pointerup', onUp)
    return () => {
      cancelAnimationFrame(frame)
      element.removeEventListener('pointermove', onMove)
      element.removeEventListener('pointerleave', onLeave)
      element.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointerup', onUp)
    }
  }, [camera, gl, element, fleet, traffic, hidden, onSelect])

  useEffect(() => {
    if (hoveredIndex < 0) return
    element.style.setProperty('cursor', 'pointer')
    return () => {
      element.style.removeProperty('cursor')
    }
  }, [element, hoveredIndex])

  useFrame(() => {
    const time = (Date.now() - traffic.receivedAt) / 1000
    const u = materialRef.current?.uniforms
    if (u) {
      u.uTime.value = time
      u.uHidden.value = hidden
      u.uOpacity.value = tracked ? 0.3 : 0.8
    }
    if (labelRef.current && hoveredIndex >= 0) planePosition(fleet, hoveredIndex, time, labelRef.current.position)
  })

  return (
    <>
      <mesh geometry={fleet.geometry} frustumCulled={false} renderOrder={3}>
        <shaderMaterial
          ref={materialRef}
          vertexShader={vertexShader}
          fragmentShader={fragmentShader}
          uniforms={uniforms}
          transparent
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>
      {hovered && hoveredIndex >= 0 && (
        <group ref={labelRef}>
          <Html zIndexRange={[7, 0]} style={{ pointerEvents: 'none' }}>
            <div className="marker-label marker-label--flight">{hovered}</div>
          </Html>
        </group>
      )}
    </>
  )
}
