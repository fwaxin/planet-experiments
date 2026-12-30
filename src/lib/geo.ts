import * as THREE from 'three'

export const GLOBE_RADIUS = 1
const DEG = Math.PI / 180
const EARTH_RADIUS_KM = 6371

export interface LatLng {
  lat: number
  lng: number
}

/** Convertit une latitude/longitude en position 3D sur une sphère. */
export function latLngToVector3(
  lat: number,
  lng: number,
  radius = GLOBE_RADIUS,
  target = new THREE.Vector3(),
): THREE.Vector3 {
  const phi = (90 - lat) * DEG
  const theta = (lng + 180) * DEG
  return target.set(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta),
  )
}

/** Inverse de latLngToVector3. */
export function vector3ToLatLng(v: THREE.Vector3): LatLng {
  const r = v.length()
  const lat = 90 - Math.acos(THREE.MathUtils.clamp(v.y / r, -1, 1)) / DEG
  let lng = Math.atan2(v.z, -v.x) / DEG - 180
  if (lng < -180) lng += 360
  return { lat, lng }
}

/**
 * Cadrage d'un ensemble de lieux : direction moyenne (centre du circuit) et
 * étalement (angle max entre ce centre et un lieu, en radians).
 * Retourne null si les lieux s'équilibrent autour du globe (pas de centre net).
 */
export function frameLocations(places: LatLng[]): { center: LatLng; spread: number } | null {
  if (places.length === 0) return null
  const dirs = places.map((p) => latLngToVector3(p.lat, p.lng, 1))
  const sum = dirs.reduce((acc, d) => acc.add(d), new THREE.Vector3())
  if (sum.length() < 0.25 * places.length ** 0.5) return null
  sum.normalize()
  const spread = Math.max(...dirs.map((d) => d.angleTo(sum)))
  return { center: vector3ToLatLng(sum), spread }
}

/** Interpolation sphérique entre deux vecteurs unitaires (grand cercle). */
export function slerpUnit(
  a: THREE.Vector3,
  b: THREE.Vector3,
  t: number,
  target = new THREE.Vector3(),
): THREE.Vector3 {
  const omega = Math.acos(THREE.MathUtils.clamp(a.dot(b), -1, 1))
  if (omega < 1e-6) return target.copy(a)
  const s = Math.sin(omega)
  if (s < 1e-6) {
    // Points antipodaux : n'importe quel grand cercle convient.
    const axis = new THREE.Vector3(0, 1, 0).cross(a)
    if (axis.lengthSq() < 1e-6) axis.set(1, 0, 0).cross(a)
    return target.copy(a).applyAxisAngle(axis.normalize(), omega * t)
  }
  const wa = Math.sin((1 - t) * omega) / s
  const wb = Math.sin(t * omega) / s
  const ax = a.x * wa + b.x * wb
  const ay = a.y * wa + b.y * wb
  const az = a.z * wa + b.z * wb
  return target.set(ax, ay, az)
}

/** Distance orthodromique en kilomètres (formule de haversine). */
export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = (b.lat - a.lat) * DEG
  const dLng = (b.lng - a.lng) * DEG
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)))
}

/**
 * Points d'un arc de vol entre deux lieux : on suit le grand cercle et on
 * ajoute une altitude en cloche (décollage → croisière → atterrissage),
 * proportionnelle à la distance.
 */
export function buildArcPoints(from: LatLng, to: LatLng, segments = 96): THREE.Vector3[] {
  const a = latLngToVector3(from.lat, from.lng, 1)
  const b = latLngToVector3(to.lat, to.lng, 1)
  const angle = a.angleTo(b)
  const peak = Math.min(0.05 + angle * 0.14, 0.36)
  const points: THREE.Vector3[] = []
  for (let i = 0; i <= segments; i++) {
    const t = i / segments
    const altitude = GLOBE_RADIUS * (1.004 + Math.sin(Math.PI * t) * peak)
    points.push(slerpUnit(a, b, t).multiplyScalar(altitude))
  }
  return points
}

/** Cap initial (degrés depuis le nord) du grand cercle qui mène de `a` à `b`. */
export function bearing(a: LatLng, b: LatLng): number {
  const dLng = (b.lng - a.lng) * DEG
  const y = Math.sin(dLng) * Math.cos(b.lat * DEG)
  const x =
    Math.cos(a.lat * DEG) * Math.sin(b.lat * DEG) - Math.sin(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.cos(dLng)
  return (Math.atan2(y, x) / DEG + 360) % 360
}

/** Point atteint en partant de `from` au cap donné, après `km` sur le grand cercle. */
export function travel(from: LatLng, heading: number, km: number): LatLng {
  const d = km / EARTH_RADIUS_KM
  const lat1 = from.lat * DEG
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(heading * DEG))
  const dLng = Math.atan2(
    Math.sin(heading * DEG) * Math.sin(d) * Math.cos(lat1),
    Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
  )
  return { lat: lat2 / DEG, lng: ((from.lng + dLng / DEG + 540) % 360) - 180 }
}
