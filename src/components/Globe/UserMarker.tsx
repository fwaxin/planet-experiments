import { useFrame } from '@react-three/fiber'
import { use, useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { loadElevation, markerRadius, markerScale } from '../../lib/elevation'
import type { LatLng } from '../../lib/geo'
import { latLngToVector3 } from '../../lib/geo'

const PULSE_SECONDS = 2.4

/** Point discret « vous êtes ici ». */
export function UserMarker({ position }: { position: LatLng }) {
  const elevation = use(loadElevation())
  const pos = useMemo(
    () => latLngToVector3(position.lat, position.lng, markerRadius(elevation, position.lat, position.lng)),
    [position.lat, position.lng, elevation],
  )
  const groupRef = useRef<THREE.Group>(null)
  const ringRef = useRef<THREE.Mesh>(null)
  const ringMat = useRef<THREE.MeshBasicMaterial>(null)

  useLayoutEffect(() => {
    groupRef.current?.lookAt(pos.clone().multiplyScalar(2))
  }, [pos])

  useFrame(({ clock, camera }) => {
    groupRef.current?.scale.setScalar(markerScale(camera.position.distanceTo(pos)))
    const t = (clock.elapsedTime % PULSE_SECONDS) / PULSE_SECONDS
    ringRef.current?.scale.setScalar(1 + t * 3)
    if (ringMat.current) ringMat.current.opacity = (1 - t) * 0.6
  })

  return (
    <group ref={groupRef} position={pos}>
      <mesh>
        <circleGeometry args={[0.006, 20]} />
        {/* Transparent : dessiné après les points du sol, qui sinon passeraient devant. */}
        <meshBasicMaterial color="white" transparent toneMapped={false} />
      </mesh>
      <mesh ref={ringRef} position-z={0.0005}>
        <ringGeometry args={[0.007, 0.0095, 32]} />
        <meshBasicMaterial ref={ringMat} color="white" transparent depthWrite={false} toneMapped={false} />
      </mesh>
    </group>
  )
}
