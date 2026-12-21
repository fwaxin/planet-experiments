import { useFrame } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { QUALITY_LEVEL, type Quality } from '../../hooks/useGraphicsSettings'
import { GLOBE_RADIUS } from '../../lib/geo'
import { CLOUD_INNER, CLOUD_OUTER, CLOUD_UV_GLSL, cloudUniforms, setCloudQuality, stepClouds, syncCloudUniforms } from './cloudMap'
import { usePalette } from './palettes'
import { SUN_VIEW_DIR, THEME } from './theme'

// Nuages volumétriques : on avance le long du rayon de vue dans la couche
// nuageuse (raymarching) en lisant la carte des nuages (cloudMap.ts) : chaque
// colonne est remplie de la base jusqu'à la hauteur du sommet, d'où des nuages
// bombés, plus épais au cœur. Éclairage intégré à la scène : soleil teinté par
// la palette (chaud), ombres et dessous éclairés par l'atmosphère (froids),
// voile atmosphérique vers le bord du disque.
//
// Trois niveaux (QUALITY) :
// 0. léger : peu de pas, auto-ombrage simplifié ;
// 1. équilibré : auto-ombrage selon la profondeur et le côté soleil ;
// 2. réaliste : plus de pas, vraie marche de lumière vers le soleil, bords
//    effilochés par un bruit 3D fin, diffusion vers l'avant (liseré argenté),
//    effet « powder » (bords ensoleillés plus sombres), diffusion multiple
//    approchée au cœur des nuages.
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
  uniform float uTime;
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

  float hash3(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash3(i), hash3(i + vec3(1,0,0)), f.x), mix(hash3(i + vec3(0,1,0)), hash3(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash3(i + vec3(0,0,1)), hash3(i + vec3(1,0,1)), f.x), mix(hash3(i + vec3(0,1,1)), hash3(i + vec3(1,1,1)), f.x), f.y),
      f.z);
  }

  // Densité en un point : la colonne est pleine de la base jusqu'au sommet.
  float density(vec3 p, out float hf, out float top) {
    float r = length(p);
    vec3 n = p / r;
    hf = (r - uInner) / (uOuter - uInner);
    top = cloudTop(n);
    float d = smoothstep(0.0, 0.18, top - hf) * smoothstep(-0.05, 0.08, hf);
  #if QUALITY == 2
    // Bords effilochés : un bruit 3D fin ronge le nuage là où il est peu dense.
    if (d > 0.0 && d < 0.85) {
      vec3 q = p * 260.0 + vec3(uTime * 0.05, 0.0, -uTime * 0.04);
      float wisp = noise3(q) * 0.65 + noise3(q * 2.3) * 0.35;
      d = clamp(d - (1.0 - d) * wisp * 0.6, 0.0, 1.0);
    }
  #endif
    return d;
  }

  float hashPx(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  // Fonction de phase de Henyey-Greenstein (diffusion selon l'angle).
  float hg(float c, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (12.566 * pow(1.0 + g2 - 2.0 * g * c, 1.5));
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
  #elif QUALITY == 1
    const int STEPS = 7;
  #else
    const int STEPS = 16;
    float cosSun = dot(rd, uSunDir);
    // Deux lobes : liseré argenté vers l'avant + rétrodiffusion douce.
    float phase = mix(hg(cosSun, 0.6), hg(cosSun, -0.25), 0.6) * 12.566;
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
      #if QUALITY == 2
        // Marche de lumière : épaisseur de nuage traversée vers le soleil.
        float od = 0.0;
        for (int j = 1; j <= 3; j++) {
          float hs, ts;
          od += density(p + uSunDir * (0.004 * float(j * j)), hs, ts) * float(j);
        }
        float beer = exp(-od * 0.9);
        // Powder : les bords tournés vers le soleil, peu denses, diffusent moins.
        float powder = 1.0 - exp(-d * 4.0);
        float shade = mix(beer, beer * powder * 2.0, 0.5) * sunSide;
        // Diffusion multiple approchée : le cœur des nuages n'est jamais noir.
        vec3 ms = uSunCol * 0.18 * day * (1.0 - beer) * height;
        vec3 col = uAmbient * mix(0.5, 1.05, height) + uSunCol * shade * day * phase * mix(0.6, 1.0, height) + ms;
      #else
        // Auto-ombrage : la lumière du soleil s'atténue en s'enfonçant sous le
        // sommet du nuage, et plus encore sur la face opposée au soleil.
        float shade = exp(-max(top - hf, 0.0) * 3.0) * sunSide;
        vec3 col = uAmbient * mix(0.55, 1.0, height) + uSunCol * shade * day * mix(0.55, 1.0, height);
      #endif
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
  const palette = usePalette()
  const level = QUALITY_LEVEL[quality]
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
      uTime: { value: 0 },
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
    u.uTime.value = clock.elapsedTime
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
