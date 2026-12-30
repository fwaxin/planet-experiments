import { useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { usePalette } from './palettes'
import { bakeSky, GALAXY_CORE, GALAXY_POLE } from './skyBake'

// Ciel ancré dans l'espace, et non à l'écran : il défile quand on tourne autour
// de la planète, et dérive très lentement de lui-même. La Voie lactée est
// calculée une seule fois (skyBake.ts) : l'afficher ne coûte qu'une lecture par pixel.

const STAR_COUNT = 14000
const STAR_RADIUS = 100
/** Dérive propre du ciel (rad/s) : environ un pixel et demi par seconde. */
const DRIFT = 0.0014

const backgroundVertex = /* glsl */ `
  uniform mat4 uInverseProjection;
  uniform mat3 uToSky;
  varying vec3 vDir;
  void main() {
    // Rayon de la caméra à travers ce coin de l'écran (tient compte du décalage de vue).
    vec4 far = uInverseProjection * vec4(position.xy, 1.0, 1.0);
    vDir = uToSky * (far.xyz / far.w);
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`
const backgroundFragment = /* glsl */ `
  uniform samplerCube uSky;
  uniform float uTime;
  varying vec3 vDir;
  void main() {
    gl_FragColor = vec4(textureCube(uSky, vDir).rgb, 1.0);
    #include <colorspace_fragment>
    // Tramage contre les bandes dans les dégradés sombres.
    float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy + fract(uTime) * 60.0, vec2(0.06711056, 0.00583715))));
    gl_FragColor.rgb += (n - 0.5) / 255.0;
  }
`

const starVertex = /* glsl */ `
  attribute vec3 aColor;
  attribute vec2 aStar; // éclat (0 à 1), phase du scintillement
  uniform float uTime;
  uniform float uPixelRatio;
  varying vec3 vColor;
  varying float vGlow;
  void main() {
    float twinkle = 1.0 + 0.22 * sin(uTime * (0.6 + aStar.y * 1.6) + aStar.y * 90.0);
    vGlow = smoothstep(0.35, 0.9, aStar.x);
    vColor = aColor * mix(0.22, 1.0, aStar.x) * twinkle;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = mix(1.5, 7.0, aStar.x * aStar.x) * uPixelRatio;
  }
`
const starFragment = /* glsl */ `
  varying vec3 vColor;
  varying float vGlow;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    // Petites étoiles : un point ; les plus brillantes : un cœur net et un léger halo.
    float dot_ = 1.0 - smoothstep(0.5, 1.0, d);
    float bright = exp(-d * d * 22.0) + 0.22 * exp(-d * 4.0) * (1.0 - smoothstep(0.7, 1.0, d));
    gl_FragColor = vec4(vColor * mix(dot_, bright, vGlow), 1.0);
    #include <colorspace_fragment>
  }
`

/** Générateur pseudo-aléatoire à graine fixe : le même ciel à chaque visite. */
function randomFrom(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function buildStars(): THREE.BufferGeometry {
  const random = randomFrom(7)
  const position = new Float32Array(STAR_COUNT * 3)
  const color = new Float32Array(STAR_COUNT * 3)
  const star = new Float32Array(STAR_COUNT * 2)
  const side = new THREE.Vector3().crossVectors(GALAXY_POLE, GALAXY_CORE)
  const dir = new THREE.Vector3()
  const tint = new THREE.Color()
  const cool = new THREE.Color('#a9c4ff')
  const white = new THREE.Color('#ffffff')
  const warm = new THREE.Color('#ffc48a')
  for (let i = 0; i < STAR_COUNT; i++) {
    const inBand = random() < 0.55
    const lat = inBand ? (random() + random() + random() - 1.5) * 0.36 : random() * 2 - 1
    const angle = random() * Math.PI * 2
    const flat = Math.sqrt(1 - lat * lat)
    dir
      .copy(GALAXY_CORE)
      .multiplyScalar(Math.cos(angle) * flat)
      .addScaledVector(side, Math.sin(angle) * flat)
      .addScaledVector(GALAXY_POLE, lat)
      .multiplyScalar(STAR_RADIUS)
      .toArray(position, i * 3)
    // Beaucoup d'étoiles faibles, très peu de brillantes, comme dans le vrai ciel.
    star[i * 2] = random() ** (inBand ? 9 : 6)
    star[i * 2 + 1] = random()
    const t = random()
    tint.copy(white).lerp(t < 0.5 ? cool : warm, Math.abs(t - 0.5) * 1.8)
    tint.toArray(color, i * 3)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geometry.setAttribute('aColor', new THREE.BufferAttribute(color, 3))
  geometry.setAttribute('aStar', new THREE.BufferAttribute(star, 2))
  return geometry
}

const spin = new THREE.Matrix4()
const view = new THREE.Matrix4()

/** Fond de la scène : Voie lactée et étoiles. */
export function Sky() {
  const palette = usePalette()
  const gl = useThree((s) => s.gl)
  const backgroundRef = useRef<THREE.ShaderMaterial>(null)
  const skyRef = useRef<THREE.CubeTexture | null>(null)
  const starsRef = useRef<THREE.Points>(null)
  const starMaterialRef = useRef<THREE.ShaderMaterial>(null)

  const stars = useMemo(() => buildStars(), [])
  useEffect(() => () => stars.dispose(), [stars])

  const backgroundUniforms = useMemo(
    () => ({
      uSky: { value: null as THREE.CubeTexture | null },
      uInverseProjection: { value: new THREE.Matrix4() },
      uToSky: { value: new THREE.Matrix3() },
      uTime: { value: 0 },
    }),
    [],
  )
  const starUniforms = useMemo(() => ({ uTime: { value: 0 }, uPixelRatio: { value: 1 } }), [])

  useEffect(() => {
    const sky = bakeSky(gl, palette.galaxyWarm, palette.galaxyCold)
    skyRef.current = sky.texture
    return () => {
      skyRef.current = null
      sky.dispose()
    }
  }, [gl, palette.galaxyWarm, palette.galaxyCold])

  useFrame(({ camera, clock }) => {
    const angle = clock.elapsedTime * DRIFT
    if (starsRef.current) starsRef.current.rotation.y = angle
    const s = starMaterialRef.current?.uniforms
    if (s) {
      s.uTime.value = clock.elapsedTime
      s.uPixelRatio.value = gl.getPixelRatio()
    }
    const u = backgroundRef.current?.uniforms
    if (u) {
      camera.updateMatrixWorld()
      ;(u.uInverseProjection.value as THREE.Matrix4).copy(camera.projectionMatrixInverse)
      ;(u.uToSky.value as THREE.Matrix3).setFromMatrix4(
        spin.makeRotationY(-angle).multiply(view.extractRotation(camera.matrixWorld)),
      )
      u.uTime.value = clock.elapsedTime
      u.uSky.value = skyRef.current
    }
  })

  return (
    <>
      <mesh frustumCulled={false} renderOrder={-10}>
        <planeGeometry args={[2, 2]} />
        <shaderMaterial
          ref={backgroundRef}
          vertexShader={backgroundVertex}
          fragmentShader={backgroundFragment}
          uniforms={backgroundUniforms}
          depthTest={false}
          depthWrite={false}
        />
      </mesh>
      <points ref={starsRef} geometry={stars} frustumCulled={false} renderOrder={-9}>
        <shaderMaterial
          ref={starMaterialRef}
          vertexShader={starVertex}
          fragmentShader={starFragment}
          uniforms={starUniforms}
          blending={THREE.AdditiveBlending}
          transparent
          depthWrite={false}
        />
      </points>
    </>
  )
}
