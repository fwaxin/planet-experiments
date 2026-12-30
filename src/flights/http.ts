import { FlightError } from './types'

/** GET JSON ; null si la ressource n'existe pas, FlightError si le service refuse ou échoue. */
export async function getJson<T>(url: string, signal?: AbortSignal, onResponse?: (res: Response) => void): Promise<T | null> {
  const res = await fetch(url, { signal })
  onResponse?.(res)
  if (res.status === 404 || res.status === 400) return null
  if (res.status === 429) throw new FlightError('Quota de requêtes atteint. Réessaie plus tard.')
  if (!res.ok || !res.headers.get('content-type')?.includes('json')) {
    throw new FlightError('Le service de suivi des vols est indisponible.')
  }
  return (await res.json()) as T
}
