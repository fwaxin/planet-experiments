import { getJson } from './http'
import { FlightError, type AirTraffic, type TrafficProvider } from './types'

/** Relais du même domaine, comme pour adsb.lol (voir vite.config.ts). */
const API = import.meta.env.VITE_OPENSKY_URL ?? '/api/opensky'

/** Ligne de /states/all : tableau dont seuls ces indices nous servent. */
type State = [
  icao24: string,
  callsign: string | null,
  country: string,
  timePosition: number | null,
  lastContact: number,
  lng: number | null,
  lat: number | null,
  altitude: number | null,
  onGround: boolean,
  velocity: number | null,
  track: number | null,
  climb: number | null,
]

/**
 * Un relevé mondial coûte 4 crédits, sur 400 par jour (4 000 avec un compte gratuit) :
 * cadence rapide tant qu'il en reste, puis de plus en plus lente pour ne pas être coupé.
 */
function refreshDelay(remaining: number): number {
  if (remaining > 1000) return 20_000
  if (remaining > 200) return 60_000
  if (remaining > 100) return 120_000
  return 300_000
}

/** Tous les avions captés dans le monde : OpenSky Network (usage non commercial). */
export function createOpenSkyProvider(): TrafficProvider {
  return {
    attribution: { label: 'OpenSky Network', url: 'https://opensky-network.org/' },

    async snapshot(signal): Promise<AirTraffic> {
      let remaining = 0
      const data = await getJson<{ time: number; states: State[] | null }>(`${API}/states/all`, signal, (res) => {
        remaining = Number(res.headers.get('x-rate-limit-remaining') ?? 0)
      })
      if (!data) throw new FlightError('Le trafic mondial est indisponible.')
      const receivedAt = Date.now()
      const planes: AirTraffic['planes'] = []
      for (const [, callsign, , time, , lng, lat, altitude, onGround, velocity, track, climb] of data.states ?? []) {
        const name = callsign?.trim()
        // Sans indicatif, un avion ne peut pas être suivi : on ne l'affiche pas.
        if (!name || onGround || lat === null || lng === null || time === null) continue
        planes.push({
          callsign: name,
          lat,
          lng,
          seenAt: receivedAt - (data.time - time) * 1000,
          track: track ?? 0,
          speedKmh: (velocity ?? 0) * 3.6,
          altitudeM: altitude ?? 0,
          climb: (climb ?? 0) * 60,
          onGround,
        })
      }
      return { planes, receivedAt, refreshMs: refreshDelay(remaining) }
    },
  }
}
