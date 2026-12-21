import type { GeoProvider, Place } from './types'

/** Forme (partielle) d'un résultat de l'API Open-Meteo Geocoding. */
interface OpenMeteoResult {
  id: number
  name: string
  latitude: number
  longitude: number
  country?: string
  country_code?: string
  admin1?: string
  population?: number
}

interface OpenMeteoResponse {
  results?: OpenMeteoResult[]
}

const ENDPOINT = 'https://geocoding-api.open-meteo.com/v1/search'

interface Options {
  language?: string
  count?: number
}

/**
 * Géocodage via Open-Meteo (gratuit, sans clé, CORS ouvert, données GeoNames).
 * https://open-meteo.com/en/docs/geocoding-api
 */
export function createOpenMeteoProvider({ language = 'fr', count = 8 }: Options = {}): GeoProvider {
  return {
    async search(query, signal) {
      const params = new URLSearchParams({
        name: query,
        count: String(count),
        language,
        format: 'json',
      })
      const res = await fetch(`${ENDPOINT}?${params}`, { signal })
      if (!res.ok) throw new Error(`Open-Meteo geocoding: HTTP ${res.status}`)
      const data = (await res.json()) as OpenMeteoResponse
      return (data.results ?? []).map(
        (r): Place => ({
          id: `om-${r.id}`,
          name: r.name,
          admin: r.admin1,
          country: r.country,
          countryCode: r.country_code,
          lat: r.latitude,
          lng: r.longitude,
          population: r.population,
        }),
      )
    },
  }
}
