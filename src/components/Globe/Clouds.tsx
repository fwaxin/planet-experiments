import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { QUALITY_LEVEL, type Quality } from '../../hooks/useGraphicsSettings'
import { GLOBE_RADIUS } from '../../lib/geo'
import { CLOUD_INNER, CLOUD_OUTER, CLOUD_UV_GLSL, cloudUniforms, setCloudQuality, stepClouds, syncCloudUniforms } from './cloudMap'
import { CloudPass, type CloudLight } from './cloudPass'
import { usePalette } from './palettes'
import { SUN_VIEW_DIR, THEME } from './theme'

// Nuages volumétriques : on avance le long du rayon de vue dans la couche
// nuageuse (raymarching) en lisant la carte des nuages (cloudMap.ts) : chaque
// colonne est remplie de la base jusqu'à la hauteur du sommet, d'où des nuages
// bombés, plus épais au cœur. Éclairage intégré à la scène : soleil teinté par
// la palette (chaud), ombres et dessous éclairés par l'atmosphère (froids),
// voile atmosphérique vers le bord du disque.
//
// Trois niveaux :
// 0. léger : peu de pas, auto-ombrage simplifié ;
// 1. équilibré : auto-ombrage selon la profondeur et le côté soleil ;
// 2. réaliste : volume sculpté par un bruit 3D, calculé hors écran à
//    demi-résolution et accumulé d'une image à l'autre (cloudPass.ts).
const vertex = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldPos = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`

const fragment = /* glsl */ `
  uniform vec3 uSunDir;
  uniform float uInner;
  uniform float uOuter;
  uniform vec3 uSunCol;
  uniform vec3 uAmbient;
  uniform vec3 uHaze;
  varying vec3 vWorldPos;

  ${CLOUD_UV_GLSL}

  vec2 sphere(vec3 ro, vec3 rd, float r) {
    float b = dot(ro, rd);
    float c = dot(ro, ro) - r * r;
    float h = b * b - c;
    if (h < 0.0) return vec2(-1.0);
    h = sqrt(h);
    return vec2(-b - h, -b + h);
  }

  // Densité en un point : la colonne est pleine de la base jusqu'au sommet.
  float density(vec3 p, out float hf, out float top) {
    float r = length(p);
    vec3 n = p / r;
    hf = (r - uInner) / (uOuter - uInner);
    top = cloudTop(n);
    float d = smoothstep(0.0, 0.18, top - hf) * smoothstep(-0.05, 0.08, hf);
    return d;
  }

  float hashPx(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  void main() {
    vec3 ro = cameraPosition;
    vec3 rd = normalize(vWorldPos - ro);
    vec2 outer = sphere(ro, rd, uOuter);
    if (outer.y < 0.0) discard;
    vec2 ground = sphere(ro, rd, uInner);
    float t0 = max(outer.x, 0.0);
    float t1 = outer.y;
    if (ground.x > 0.0) t1 = min(t1, ground.x);
    t1 = min(t1, t0 + (uOuter - uInner) * 5.0);

    // Ciel clair sur tout le trajet (cas le plus fréquent) : on s'arrête tout de
    // suite, sans raymarching.
    vec3 pA = ro + rd * t0;
    vec3 pB = ro + rd * t1;
    float any = max(max(cloudTop(normalize(pA)), cloudTop(normalize(pB))), cloudTop(normalize(pA + pB)));
    if (any < 0.02) discard;

    vec3 nMid = normalize(pA + pB);
    float day = smoothstep(-0.2, 0.35, dot(nMid, uSunDir));
  #if QUALITY >= 1
    // Côté soleil / côté ombre du nuage, estimé une fois par pixel : relief de la
    // carte en remontant vers le soleil (le sommet monte = on est à l'ombre).
    vec3 sunT = normalize(uSunDir - nMid * dot(uSunDir, nMid));
    float slope = cloudTop(normalize(nMid + sunT * 0.012)) - cloudTop(nMid);
    float sunSide = clamp(0.75 - slope * 2.5, 0.25, 1.0);
  #else
    float sunSide = 0.8;
  #endif

  #if QUALITY == 0
    const int STEPS = 5;
  #else
    const int STEPS = 7;
  #endif
    float dt = (t1 - t0) / float(STEPS);
  #if QUALITY == 0
    // Peu de pas : un départ décalé au hasard se verrait comme du grain, un
    // départ fixe comme des strates. Tramage régulier et atténué (bruit à
    // gradient entrelacé), bien moins visible.
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float t = t0 + dt * (0.2 + 0.6 * ign);
  #else
    // Départ décalé au hasard : évite les strates visibles.
    float t = t0 + dt * hashPx(gl_FragCoord.xy);
  #endif
    float T = 1.0;
    vec3 light = vec3(0.0);
    for (int i = 0; i < STEPS; i++) {
      vec3 p = ro + rd * t;
      float hf, top;
      float d = density(p, hf, top);
      if (d > 0.01) {
        float height = clamp(hf / max(top, 0.05), 0.0, 1.0);
        // Auto-ombrage : la lumière du soleil s'atténue en s'enfonçant sous le
        // sommet du nuage, et plus encore sur la face opposée au soleil.
        float shade = exp(-max(top - hf, 0.0) * 3.0) * sunSide;
        vec3 col = uAmbient * mix(0.55, 1.0, height) + uSunCol * shade * day * mix(0.55, 1.0, height);
        // Bords fins : plus translucides, teintés par l'atmosphère.
        col = mix(uAmbient * 1.6, col, smoothstep(0.0, 0.5, d));
        float absorb = d * dt * 110.0;
        light += T * col * (1.0 - exp(-absorb));
        T *= exp(-absorb);
        if (T < 0.04) break;
      }
      t += dt;
    }
    float alpha = 1.0 - T;
    if (alpha < 0.002) discard;

    // Voile atmosphérique vers le bord du disque et couche allégée vue par la tranche.
    float facing = clamp(dot(-rd, normalize(pA)), 0.0, 1.0);
    float haze = pow(1.0 - facing, 3.0);
    vec3 col = light / alpha;
    col = mix(col, uHaze, haze * 0.6);
    alpha *= 0.85 * mix(0.3, 1.0, smoothstep(0.0, 0.45, facing));
    gl_FragColor = vec4(col * alpha, alpha);
    #include <colorspace_fragment>
  }
`

const white = new THREE.Color(1, 1, 1)
const sky = new THREE.Color(THEME.sky)
const tmp = new THREE.Color()

/** Nuages volumétriques autour de la planète. */
export function Clouds({ quality }: { quality: Quality }) {
  return quality === 'high' ? <RealisticClouds /> : <SimpleClouds level={QUALITY_LEVEL[quality]} />
}

const displayFragment = /* glsl */ `
  uniform sampler2D uClouds;
  void main() {
    vec4 c = texelFetch(uClouds, ivec2(gl_FragCoord.xy), 0);
    if (c.a < 0.002) discard;
    // Hautes lumières compressées en douceur : les sommets gardent leur modelé.
    vec3 col = c.rgb / c.a;
    col = 1.0 - exp(-col);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
    gl_FragColor = vec4(gl_FragColor.rgb * c.a, c.a);
  }
`

/** Niveau réaliste : le maillage affiche l'image calculée par CloudPass, ce qui
 * garde l'ordre de profondeur avec les arcs et les marqueurs. */
function RealisticClouds() {
  const palette = usePalette()
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const passRef = useRef<CloudPass | null>(null)
  const uniforms = useMemo(() => ({ uClouds: { value: null as THREE.Texture | null } }), [])
  const light = useMemo<CloudLight>(
    () => ({
      sunDir: new THREE.Vector3(),
      sun: new THREE.Color(),
      ambient: new THREE.Color(),
      haze: new THREE.Color(),
    }),
    [],
  )

  useEffect(() => {
    setCloudQuality(QUALITY_LEVEL.high)
    return () => {
      passRef.current?.dispose()
      passRef.current = null
    }
  }, [])

  useFrame(({ camera, clock, gl }) => {
    const u = materialRef.current?.uniforms
    if (!u) return
    stepClouds(gl, clock.elapsedTime)
    light.sunDir.copy(SUN_VIEW_DIR).applyQuaternion(camera.quaternion)
    // Blanc naturel : soleil à peine réchauffé par la palette, ombres gris-bleu.
    light.sun.set(palette.glowWarm).lerp(white, 0.82).multiplyScalar(1.1)
    light.ambient.set(palette.atmosphere).lerp(tmp.set('#8fa3bd'), 0.6).multiplyScalar(0.42)
    light.haze.copy(sky).lerp(tmp.set(palette.atmosphere), 0.5).multiplyScalar(1.2)
    passRef.current ??= new CloudPass(gl)
    u.uClouds.value = passRef.current.render(gl, camera as THREE.PerspectiveCamera, clock.elapsedTime, light)
  })

  return (
    <mesh renderOrder={2}>
      <sphereGeometry args={[CLOUD_OUTER * GLOBE_RADIUS, 96, 48]} />
      <shaderMaterial
        ref={materialRef}
        vertexShader={vertex}
        fragmentShader={displayFragment}
        uniforms={uniforms}
        transparent
        depthWrite={false}
        blending={THREE.CustomBlending}
        blendSrc={THREE.OneFactor}
        blendDst={THREE.OneMinusSrcAlphaFactor}
      />
    </mesh>
  )
}

/** Niveaux léger et équilibré : raymarching direct dans la scène. */
function SimpleClouds({ level }: { level: number }) {
  const palette = usePalette()
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const uniforms = useMemo(
    () => ({
      ...cloudUniforms,
      uSunDir: { value: SUN_VIEW_DIR.clone() },
      uInner: { value: CLOUD_INNER * GLOBE_RADIUS },
      uOuter: { value: CLOUD_OUTER * GLOBE_RADIUS },
      uSunCol: { value: new THREE.Color() },
      uAmbient: { value: new THREE.Color() },
      uHaze: { value: new THREE.Color() },
    }),
    [],
  )
  const defines = useMemo(() => ({ QUALITY: level }), [level])

  useEffect(() => setCloudQuality(level), [level])

  useFrame(({ camera, clock, gl }) => {
    // Une bande de la carte des nuages par image (coût faible et régulier).
    stepClouds(gl, clock.elapsedTime)
    const u = materialRef.current?.uniforms
    if (!u) return
    syncCloudUniforms(u)
    ;(u.uSunDir.value as THREE.Vector3).copy(SUN_VIEW_DIR).applyQuaternion(camera.quaternion)
    // Couleurs de la scène (valeurs linéaires, volontairement sous le blanc pur
    // pour ne pas écraser les points) : soleil chaud, ombres froides.
    ;(u.uSunCol.value as THREE.Color).set(palette.glowWarm).lerp(white, 0.55).multiplyScalar(0.36)
    ;(u.uAmbient.value as THREE.Color).set(palette.atmosphere).lerp(sky, 0.4).multiplyScalar(0.22)
    ;(u.uHaze.value as THREE.Color).copy(sky).lerp(tmp.set(palette.atmosphere), 0.5).multiplyScalar(0.9)
  })

  return (
    <mesh renderOrder={2}>
      <sphereGeometry args={[CLOUD_OUTER * GLOBE_RADIUS, 96, 48]} />
      {/* Clé = niveau : le shader est recompilé avec les bons #define. */}
      <shaderMaterial
        key={level}
        ref={materialRef}
        vertexShader={vertex}
        fragmentShader={fragment}
        uniforms={uniforms}
        defines={defines}
        transparent
        depthWrite={false}
        // Couleur déjà multipliée par l'opacité (prémultipliée).
        blending={THREE.CustomBlending}
        blendSrc={THREE.OneFactor}
        blendDst={THREE.OneMinusSrcAlphaFactor}
      />
    </mesh>
  )
}
