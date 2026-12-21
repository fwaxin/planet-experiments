/** Un lieu géographique, indépendant du fournisseur de données. */
export interface Place {
  id: string
  name: string
  /** Région / état / province (ex. « Île-de-France »). */
  admin?: string
  country?: string
  countryCode?: string
  lat: number
  lng: number
  population?: number
}

/**
 * Contrat d'un fournisseur de géocodage. Toute source (Open-Meteo, Photon,
 * Mapbox, Google Places…) peut être branchée en implémentant cette interface.
 */
export interface GeoProvider {
  search(query: string, signal?: AbortSignal): Promise<Place[]>
}
