import { useFrame } from '@react-three/fiber'
import { useMemo, useRef } from 'react'
import * as THREE from 'three'
import { GLOBE_RADIUS } from '../../lib/geo'
import { usePalette } from './palettes'

// Fond plein écran dessiné avant tout le reste :
// - brouillard très doux qui se propage depuis la planète et s'éteint en
//   s'éloignant (nappes de bruit à grande échelle, faible contraste) ;
// - contour « éclipse » en deux tons : chaud côté soleil, froid à l'opposé,
//   avec un liseré net et un halo strié qui tourne lentement.
// Le centre et le rayon de la planète à l'écran sont recalculés à chaque image :
// l'effet suit le globe quand la caméra bouge ou recadre.

const vertex = /* glsl */ `
  void main() {
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

const fragment = /* glsl */ `
  uniform vec2 uRes;
  uniform vec2 uCenter;
  uniform float uRadius;
  uniform float uTime;
  uniform vec2 uSunDir;
  uniform vec3 uFogA;
  uniform vec3 uFogB;
  uniform vec3 uGlowWarm;
  uniform vec3 uGlowCool;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float s = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      s += a * noise(p);
      p = p * 2.03 + 17.1;
      a *= 0.5;
    }
    return s;
  }

  void main() {
    vec2 frag = gl_FragCoord.xy;
    vec2 rel = frag - uCenter;
    float d = length(rel) / uRadius;          // 1 = bord de la planète
    float outside = max(d - 1.0, 0.0);
    vec2 dir = rel / max(length(rel), 1.0);
    // Nappes accrochées à l'écran (et non au globe) : elles ne bougent pas quand
    // on fait glisser ou que la caméra recadre ; seule leur densité suit la planète.
    vec2 q = frag / uRes.y;
    float t = uTime * 0.008;

    // ---- Brouillard ----
    // Nappes larges et lentes ; la densité décroît doucement avec la distance.
    float n1 = fbm(q * 1.1 + vec2(t, -t * 0.7));
    float n2 = fbm(q * 1.8 + n1 * 0.9 - vec2(t * 0.6, t * 0.3));
    float falloff = exp(-outside * 0.6);
    float density = falloff * (0.5 + 0.5 * smoothstep(0.3, 0.75, n2));
    vec3 fog = mix(uFogA, uFogB, smoothstep(0.35, 0.65, n1)) * density * 0.8;

    // ---- Contour artistique ----
    float side = dot(dir, uSunDir) * 0.5 + 0.5;   // 1 côté soleil, 0 à l'opposé
    vec3 rimColor = mix(uGlowCool, uGlowWarm, smoothstep(0.3, 0.95, side));
    // Stries qui rayonnent depuis le bord et tournent lentement.
    float a = uTime * 0.02;
    vec2 rdir = mat2(cos(a), -sin(a), sin(a), cos(a)) * dir;
    float streaks = noise(rdir * 7.0 + vec2(0.0, outside * 2.0)) * 0.6 + noise(rdir * 19.0 - outside * 3.0) * 0.4;
    float ring = exp(-outside * 40.0);                       // liseré net
    float halo = exp(-outside * 7.0) * (0.45 + 0.9 * streaks); // halo strié
    float veil = exp(-outside * 2.2) * 0.1;                  // voile large
    float strength = mix(0.35, 1.0, smoothstep(0.1, 1.0, side));
    vec3 rim = rimColor * (ring * 0.7 + halo * 0.32 + veil) * strength;

    vec3 color = fog + rim;

    // Vignette vers les bords de l'écran, puis léger tramage contre les bandes.
    vec2 uv = frag / uRes;
    color *= smoothstep(1.3, 0.3, length(uv - 0.5) * 1.4);
    color += (hash(frag + uTime) - 0.5) / 255.0;

    gl_FragColor = vec4(max(color, 0.0), 1.0);
    #include <colorspace_fragment>
  }
`

const center = new THREE.Vector3()
/** Direction du soleil à l'écran (il est en haut à gauche, dans le repère de la caméra). */
const SUN_SCREEN_DIR = new THREE.Vector2(-0.55, 0.6).normalize()

export function Backdrop() {
  const palette = usePalette()
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const uniforms = useMemo(
    () => ({
      uRes: { value: new THREE.Vector2(1, 1) },
      uCenter: { value: new THREE.Vector2() },
      uRadius: { value: 100 },
      uTime: { value: 0 },
      uSunDir: { value: SUN_SCREEN_DIR.clone() },
      uFogA: { value: new THREE.Color() },
      uFogB: { value: new THREE.Color() },
      uGlowWarm: { value: new THREE.Color() },
      uGlowCool: { value: new THREE.Color() },
    }),
    [],
  )

  useFrame(({ camera, gl, clock }) => {
    const u = materialRef.current?.uniforms
    if (!u) return
    const cam = camera as THREE.PerspectiveCamera
    const res = gl.getDrawingBufferSize(u.uRes.value as THREE.Vector2)
    // Centre de la planète à l'écran (tient compte du décalage de vue).
    center.set(0, 0, 0).project(cam)
    ;(u.uCenter.value as THREE.Vector2).set((center.x * 0.5 + 0.5) * res.x, (center.y * 0.5 + 0.5) * res.y)
    // Rayon apparent : angle sous lequel on voit la sphère, rapporté au champ de vision.
    const dist = cam.position.length()
    const half = Math.asin(Math.min(1, GLOBE_RADIUS / dist))
    u.uRadius.value = (Math.tan(half) / Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) * (res.y / 2)
    u.uTime.value = clock.elapsedTime
    ;(u.uFogA.value as THREE.Color).set(palette.fogA)
    ;(u.uFogB.value as THREE.Color).set(palette.fogB)
    ;(u.uGlowWarm.value as THREE.Color).set(palette.glowWarm)
    ;(u.uGlowCool.value as THREE.Color).set(palette.glowCool)
  })

  return (
    <mesh frustumCulled={false} renderOrder={-10}>
      <planeGeometry args={[2, 2]} />
      <shaderMaterial
        ref={materialRef}
        vertexShader={vertex}
        fragmentShader={fragment}
        uniforms={uniforms}
        depthTest={false}
        depthWrite={false}
      />
    </mesh>
  )
}
