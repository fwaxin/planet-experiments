import * as THREE from 'three'
import { GLOBE_RADIUS } from '../../lib/geo'
import { createCloudNoise, NOISE_SIZE } from './cloudNoise'
import { CLOUD_INNER, CLOUD_OUTER, CLOUD_UV_GLSL, cloudUniforms, syncCloudUniforms } from './cloudMap'

/**
 * Nuages « réalistes », rendus hors écran :
 * 1. raymarching à demi-résolution : à chaque image, un pixel sur quatre (la
 *    position dans chaque bloc 2 × 2 tourne) ;
 * 2. reconstitution à pleine résolution : l'image précédente est reprojetée avec
 *    l'ancienne caméra puis corrigée par les nouveaux pixels. Le grain du départ
 *    aléatoire se moyenne en quelques images, pour un quart du coût.
 * Couleurs linéaires, prémultipliées par l'opacité.
 */

const vertex = /* glsl */ `
  void main() {
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

const RAY_GLSL = /* glsl */ `
  uniform mat4 uInvViewProj;
  uniform vec3 uCam;
  uniform vec2 uRes;
  uniform float uInner;
  uniform float uOuter;
  // Rayon de vue passant par un pixel (coordonnées pleine résolution).
  vec3 viewRay(vec2 px) {
    vec4 far = uInvViewProj * vec4(px / uRes * 2.0 - 1.0, 1.0, 1.0);
    return normalize(far.xyz / far.w - uCam);
  }
  vec2 sphere(vec3 ro, vec3 rd, float r) {
    float b = dot(ro, rd);
    float h = b * b - dot(ro, ro) + r * r;
    if (h < 0.0) return vec2(-1.0);
    h = sqrt(h);
    return vec2(-b - h, -b + h);
  }
`

const marchFragment = /* glsl */ `
  precision highp sampler3D;
  uniform sampler3D uNoise;
  uniform vec2 uJitter;
  uniform float uFrame;
  uniform float uPixelAngle;
  uniform float uTime;
  uniform vec3 uSunDir;
  uniform vec3 uSunCol;
  uniform vec3 uAmbient;
  uniform vec3 uHaze;
  ${RAY_GLSL}
  ${CLOUD_UV_GLSL}

  const float SHAPE_FREQ = 9.0;
  const float DETAIL_FREQ = 37.0;
  const float EXTINCTION = 520.0;
  const int STEPS = 22;

  float remap01(float x, float lo) { return clamp((x - lo) / (1.0 - lo), 0.0, 1.0); }

  // Densité : la carte donne la couverture, le bruit 3D sculpte le volume. Le
  // bruit n'est pas transporté par le vent : il ne peut donc pas s'étirer.
  float density(vec3 p, float lod, bool fine, out float hf) {
    float r = length(p);
    hf = (r - uInner) / (uOuter - uInner);
    if (hf < 0.0 || hf > 1.0) return 0.0;
    vec4 map = cloudMap(p / r);
    float cover = map.r;
    if (cover < 0.02) return 0.0;
    // Nappes basses et plates, ou tours convectives.
    float top = mix(0.42, 1.0, map.g) * mix(0.45, 1.0, cover);
    if (hf > top) return 0.0;
    vec3 drift = vec3(uTime * 0.0006, 0.0, -uTime * 0.0004);
    float shape = textureLod(uNoise, (p + drift) * SHAPE_FREQ, max(lod, 0.0)).r;
    // Le sommet suit le bruit : bosses et creux qui accrochent la lumière.
    top *= mix(0.4, 1.0, shape);
    float profile = smoothstep(0.0, 0.1, hf) * (1.0 - smoothstep(top * 0.55, top, hf));
    float d = remap01(cover * profile, (1.0 - shape) * mix(0.66, 0.84, map.g));
    if (fine && d > 0.0) {
      float dl = lod + 2.0; // log2(DETAIL_FREQ / SHAPE_FREQ)
      float worley = textureLod(uNoise, (p - drift) * DETAIL_FREQ, max(dl, 0.0)).g;
      // Filaments à la base, bourgeons au sommet.
      float erode = mix(worley, 1.0 - worley, smoothstep(0.1, 0.45, hf));
      d = remap01(d, erode * 0.5 * (1.0 - smoothstep(2.5, 5.0, dl)));
    }
    // Tours convectives aux bords francs, nappes plus diffuses et translucides.
    return min(d * mix(0.8, 2.0, map.g), 1.0);
  }

  float hg(float c, float g) {
    float g2 = g * g;
    return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5);
  }

  void main() {
    vec2 px = floor(gl_FragCoord.xy) * 2.0 + uJitter + 0.5;
    vec3 rd = viewRay(px);
    gl_FragColor = vec4(0.0);
    vec2 outer = sphere(uCam, rd, uOuter);
    if (outer.y < 0.0) return;
    vec2 ground = sphere(uCam, rd, uInner);
    float t0 = max(outer.x, 0.0);
    float t1 = ground.x > 0.0 ? ground.x : outer.y;
    t1 = min(t1, t0 + (uOuter - uInner) * 6.0);
    vec3 pA = uCam + rd * t0;
    vec3 pB = uCam + rd * t1;
    vec3 nA = normalize(pA);
    vec3 nMid = normalize(pA + pB);

    vec4 mA = cloudMap(nA);
    vec4 mM = cloudMap(nMid);
    float any = max(max(mA.r, mM.r), cloudMap(normalize(pB)).r);
    float day = smoothstep(-0.2, 0.35, dot(nMid, uSunDir));
    float T = 1.0;
    vec3 light = vec3(0.0);

    if (any > 0.02) {
      float lod = log2(max(t0 * uPixelAngle * SHAPE_FREQ * ${NOISE_SIZE.toFixed(1)}, 1.0));
      float cosSun = dot(rd, uSunDir);
      float phase0 = mix(hg(cosSun, 0.55), hg(cosSun, -0.3), 0.5);
      float phase1 = mix(hg(cosSun, 0.28), hg(cosSun, -0.15), 0.5);
      float dt = (t1 - t0) / float(STEPS);
      // Départ décalé, différent à chaque image : le grain se moyenne ensuite.
      float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      float t = t0 + dt * fract(ign + uFrame * 0.61803399);
      for (int i = 0; i < STEPS; i++) {
        vec3 p = uCam + rd * t;
        float hf;
        float d = density(p, lod, true, hf);
        if (d > 0.005) {
          // Épaisseur traversée vers le soleil, à pas croissants.
          float od = 0.0;
          float h2;
          od += density(p + uSunDir * 0.0013, lod, true, h2) * 0.003;
          od += density(p + uSunDir * 0.0055, lod + 0.5, false, h2) * 0.005;
          od += density(p + uSunDir * 0.0130, lod + 1.0, false, h2) * 0.010;
          od *= EXTINCTION * 0.8;
          // Diffusion multiple approchée : trois octaves de plus en plus diffuses.
          float sun = 1.25 * exp(-od) * phase0 + 0.3 * exp(-od * 0.35) * phase1 + 0.13 * exp(-od * 0.1);
          float powder = 1.0 - 0.45 * exp(-d * 5.0);
          vec3 col = uSunCol * sun * day * powder + uAmbient * mix(0.25, 1.2, hf);
          float a = 1.0 - exp(-d * dt * EXTINCTION);
          light += T * a * col;
          T *= 1.0 - a;
          if (T < 0.03) { T = 0.0; break; }
        }
        t += dt;
      }
    }

    // Cirrus : voile de glace au-dessus de la couche, lu une seule fois.
    float cirrus = mA.b;
    if (cirrus > 0.01) {
      // Fibres étirées, déformées par un bruit large pour qu'elles ondulent.
      vec3 q = pA * vec3(2.6, 9.0, 2.6);
      q += (textureLod(uNoise, pA * 2.0, 0.0).b - 0.5) * 0.7;
      float strands = texture(uNoise, q).b * 0.5 + texture(uNoise, q * 2.7).b * 0.3 + texture(uNoise, q * 7.1).b * 0.2;
      float a = cirrus * smoothstep(0.46, 0.68, strands) * 0.26;
      vec3 col = uSunCol * 0.85 * day + uAmbient;
      light = col * a + light * (1.0 - a);
      T *= 1.0 - a;
    }

    float alpha = 1.0 - T;
    if (alpha < 0.002) return;
    // Voile atmosphérique vers le bord du disque.
    float facing = clamp(dot(-rd, nA), 0.0, 1.0);
    vec3 col = light / alpha;
    col = mix(col, uHaze, pow(1.0 - facing, 3.0) * 0.6);
    alpha *= mix(0.3, 1.0, smoothstep(0.0, 0.35, facing));
    gl_FragColor = vec4(col * alpha, alpha);
  }
`

const resolveFragment = /* glsl */ `
  uniform sampler2D uMarch;
  uniform sampler2D uHistory;
  uniform vec2 uJitter;
  uniform mat4 uPrevViewProj;
  uniform float uReset;
  ${RAY_GLSL}
  void main() {
    vec2 px = gl_FragCoord.xy;
    vec3 rd = viewRay(px);
    gl_FragColor = vec4(0.0);
    vec2 hit = sphere(uCam, rd, uOuter);
    if (hit.y < 0.0) return;

    ivec2 full = ivec2(px);
    ivec2 cell = full / 2;
    ivec2 last = textureSize(uMarch, 0) - 1;
    // Statistiques du voisinage : l'historique doit rester plausible.
    vec4 m1 = vec4(0.0);
    vec4 m2 = vec4(0.0);
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec4 s = texelFetch(uMarch, clamp(cell + ivec2(x, y), ivec2(0), last), 0);
      m1 += s;
      m2 += s * s;
    }
    m1 /= 9.0;
    vec4 sigma = sqrt(max(m2 / 9.0 - m1 * m1, 0.0));

    // Ce pixel a-t-il été calculé à cette image ?
    bool fresh = all(equal(full - cell * 2, ivec2(uJitter)));
    // Lecture lissée, recalée sur la position réelle des échantillons.
    vec4 smoothed = texture2D(uMarch, (px - uJitter - 0.5 + 1.0) * 0.5 / vec2(last + 1));
    vec4 current = fresh ? texelFetch(uMarch, cell, 0) : smoothed;

    // Où était ce morceau de nuage à l'image précédente ?
    vec2 mid = sphere(uCam, rd, mix(uInner, uOuter, 0.4));
    float t = mid.y > 0.0 ? mid.x : -dot(uCam, rd);
    vec4 prev = uPrevViewProj * vec4(uCam + rd * t, 1.0);
    vec2 uv = prev.xy / prev.w * 0.5 + 0.5;
    if (uReset > 0.5 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) {
      gl_FragColor = smoothed;
      return;
    }
    vec4 history = texture2D(uHistory, uv);
    float move = length(uv * uRes - px);
    // Bornes larges à l'arrêt (grain mieux moyenné), serrées en mouvement.
    float k = mix(2.5, 1.1, smoothstep(0.0, 4.0, move));
    history = clamp(history, m1 - sigma * k - 0.004, m1 + sigma * k + 0.004);
    float w = fresh ? 0.2 : mix(0.015, 0.08, smoothstep(0.0, 4.0, move));
    gl_FragColor = max(mix(history, current, w), 0.0);
  }
`

/** Ordre de visite des quatre pixels de chaque bloc 2 × 2. */
const JITTER = [
  [0, 0],
  [1, 1],
  [1, 0],
  [0, 1],
]

function makeTarget(w: number, h: number) {
  return new THREE.WebGLRenderTarget(w, h, {
    depthBuffer: false,
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  })
}

export interface CloudLight {
  sunDir: THREE.Vector3
  sun: THREE.Color
  ambient: THREE.Color
  haze: THREE.Color
}

export class CloudPass {
  private noise: THREE.WebGL3DRenderTarget
  private march = makeTarget(1, 1)
  private read = makeTarget(1, 1)
  private write = makeTarget(1, 1)
  private size = new THREE.Vector2()
  private newSize = new THREE.Vector2()
  private frame = 0
  private reset = true
  private viewProj = new THREE.Matrix4()
  private prevViewProj = new THREE.Matrix4()
  private prevDir = new THREE.Vector3()
  private dir = new THREE.Vector3()
  private scene = new THREE.Scene()
  private quadCamera = new THREE.Camera()
  private quad: THREE.Mesh
  private marchMaterial: THREE.ShaderMaterial
  private resolveMaterial: THREE.ShaderMaterial

  constructor(gl: THREE.WebGLRenderer) {
    this.noise = createCloudNoise(gl)
    const ray = {
      uInvViewProj: { value: new THREE.Matrix4() },
      uCam: { value: new THREE.Vector3() },
      uRes: { value: new THREE.Vector2() },
      uInner: { value: CLOUD_INNER * GLOBE_RADIUS },
      uOuter: { value: CLOUD_OUTER * GLOBE_RADIUS },
      uJitter: { value: new THREE.Vector2() },
    }
    const common = { vertexShader: vertex, depthTest: false, depthWrite: false, blending: THREE.NoBlending }
    this.marchMaterial = new THREE.ShaderMaterial({
      ...common,
      fragmentShader: marchFragment,
      uniforms: {
        ...ray,
        uCloudA: { value: cloudUniforms.uCloudA.value },
        uCloudB: { value: cloudUniforms.uCloudB.value },
        uCloudMix: { value: 0 },
        uNoise: { value: this.noise.texture },
        uFrame: { value: 0 },
        uPixelAngle: { value: 0 },
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3() },
        uSunCol: { value: new THREE.Color() },
        uAmbient: { value: new THREE.Color() },
        uHaze: { value: new THREE.Color() },
      },
    })
    this.resolveMaterial = new THREE.ShaderMaterial({
      ...common,
      fragmentShader: resolveFragment,
      uniforms: {
        ...ray,
        uMarch: { value: null },
        uHistory: { value: null },
        uPrevViewProj: { value: this.prevViewProj },
        uReset: { value: 1 },
      },
    })
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.marchMaterial)
    this.quad.frustumCulled = false
    this.scene.add(this.quad)
  }

  private draw(gl: THREE.WebGLRenderer, material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget) {
    this.quad.material = material
    gl.setRenderTarget(target)
    gl.render(this.scene, this.quadCamera)
  }

  /** Calcule les nuages de cette image et renvoie la texture à afficher (taille de l'écran). */
  render(gl: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, time: number, light: CloudLight): THREE.Texture {
    gl.getDrawingBufferSize(this.newSize)
    if (!this.newSize.equals(this.size)) {
      this.size.copy(this.newSize)
      const { x, y } = this.size
      this.march.setSize(Math.ceil(x / 2), Math.ceil(y / 2))
      this.read.setSize(x, y)
      this.write.setSize(x, y)
      this.reset = true
    }
    camera.updateMatrixWorld()
    this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    // Saut de caméra : l'historique ne correspond plus à rien.
    this.dir.copy(camera.position).normalize()
    if (this.dir.dot(this.prevDir) < 0.95) this.reset = true

    const m = this.marchMaterial.uniforms
    const r = this.resolveMaterial.uniforms
    // Uniforms du rayon : mêmes objets dans les deux matériaux.
    ;(m.uInvViewProj.value as THREE.Matrix4).copy(this.viewProj).invert()
    ;(m.uCam.value as THREE.Vector3).copy(camera.position)
    ;(m.uRes.value as THREE.Vector2).copy(this.size)
    const [jx, jy] = JITTER[this.frame % 4]
    ;(m.uJitter.value as THREE.Vector2).set(jx, jy)

    syncCloudUniforms(m)
    m.uFrame.value = this.frame % 256
    m.uPixelAngle.value = (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / this.size.y
    m.uTime.value = time
    ;(m.uSunDir.value as THREE.Vector3).copy(light.sunDir)
    ;(m.uSunCol.value as THREE.Color).copy(light.sun)
    ;(m.uAmbient.value as THREE.Color).copy(light.ambient)
    ;(m.uHaze.value as THREE.Color).copy(light.haze)

    const previous = gl.getRenderTarget()
    this.draw(gl, this.marchMaterial, this.march)
    r.uMarch.value = this.march.texture
    r.uHistory.value = this.read.texture
    r.uReset.value = this.reset ? 1 : 0
    this.draw(gl, this.resolveMaterial, this.write)
    gl.setRenderTarget(previous)

    ;[this.read, this.write] = [this.write, this.read]
    this.prevViewProj.copy(this.viewProj)
    this.prevDir.copy(this.dir)
    this.reset = false
    this.frame++
    return this.read.texture
  }

  dispose() {
    this.noise.dispose()
    this.march.dispose()
    this.read.dispose()
    this.write.dispose()
    this.marchMaterial.dispose()
    this.resolveMaterial.dispose()
    this.quad.geometry.dispose()
  }
}
