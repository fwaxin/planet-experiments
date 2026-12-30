import * as THREE from 'three'

/** Pôle de la Voie lactée : la bande traverse le ciel en diagonale, visible sous presque tous les angles. */
export const GALAXY_POLE = new THREE.Vector3(0.52, 0.81, 0.27).normalize()
/** Direction du centre galactique (dans le plan de la bande), plus large et plus lumineux. */
export const GALAXY_CORE = new THREE.Vector3(0.6, 0, -0.8).projectOnPlane(GALAXY_POLE).normalize()

const SIZE = 512

const vertex = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

const fragment = /* glsl */ `
  uniform vec3 uPole;
  uniform vec3 uCore;
  uniform vec3 uWarm;
  uniform vec3 uCold;
  varying vec3 vDir;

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
  float fbm(vec3 p) {
    float s = 0.0;
    float a = 0.5;
    for (int i = 0; i < 6; i++) {
      s += a * noise(p);
      p = p * 2.03 + 17.1;
      a *= 0.5;
    }
    return s;
  }

  void main() {
    vec3 d = normalize(vDir);
    float core = dot(d, uCore) * 0.5 + 0.5;
    core *= core;
    // Bande aux bords irréguliers, plus épaisse vers le centre galactique.
    float lat = dot(d, uPole) + (fbm(d * 3.0 + 4.0) - 0.5) * 0.22;
    float width = mix(0.13, 0.21, core);
    float band = exp(-lat * lat / (width * width));
    float glow = band * (0.3 + 1.4 * smoothstep(0.3, 0.75, fbm(d * 5.0 + 9.0))) * mix(0.7, 1.15, core);
    // Traînées de poussière sombres au milieu de la bande.
    float ridge = 1.0 - abs(fbm(d * 6.0 + 21.0) * 2.0 - 1.0);
    float dust = smoothstep(0.72, 0.98, ridge) * exp(-lat * lat / 0.012);
    glow *= 1.0 - 0.85 * dust;
    vec3 color = mix(uCold, uWarm, smoothstep(0.2, 0.9, core * band + 0.15)) * glow;
    // Nébulosités très diffuses hors de la bande : le reste du ciel n'est pas un aplat.
    color += uCold * 0.16 * smoothstep(0.42, 0.75, fbm(d * 1.8 + 40.0));
    gl_FragColor = vec4(color, 1.0);
  }
`

/** Calcule une fois le ciel diffus (Voie lactée) dans une texture cube. À libérer avec `dispose()`. */
export function bakeSky(gl: THREE.WebGLRenderer, warm: string, cold: string): THREE.WebGLCubeRenderTarget {
  const target = new THREE.WebGLCubeRenderTarget(SIZE, { type: THREE.HalfFloatType, depthBuffer: false })
  const material = new THREE.ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    uniforms: {
      uPole: { value: GALAXY_POLE },
      uCore: { value: GALAXY_CORE },
      uWarm: { value: new THREE.Color(warm) },
      uCold: { value: new THREE.Color(cold) },
    },
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
  })
  const sphere = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), material)
  const scene = new THREE.Scene()
  scene.add(sphere)
  new THREE.CubeCamera(0.1, 10, target).update(gl, scene)
  sphere.geometry.dispose()
  material.dispose()
  return target
}
