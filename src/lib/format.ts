import type { Place } from '../geo'

const km = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 })
const compact = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 })

export const formatKm = (value: number) => `${km.format(value)} km`
export const formatPopulation = (value: number) => `${compact.format(value)} hab.`
export const describePlace = (p: Place) => [p.admin, p.country].filter(Boolean).join(', ')
