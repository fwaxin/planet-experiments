import type { FlightFix, FlightRoute } from '../flights/types'
import { bearing, haversineKm, travel, type LatLng } from './geo'

/** Au-delà de cet âge, la position affichée est une estimation. */
export const STALE_MS = 90_000
/** Sans destination connue, on ne prolonge pas la trajectoire plus longtemps. */
const MAX_BLIND_MS = 30 * 60_000

export interface FlightEstimate extends LatLng {
  heading: number
  estimated: boolean
  /** L'estimation a atteint la destination : l'avion s'est probablement posé. */
  arrived: boolean
}

const angleBetween = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180)

/**
 * Position à l'instant `now`, d'après la dernière mesure : l'avion avance à sa
 * vitesse, sur son cap tant que la mesure est fraîche, puis vers sa destination
 * si son cap y menait.
 */
export function estimatePosition(fix: FlightFix, route: FlightRoute | null, now: number): FlightEstimate {
  const age = Math.max(0, now - fix.seenAt)
  const estimated = age > STALE_MS
  if (fix.onGround) return { lat: fix.lat, lng: fix.lng, heading: fix.track, estimated, arrived: false }

  if (estimated && route) {
    const toDestination = bearing(fix, route.destination)
    if (angleBetween(toDestination, fix.track) < 60) {
      const remaining = haversineKm(fix, route.destination)
      const flown = (fix.speedKmh * age) / 3_600_000
      if (flown >= remaining) {
        const { lat, lng } = route.destination
        return { lat, lng, heading: toDestination, estimated, arrived: true }
      }
      const at = travel(fix, toDestination, flown)
      return { ...at, heading: bearing(at, route.destination), estimated, arrived: false }
    }
  }
  const km = (fix.speedKmh * Math.min(age, MAX_BLIND_MS)) / 3_600_000
  return { ...travel(fix, fix.track, km), heading: fix.track, estimated, arrived: false }
}

/**
 * Les trajets viennent d'une base collaborative, parfois fausse ou périmée : on ne
 * garde que ceux dont l'avion est réellement proche.
 */
export function isPlausibleRoute(route: FlightRoute, at: LatLng): boolean {
  const direct = haversineKm(route.origin, route.destination)
  const via = haversineKm(route.origin, at) + haversineKm(at, route.destination)
  return direct > 0 && via < direct * 1.2 + 200
}
