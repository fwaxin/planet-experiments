import { useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { GLOBE_RADIUS } from '../../lib/geo'
import { usePalette } from './palettes'

const SCALE = 1.12

const vertex = /* glsl */ `
  varying vec3 vNormal;
  void main() {
    vNormal = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

// On dessine la face arrière d'une sphère plus grande : la composante z
// (négative) de la normale vaut 0 au bord extérieur et grandit vers le globe.
const fragment = /* glsl */ `
  uniform vec3 uColor;
  uniform float uEdge;
  varying vec3 vNormal;
  void main() {
    float i = pow(clamp(-vNormal.z / uEdge, 0.0, 1.0), 2.0) * 0.9;
    gl_FragColor = vec4(uColor * i, i);
    #include <colorspace_fragment>
  }
`

/** Halo bleuté autour de la planète. */
export function Atmosphere() {
  const palette = usePalette()
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const uniforms = useMemo(
    () => ({
      uColor: { value: new THREE.Color() },
      // |z| de la normale arrière à l'aplomb du bord du globe.
      uEdge: { value: Math.sqrt(1 - 1 / (SCALE * SCALE)) },
    }),
    [],
  )
  // Couleur du halo selon la palette.
  useLayoutEffect(() => {
    ;(materialRef.current?.uniforms.uColor.value as THREE.Color | undefined)?.set(palette.atmosphere)
  }, [palette.atmosphere])

  return (
    <mesh scale={SCALE}>
      <sphereGeometry args={[GLOBE_RADIUS, 64, 64]} />
      <shaderMaterial
        ref={materialRef}
        vertexShader={vertex}
        fragmentShader={fragment}
        uniforms={uniforms}
        side={THREE.BackSide}
        blending={THREE.AdditiveBlending}
        transparent
        depthWrite={false}
      />
    </mesh>
  )
}
