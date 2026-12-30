import { getJson } from './http'
import { parseFlightNumber } from './parseFlightNumber'
import { FlightError, type Airport, type FlightFix, type FlightIdentity, type FlightProvider, type FlightRoute } from './types'

/**
 * adsb.lol n'autorise pas les appels directs depuis un navigateur : on passe par
 * un relais du même domaine (Vite en développement, voir vite.config.ts ; à
 * prévoir sur l'hébergement en production).
 */
const POSITIONS = import.meta.env.VITE_ADSB_URL ?? '/api/adsb'
const ROUTES = 'https://api.adsbdb.com/v0'

const FEET = 0.3048
const KNOTS = 1.852

/** Avion (partiel) renvoyé par adsb.lol. */
interface Aircraft {
  lat?: number
  lon?: number
  seen_pos?: number
  lastPosition?: { lat: number; lon: number; seen_pos: number }
  track?: number
  true_heading?: number
  gs?: number
  alt_baro?: number | 'ground'
  alt_geom?: number
  baro_rate?: number
  geom_rate?: number
  t?: string
  r?: string
}

interface AdsbdbAirport {
  iata_code: string
  latitude: number
  longitude: number
  municipality: string
  name: string
}

const toAirport = (a: AdsbdbAirport): Airport => ({
  code: a.iata_code,
  name: a.name,
  city: a.municipality,
  lat: a.latitude,
  lng: a.longitude,
})

function toFix(a: Aircraft): FlightFix | null {
  const at =
    a.lat !== undefined && a.lon !== undefined ? { lat: a.lat, lon: a.lon, seen_pos: a.seen_pos ?? 0 } : a.lastPosition
  if (!at) return null
  const onGround = a.alt_baro === 'ground'
  const feet = typeof a.alt_baro === 'number' ? a.alt_baro : (a.alt_geom ?? 0)
  return {
    lat: at.lat,
    lng: at.lon,
    seenAt: Date.now() - at.seen_pos * 1000,
    track: a.track ?? a.true_heading ?? 0,
    speedKmh: (a.gs ?? 0) * KNOTS,
    altitudeM: onGround ? 0 : feet * FEET,
    climb: (a.baro_rate ?? a.geom_rate ?? 0) * FEET,
    onGround,
    aircraft: a.t,
    registration: a.r,
  }
}

/** Positions : adsb.lol (récepteurs ADS-B au sol). Compagnies et trajets : adsbdb. */
export function createAdsbProvider(): FlightProvider {
  return {
    attribution: [
      { label: 'adsb.lol (ODbL)', url: 'https://www.adsb.lol/' },
      { label: 'adsbdb', url: 'https://www.adsbdb.com/' },
    ],

    async identify(input, signal) {
      const parsed = parseFlightNumber(input)
      if (!parsed) throw new FlightError('Numéro de vol non reconnu. Exemples : BA117, AF 006, LH400.')
      const data = await getJson<{ response: { name: string; icao: string }[] }>(
        `${ROUTES}/airline/${parsed.airline}`,
        signal,
      )
      const airlines = data?.response.filter((a) => a.icao) ?? []
      if (airlines.length === 0) {
        if (parsed.kind === 'iata') throw new FlightError(`Compagnie « ${parsed.airline} » inconnue.`)
        return parsed.suffixes.map((s): FlightIdentity => ({ callsign: parsed.airline + s }))
      }
      // Un code à deux caractères peut être partagé par plusieurs compagnies.
      return airlines
        .slice(0, 2)
        .flatMap((a) => parsed.suffixes.map((s): FlightIdentity => ({ callsign: a.icao + s, airline: a.name })))
    },

    async position(callsign, signal) {
      const data = await getJson<{ ac?: Aircraft[] }>(`${POSITIONS}/callsign/${encodeURIComponent(callsign)}`, signal)
      const fixes = (data?.ac ?? []).map(toFix).filter((f) => f !== null)
      return fixes.sort((a, b) => b.seenAt - a.seenAt)[0] ?? null
    },

    async route(callsign, signal): Promise<FlightRoute | null> {
      const data = await getJson<{ response: { flightroute: { origin: AdsbdbAirport; destination: AdsbdbAirport } } }>(
        `${ROUTES}/callsign/${encodeURIComponent(callsign)}`,
        signal,
      )
      const route = data?.response.flightroute
      return route ? { origin: toAirport(route.origin), destination: toAirport(route.destination) } : null
    },
  }
}
