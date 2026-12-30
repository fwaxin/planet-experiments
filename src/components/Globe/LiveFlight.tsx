import { Html, Line } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { use, useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { Airport } from '../../flights'
import type { TrackedFlight } from '../../hooks/useFlightTracking'
import { loadElevation, markerRadius, markerScale } from '../../lib/elevation'
import { estimatePosition } from '../../lib/flight'
import { latLngToVector3, slerpUnit, type LatLng } from '../../lib/geo'
import { usePalette } from './palettes'
import { CRUISE_RADIUS, planeGeometry } from './planeShape'

const GROUND_RADIUS = 1.006
/** Taille apparente de l'avion, constante quel que soit le zoom. */
const PLANE_SCALE = 0.034
const SEGMENTS = 96

/** Portion de trajet sur le grand cercle, qui monte au départ ou descend à l'arrivée. */
function pathPoints(from: LatLng, to: LatLng, ground: 'start' | 'end'): THREE.Vector3[] {
  const a = latLngToVector3(from.lat, from.lng, 1)
  const b = latLngToVector3(to.lat, to.lng, 1)
  return Array.from({ length: SEGMENTS + 1 }, (_, i) => {
    const t = i / SEGMENTS
    const climb = THREE.MathUtils.smoothstep(ground === 'start' ? t : 1 - t, 0, 0.12)
    return slerpUnit(a, b, t).multiplyScalar(THREE.MathUtils.lerp(GROUND_RADIUS, CRUISE_RADIUS, climb))
  })
}

const tmp = new THREE.Vector3()

/** Masque une étiquette quand son point passe derrière la planète. */
function fadeBehind(label: HTMLElement | null, position: THREE.Vector3, camera: THREE.Camera) {
  if (!label) return
  const facing = tmp.copy(position).normalize().dot(camera.position) / camera.position.length()
  label.style.opacity = String(THREE.MathUtils.smoothstep(facing, 0.1, 0.3))
}

function AirportMarker({ airport, color }: { airport: Airport; color: string }) {
  const elevation = use(loadElevation())
  const position = useMemo(
    () => latLngToVector3(airport.lat, airport.lng, markerRadius(elevation, airport.lat, airport.lng)),
    [airport, elevation],
  )
  const quaternion = useMemo(
    () => new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), position.clone().normalize()),
    [position],
  )
  const labelRef = useRef<HTMLDivElement>(null)
  const groupRef = useRef<THREE.Group>(null)
  useFrame(({ camera }) => {
    groupRef.current?.scale.setScalar(markerScale(camera.position.distanceTo(position)))
    fadeBehind(labelRef.current, position, camera)
  })
  return (
    <group ref={groupRef} position={position} quaternion={quaternion}>
      <mesh>
        <circleGeometry args={[0.009, 24]} />
        {/* Transparent : dessiné après les points du sol, qui sinon passeraient devant. */}
        <meshBasicMaterial color={color} transparent toneMapped={false} />
      </mesh>
      <Html zIndexRange={[5, 0]} style={{ pointerEvents: 'none' }}>
        <div ref={labelRef} className="marker-label">
          <span className="marker-label__index" style={{ background: color }}>
            {airport.code}
          </span>
          {airport.city}
        </div>
      </Html>
    </group>
  )
}

/** Avion suivi en direct : il avance en continu entre deux mesures. */
export function LiveFlight({ flight }: { flight: TrackedFlight }) {
  const palette = usePalette()
  const { fix, route } = flight
  const planeRef = useRef<THREE.Group>(null)
  const materialRef = useRef<THREE.MeshBasicMaterial>(null)
  const labelRef = useRef<HTMLDivElement>(null)
  const shown = useRef<THREE.Vector3 | null>(null)

  // Recalculé à chaque mesure : l'écart avec l'avion reste invisible entre deux.
  const flown = useMemo(() => route && pathPoints(route.origin, fix, 'start'), [route, fix])
  const ahead = useMemo(() => route && pathPoints(fix, route.destination, 'end'), [route, fix])

  useFrame(({ camera, clock }, delta) => {
    const plane = planeRef.current
    if (!plane) return
    const now = estimatePosition(fix, route, Date.now())
    const target = latLngToVector3(now.lat, now.lng, 1)
    // Une nouvelle mesure corrige la position en douceur.
    const up = (shown.current ??= target.clone())
    up.lerp(target, 1 - Math.exp(-Math.min(delta, 0.1) * 2)).normalize()

    const north = new THREE.Vector3(0, 1, 0).addScaledVector(up, -up.y).normalize()
    const east = new THREE.Vector3().crossVectors(north, up)
    const heading = THREE.MathUtils.degToRad(now.heading)
    const forward = north.multiplyScalar(Math.cos(heading)).addScaledVector(east, Math.sin(heading))
    const right = new THREE.Vector3().crossVectors(forward, up)
    plane.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, forward, up))
    plane.position.copy(up).multiplyScalar(CRUISE_RADIUS)
    plane.scale.setScalar(camera.position.distanceTo(plane.position) * PLANE_SCALE)
    // Position estimée : l'avion clignote doucement.
    if (materialRef.current) {
      materialRef.current.opacity = now.estimated ? 0.55 + 0.25 * Math.sin(clock.elapsedTime * 3) : 1
    }
    fadeBehind(labelRef.current, plane.position, camera)
  })

  return (
    <group>
      {flown && (
        <Line points={flown} color={palette.arcFrom} lineWidth={2.2} transparent opacity={0.9} toneMapped={false} />
      )}
      {ahead && (
        <Line
          points={ahead}
          color="white"
          lineWidth={1.6}
          transparent
          opacity={0.5}
          dashed
          dashSize={0.014}
          gapSize={0.012}
          toneMapped={false}
        />
      )}
      {route && <AirportMarker airport={route.origin} color={palette.start} />}
      {route && <AirportMarker airport={route.destination} color={palette.stop} />}
      <group ref={planeRef}>
        <mesh geometry={planeGeometry} renderOrder={4}>
          <meshBasicMaterial ref={materialRef} color="white" transparent side={THREE.DoubleSide} toneMapped={false} />
        </mesh>
        <Html zIndexRange={[6, 0]} style={{ pointerEvents: 'none' }}>
          <div ref={labelRef} className="marker-label marker-label--flight">
            {flight.callsign}
          </div>
        </Html>
      </group>
    </group>
  )
}
