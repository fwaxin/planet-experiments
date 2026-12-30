import { useEffect, useState } from 'react'
import { FlightError, trafficProvider, type AirTraffic } from '../flights'
import { estimatePosition } from '../lib/flight'
import { haversineKm } from '../lib/geo'

const RETRY_MS = 60_000
/** Écart au-delà duquel un avion saute à sa nouvelle position au lieu d'y glisser. */
const MAX_GLIDE_KM = 150

// Partagés entre montages : changer d'onglet ne doit pas consommer de quota.
let cached: AirTraffic | null = null
let pending: Promise<AirTraffic> | null = null
let nextAt = 0

/** Retient où chaque avion était affiché, pour corriger l'estimation sans à-coup. */
function linkToPrevious(traffic: AirTraffic, previous: AirTraffic): AirTraffic {
  const shown = new Map(previous.planes.map((p) => [p.callsign, p]))
  const planes = traffic.planes.map((plane) => {
    const old = shown.get(plane.callsign)
    if (!old) return plane
    const { lat, lng } = estimatePosition(old, null, traffic.receivedAt)
    const from = { lat, lng }
    return haversineKm(from, plane) < MAX_GLIDE_KM ? { ...plane, from } : plane
  })
  return { ...traffic, planes }
}

function fetchTraffic(): Promise<AirTraffic> {
  pending ??= trafficProvider
    .snapshot()
    .then(
      (traffic) => {
        nextAt = Date.now() + traffic.refreshMs
        cached = cached ? linkToPrevious(traffic, cached) : traffic
        return cached
      },
      (err: unknown) => {
        nextAt = Date.now() + RETRY_MS
        throw err
      },
    )
    .finally(() => (pending = null))
  return pending
}

export interface AirTrafficState {
  traffic: AirTraffic | null
  error: string | null
}

/** Trafic mondial, actualisé tant que `active` et que l'onglet du navigateur est visible. */
export function useAirTraffic(active: boolean): AirTrafficState {
  const [state, setState] = useState<AirTrafficState>({ traffic: cached, error: null })

  useEffect(() => {
    if (!active) return
    let alive = true
    let waiting = false
    const check = () => {
      if (waiting || document.hidden || (!pending && Date.now() < nextAt)) return
      waiting = true
      fetchTraffic().then(
        (traffic) => alive && setState({ traffic, error: null }),
        (err: unknown) =>
          alive &&
          setState((s) => ({
            ...s,
            error: err instanceof FlightError ? err.message : 'Connexion impossible au service du trafic mondial.',
          })),
      ).finally(() => (waiting = false))
    }
    check()
    const timer = setInterval(check, 1000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [active])

  return state
}
