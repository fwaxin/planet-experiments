/**
 * Carte de profondeur des océans (équirectangulaire 2048 × 1024, niveaux de gris,
 * linéaire : blanc = surface et terres, noir = 8 000 m de fond).
 * Source : NASA Earth Observatory (Jesse Allen), d'après les données GEBCO
 * (British Oceanographic Data Centre).
 */
const URL = `${import.meta.env.BASE_URL}textures/earth-bathymetry.jpg`

let promise: Promise<HTMLImageElement | null> | null = null

/** Charge la carte une seule fois. Renvoie null si elle est indisponible : la mer
 * garde alors un simple halo le long des côtes. */
export function loadBathymetry(): Promise<HTMLImageElement | null> {
  promise ??= new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => {
      console.warn(`Carte des fonds marins introuvable : ${URL}`)
      resolve(null)
    }
    img.src = URL
  })
  return promise
}
