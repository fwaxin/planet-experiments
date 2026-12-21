import { useEffect, useState } from 'react'
import type { LatLng } from '../lib/geo'

/** En dev, `?home=45.5,-73.6` simule une position (utile pour tester sans autorisation). */
function readFakePosition(): LatLng | null {
  if (!import.meta.env.DEV) return null
  const fake = new URLSearchParams(location.search).get('home')
  if (!fake) return null
  const [lat, lng] = fake.split(',').map(Number)
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null
}

/**
 * Position de l'utilisateur via l'API Geolocation du navigateur (demande
 * d'autorisation). Rien n'est envoyé à un service tiers. Renvoie null tant que
 * la position est inconnue, refusée ou indisponible.
 */
export function useUserLocation(): LatLng | null {
  const [position, setPosition] = useState<LatLng | null>(readFakePosition)

  useEffect(() => {
    if (position || !('geolocation' in navigator)) return
    let cancelled = false
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (!cancelled) setPosition({ lat: coords.latitude, lng: coords.longitude })
      },
      () => {
        // Refus ou échec : on garde la vue par défaut.
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60 * 60 * 1000 },
    )
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- une seule demande au montage
  }, [])

  return position
}
