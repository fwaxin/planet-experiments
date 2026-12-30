import * as THREE from 'three'

const vertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`

/**
 * Hachage entier d'un sommet de grille, périodique : la texture se répète sans
 * couture. Renvoie trois valeurs entre 0 et 1.
 */
export const PERIODIC_HASH_GLSL = /* glsl */ `
  vec3 hash33(ivec3 c, int period) {
    uvec3 v = uvec3((c % period + period) % period) + uvec3(uint(period) * 31u);
    v = v * 1664525u + 1013904223u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    v ^= v >> 16u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    return vec3(v & 0xffffu) / 65535.0;
  }
  float grad(ivec3 c, vec3 f, ivec3 o, int period) {
    return dot(hash33(c + o, period) * 2.0 - 1.0, f - vec3(o));
  }
  // Bruit de Perlin : p de 0 à 1 parcourt la texture, period = nombre de cellules.
  float perlin(vec3 p, int period) {
    p *= float(period);
    ivec3 i = ivec3(floor(p));
    vec3 f = fract(p);
    vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    return mix(
      mix(mix(grad(i, f, ivec3(0,0,0), period), grad(i, f, ivec3(1,0,0), period), u.x),
          mix(grad(i, f, ivec3(0,1,0), period), grad(i, f, ivec3(1,1,0), period), u.x), u.y),
      mix(mix(grad(i, f, ivec3(0,0,1), period), grad(i, f, ivec3(1,0,1), period), u.x),
          mix(grad(i, f, ivec3(0,1,1), period), grad(i, f, ivec3(1,1,1), period), u.x), u.y),
      u.z);
  }
`

/**
 * Calcule une texture 3D répétable sur le GPU, tranche par tranche, avec mipmaps.
 * Le shader reçoit `vUv` et `uSlice` (0 à 1). À libérer avec `dispose()`.
 */
export function renderVolume(gl: THREE.WebGLRenderer, size: number, fragmentShader: string): THREE.WebGL3DRenderTarget {
  const target = new THREE.WebGL3DRenderTarget(size, size, size, {
    depthBuffer: false,
    generateMipmaps: false,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
  })
  target.texture.wrapR = THREE.RepeatWrapping
  const material = new THREE.ShaderMaterial({
    vertexShader: vertex,
    fragmentShader,
    uniforms: { uSlice: { value: 0 } },
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  })
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  quad.frustumCulled = false
  const scene = new THREE.Scene()
  scene.add(quad)
  const camera = new THREE.Camera()
  const previous = gl.getRenderTarget()
  for (let z = 0; z < size; z++) {
    material.uniforms.uSlice.value = (z + 0.5) / size
    // Mipmaps générées une seule fois, après la dernière tranche.
    if (z === size - 1) target.texture.generateMipmaps = true
    gl.setRenderTarget(target, z)
    gl.render(scene, camera)
  }
  gl.setRenderTarget(previous)
  quad.geometry.dispose()
  material.dispose()
  return target
}
