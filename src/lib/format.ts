import type { Place } from '../geo'

const km = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 })
const compact = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 })

export const formatKm = (value: number) => `${km.format(value)} km`
export const formatPopulation = (value: number) => `${compact.format(value)} hab.`
export const describePlace = (p: Place) => [p.admin, p.country].filter(Boolean).join(', ')

export const formatNumber = (value: number) => km.format(value)

/** Durée en heures → « 3 h 05 » ou « 40 min ». */
export function formatDuration(hours: number): string {
  const minutes = Math.max(1, Math.round(hours * 60))
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`
}

/** Ancienneté en millisecondes → « il y a 12 s ». */
export function formatAge(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 60 ? `il y a ${seconds} s` : `il y a ${formatDuration(seconds / 3600)}`
}
