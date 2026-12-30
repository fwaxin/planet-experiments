import { Html } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { use, useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { Place } from '../../geo'
import type { Stop } from '../../hooks/useItinerary'
import { loadElevation, markerRadius, markerScale } from '../../lib/elevation'
import { latLngToVector3 } from '../../lib/geo'
import { usePalette } from './palettes'

interface MarkerProps {
  place: Place
  indexes: number[]
  isStart: boolean
}

const PULSE_SECONDS = 1.8
const tmp = new THREE.Vector3()

function Marker({ place, indexes, isStart }: MarkerProps) {
  // Posé au-dessus du relief (points et sol surélevés en montagne).
  const elevation = use(loadElevation())
  const position = useMemo(
    () => latLngToVector3(place.lat, place.lng, markerRadius(elevation, place.lat, place.lng)),
    [place.lat, place.lng, elevation],
  )
  const groupRef = useRef<THREE.Group>(null)
  const ringRef = useRef<THREE.Mesh>(null)
  const ringMat = useRef<THREE.MeshBasicMaterial>(null)
  const labelRef = useRef<HTMLDivElement>(null)
  const palette = usePalette()
  const color = isStart ? palette.start : palette.stop

  // Oriente le marqueur vers l'extérieur de la sphère.
  useLayoutEffect(() => {
    groupRef.current?.lookAt(tmp.copy(position).multiplyScalar(2))
  }, [position])

  useFrame(({ clock, camera }) => {
    groupRef.current?.scale.setScalar(markerScale(camera.position.distanceTo(position)))
    const t = (clock.elapsedTime % PULSE_SECONDS) / PULSE_SECONDS
    ringRef.current?.scale.setScalar(1 + t * 2.4)
    if (ringMat.current) ringMat.current.opacity = (1 - t) * 0.9

    // Masque l'étiquette quand la ville passe derrière la planète.
    if (labelRef.current) {
      const facing = tmp.copy(position).normalize().dot(camera.position.clone().normalize())
      labelRef.current.style.opacity = String(THREE.MathUtils.smoothstep(facing, 0.1, 0.3))
    }
  })

  return (
    <group ref={groupRef} position={position}>
      <mesh>
        <circleGeometry args={[0.011, 24]} />
        {/* Transparent : dessiné après les points du sol, qui sinon passeraient devant. */}
        <meshBasicMaterial color={color} transparent toneMapped={false} />
      </mesh>
      <mesh ref={ringRef} position-z={0.0005}>
        <ringGeometry args={[0.012, 0.0155, 40]} />
        <meshBasicMaterial ref={ringMat} color={color} transparent depthWrite={false} toneMapped={false} />
      </mesh>
      <Html zIndexRange={[5, 0]} style={{ pointerEvents: 'none' }}>
        <div ref={labelRef} className="marker-label">
          <span className="marker-label__index" style={{ background: color }}>
            {indexes.join(' · ')}
          </span>
          {place.name}
        </div>
      </Html>
    </group>
  )
}

/** Marqueurs pulsants des étapes (une ville visitée plusieurs fois = un seul marqueur). */
export function CityMarkers({ stops }: { stops: Stop[] }) {
  const markers = useMemo(() => {
    const byPlace = new Map<string, { place: Place; indexes: number[] }>()
    stops.forEach((s, i) => {
      const entry = byPlace.get(s.place.id) ?? { place: s.place, indexes: [] }
      entry.indexes.push(i + 1)
      byPlace.set(s.place.id, entry)
    })
    return [...byPlace.values()]
  }, [stops])

  return (
    <group>
      {markers.map((m) => (
        <Marker key={m.place.id} place={m.place} indexes={m.indexes} isStart={m.indexes[0] === 1} />
      ))}
    </group>
  )
}
