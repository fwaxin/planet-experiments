import { useFrame } from '@react-three/fiber'
import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import { GLOBE_RADIUS } from '../../lib/geo'
import { usePalette } from './palettes'
import { SUN_VIEW_DIR } from './theme'

/** Haut de l'atmosphère. Sous la distance minimale de la caméra, qui doit rester dehors. */
const TOP = 1.12

const vertex = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
    gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  }
`

// Mince couche d'air vue par la tranche. Pour chaque rayon, on prend le point où il
// passe au plus près de la planète : sa hauteur donne la quantité d'air traversée,
// son orientation par rapport au soleil l'éclairage (jour, crépuscule, nuit).
const fragment = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uDusk;
  uniform float uTime;
  varying vec3 vWorld;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
      f.z);
  }

  void main() {
    vec3 ray = normalize(vWorld - cameraPosition);
    vec3 nearest = cameraPosition - ray * dot(cameraPosition, ray);
    float b = length(nearest);
    if (b < 0.8) discard; // Loin du bord, l'air vu de face est déjà dans la teinte du sol.
    vec3 n = nearest / b;
    float h = b - 1.0;

    // Épaisseur inégale, accrochée à la planète : le liseré vit quand elle tourne.
    float density = 0.72 + 0.56 * noise(n * 5.0 + vec3(0.0, uTime * 0.03, 0.0));
    // Hors du disque l'air se raréfie avec l'altitude ; devant, le sol coupe le rayon.
    float air = h > 0.0 ? exp(-h / (0.0085 * density)) : 0.5 * exp(h / 0.035) + 0.5 * exp(h / 0.004);
    float upper = h > 0.0 ? exp(-h / 0.024) * 0.028 : 0.028 * exp(h / 0.03);

    // Le bleu est diffusé bien plus que le rouge : liseré clair au ras du sol, bleu profond au-dessus.
    vec3 scattering = vec3(0.17, 0.46, 0.98);
    vec3 light = 1.0 - exp(-scattering * (air * 0.8 + upper));

    float sun = dot(n, uSunDir);
    float day = smoothstep(-0.35, 0.55, sun);
    // Au crépuscule la lumière rase a perdu son bleu : l'air bas rougit.
    float dusk = exp(-pow((sun + 0.02) / 0.2, 2.0));
    vec3 color = light * (0.05 + 0.95 * day);
    color = mix(color, uDusk * air * 0.42 + light * 0.25, dusk * 0.6);
    color *= 1.0 - smoothstep(0.08, 0.115, h);
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`

/** Atmosphère : mince liseré d'air éclairé par le soleil. */
export function Atmosphere() {
  const palette = usePalette()
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const uniforms = useMemo(
    () => ({
      uSunDir: { value: SUN_VIEW_DIR.clone() },
      uDusk: { value: new THREE.Color() },
      uTime: { value: 0 },
    }),
    [],
  )
  useFrame(({ camera, clock }) => {
    const u = materialRef.current?.uniforms
    if (!u) return
    // Le soleil est fixe par rapport à la caméra.
    ;(u.uSunDir.value as THREE.Vector3).copy(SUN_VIEW_DIR).applyQuaternion(camera.quaternion)
    ;(u.uDusk.value as THREE.Color).set(palette.dusk)
    u.uTime.value = clock.elapsedTime
  })

  return (
    // Après les nuages (2), avant les avions (3).
    <mesh scale={TOP} renderOrder={2.5}>
      <sphereGeometry args={[GLOBE_RADIUS, 96, 64]} />
      <shaderMaterial
        ref={materialRef}
        vertexShader={vertex}
        fragmentShader={fragment}
        uniforms={uniforms}
        blending={THREE.AdditiveBlending}
        transparent
        depthWrite={false}
      />
    </mesh>
  )
}
