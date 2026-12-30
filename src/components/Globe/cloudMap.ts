import * as THREE from 'three'

/** Couche nuageuse : entre ces deux rayons (sphère unité). */
export const CLOUD_INNER = 1.012
export const CLOUD_OUTER = 1.032

/**
 * Carte des nuages, calculée sur le GPU dans des textures équirectangulaires :
 * la couche nuageuse et les ombres portées n'ont plus qu'à la lire.
 * Canal rouge : hauteur du sommet du nuage (0 = ciel clair, 1 = haut de la couche).
 * Au niveau réaliste, le rouge est une couverture (le volume est sculpté ensuite
 * par un bruit 3D, voir cloudPass.ts), le vert le type de nuage (0 = nappe basse,
 * 1 = tour convective) et le bleu le voile de cirrus.
 *
 * Les nuages sont réellement transportés par le vent (advection) : une texture
 * de « coordonnées d'origine » est déplacée à chaque image le long d'un champ de
 * vent (vents d'ouest et alizés, convergence vers la ZCIT, tourbillons des
 * dépressions et des cyclones), et la carte lit le bruit à ces coordonnées. Le
 * motif suit donc les courants : il tourne autour des dépressions, s'étire dans
 * le cisaillement, converge vers l'équateur. Comme l'étirement finirait par tout
 * déchiqueter, deux jeux de coordonnées repartent de zéro à tour de rôle et on
 * fond de l'un à l'autre.
 *
 * Pour un coût par image faible et régulier, la carte suivante est calculée par
 * bandes (une bande par image) pendant qu'on affiche un fondu entre les deux
 * cartes précédentes : trois textures tournent.
 */

/** Par niveau de détail (léger, équilibré, réaliste) : taille de la carte, nombre
 * de bandes (une par image), finesse du bruit, taille du champ d'advection, durée
 * d'un cycle d'advection (s : chaque jeu de coordonnées repart de zéro une fois par
 * cycle, les deux étant décalés d'un demi-cycle), force de la spirale (cyclones,
 * dépressions) et seuils de couverture entre lesquels l'ombre portée apparaît. */
const LEVELS = [
  { w: 512, h: 256, strips: 4, baseOct: 4, detailOct: 2, flowW: 256, flowH: 128, period: 150, spiral: [4, 2.6], shadow: [0.05, 0.5] },
  { w: 1024, h: 512, strips: 8, baseOct: 5, detailOct: 3, flowW: 512, flowH: 256, period: 150, spiral: [4, 2.6], shadow: [0.05, 0.5] },
  // Le détail fin vient du bruit 3D : la carte ne porte que les grandes formes.
  { w: 2048, h: 1024, strips: 16, baseOct: 5, detailOct: 3, flowW: 512, flowH: 256, period: 80, spiral: [3.4, 2.2], shadow: [0.25, 0.8] },
]
let level = 1
const cfg = () => LEVELS[level]

/** Seuils de couverture de l'ombre portée, au niveau courant. */
export const cloudShadowRange = () => cfg().shadow

/** Uniforms partagés par tous les shaders qui lisent les nuages. */
export const cloudUniforms = {
  uCloudA: { value: null as THREE.Texture | null },
  uCloudB: { value: null as THREE.Texture | null },
  uCloudMix: { value: 0 },
}

/**
 * Recopie l'état des nuages dans les uniforms d'un matériau (à chaque image) :
 * R3F clone les uniforms passés à un shaderMaterial, on ne peut donc pas
 * simplement partager les mêmes objets.
 */
export function syncCloudUniforms(u: Record<string, THREE.IUniform>) {
  u.uCloudA.value = cloudUniforms.uCloudA.value
  u.uCloudB.value = cloudUniforms.uCloudB.value
  u.uCloudMix.value = cloudUniforms.uCloudMix.value
}

/** Lecture de la carte (à inclure dans un shader qui reçoit `cloudUniforms`). */
export const CLOUD_UV_GLSL = /* glsl */ `
  uniform sampler2D uCloudA;
  uniform sampler2D uCloudB;
  uniform float uCloudMix;
  vec2 cloudUv(vec3 n) {
    return vec2(atan(n.z, n.x) / 6.2831853 + 0.5, asin(clamp(n.y, -1.0, 1.0)) / 3.1415927 + 0.5);
  }
  vec4 cloudMap(vec3 n) {
    vec2 uv = cloudUv(n);
    return mix(texture2D(uCloudA, uv), texture2D(uCloudB, uv), uCloudMix);
  }
  // Hauteur du sommet du nuage au-dessus d'une direction (0 à 1).
  float cloudTopUv(vec2 uv) {
    return mix(texture2D(uCloudA, uv).r, texture2D(uCloudB, uv).r, uCloudMix);
  }
  float cloudTop(vec3 n) {
    return cloudTopUv(cloudUv(n));
  }
`

const quadVertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

// Outils communs + systèmes météo + champ de vent.
//
// Repère des cartes : y vers le nord, longitude de la carte m = -longitude
// géographique ; vu de l'extérieur la carte n'est pas inversée (est à droite).
// Une rotation positive autour d'un axe sortant (règle de la main droite) est
// donc vue dans le sens inverse des aiguilles d'une montre.
const WEATHER_GLSL = /* glsl */ `
  uniform float uTime;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  vec3 fromLatLng(float lat, float m) {
    return vec3(cos(lat) * cos(m), sin(lat), cos(lat) * sin(m));
  }
  vec3 dirFromUv(vec2 uv) {
    return fromLatLng((uv.y - 0.5) * 3.1415927, (uv.x - 0.5) * 6.2831853);
  }
  vec2 uvFromDir(vec3 n) {
    return vec2(atan(n.z, n.x) / 6.2831853 + 0.5, asin(clamp(n.y, -1.0, 1.0)) / 3.1415927 + 0.5);
  }
  // Rotation d'angle a autour de l'axe unitaire k (Rodrigues).
  vec3 rotAxis(vec3 v, vec3 k, float a) {
    float c = cos(a);
    return v * c + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - c);
  }

  // Systèmes : 8 dépressions (4 par hémisphère) + 2 cyclones tropicaux.
  const int SYSTEMS = 10;
  const float LIFE = 320.0;      // durée de vie d'une dépression (s)
  const float LIFE_TC = 260.0;   // durée de vie d'un cyclone tropical (s)

  // Paramètres du système i à l'instant courant.
  // c : centre ; r : rayon (rad) ; env : intensité (0 → 1 → 0 au fil de sa vie) ;
  // hemi : +1 nord, -1 sud ; tc : cyclone tropical.
  void systemAt(int i, out vec3 c, out float r, out float env, out float hemi, out bool tc) {
    float fi = float(i);
    tc = i >= 8;
    hemi = mod(fi, 2.0) < 0.5 ? 1.0 : -1.0;
    float life = tc ? LIFE_TC : LIFE;
    float offset = hash(vec3(fi, 3.1, 7.7)) * life;
    float cycle = (uTime + offset) / life;
    float gen = floor(cycle);
    float a01 = fract(cycle);
    float age = a01 * life;
    vec3 s = vec3(fi * 1.37, gen * 2.11, 5.3);
    float m0 = hash(s) * 6.2831853;
    if (tc) {
      // Né vers 10-16°, part vers l'ouest puis remonte vers le pôle (recourbure).
      float lat = (0.18 + hash(s + 1.0) * 0.1 + a01 * a01 * 0.35) * hemi;
      float m = m0 + 0.005 * age * (1.0 - a01 * 0.8);   // carte : + = vers l'ouest
      c = fromLatLng(lat, m);
      r = 0.07 + hash(s + 2.0) * 0.03;
    } else {
      // Rail des dépressions : 38-55°, dérive vers l'est et vers le pôle.
      float lat = (0.66 + hash(s + 1.0) * 0.3 + a01 * 0.12) * hemi;
      float m = m0 - 0.008 * age;                         // carte : - = vers l'est
      c = fromLatLng(lat, m);
      r = 0.17 + hash(s + 2.0) * 0.1;
    }
    env = smoothstep(0.0, 0.22, a01) * (1.0 - smoothstep(0.72, 1.0, a01));
  }

  // Vitesse angulaire (rad/s) du vent zonal selon la latitude : alizés vers
  // l'ouest (< 0), vents d'ouest vers l'est (> 0), jet plus rapide vers 45°.
  float zonal(float lat) {
    float l = abs(lat);
    float trades = -0.0045 * (1.0 - smoothstep(0.3, 0.55, l));
    float westerlies = 0.009 * smoothstep(0.4, 0.7, l) * (1.0 - smoothstep(1.0, 1.35, l));
    return trades + westerlies;
  }

  // Champ de vent (vecteur tangent, rad/s) au point n.
  vec3 velocity(vec3 n) {
    vec3 Y = vec3(0.0, 1.0, 0.0);
    float lat = asin(clamp(n.y, -1.0, 1.0));
    // Vent zonal : rotation autour de l'axe des pôles (est = Y × n).
    vec3 v = zonal(lat) * cross(Y, n);
    // (Pas de convergence vers la ZCIT ici : en advection elle écraserait le
    // motif en traînées ; la ZCIT est dessinée dans la carte.)
    // Tourbillons : rotation autour du centre (sens inverse des aiguilles d'une
    // montre au nord, sens des aiguilles au sud), plus rapide près du centre,
    // avec une légère convergence vers le centre (spirale d'entrée).
    for (int i = 0; i < SYSTEMS; i++) {
      vec3 c; float r, env, hemi; bool tc;
      systemAt(i, c, r, env, hemi, tc);
      float d = acos(clamp(dot(n, c), -1.0, 1.0));
      if (d > r * 3.0 || env <= 0.0) continue;
      float x = d / r;
      float omega = hemi * env * (tc ? 0.11 : 0.055) * exp(-x * x * 1.3);
      v += omega * cross(c, n);
      v -= (n - c * dot(n, c)) * env * (tc ? 0.02 : 0.008) * exp(-x * x);
    }
    return v;
  }
`

// Advection des coordonnées d'origine (semi-lagrangienne) : l'origine en n est
// celle du point situé en amont, en n - v·dt. On stocke le déplacement
// (origine - n), petit, plutôt que l'origine elle-même : bien plus précis, sinon
// les petits déplacements d'une image à l'autre se perdent dans l'arrondi.
const advectFragment = /* glsl */ `
  uniform sampler2D uPrev;
  uniform float uDt;
  uniform float uReset;
  varying vec2 vUv;
  ${WEATHER_GLSL}
  void main() {
    vec3 n = dirFromUv(vUv);
    if (uReset > 0.5) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }
    vec3 back = normalize(n - velocity(n) * uDt);
    vec3 origin = normalize(back + texture2D(uPrev, uvFromDir(back)).xyz);
    gl_FragColor = vec4(origin - n, 1.0);
  }
`

// Carte des nuages, à partir du bruit lu aux coordonnées transportées par le vent :
// - masses nuageuses autour des dépressions, front froid (longue bande vers
//   l'équateur, incurvée vers l'ouest) et front chaud (vers l'est) ;
// - cyclones tropicaux : mur de nuages autour d'un œil dégagé ;
// - ZCIT (amas orageux juste au nord de l'équateur), anticyclones subtropicaux
//   dégagés (~25-35°) ;
// - le bruit évolue aussi lentement : les nuages naissent et se dissipent.
const bakeFragment = /* glsl */ `
  uniform sampler2D uFlowA;
  uniform sampler2D uFlowB;
  uniform float uFlowMix;
  varying vec2 vUv;
  ${WEATHER_GLSL}

  float noise(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
      mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
      f.z);
  }
  float fbm(vec3 p, int octaves) {
    float s = 0.0;
    float a = 0.5;
    float norm = 0.0;
    for (int i = 0; i < 6; i++) {
      if (i >= octaves) break;
      s += a * noise(p);
      norm += a;
      p = p * 2.07 + 13.7;
      a *= 0.5;
    }
    return s / norm;
  }

  float field(vec3 q, float seed) {
    float t = uTime;
    vec3 warp = vec3(fbm(q * 2.2 + vec3(seed, t * 0.004, 0.0), 3), fbm(q * 2.2 + vec3(5.2, seed, t * 0.003), 3), 0.0) - 0.5;
    float base = fbm(q * 4.0 + vec3(warp.xy * 1.5, t * 0.003 + seed), BASE_OCT);
    float detail = fbm(q * 17.0 + vec3(warp.xy * 3.0, t * 0.008), DETAIL_OCT);
  #if MAP_LEVEL == 2
    return base + (detail - 0.5) * 0.4;
  #else
    return base + (detail - 0.5) * 0.35;
  #endif
  }

  // Éléments secondaires, à fondre eux aussi entre les deux jeux de coordonnées :
  // lus dans un seul, ils sauteraient quand celui-ci repart de zéro. Le fondu se
  // fait après les seuils, pour garder leur contraste à mi-parcours.
  float clumps(vec3 q) {
    return smoothstep(0.45, 0.8, noise(q * 22.0 + vec3(uTime * 0.01, 0.0, 0.0)));
  }
  #if MAP_LEVEL == 2
  float popcornArea(vec3 q) {
    return smoothstep(0.42, 0.68, noise(q * 3.5 + 11.0));
  }
  float towers(vec3 q) {
    return smoothstep(0.35, 0.75, noise(q * 5.0 + 31.0));
  }
  float veil(vec3 n, vec3 q, float extra) {
    return smoothstep(0.5, 0.72, fbm(mix(n, q, 0.5) * vec3(5.0, 9.0, 5.0) + 57.0, 4) + max(extra, 0.0) * 0.5);
  }
  #endif

  void main() {
    vec3 n = dirFromUv(vUv);
    float lat = asin(clamp(n.y, -1.0, 1.0));

    // Bruit lu aux coordonnées d'origine transportées par le vent (deux jeux
    // décalés, fondus). Même graine : là où le vent est faible, les deux jeux
    // coïncident et le fondu ne se voit pas.
    // Les coordonnées sont lues à travers une « loupe » en spirale fixe autour
    // de chaque système : les bras existent dès qu'un jeu repart de zéro, et la
    // rotation apportée par le vent les fait tourner.
    vec3 look = n;
    for (int i = 0; i < SYSTEMS; i++) {
      vec3 c; float r, env, hemi; bool tc;
      systemAt(i, c, r, env, hemi, tc);
      float d = acos(clamp(dot(n, c), -1.0, 1.0));
      if (d > r * 3.0 || env <= 0.0) continue;
      float x = d / r;
      look = rotAxis(look, c, -hemi * env * (tc ? SPIRAL_TC : SPIRAL) * exp(-x * x * 1.6));
    }
    vec2 luv = uvFromDir(look);
    vec3 qa = normalize(look + texture2D(uFlowA, luv).xyz);
    vec3 qb = normalize(look + texture2D(uFlowB, luv).xyz);
    float shape = mix(field(qa, 0.0), field(qb, 0.0), uFlowMix);

    // Structures liées aux systèmes (elles se déplacent avec eux).
    float extra = 0.0;
    for (int i = 0; i < SYSTEMS; i++) {
      vec3 c; float r, env, hemi; bool tc;
      systemAt(i, c, r, env, hemi, tc);
      float d = acos(clamp(dot(n, c), -1.0, 1.0));
      if (d > r * 3.0 || env <= 0.0) continue;
      float x = d / r;
      // Repère local au centre : est et nord géographiques.
      vec3 northC = normalize(vec3(0.0, 1.0, 0.0) - c * c.y);
      vec3 eastC = cross(northC, c);
      vec3 rel = n - c;
      float lx = dot(rel, eastC) / r;
      float ly = dot(rel, northC) / r * hemi;   // > 0 vers le pôle, dans les deux hémisphères
      if (tc) {
        // Mur de nuages autour d'un œil dégagé.
        float wall = exp(-pow((x - 0.18) / 0.12, 2.0));
        float eye = exp(-pow(x / 0.07, 2.0));
        extra += env * (0.45 * wall + 0.12 * exp(-x * x) - 0.9 * eye);
      } else {
        // Masse nuageuse autour du centre (tête de la « virgule »).
        extra += env * 0.12 * exp(-x * x * 1.2);
        // Front froid : part du centre vers l'équateur en s'incurvant vers l'ouest.
        float sf = -ly;
        if (sf > 0.0) {
          float xf = -(0.15 * sf + 0.18 * sf * sf);
          float w = 0.16 + 0.06 * sf;
          float band = exp(-pow((lx - xf) / w, 2.0)) * smoothstep(0.1, 0.5, sf) * (1.0 - smoothstep(1.6, 2.8, sf));
          extra += env * 0.24 * band;
        }
        // Front chaud : vers l'est, plus diffus.
        if (lx > 0.0) {
          float yf = -0.25 * lx;
          float band = exp(-pow((ly - yf) / 0.2, 2.0)) * smoothstep(0.1, 0.4, lx) * (1.0 - smoothstep(0.9, 1.6, lx));
          extra += env * 0.12 * band;
        }
      }
    }

  #if MAP_LEVEL == 2
    // Bandes nuageuses enroulées dans les systèmes, séparées par des éclaircies.
    float bands = mix(noise(qa * 13.0 + 7.0), noise(qb * 13.0 + 7.0), uFlowMix);
    extra *= mix(0.2, 1.35, smoothstep(0.25, 0.65, bands));
  #endif

    // Circulation générale : ZCIT, anticyclones subtropicaux dégagés, ciel un
    // peu plus chargé aux hautes latitudes.
    float itcz = exp(-pow((lat - 0.09) / 0.07, 2.0));
    extra += itcz * (0.05 + 0.12 * mix(clumps(qa), clumps(qb), uFlowMix));
    float al = abs(lat);
    extra -= 0.09 * exp(-pow((al - 0.5) / 0.12, 2.0));
    extra += 0.02 * smoothstep(0.8, 1.1, al) - 0.05 * smoothstep(1.25, 1.5, al);
    // La couverture respire lentement.
    float cover = 0.5 + (noise(n * 2.5 + vec3(0.0, 0.0, uTime * 0.01)) - 0.5) * 0.06;
    float top = smoothstep(cover, cover + 0.2, shape + extra);
  #if MAP_LEVEL == 2
    // Couverture progressive : le bruit 3D fragmente les zones intermédiaires.
    top = smoothstep(cover - 0.045, cover + 0.22, shape + extra);
    // Épaisseur inégale au sein d'une même masse.
    top *= mix(0.55, 1.0, smoothstep(0.25, 0.7, noise(look * 24.0 + 3.0) * 0.6 + noise(look * 55.0) * 0.4));
    // Champs de petits cumulus, par régions.
    float popcorn = smoothstep(0.5, 0.85, noise(look * 75.0 + vec3(0.0, uTime * 0.02, 0.0)));
    top = max(top, popcorn * 0.6 * mix(popcornArea(qa), popcornArea(qb), uFlowMix));
    float type = clamp(mix(towers(qa), towers(qb), uFlowMix) * 0.6 + itcz * 0.5 + max(extra, 0.0) * 1.6, 0.0, 1.0);
    // Cirrus : longs voiles, plus fréquents autour des systèmes et du jet.
    float cirrus = mix(veil(n, qa, extra), veil(n, qb, extra), uFlowMix);
    gl_FragColor = vec4(top, type, cirrus, 1.0);
  #else
    gl_FragColor = vec4(top, 0.0, 0.0, 1.0);
  #endif
  }
`

function makeMapTarget() {
  return new THREE.WebGLRenderTarget(cfg().w, cfg().h, {
    depthBuffer: false,
    generateMipmaps: false,
    // 16 bits au niveau réaliste : pas de paliers dans les dégradés de couverture.
    type: level === 2 ? THREE.HalfFloatType : THREE.UnsignedByteType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
  })
}

/** Flottants 32 bits si la carte graphique sait les filtrer, sinon 16 bits. */
let flowType: THREE.TextureDataType = THREE.HalfFloatType

function makeFlowTarget() {
  return new THREE.WebGLRenderTarget(cfg().flowW, cfg().flowH, {
    depthBuffer: false,
    generateMipmaps: false,
    type: flowType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
  })
}

/** Un jeu de coordonnées d'origine (deux textures en ping-pong). */
interface Flow {
  read: THREE.WebGLRenderTarget
  write: THREE.WebGLRenderTarget
  /** Numéro du cycle en cours : quand il change, le jeu repart de zéro. */
  cycle: number
  /** Décalage (en fraction de cycle) par rapport à l'autre jeu. */
  offset: number
}

let targets: THREE.WebGLRenderTarget[] | null = null
let flows: Flow[] = []
let scene: THREE.Scene | null = null
let quad: THREE.Mesh | null = null
let bakeMaterial: THREE.ShaderMaterial | null = null
let advectMaterial: THREE.ShaderMaterial | null = null
const camera = new THREE.Camera()
/** Bande en cours (0 à strips - 1) de la carte en construction (targets[2]). */
let strip = 0
let started = false
/** Instant (s) de la carte en construction. */
let buildTime = 0
let lastTime = 0

function setup(gl: THREE.WebGLRenderer) {
  if (targets) return
  flowType = gl.extensions.has('OES_texture_float_linear') ? THREE.FloatType : THREE.HalfFloatType
  targets = [makeMapTarget(), makeMapTarget(), makeMapTarget()]
  flows = [0, 0.5].map((offset) => ({ read: makeFlowTarget(), write: makeFlowTarget(), cycle: -1, offset }))
  bakeMaterial = new THREE.ShaderMaterial({
    vertexShader: quadVertex,
    fragmentShader: bakeFragment,
    uniforms: {
      uTime: { value: 0 },
      uFlowA: { value: null },
      uFlowB: { value: null },
      uFlowMix: { value: 0 },
    },
    defines: {
      MAP_LEVEL: level,
      BASE_OCT: cfg().baseOct,
      DETAIL_OCT: cfg().detailOct,
      SPIRAL_TC: cfg().spiral[0].toFixed(2),
      SPIRAL: cfg().spiral[1].toFixed(2),
    },
    depthTest: false,
    depthWrite: false,
  })
  advectMaterial = new THREE.ShaderMaterial({
    vertexShader: quadVertex,
    fragmentShader: advectFragment,
    uniforms: {
      uTime: { value: 0 },
      uPrev: { value: null },
      uDt: { value: 0 },
      uReset: { value: 1 },
    },
    depthTest: false,
    depthWrite: false,
  })
  quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), bakeMaterial)
  quad.frustumCulled = false
  scene = new THREE.Scene()
  scene.add(quad)
  cloudUniforms.uCloudA.value = targets[0].texture
  cloudUniforms.uCloudB.value = targets[1].texture
}

/** Change le niveau de détail de la carte (0 léger, 1 équilibré, 2 réaliste). */
export function setCloudQuality(next: number) {
  if (next === level && targets) return
  level = next
  targets?.forEach((t) => t.dispose())
  flows.forEach((f) => {
    f.read.dispose()
    f.write.dispose()
  })
  bakeMaterial?.dispose()
  advectMaterial?.dispose()
  targets = null
  flows = []
  scene = null
  quad = null
  bakeMaterial = null
  advectMaterial = null
  strip = 0
  started = false
}

function draw(gl: THREE.WebGLRenderer, material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget, rows?: [number, number]) {
  quad!.material = material
  if (rows) {
    target.scissor.set(0, rows[0], target.width, rows[1] - rows[0])
    target.scissorTest = true
  } else {
    target.scissorTest = false
  }
  const previous = gl.getRenderTarget()
  gl.setRenderTarget(target)
  gl.render(scene!, camera)
  gl.setRenderTarget(previous)
  target.scissorTest = false
}

/** Fait avancer un jeu de coordonnées de dt secondes (ou le remet à zéro). */
function advect(gl: THREE.WebGLRenderer, flow: Flow, time: number, dt: number) {
  const cycle = Math.floor(time / cfg().period + flow.offset)
  const reset = cycle !== flow.cycle
  flow.cycle = cycle
  const u = advectMaterial!.uniforms
  u.uTime.value = time
  u.uDt.value = dt
  u.uReset.value = reset ? 1 : 0
  u.uPrev.value = flow.read.texture
  draw(gl, advectMaterial!, flow.write)
  ;[flow.read, flow.write] = [flow.write, flow.read]
}

/** Poids du second jeu de coordonnées : chaque jeu pèse 0 quand il repart de
 * zéro et 1 à mi-cycle. */
function flowMix(time: number) {
  const phase = (time / cfg().period) % 1
  // Premier jeu : 1 - |2·phase - 1| ; second (décalé d'un demi-cycle) : le reste.
  return Math.abs(phase * 2 - 1)
}

function bake(gl: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, time: number, rows?: [number, number]) {
  const u = bakeMaterial!.uniforms
  u.uTime.value = time
  u.uFlowA.value = flows[0].read.texture
  u.uFlowB.value = flows[1].read.texture
  // Poids pris à l'instant présent, comme les coordonnées (déjà avancées).
  u.uFlowMix.value = flowMix(lastTime)
  draw(gl, bakeMaterial!, target, rows)
}

/**
 * Avance les nuages d'une image : le vent transporte les coordonnées, puis une
 * bande de la carte suivante est calculée. Fondu affiché : de la carte A à la
 * carte B pendant que la carte C se construit, puis les trois tournent.
 * `time` en secondes.
 */
export function stepClouds(gl: THREE.WebGLRenderer, time: number) {
  setup(gl)
  // Pas de temps borné (onglet en arrière-plan, à-coups).
  const dt = started ? Math.min(Math.max(time - lastTime, 0), 0.1) : 0
  lastTime = time
  for (const flow of flows) advect(gl, flow, time, dt)

  const [a, b, c] = targets!
  if (!started) {
    // Première image : les deux cartes affichées d'un coup, même instant.
    bake(gl, a, time)
    bake(gl, b, time)
    buildTime = time
    started = true
    return
  }
  const { h, strips } = cfg()
  const rowsPer = h / strips
  bake(gl, c, buildTime, [strip * rowsPer, (strip + 1) * rowsPer])
  strip++
  cloudUniforms.uCloudMix.value = strip / strips
  if (strip === strips) {
    // Carte C terminée : elle devient la cible du fondu, et l'ancienne A est
    // recyclée pour la carte suivante.
    targets = [b, c, a]
    buildTime = time
    strip = 0
    cloudUniforms.uCloudA.value = b.texture
    cloudUniforms.uCloudB.value = c.texture
    cloudUniforms.uCloudMix.value = 0
  }
}
