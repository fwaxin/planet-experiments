import { createOpenMeteoProvider } from './openMeteoProvider'

export type { GeoProvider, Place } from './types'

/** Fournisseur utilisé par l'application : changer ici pour une autre source. */
export const geoProvider = createOpenMeteoProvider({ language: 'fr', count: 8 })
