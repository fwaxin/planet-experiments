import * as THREE from 'three'

/** Rayon où volent les avions (altitude exagérée) : juste au-dessus des nuages, pour rester visibles. */
export const CRUISE_RADIUS = 1.04

/** Silhouette d'avion vue de dessus, nez vers +Y, longueur 1. */
export const planeGeometry = (() => {
  const half: [number, number][] = [
    [0, 0.5], [0.04, 0.42], [0.05, 0.16], [0.46, -0.1], [0.46, -0.18], [0.05, -0.06],
    [0.035, -0.34], [0.17, -0.44], [0.17, -0.5], [0, -0.45],
  ]
  const outline = [...half, ...half.slice(1, -1).reverse().map(([x, y]): [number, number] => [-x, y])]
  return new THREE.ShapeGeometry(new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y))))
})()
