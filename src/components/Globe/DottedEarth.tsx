import { useFrame, useThree } from '@react-three/fiber'
import { use, useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import { QUALITY_LEVEL, type Quality } from '../../hooks/useGraphicsSettings'
import { loadBathymetry } from '../../lib/bathymetry'
import { getCoastMask, getShoreMask, getLandMask } from '../../lib/dots'
import { GROUND_RELIEF, GROUND_SEGMENTS, loadElevation, RELIEF_LIFT } from '../../lib/elevation'
import { GLOBE_RADIUS } from '../../lib/geo'
import { DotField } from './DotField'
import { createDotUniforms, DOT_GLSL, dotLod, RELIEF_FADE_GLSL, syncDotUniforms } from './dotShading'
import { usePalette } from './palettes'
import { CLOUD_INNER, CLOUD_OUTER, CLOUD_UV_GLSL, CLOUD_SHADOW_RANGE, cloudUniforms, syncCloudUniforms } from './cloudMap'
import { SUN_VIEW_DIR, THEME } from './theme'
import { createWaveNoise, WAVE_SIZE } from './waveNoise'

// Sol en relief : sur les terres, la sphère est déformée par la carte d'altitude
// (version adoucie), un peu moins que les points pour qu'ils restent au-dessus.
const oceanVertex = /* glsl */ `
  uniform sampler2D uReliefMap;
  uniform sampler2D uLandMask;
  uniform float uGroundLift;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vUv;
  ${RELIEF_FADE_GLSL}
  void main() {
    vUv = uv;
    float land = texture2D(uLandMask, uv).r;
    float h = sqrt(texture2D(uReliefMap, uv).r) * land;
    vec3 pos = position * (1.0 + h * uGroundLift * reliefFade(normalize(position)));
    vec4 world = modelMatrix * vec4(pos, 1.0);
    vWorldPos = world.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`

// Océan « réaliste », vu d'orbite :
// - houle lue dans une texture précalculée (waveNoise.ts), à plusieurs échelles ;
//   les vagues plus fines qu'un pixel sont converties en rugosité au lieu de
//   scintiller : reflet net de près, large et doux de loin ;
// - reflet du soleil physique (microfacettes GGX), modulé par des nappes lentes
//   (courants, zones calmes), comme sur les photos satellites ;
// - couleur selon la profondeur réelle (bathymetry.ts) : turquoise discret sur les
//   plateaux continentaux, bleu nuit au large ;
// - reflet du ciel selon Fresnel et voile atmosphérique bleuté vers le bord ;
// - vagues qui déferlent sur les côtes. Les terres restent mates, ombrées par le relief.
//
// Trois niveaux (OCEAN_Q) :
// 0. léger : pas de houle ni de vagues côtières, rugosité uniforme ;
// 1. équilibré : houle à trois échelles ;
// 2. réaliste : houle à cinq échelles, scintillements dans le reflet du soleil,
//    lumière qui traverse les crêtes, reflet du ciel selon la direction réfléchie,
//    ombres de nuages adoucies.
const oceanFragment = /* glsl */ `
  precision highp sampler3D;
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
  uniform sampler2D uBathymetry;
  uniform float uBathymetryMix;
  uniform sampler3D uWaves;
  uniform vec2 uTexel;
  uniform float uCloudMid;
  uniform float uCloudShadow;
  uniform vec2 uShadowRange;

  ${CLOUD_UV_GLSL}
  ${DOT_GLSL}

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

  // Ombrage du relief : normale inclinée par la pente de la carte d'altitude.
  // Partagée entre l'ombrage du sol et la teinte moyenne des points.
  vec3 reliefNormal(vec3 N0) {
    float hE = TEX(uElevation, vUv + vec2(uTexel.x, 0.0)).r;
    float hW = TEX(uElevation, vUv - vec2(uTexel.x, 0.0)).r;
    float hN = TEX(uElevation, vUv + vec2(0.0, uTexel.y)).r;
    float hS = TEX(uElevation, vUv - vec2(0.0, uTexel.y)).r;
    vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), N0) + vec3(1e-5));
    vec3 north = cross(N0, east);
    return normalize(N0 - (east * (hE - hW) + north * (hN - hS)) * 6.0);
  }
  // Facteur autour de 1 (versants clairs / sombres).
  float hillshade(vec3 N0, vec3 Nh) {
    return clamp(1.0 + (dot(Nh, uSunDir) - dot(N0, uSunDir)) * 0.9, 0.72, 1.3);
  }

#if OCEAN_Q >= 1
  // Taille d'un pixel sur la sphère unité : choisit le mipmap de la houle.
  float gPixel;
  float waveLod(float freq) { return log2(max(gPixel * freq * ${WAVE_SIZE.toFixed(1)}, 1e-4)); }
  float waveHeight(vec3 p, float freq) { return textureLod(uWaves, p * freq, max(waveLod(freq), 0.0)).a; }

  // Rotation entre deux échelles : la répétition de la texture ne s'aligne jamais.
  const mat3 TURN = mat3(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6);

  // Houle : pente cumulée (xyz) et hauteur moyenne (w). lost reçoit la variance de
  // pente des vagues trop fines pour l'écran, à ajouter à la rugosité.
  vec4 swell(vec3 n, out float lost) {
    #if OCEAN_Q == 2
    const int SCALES = 5;
    #else
    const int SCALES = 3;
    #endif
    vec3 slope = vec3(0.0);
    float height = 0.0;
    float freq = 4.3;
    mat3 turn = TURN;
    lost = 0.0;
    for (int i = 0; i < SCALES; i++) {
      float amp = 0.02 + 0.003 * float(i);
      float lod = waveLod(freq);
      float keep = 1.0 - smoothstep(1.0, 3.5, lod);
      if (keep > 0.0) {
        // Dérive : les petites vagues se renouvellent plus vite que les grandes.
        vec3 q = turn * n * freq + uTime * vec3(0.011, 0.007, -0.009) * (1.0 + float(i) * 0.8);
        vec4 w = textureLod(uWaves, q, max(lod, 0.0));
        slope += ((w.xyz - 0.5) * 5.0 * amp * keep) * turn;
        height += (w.a - 0.5) * keep;
      }
      lost += amp * amp * (1.0 - keep * keep);
      freq *= 2.13;
      turn = turn * TURN;
    }
    return vec4(slope, height);
  }

  // Vagues qui déferlent sur le rivage : dans une bande étroite le long de la côte,
  // des fronts fins avancent vers la plage en se renforçant, puis l'écume jaillit
  // sur le rivage et se retire. Fortement découpées (certaines côtes sont battues,
  // d'autres calmes) pour ne pas dessiner un contour ; atténuées quand elles
  // deviennent plus fines qu'un pixel.
  float shoreWaves(vec3 N0, float shore, float land, vec3 V, float px) {
    float sea = 1.0 - land;
    float x = clamp((shore - 0.22) / 0.28, 0.0, 1.0); // 0 à ~20 km du rivage → 1 au rivage
    if (x <= 0.0 || sea <= 0.0) return 0.0;
    // Détroits et chenaux très étroits (les deux rives se cumulent) : pas de vagues.
    float narrow = 1.0 - smoothstep(0.52, 0.62, shore);
    float jitter = waveHeight(N0, 7.0) * 1.6;
    float t = uTime * 0.2;
    float phase = x * 1.6 - t + jitter;
    float f = fract(phase);
    float crest = smoothstep(0.0, 0.05, f) * (1.0 - smoothstep(0.05, 0.35, f)) * mix(0.3, 1.0, x);
    float broken = smoothstep(0.42, 0.68, waveHeight(N0 + uTime * 0.0004, 19.0));
    float exposed = mix(0.15, 1.0, smoothstep(0.4, 0.62, waveHeight(N0, 1.7)));
    float far = 1.0 - smoothstep(0.2, 0.6, px * 1.6 / 0.28);
    // Écume de ressac : jaillit quand le front atteint le rivage, puis se retire.
    float arrival = fract(1.6 - t + jitter);
    float swash = smoothstep(0.85, 1.0, x) * pow(1.0 - arrival, 4.0);
    float limb = smoothstep(0.1, 0.5, dot(N0, V));
    return (crest * smoothstep(0.0, 0.3, x) * far + swash * 0.8) * broken * exposed * sea * narrow * limb;
  }
#endif

  // Couleur de la mer (eau, ciel reflété, soleil, écume).
  vec3 seaColor(vec3 N0, vec3 V, float land, float coast, float diffuse, float sunlight, float shore, float shorePx) {
    vec3 L = uSunDir;
    vec3 N = N0;
    // Profondeur : 1 en surface, 0 à 8 000 m. Sans la carte, halo le long des côtes.
    float halo = smoothstep(0.12, 0.48, coast);
    float level = TEX(uBathymetry, vUv).r;
    float shelf = exp(-(1.0 - level) * 8000.0 / 260.0);
    float shallow = mix(halo, max(shelf * 0.6, halo * 0.6), uBathymetryMix) * (1.0 - land);
    float relief = mix(0.5, smoothstep(0.2, 0.75, level), uBathymetryMix);

  #if OCEAN_Q >= 1
    float lost;
    vec4 wave = swell(N0, lost);
    vec3 slope = wave.xyz - dot(wave.xyz, N0) * N0;
    N = normalize(N0 - slope * (1.0 - land));
    // Nappes de courants : filaments étirés par un premier bruit, très lents.
    vec3 warp = textureLod(uWaves, N0 * 0.31 + uTime * 0.0002, 0.0).xyz - 0.5;
    vec3 q = N0 * 0.42 + warp * 0.22;
    float slick = textureLod(uWaves, q, 0.0).a * 0.65 + textureLod(uWaves, q * 2.9 + 0.37, max(waveLod(1.2), 0.0)).a * 0.35;
    slick = smoothstep(0.36, 0.64, slick);
    float rough = mix(0.2, 0.42, slick) * mix(1.0, 0.85, shallow);
  #else
    float lost = 0.0;
    float rough = 0.34;
  #endif

    // Reflet du soleil : microfacettes GGX, élargies par les vagues non résolues.
    vec3 Hs = normalize(L + V);
    float NdotL = max(dot(N, L), 0.0);
    float NdotV = max(dot(N, V), 1e-3);
    float NdotH = max(dot(N, Hs), 0.0);
    float VdotH = max(dot(V, Hs), 0.0);
    float a2 = rough * rough * rough * rough + 2.0 * lost;
    float dd = NdotH * NdotH * (a2 - 1.0) + 1.0;
    float D = a2 / (3.14159 * dd * dd);
    float k = (rough + 1.0) * (rough + 1.0) / 8.0;
    float G = (NdotL / (NdotL * (1.0 - k) + k)) * (NdotV / (NdotV * (1.0 - k) + k));
    float F = 0.02 + 0.98 * pow(1.0 - VdotH, 5.0);
    float spec = D * G * F / (4.0 * NdotV + 1e-4);

    // Corps de l'eau : bleu nuit au large, dorsales à peine plus claires, plateaux turquoise.
    vec3 water = mix(uDeep, uOcean, relief * 0.75 + diffuse * 0.25) * (0.4 + 0.7 * diffuse);
    water = mix(water, uShallow * (0.3 + 0.7 * diffuse), shallow * 0.45);
  #if OCEAN_Q == 2
    // Reflet du ciel selon la direction réfléchie par la vague : plus clair vers
    // l'horizon, plus sombre vers le zénith.
    float elev = max(dot(reflect(-V, N), N0), 0.0);
    vec3 skyRefl = mix(uSky * 1.7, uSky * 0.75, sqrt(elev));
    float Fv = 0.02 + 0.98 * pow(1.0 - NdotV, 5.0);
    water = mix(water, skyRefl, clamp(Fv, 0.0, 1.0) * 0.65);
    // Lumière qui traverse les crêtes de houle face au soleil.
    water += uShallow * 0.12 * smoothstep(-0.2, 0.6, wave.w) * diffuse * (0.3 + 0.7 * shallow);
  #else
    float Fv = 0.02 + 0.98 * pow(1.0 - max(dot(N0, V), 0.0), 5.0);
    water = mix(water, uSky * 1.3, clamp(Fv, 0.0, 1.0) * 0.6);
  #endif
    // Soleil, hautes lumières compressées en douceur.
    water += uGlint * 0.8 * (1.0 - exp(-spec * 1.3)) * sunlight;

  #if OCEAN_Q == 2
    // Scintillements : facettes fixes sur la mer, qui s'allument tour à tour dans le
    // reflet ; éteintes avant de devenir plus fines qu'un pixel.
    float cellPx = gPixel * 900.0;
    float aura = smoothstep(0.08, 0.6, spec) * (1.0 - smoothstep(0.25, 0.6, cellPx));
    if (aura > 0.0) {
      vec3 gp = N0 * 900.0;
      float id = hash(floor(gp));
      float dotShape = 1.0 - smoothstep(0.15, 0.45, length(fract(gp) - 0.5));
      float twinkle = pow(0.5 + 0.5 * sin(uTime * (1.5 + 2.0 * id) + id * 400.0), 10.0);
      water += uGlint * step(0.8, fract(id * 37.0)) * dotShape * twinkle * aura * 0.7 * sunlight;
    }
  #endif
  #if OCEAN_Q >= 1
    water += uFoam * shoreWaves(N0, shore, land, V, shorePx) * 0.13 * (0.45 + 0.55 * diffuse);
  #endif
    return water;
  }

  void main() {
    gDx = dFdx(vUv);
    gDy = dFdy(vUv);
    gDx.x -= floor(gDx.x + 0.5);
    gDy.x -= floor(gDy.x + 0.5);
    vec3 N0 = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float shore = 0.0;
    float shorePx = 0.0;
  #if OCEAN_Q >= 1
    // Dérivées prises avant tout branchement.
    gPixel = max(length(dFdx(N0)), length(dFdy(N0)));
    shore = TEX(uShoreMask, vUv).r;
    shorePx = fwidth(shore);
  #endif
    float land = TEX(uLandMask, vUv).r;
    float coast = TEX(uCoastMask, vUv).r;
    float diffuse = max(dot(N0, uSunDir), 0.0);

    // Ombre portée des nuages : densité du nuage traversé en remontant vers le soleil.
    float cloudShadow = 0.0;
    if (uCloudShadow > 0.0) {
      float tShadow = (uCloudMid - 1.0) / max(diffuse, 0.25);
      vec3 sp = normalize(N0 + uSunDir * tShadow);
      vec2 suv = cloudUv(sp);
      float c = cloudCoverUv(suv);
    #if OCEAN_Q == 2
      // Ombre adoucie : moyenne de plusieurs points autour (pénombre).
      vec2 r = vec2(0.00064 / max(sqrt(1.0 - sp.y * sp.y), 0.05), 0.00127);
      c = (c * 2.0 + cloudCoverUv(suv + vec2(r.x, 0.0)) + cloudCoverUv(suv - vec2(r.x, 0.0))
         + cloudCoverUv(suv + vec2(0.0, r.y)) + cloudCoverUv(suv - vec2(0.0, r.y))) / 6.0;
    #endif
      cloudShadow = smoothstep(uShadowRange.x, uShadowRange.y, c);
    }

    // Chaque pixel ne calcule que ce qu'il montre : mer, terre, ou les deux au rivage.
    vec3 color = vec3(0.0);
    if (land < 0.99) color += seaColor(N0, V, land, coast, diffuse, 1.0 - 0.9 * cloudShadow, shore, shorePx) * (1.0 - land);
    // Terres : fond légèrement teinté par l'accent, éclairage doux, ombrage du relief.
    if (land > 0.01) {
      vec3 Nh = reliefNormal(N0);
      vec3 ground = mix(uLand, uAccent * 0.02, 0.85) * (0.55 + 0.6 * diffuse) * hillshade(N0, Nh);
      // Là où les points sont plus fins que l'écran, ou pas encore éclos près du bord,
      // le sol prend leur teinte moyenne : les terres restent pleines jusqu'à l'horizon.
      float facing = max(dot(N0, V), 0.0);
      float bloomed = smoothstep(0.12, 0.6, facing);
      float blend = 1.0 - dotVisibility(facing, distance(cameraPosition, vWorldPos)) * bloomed;
      ground += dotColor(N0, Nh, V, uSunDir) * mix(0.1, 0.28, bloomed) * blend;
      color += ground * land;
    }
    // Sous les nuages, la lumière directe baisse (l'éclairage ambiant reste).
    color *= 1.0 - 0.45 * cloudShadow;
    // Voile atmosphérique (diffusion de Rayleigh) vers le bord du disque.
    float haze = pow(1.0 - max(dot(N0, V), 0.0), 3.0);
    color = mix(color, uSky * 1.4 + uAccent * 0.02, haze * 0.45);
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`

const waterTint = new THREE.Color()

/** Texture d'une carte équirectangulaire : elle se répète en longitude (pas de couture à 180°). */
function globeTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas)
  texture.wrapS = THREE.RepeatWrapping
  return texture
}

/** Sphère (océan réaliste, sol en relief) + continents en points qui apparaissent. */
interface Props {
  oceanQuality: Quality
  cloudShadows: boolean
  /** Grille resserrée autour des frontières. */
  denseBorders: boolean
  onDenseReady: () => void
}

export function DottedEarth({ oceanQuality, cloudShadows, denseBorders, onDenseReady }: Props) {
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

  // Houle précalculée, inutile au niveau léger.
  const gl = useThree((state) => state.gl)
  const hasWaves = oceanLevel > 0
  const wavesRef = useRef<THREE.Texture | null>(null)
  useEffect(() => {
    if (!hasWaves) return
    const target = createWaveNoise(gl)
    wavesRef.current = target.texture
    return () => {
      wavesRef.current = null
      target.dispose()
    }
  }, [gl, hasWaves])

  // Fonds marins : chargés en arrière-plan, la mer s'affiche sans les attendre.
  const bathymetryRef = useRef<THREE.Texture | null>(null)
  useEffect(() => {
    let cancelled = false
    void loadBathymetry().then((image) => {
      if (cancelled || !image) return
      const texture = new THREE.Texture(image)
      texture.wrapS = THREE.RepeatWrapping
      texture.anisotropy = 4
      texture.needsUpdate = true
      bathymetryRef.current = texture
    })
    return () => {
      cancelled = true
      bathymetryRef.current?.dispose()
      bathymetryRef.current = null
    }
  }, [])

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
      uSky: { value: new THREE.Color(THEME.oceanSky) },
      uFoam: { value: new THREE.Color(THEME.foam) },
      uLandMask: { value: landMask },
      uCoastMask: { value: coastMask },
      uShoreMask: { value: shoreMask },
      uElevation: { value: elevationMap },
      uBathymetry: { value: null as THREE.Texture | null },
      uBathymetryMix: { value: 0 },
      uWaves: { value: null as THREE.Texture | null },
      uTexel: { value: new THREE.Vector2(1 / elevation.canvas.width, 1 / elevation.canvas.height) },
      uReliefMap: { value: reliefMap },
      uGroundLift: { value: RELIEF_LIFT * GROUND_RELIEF },
      ...cloudUniforms,
      ...createDotUniforms(),
      uCloudMid: { value: ((CLOUD_INNER + CLOUD_OUTER) / 2) * GLOBE_RADIUS },
      uCloudShadow: { value: 1 },
      uShadowRange: { value: new THREE.Vector2(0.05, 0.5) },
    }),
    [landMask, coastMask, shoreMask, elevationMap, elevation, reliefMap],
  )

  // Le soleil suit la caméra : le reflet reste toujours visible, quel que soit l'angle.
  const oceanRef = useRef<THREE.ShaderMaterial>(null)
  useFrame(({ camera, clock, size }, delta) => {
    const u = oceanRef.current?.uniforms
    if (!u) return
    u.uTime.value = clock.elapsedTime
    syncCloudUniforms(u)
    syncDotUniforms(u, dotLod(camera, size.height, gl.getPixelRatio()), palette.accent, palette.shade)
    u.uCloudShadow.value = cloudShadows ? 1 : 0
    ;(u.uShadowRange.value as THREE.Vector2).fromArray(CLOUD_SHADOW_RANGE)
    ;(u.uAccent.value as THREE.Color).set(palette.accent)
    // Hauts-fonds à la teinte de la palette ; le large n'en garde qu'une pointe.
    waterTint.set(palette.water)
    ;(u.uShallow.value as THREE.Color).copy(waterTint)
    ;(u.uOcean.value as THREE.Color).set(THEME.ocean).lerp(waterTint, 0.06)
    ;(u.uSky.value as THREE.Color).set(THEME.oceanSky).lerp(waterTint, 0.1)
    u.uWaves.value = wavesRef.current
    u.uBathymetry.value = bathymetryRef.current
    // Les fonds apparaissent en fondu une fois la carte chargée.
    if (bathymetryRef.current) u.uBathymetryMix.value = Math.min(1, u.uBathymetryMix.value + Math.min(delta, 0.1))
    ;(u.uSunDir.value as THREE.Vector3).copy(SUN_VIEW_DIR).applyQuaternion(camera.quaternion)
  })

  return (
    <group>
      <mesh>
        {/* Maillage fin : nécessaire pour que le sol puisse suivre le relief. */}
        <sphereGeometry args={[GLOBE_RADIUS, GROUND_SEGMENTS, GROUND_SEGMENTS / 2]} />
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
      <DotField elevation={elevation} dense={denseBorders} onDenseReady={onDenseReady} />
    </group>
  )
}
