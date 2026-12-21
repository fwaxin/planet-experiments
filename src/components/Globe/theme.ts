import * as THREE from 'three'

/** Direction du soleil dans le repère de la caméra : en haut à gauche, légèrement devant. */
export const SUN_VIEW_DIR = new THREE.Vector3(-0.55, 0.6, 0.6).normalize()

/** Palette partagée par les éléments 3D. */
export const THEME = {
  /** Couleur d'accent de la planète (continents en points, halo). */
  accent: '#e2fea8',
  ocean: '#04070a',
  oceanDeep: '#020305',
  land: '#0a0d0b',
  /** Eau avancée : hauts-fonds, reflet du ciel aux angles rasants, écume. */
  oceanShallow: '#0d2f30',
  sky: '#1a2a2c',
  foam: '#e8f5e0',
  /** Reflet du soleil sur l'eau. */
  glint: '#fff8e6',
  arcFrom: '#ff4fd8',
  arcTo: '#ffb347',
  start: '#4ff0c8',
  stop: '#ff6ad5',
}
