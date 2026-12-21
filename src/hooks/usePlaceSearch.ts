import { useEffect, useState } from 'react'
import { geoProvider, type GeoProvider, type Place } from '../geo'

export type SearchStatus = 'idle' | 'loading' | 'success' | 'error'

interface SearchState {
  status: SearchStatus
  results: Place[]
}

interface Settled {
  key: string
  status: 'success' | 'error'
  results: Place[]
}

export const MIN_QUERY_LENGTH = 2
const IDLE: SearchState = { status: 'idle', results: [] }
const LOADING: SearchState = { status: 'loading', results: [] }

/** Cache mémoire des réponses, par fournisseur puis par requête normalisée. */
const caches = new WeakMap<GeoProvider, Map<string, Place[]>>()
function cacheFor(provider: GeoProvider) {
  let cache = caches.get(provider)
  if (!cache) caches.set(provider, (cache = new Map()))
  return cache
}

/**
 * Recherche de lieux avec debounce, annulation des requêtes obsolètes
 * (AbortController) et cache mémoire des requêtes déjà effectuées.
 */
export function usePlaceSearch(query: string, provider: GeoProvider = geoProvider, delay = 250): SearchState {
  const [settled, setSettled] = useState<Settled | null>(null)
  const q = query.trim()
  const key = q.toLowerCase()
  const tooShort = q.length < MIN_QUERY_LENGTH
  const cached = tooShort ? undefined : cacheFor(provider).get(key)

  useEffect(() => {
    if (tooShort || cached) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      provider
        .search(q, controller.signal)
        .then((results) => {
          cacheFor(provider).set(key, results)
          setSettled({ key, status: 'success', results })
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return
          console.error(err)
          setSettled({ key, status: 'error', results: [] })
        })
    }, delay)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [q, key, tooShort, cached, provider, delay])

  if (tooShort) return IDLE
  if (cached) return { status: 'success', results: cached }
  if (settled?.key === key) return settled
  // Pendant le chargement, on garde les résultats précédents pour éviter un clignotement.
  return settled?.status === 'success' ? { status: 'loading', results: settled.results } : LOADING
}
