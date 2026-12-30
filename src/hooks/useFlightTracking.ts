import { useCallback, useEffect, useRef, useState } from 'react'
import { FlightError, flightProvider, type FlightFix, type FlightIdentity, type FlightRoute, type TrafficPlane } from '../flights'
import { isPlausibleRoute } from '../lib/flight'

export interface TrackedFlight extends FlightIdentity {
  route: FlightRoute | null
  /** Première position reçue : sert au cadrage, qui ne doit pas bouger ensuite. */
  firstFix: FlightFix
  fix: FlightFix
}

export interface FlightTracking {
  status: 'idle' | 'searching' | 'tracking'
  flight: TrackedFlight | null
  /** Message à afficher : recherche infructueuse, ou actualisation en échec. */
  error: string | null
  track: (input: string) => void
  /** Suit un avion choisi sur le globe. */
  trackPlane: (plane: TrafficPlane) => void
  stop: () => void
}

/** adsb.lol limite à 500 requêtes par jour : 30 s laisse environ 4 h de suivi. */
const REFRESH_MS = 30_000

const messageOf = (err: unknown) =>
  err instanceof FlightError ? err.message : 'Connexion impossible au service de suivi des vols.'

/** Trajet du vol. C'est un plus : son échec ne doit pas empêcher le suivi. */
async function findRoute(callsign: string, fix: FlightFix, signal: AbortSignal): Promise<FlightRoute | null> {
  const route = await flightProvider.route(callsign, signal).catch(() => null)
  return route && isPlausibleRoute(route, fix) ? route : null
}

/** Avion déjà localisé : sa position connue sert de repli si l'autre source ne le capte pas. */
async function identifyPlane({ callsign, ...known }: TrafficPlane, signal: AbortSignal): Promise<TrackedFlight> {
  const [identities, live] = await Promise.all([
    flightProvider.identify(callsign, signal).catch(() => []),
    flightProvider.position(callsign, signal).catch(() => null),
  ])
  const fix = live ?? known
  const route = await findRoute(callsign, fix, signal)
  return { callsign, airline: identities[0]?.airline, fix, firstFix: fix, route }
}

async function findFlight(input: string, signal: AbortSignal): Promise<TrackedFlight> {
  for (const identity of await flightProvider.identify(input, signal)) {
    const fix = await flightProvider.position(identity.callsign, signal)
    if (!fix) continue
    return { ...identity, fix, firstFix: fix, route: await findRoute(identity.callsign, fix, signal) }
  }
  throw new FlightError(
    'Vol introuvable en ce moment : il n’a pas décollé, s’est posé, ou n’est capté par aucune antenne. ' +
      'Certaines compagnies utilisent aussi un indicatif différent (ex. VIR103M) : tu peux le saisir ici.',
  )
}

/**
 * Suivi d'un vol en direct. `active` : n'actualise que si la vue est affichée (et
 * l'onglet du navigateur visible), pour ménager le quota.
 */
export function useFlightTracking(active: boolean): FlightTracking {
  const [status, setStatus] = useState<FlightTracking['status']>('idle')
  const [flight, setFlight] = useState<TrackedFlight | null>(null)
  const [error, setError] = useState<string | null>(null)
  const search = useRef<AbortController | null>(null)

  const stop = useCallback(() => {
    search.current?.abort()
    setStatus('idle')
    setFlight(null)
    setError(null)
  }, [])

  const start = useCallback((find: (signal: AbortSignal) => Promise<TrackedFlight>) => {
    search.current?.abort()
    const controller = new AbortController()
    search.current = controller
    setStatus('searching')
    setFlight(null)
    setError(null)
    find(controller.signal).then(
      (found) => {
        if (controller.signal.aborted) return
        setFlight(found)
        setStatus('tracking')
      },
      (err: unknown) => {
        if (controller.signal.aborted) return
        setError(messageOf(err))
        setStatus('idle')
      },
    )
  }, [])

  const track = useCallback((input: string) => start((signal) => findFlight(input, signal)), [start])
  const trackPlane = useCallback((plane: TrafficPlane) => start((signal) => identifyPlane(plane, signal)), [start])

  useEffect(() => () => search.current?.abort(), [])

  const callsign = flight?.callsign
  useEffect(() => {
    if (!active || !callsign) return
    const controller = new AbortController()
    let last = Date.now()
    const refresh = async () => {
      last = Date.now()
      try {
        const fix = await flightProvider.position(callsign, controller.signal)
        if (controller.signal.aborted) return
        setError(null)
        // Avion hors de portée : on garde la dernière mesure, d'où part l'estimation.
        if (fix) setFlight((f) => (f?.callsign === callsign && fix.seenAt > f.fix.seenAt ? { ...f, fix } : f))
      } catch (err) {
        if (!controller.signal.aborted) setError(messageOf(err))
      }
    }
    const tick = () => {
      if (!document.hidden && Date.now() - last >= REFRESH_MS) void refresh()
    }
    const timer = setInterval(tick, 1000)
    return () => {
      clearInterval(timer)
      controller.abort()
    }
  }, [active, callsign])

  return { status, flight, error, track, trackPlane, stop }
}
