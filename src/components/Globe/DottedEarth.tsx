import { useFrame } from '@react-three/fiber'
import { use, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { QUALITY_LEVEL, type Quality } from '../../hooks/useGraphicsSettings'
import { computeGridDots, getCoastMask, getShoreMask, getLandMask, maskSampler } from '../../lib/dots'
import { GROUND_RELIEF, loadElevation, RELIEF_LIFT, surfaceLift, type Elevation } from '../../lib/elevation'
import { GLOBE_RADIUS, vector3ToLatLng } from '../../lib/geo'
import { usePalette } from './palettes'
import { CLOUD_INNER, CLOUD_OUTER, CLOUD_UV_GLSL, cloudUniforms, syncCloudUniforms } from './cloudMap'
import { SUN_VIEW_DIR, THEME } from './theme'
// Sol en relief : sur les terres, la sphère est déformée par la carte d'altitude
// (version adoucie), un peu moins que les points pour qu'ils restent au-dessus.
const oceanVertex = /* glsl */ `
  uniform sampler2D uReliefMap;
  uniform sampler2D uLandMask;
  uniform float uGroundLift;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    float land = texture2D(uLandMask, uv).r;
    float h = sqrt(texture2D(uReliefMap, uv).r) * land;
    vec3 pos = position * (1.0 + h * uGroundLift);
    vec4 world = modelMatrix * vec4(pos, 1.0);
    vWorldPos = world.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`

// Océan « réaliste », vu d'orbite :
// - reflet du soleil physique (microfacettes GGX) : large tache argentée dont la
//   rugosité varie selon des nappes lentes (courants, zones calmes), comme sur
//   les photos satellites ;
// - eau qui absorbe (bleu nuit), hauts-fonds plus clairs près des côtes ;
// - reflet du ciel selon Fresnel et voile atmosphérique bleuté vers le bord ;
// - vagues qui déferlent sur les côtes. Les terres restent mates, ombrées par le relief.
//
// Trois niveaux (OCEAN_Q) :
// 0. léger : pas de houle ni de vagues côtières, rugosité uniforme ;
// 1. équilibré : la version ci-dessus ;
// 2. réaliste : rides capillaires en plus de la houle, scintillements dans le
//    reflet du soleil, moutons d'écume dans les zones agitées, lumière qui
//    traverse les crêtes, reflet du ciel selon la direction réfléchie, ombres de
//    nuages adoucies.
const oceanFragment = /* glsl */ `
  uniform vec3 uOcean;
  uniform vec3 uDeep;
  uniform vec3 uLand;
  uniform vec3 uGlint;
  uniform vec3 uAccent;
  uniform vec3 uSunDir;
  uniform float uTime;
  uniform vec3 uShallow;
  uniform vec3 uSky;
  uniform vec3 uFoam;
  uniform sampler2D uLandMask;
  uniform sampler2D uCoastMask;
  uniform sampler2D uShoreMask;
  uniform sampler2D uElevation;
  uniform vec2 uTexel;
  uniform float uCloudMid;
  uniform float uCloudShadow;

  ${CLOUD_UV_GLSL}

  // Échantillonnage sans couture à 180° : les UV sautent de 1 à 0 entre deux
  // triangles voisins, ce qui fausse les dérivées et fait choisir au GPU le niveau
  // de mipmap le plus flou (fine ligne parasite). On calcule les dérivées une fois,
  // en ramenant ce saut à sa vraie valeur, et on échantillonne avec textureGrad.
  vec2 gDx;
  vec2 gDy;
  #define TEX(s, uv) textureGrad(s, uv, gDx, gDy)
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vUv;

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

  // Houle sur plusieurs échelles, déformée (domain warping) pour éviter l'aspect
  // « bruit » régulier. Elle casse légèrement le reflet du soleil.
  float swell(vec3 p) {
    vec3 warp = vec3(noise(p * 18.0 + uTime * 0.05), noise(p * 18.0 + 7.3 - uTime * 0.04), noise(p * 18.0 + 3.1)) - 0.5;
    vec3 q = p + warp * 0.03;
    return noise(q * 35.0 + vec3(uTime * 0.12, 0.0, uTime * 0.09)) * 0.45
         + noise(q * 90.0 - vec3(0.0, uTime * 0.3, uTime * 0.18)) * 0.35
         + noise(q * 220.0 + vec3(uTime * 0.5, uTime * 0.4, 0.0)) * 0.2
  #if OCEAN_Q == 2
         // Rides capillaires : très fines, rapides.
         + noise(q * 560.0 + vec3(0.0, uTime * 0.9, -uTime * 0.7)) * 0.12
  #endif
         ;
  }

  // Ombrage du relief : normale inclinée par la pente de la carte d'altitude,
  // éclairée par le soleil. Renvoie un facteur autour de 1 (versants clairs / sombres).
  float hillshade(vec3 N0) {
    float hE = TEX(uElevation, vUv + vec2(uTexel.x, 0.0)).r;
    float hW = TEX(uElevation, vUv - vec2(uTexel.x, 0.0)).r;
    float hN = TEX(uElevation, vUv + vec2(0.0, uTexel.y)).r;
    float hS = TEX(uElevation, vUv - vec2(0.0, uTexel.y)).r;
    vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), N0) + vec3(1e-5));
    vec3 north = cross(N0, east);
    vec3 Nh = normalize(N0 - (east * (hE - hW) + north * (hN - hS)) * 6.0);
    return clamp(1.0 + (dot(Nh, uSunDir) - dot(N0, uSunDir)) * 1.4, 0.6, 1.5);
  }

  // Vagues qui déferlent sur le rivage : dans une bande étroite le long de la côte,
  // des fronts fins avancent vers la plage en se renforçant, puis l'écume jaillit
  // sur le rivage à l'arrivée de chaque vague et se retire. Découpées par du bruit
  // pour ne pas former d'anneaux continus ; atténuées quand elles deviennent plus
  // fines qu'un pixel.
  float shoreWaves(vec3 N0, float land, vec3 V) {
    // Masque net (~0,5° de flou) : la bande de vagues reste collée au rivage.
    float shore = TEX(uShoreMask, vUv).r;   // ~0 au large → 0,5 sur le rivage
    float sea = 1.0 - land;
    float x = clamp((shore - 0.22) / 0.28, 0.0, 1.0); // 0 à ~20 km du rivage → 1 au rivage
    if (x <= 0.0 || sea <= 0.0) return 0.0;
    // Détroits et chenaux très étroits (les deux rives se cumulent) : pas de vagues.
    float narrow = 1.0 - smoothstep(0.52, 0.62, shore);
    float jitter = noise(N0 * 120.0) * 0.5;
    float t = uTime * 0.22;
    float phase = x * 1.6 - t + jitter;
    float f = fract(phase);
    float crest = smoothstep(0.0, 0.05, f) * (1.0 - smoothstep(0.05, 0.3, f)) * mix(0.3, 1.0, x);
    float broken = mix(0.35, 1.0, smoothstep(0.3, 0.7, noise(N0 * 300.0 + vec3(uTime * 0.05))));
    float far = 1.0 - smoothstep(0.25, 0.6, fwidth(phase));
    // Écume de ressac : jaillit quand le front atteint le rivage, puis se retire.
    float arrival = fract(1.6 - t + jitter);
    float swash = smoothstep(0.9, 1.0, x) * pow(1.0 - arrival, 4.0);
    float limb = smoothstep(0.1, 0.5, dot(N0, V));
    return (crest * smoothstep(0.0, 0.3, x) * broken * far + swash * 0.8 * broken) * sea * narrow * limb;
  }

  void main() {
    gDx = dFdx(vUv);
    gDy = dFdy(vUv);
    gDx.x -= floor(gDx.x + 0.5);
    gDy.x -= floor(gDy.x + 0.5);
    vec3 N0 = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float land = TEX(uLandMask, vUv).r;

    // Normale perturbée par la houle (gradient du bruit, projeté sur la surface).
  #if OCEAN_Q >= 1
  #if OCEAN_Q == 2
    float e = 0.0012;
  #else
    float e = 0.002;
  #endif
    float h = swell(N0);
    vec3 grad = vec3(swell(N0 + vec3(e,0,0)) - h, swell(N0 + vec3(0,e,0)) - h, swell(N0 + vec3(0,0,e)) - h) / e;
    grad -= dot(grad, N0) * N0;
    vec3 N = normalize(N0 - grad * 0.0005 * (1.0 - land));
  #else
    float h = 0.5;
    vec3 N = N0;
  #endif

    float coast = TEX(uCoastMask, vUv).r;
    float shallow = smoothstep(0.12, 0.48, coast) * (1.0 - land);
    vec3 L = uSunDir;
    vec3 Hs = normalize(L + V);
    float NdotL = max(dot(N, L), 0.0);
    float NdotV = max(dot(N, V), 1e-3);
    float NdotH = max(dot(N, Hs), 0.0);
    float VdotH = max(dot(V, Hs), 0.0);
    float diffuse = max(dot(N0, L), 0.0);

    // Ombre portée des nuages : densité du nuage traversé en remontant vers le soleil.
    float cloudShadow = 0.0;
    if (uCloudShadow > 0.0) {
      float tShadow = (uCloudMid - 1.0) / max(dot(N0, L), 0.25);
      vec3 sp = N0 + L * tShadow;
    #if OCEAN_Q == 2
      // Ombre adoucie : moyenne de plusieurs points autour (pénombre).
      vec3 ta = normalize(cross(N0, vec3(0.0, 1.0, 0.0)) + vec3(1e-4));
      vec3 tb = cross(N0, ta);
      float c = cloudTop(normalize(sp)) * 2.0;
      c += cloudTop(normalize(sp + ta * 0.004)) + cloudTop(normalize(sp - ta * 0.004));
      c += cloudTop(normalize(sp + tb * 0.004)) + cloudTop(normalize(sp - tb * 0.004));
      cloudShadow = smoothstep(0.05, 0.5, c / 6.0);
    #else
      cloudShadow = smoothstep(0.05, 0.5, cloudTop(normalize(sp)));
    #endif
    }
    float sunlight = 1.0 - 0.9 * cloudShadow;

    // Rugosité : nappes déformées très lentes (courants), plus lisses près des côtes.
  #if OCEAN_Q >= 1
    vec3 q = N0 * 6.0 + vec3(uTime * 0.004, 0.0, -uTime * 0.003);
    float slick = noise(q + noise(q * 2.3) * 1.5) * 0.6 + noise(q * 5.1) * 0.4;
    float rough = mix(0.22, 0.46, smoothstep(0.25, 0.75, slick)) * mix(1.0, 0.8, shallow);
  #else
    float slick = 0.5;
    float rough = 0.34;
  #endif
    float a2 = rough * rough * rough * rough;
    float dd = NdotH * NdotH * (a2 - 1.0) + 1.0;
    float D = a2 / (3.14159 * dd * dd);
    float k = (rough + 1.0) * (rough + 1.0) / 8.0;
    float G = (NdotL / (NdotL * (1.0 - k) + k)) * (NdotV / (NdotV * (1.0 - k) + k));
    float F = 0.02 + 0.98 * pow(1.0 - VdotH, 5.0);
    float spec = D * G * F / (4.0 * NdotV + 1e-4);

    // Corps de l'eau : absorption (bleu nuit) + diffusion dans les hauts-fonds.
    vec3 deep = mix(uDeep, uOcean, 0.5 + 0.5 * diffuse) * (0.6 + 0.6 * diffuse);
    vec3 water = mix(deep, uShallow * (0.5 + 0.8 * diffuse), shallow * 0.55);
    // Ciel reflété (Fresnel côté vue) : plus clair vers l'horizon.
  #if OCEAN_Q == 2
    // Reflet du ciel selon la direction réfléchie par la vague : plus clair vers
    // l'horizon, plus sombre vers le zénith.
    vec3 R = reflect(-V, N);
    float elev = max(dot(R, N0), 0.0);
    vec3 skyRefl = mix(uSky * 1.7, uSky * 0.75, sqrt(elev));
    float Fv = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
    water = mix(water, skyRefl, clamp(Fv, 0.0, 1.0) * 0.65);
    // Lumière qui traverse les crêtes de houle face au soleil.
    water += uShallow * 0.35 * smoothstep(0.55, 0.85, h) * diffuse * (0.4 + 0.6 * shallow);
  #else
    float Fv = 0.02 + 0.98 * pow(1.0 - max(dot(N0, V), 0.0), 5.0);
    water = mix(water, uSky * 1.3, clamp(Fv, 0.0, 1.0) * 0.6);
  #endif
    // Soleil.
    water += uGlint * min(spec * 1.1, 0.75) * sunlight;
  #if OCEAN_Q == 2
    // Scintillements : petites facettes qui renvoient le soleil, dans et autour
    // du reflet ; ils s'éteignent quand ils deviendraient plus fins qu'un pixel.
    vec3 gp = N0 * 1400.0;
    float cell = hash(floor(gp) + floor(uTime * 4.0 + hash(floor(gp)) * 4.0));
    float pxSize = length(fwidth(gp));
    float sparkle = step(0.975, cell) * (1.0 - smoothstep(0.6, 1.4, pxSize));
    float aura = smoothstep(0.02, 0.4, spec);
    water += uGlint * sparkle * aura * 0.6 * sunlight;
    // Moutons d'écume dans les zones agitées, loin des côtes.
    vec3 cp = N0 * 380.0 + vec3(uTime * 0.06, -uTime * 0.05, 0.0);
    float caps = smoothstep(0.74, 0.92, noise(cp) * 0.7 + noise(cp * 2.7) * 0.3);
    caps *= smoothstep(0.5, 0.8, slick) * (1.0 - shallow) * (1.0 - smoothstep(0.4, 1.0, length(fwidth(cp))));
    water += uFoam * caps * 0.05 * (0.35 + 0.65 * diffuse);
  #endif
  #if OCEAN_Q >= 1
    // Vagues qui déferlent sur les côtes.
    water += uFoam * shoreWaves(N0, land, V) * 0.08 * (0.45 + 0.55 * diffuse);
  #endif

    // Terres : fond légèrement teinté par l'accent, éclairage doux, ombrage du relief.
    vec3 ground = mix(uLand, uAccent * 0.02, 0.85) * (0.55 + 0.6 * diffuse) * hillshade(N0);
    vec3 color = mix(water * (1.0 - land), ground, land);
    // Sous les nuages, la lumière directe baisse (l'éclairage ambiant reste).
    color *= 1.0 - 0.45 * cloudShadow;
    // Voile atmosphérique (diffusion de Rayleigh) vers le bord du disque.
    float haze = pow(1.0 - max(dot(N0, V), 0.0), 3.0);
    color = mix(color, uSky * 1.6 + uAccent * 0.02, haze * 0.45);
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`

// Points des continents, qui réagissent à la caméra et au soleil (qui suit la caméra) :
// - apparition : chaque point a son propre seuil ; en entrant dans la zone visible,
//   ils éclosent un à un (croissance avec léger dépassement + petit éclat), et une
//   vague part du centre de la vue au premier affichage ;
// - dégradé de couleur : accent au centre et côté soleil, teinte secondaire vers
//   le bord et côté ombre ;
// - taille : plus petits vers le bord (profondeur, moins de moiré) ;
// - reflet : les points sous le reflet du soleil s'éclaircissent ;
// - ondulation lente de la luminosité, pour que la surface vive un peu.
const dotsVertex = /* glsl */ `
  uniform vec3 uSunDir;
  uniform vec3 uColor;
  uniform vec3 uShade;
  uniform float uIntensity;
  uniform float uTime;
  uniform float uIntro;    // secondes depuis le premier affichage
  varying vec3 vColor;

  float rand(vec3 p) {
    return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
  }

  void main() {
    vec4 center = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    vec4 world = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vec3 n = normalize(center.xyz);
    vec3 v = normalize(cameraPosition - center.xyz);
    float facing = clamp(dot(n, v), 0.0, 1.0);
    float sun = max(dot(n, uSunDir), 0.0);

    // Apparition : seuil propre à chaque point, vague d'ouverture (~2 s).
    float r = rand(n * 50.0);
    float threshold = 0.12 + 0.4 * r;
    float intro = uIntro * 0.45 - (1.0 - facing) - r * 0.25;
    float t = clamp(min((facing - threshold) / 0.12, intro / 0.35), 0.0, 1.0);
    float grow = 1.0 - pow(1.0 - t, 3.0);
    float pop = grow + 0.35 * sin(3.14159 * t) * (1.0 - t);
    float flash = sin(3.14159 * t) * 0.9;
    float shown = step(0.001, t);

    // Plus petits vers le bord du globe (profondeur, moins de moiré).
    float scale = mix(0.3, 1.0, smoothstep(0.05, 0.85, facing)) * pop;
    world.xyz = center.xyz + (world.xyz - center.xyz) * scale;

    vec3 col = mix(uShade, uColor, smoothstep(0.2, 0.95, sun * 0.55 + facing * 0.5));
    float spec = pow(max(dot(n, normalize(uSunDir + v)), 0.0), 24.0);
    col += vec3(1.0, 0.95, 0.85) * spec * 0.5;

    float wave = 0.88 + 0.12 * sin(uTime * 0.7 + dot(n, vec3(9.0, 6.0, 7.5)));
    #ifdef USE_INSTANCING_COLOR
      vec3 tint = instanceColor;
    #else
      vec3 tint = vec3(1.0);
    #endif
    vColor = (col * tint * (0.6 + 0.4 * sun) * wave + uColor * flash) * uIntensity * shown;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`

const dotsFragment = /* glsl */ `
  varying vec3 vColor;
  void main() {
    gl_FragColor = vec4(vColor, 1.0);
    #include <colorspace_fragment>
  }
`

const waterTint = new THREE.Color()

/** Grille de points alignés sur les parallèles. */
const GRID_ROWS = 420
/** Rayon d'un point, en unités du globe. */
const DOT_RADIUS = (Math.PI / GRID_ROWS) * GLOBE_RADIUS * 0.28
/** Luminosité des points (0 à 1). */
const DOT_INTENSITY = 0.5

function DotField({ elevation }: { elevation: Elevation }) {
  const palette = usePalette()
  const positions = useMemo(() => computeGridDots(GRID_ROWS), [])
  const count = positions.length / 3
  const meshRef = useRef<THREE.InstancedMesh>(null)

  useLayoutEffect(() => {
    const mesh = meshRef.current
    if (!mesh) return
    const dummy = new THREE.Object3D()
    const p = new THREE.Vector3()
    const gray = new THREE.Color()
    // Masque flouté des terres : ~0,5 sur le littoral, ~1 loin à l'intérieur.
    const coast = maskSampler(getCoastMask())
    for (let i = 0; i < count; i++) {
      p.set(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2])
      const { lat, lng } = vector3ToLatLng(p)
      // Racine : les reliefs moyens (Alpes, Rocheuses) ressortent, pas seulement l'Himalaya.
      const h = Math.sqrt(elevation.sample(lat, lng))
      // Hauteur du point : jamais sous le sol en relief.
      const lift = surfaceLift(elevation, lat, lng)
      dummy.position.copy(p).multiplyScalar(GLOBE_RADIUS * (1.0025 + lift * RELIEF_LIFT))
      dummy.lookAt(p.multiplyScalar(2))
      // Plus petits le long des côtes : ils grandissent sur deux ou trois rangées
      // vers l'intérieur des terres, ce qui affine le tracé du littoral.
      const inland = THREE.MathUtils.smoothstep(coast(lat, lng), 0.5, 0.72)
      dummy.scale.setScalar(DOT_RADIUS * (0.85 + 0.4 * h) * (0.45 + 0.55 * inland))
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
      // Légère variation de luminosité par point (stable d'un chargement à l'autre),
      // plus d'éclat en altitude pour dessiner les chaînes de montagnes.
      const r = (((Math.sin(i * 12.9898) * 43758.5453) % 1) + 1) % 1
      mesh.setColorAt(i, gray.setScalar((0.8 + 0.2 * r) * (0.8 + 0.55 * h)))
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.instanceMatrix.needsUpdate = true
    mesh.computeBoundingSphere()
  }, [positions, count, elevation])

  const uniforms = useMemo(
    () => ({
      // Valeurs initiales : mises à jour à chaque image ci-dessous.
      uColor: { value: new THREE.Color() },
      uShade: { value: new THREE.Color() },
      uIntensity: { value: DOT_INTENSITY },
      uTime: { value: 0 },
      uSunDir: { value: SUN_VIEW_DIR.clone() },
      uIntro: { value: 0 },
    }),
    [],
  )
  const materialRef = useRef<THREE.ShaderMaterial>(null)
  const startRef = useRef<number | null>(null)
  useFrame(({ camera, clock }) => {
    const u = materialRef.current?.uniforms
    if (!u) return
    startRef.current ??= clock.elapsedTime
    u.uIntro.value = clock.elapsedTime - startRef.current
    ;(u.uColor.value as THREE.Color).set(palette.accent)
    ;(u.uShade.value as THREE.Color).set(palette.shade)
    u.uTime.value = clock.elapsedTime
    ;(u.uSunDir.value as THREE.Vector3).copy(SUN_VIEW_DIR).applyQuaternion(camera.quaternion)
  })

  return (
    <instancedMesh ref={meshRef} args={[undefined, undefined, count]} frustumCulled={false}>
      <circleGeometry args={[1, 12]} />
      <shaderMaterial ref={materialRef} vertexShader={dotsVertex} fragmentShader={dotsFragment} uniforms={uniforms} />
    </instancedMesh>
  )
}

/** Texture d'une carte équirectangulaire : elle se répète en longitude (pas de couture à 180°). */
function globeTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = THREE.RepeatWrapping
  return texture
}

/** Sphère (océan réaliste, sol en relief) + continents en points qui apparaissent. */
export function DottedEarth({ oceanQuality, cloudShadows }: { oceanQuality: Quality; cloudShadows: boolean }) {
  const palette = usePalette()
  const oceanLevel = QUALITY_LEVEL[oceanQuality]
  const oceanDefines = useMemo(() => ({ OCEAN_Q: oceanLevel }), [oceanLevel])
  // Suspend le rendu (Suspense du Canvas) le temps de charger la carte d'altitude.
  const elevation = use(loadElevation())
  const elevationMap = useMemo(() => globeTexture(elevation.canvas), [elevation])
  // Carte adoucie qui déforme le sol (la même sert à placer les points au-dessus).
  const reliefMap = useMemo(() => globeTexture(elevation.reliefCanvas), [elevation])
  useEffect(
    () => () => {
      elevationMap.dispose()
      reliefMap.dispose()
    },
    [elevationMap, reliefMap],
  )

  const landMask = useMemo(() => {
    const texture = globeTexture(getLandMask())
    texture.anisotropy = 4
    return texture
  }, [])
  const coastMask = useMemo(() => globeTexture(getCoastMask()), [])
  const shoreMask = useMemo(() => {
    const texture = globeTexture(getShoreMask())
    texture.anisotropy = 4
    return texture
  }, [])
  useEffect(
    () => () => {
      landMask.dispose()
      coastMask.dispose()
      shoreMask.dispose()
    },
    [landMask, coastMask, shoreMask],
  )

  const uniforms = useMemo(
    () => ({
      uOcean: { value: new THREE.Color(THEME.ocean) },
      uDeep: { value: new THREE.Color(THEME.oceanDeep) },
      uLand: { value: new THREE.Color(THEME.land) },
      uGlint: { value: new THREE.Color(THEME.glint) },
      uAccent: { value: new THREE.Color(THEME.accent) },
      uSunDir: { value: SUN_VIEW_DIR.clone() },
      uTime: { value: 0 },
      uShallow: { value: new THREE.Color(THEME.oceanShallow) },
      uSky: { value: new THREE.Color(THEME.sky) },
      uFoam: { value: new THREE.Color(THEME.foam) },
      uLandMask: { value: landMask },
      uCoastMask: { value: coastMask },
      uShoreMask: { value: shoreMask },
      uElevation: { value: elevationMap },
      uTexel: { value: new THREE.Vector2(1 / elevation.canvas.width, 1 / elevation.canvas.height) },
      uReliefMap: { value: reliefMap },
      uGroundLift: { value: RELIEF_LIFT * GROUND_RELIEF },
      ...cloudUniforms,
      uCloudMid: { value: ((CLOUD_INNER + CLOUD_OUTER) / 2) * GLOBE_RADIUS },
      uCloudShadow: { value: 1 },
    }),
    [landMask, coastMask, shoreMask, elevationMap, elevation, reliefMap],
  )

  // Le soleil suit la caméra : le reflet reste toujours visible, quel que soit l'angle.
  const oceanRef = useRef<THREE.ShaderMaterial>(null)
  useFrame(({ camera, clock }) => {
    const u = oceanRef.current?.uniforms
    if (!u) return
    u.uTime.value = clock.elapsedTime
    syncCloudUniforms(u)
    u.uCloudShadow.value = cloudShadows ? 1 : 0
    ;(u.uAccent.value as THREE.Color).set(palette.accent)
    // Eau teintée par la palette, très légèrement : les hauts-fonds prennent la
    // teinte, l'océan et le reflet du ciel n'en gardent qu'une pointe.
    waterTint.set(palette.water)
    ;(u.uShallow.value as THREE.Color).copy(waterTint)
    ;(u.uOcean.value as THREE.Color).set(THEME.ocean).lerp(waterTint, 0.12)
    ;(u.uDeep.value as THREE.Color).set(THEME.oceanDeep).lerp(waterTint, 0.06)
    ;(u.uSky.value as THREE.Color).set(THEME.sky).lerp(waterTint, 0.35)
    ;(u.uSunDir.value as THREE.Vector3).copy(SUN_VIEW_DIR).applyQuaternion(camera.quaternion)
  })

  return (
    <group>
      <mesh>
        {/* Maillage fin : nécessaire pour que le sol puisse suivre le relief. */}
        <sphereGeometry args={[GLOBE_RADIUS, 512, 256]} />
        {/* Clé = niveau : le shader est recompilé avec les bons #define. */}
        <shaderMaterial
          key={oceanLevel}
          ref={oceanRef}
          vertexShader={oceanVertex}
          fragmentShader={oceanFragment}
          uniforms={uniforms}
          defines={oceanDefines}
        />
      </mesh>
      <DotField elevation={elevation} />
    </group>
  )
}
