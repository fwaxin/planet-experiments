import { Line } from '@react-three/drei'
import { useFrame } from '@react-three/fiber'
import { useMemo, useRef, type ComponentRef } from 'react'
import * as THREE from 'three'
import type { LatLng } from '../../lib/geo'
import { buildArcPoints } from '../../lib/geo'
import { getGlowTexture } from '../../lib/glowTexture'
import { usePalette } from './palettes'

interface Props {
  from: LatLng
  to: LatLng
}

const SEGMENTS = 96
const GROW_SECONDS = 1.4
const TRAVEL_SECONDS_PER_RADIAN = 2.2
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)

/**
 * Un vol entre deux étapes : la courbe se trace progressivement (décollage),
 * puis un « avion » lumineux la parcourt en boucle.
 */
export function FlightArc({ from, to }: Props) {
  const { arcFrom, arcTo } = usePalette()
  const points = useMemo(() => buildArcPoints(from, to, SEGMENTS), [from, to])
  const colors = useMemo(() => {
    const a = new THREE.Color(arcFrom)
    const b = new THREE.Color(arcTo)
    return points.map((_, i) => a.clone().lerp(b, i / SEGMENTS))
  }, [points, arcFrom, arcTo])
  const travelSeconds = useMemo(
    () => Math.max(1.6, points[0].angleTo(points[SEGMENTS]) * TRAVEL_SECONDS_PER_RADIAN + 1),
    [points],
  )

  const lineRef = useRef<ComponentRef<typeof Line>>(null)
  const headRef = useRef<THREE.Group>(null)
  const grow = useRef(0)
  const travel = useRef(0)

  useFrame((_, delta) => {
    const dt = Math.min(delta, 0.1)
    grow.current = Math.min(1, grow.current + dt / GROW_SECONDS)
    const drawn = easeInOut(grow.current)

    // Le tracé « pousse » : on ne dessine qu'une partie des segments.
    const line = lineRef.current
    if (line) line.geometry.instanceCount = Math.max(1, Math.ceil(drawn * SEGMENTS))

    let t = drawn
    if (grow.current >= 1) {
      travel.current = (travel.current + dt / travelSeconds) % 1
      t = easeInOut(travel.current)
    }

    const head = headRef.current
    if (head) {
      const f = t * SEGMENTS
      const i = Math.min(Math.floor(f), SEGMENTS - 1)
      head.position.lerpVectors(points[i], points[i + 1], f - i)
      head.scale.setScalar(0.35 + Math.sin(Math.PI * t) * 0.65)
    }
  })

  return (
    <group>
      <Line
        ref={lineRef}
        points={points}
        vertexColors={colors}
        color="white"
        lineWidth={2.2}
        transparent
        opacity={0.95}
        toneMapped={false}
      />
      <group ref={headRef}>
        <mesh>
          <sphereGeometry args={[0.008, 12, 12]} />
          {/* Transparent : dessiné après les points du sol, qui sinon passeraient devant. */}
          <meshBasicMaterial color="white" transparent toneMapped={false} />
        </mesh>
        <sprite scale={[0.09, 0.09, 1]}>
          <spriteMaterial
            map={getGlowTexture()}
            color={arcTo}
            blending={THREE.AdditiveBlending}
            depthWrite={false}
            transparent
            toneMapped={false}
          />
        </sprite>
      </group>
    </group>
  )
}
