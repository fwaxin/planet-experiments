# Planet3D

Globe 3D aux continents en pointillés, sur lequel on construit un circuit de voyage : chaque étape est reliée par un arc de vol animé.

**Stack :** React 19 · Vite 8 · TypeScript · three.js · React Three Fiber · drei

## Démarrer

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # build de production dans dist/
npm run lint     # oxlint
```

## Fonctionnement

| Élément | Technique |
| --- | --- |
| Continents en pointillés | Points alignés sur les parallèles (420 rangées, `lib/dots.ts`) filtrés par un masque raster des terres dessiné depuis `world-atlas/land-110m`, rendus en un seul `InstancedMesh`, couleur ambre à 50 % d'intensité (`palettes.ts`), plus petits le long des côtes. Shader de points qui réagit à la caméra (dégradé de couleur, taille, reflet) et les fait apparaître : chaque point éclot avec un petit éclat en entrant dans la zone visible, et une vague part du centre au premier affichage |
| Relief | Carte d'altitude `public/textures/earth-topology.png` (2048 × 1024, données topographiques NASA, issue de l'exemple du paquet [three-globe](https://github.com/vasturiano/three-globe)) : les points s'élèvent (relief exagéré), grossissent et s'éclaircissent en altitude ; le sol des terres suit aussi le relief (sphère 512 × 256 déformée dans le vertex shader par une version adoucie de la carte, `lib/elevation.ts`) et reçoit un ombrage. Points et marqueurs restent toujours au-dessus du sol |
| Océan | Shader « vu d'orbite » (`DottedEarth.tsx`) : reflet du soleil physique (microfacettes GGX) dont la rugosité varie selon des nappes de courants, eau bleu nuit et hauts-fonds plus clairs, reflet du ciel (Fresnel), voile atmosphérique vers le bord, vagues qui déferlent sur les côtes (masque de rivage net) |
| Nuages | `cloudMap.ts` calcule sur le GPU une carte des nuages réellement transportée par le vent (advection semi-lagrangienne d'un champ de coordonnées, deux jeux décalés qui repartent de zéro à tour de rôle) et calquée sur la circulation réelle : dépressions des latitudes moyennes qui s'enroulent (sens inverse des aiguilles d'une montre au nord, sens des aiguilles au sud), dérivent vers l'est et traînent fronts froid et chaud ; cyclones tropicaux avec œil et mur de nuages ; bande orageuse de la ZCIT ; anticyclones subtropicaux dégagés ; vents d'est sous les tropiques et d'ouest aux latitudes moyennes, par bandes d'une image à l'autre avec un fondu entre deux cartes, pour un coût faible et régulier. `Clouds.tsx` la lit par raymarching dans une couche autour du globe : sommets éclairés par le soleil (teinte chaude de la palette), ombres et bords teintés par l'atmosphère, voile vers le bord du disque. La même carte donne l'ombre portée sur la mer et les terres |
| Réglages graphiques | Menu en haut à droite (`components/Settings`) : nuages activables, détail des nuages et de la mer en trois niveaux (Léger, Équilibré, Réaliste), mémorisés dans le navigateur ; compteur FPS avec la pire image de la dernière demi-seconde. Les niveaux passent aux shaders par `#define` (`QUALITY`, `OCEAN_Q`) et, pour les nuages, changent aussi la taille et la finesse de la carte calculée |
| Fond et contour | `Backdrop.tsx` : brouillard doux autour de la planète et contour « éclipse » en deux tons (chaud côté soleil, froid à l'opposé), qui suivent le globe à l'écran |
| Arcs de vol | Interpolation sur le grand cercle + altitude en cloche proportionnelle à la distance (`lib/geo.ts`), tracé progressif via `instanceCount`, « avion » lumineux en boucle |
| Recherche de villes | API [Open-Meteo Geocoding](https://open-meteo.com/en/docs/geocoding-api) (gratuite, sans clé), avec debounce, annulation des requêtes et cache |
| Position de l'utilisateur | API Geolocation du navigateur (rien n'est envoyé à un tiers) : centre de la vue tant qu'aucune étape n'est choisie. En dev, `?home=45.5,-73.6` simule une position |
| Caméra | Globe placé en bas à droite (décalage de projection, `useGlobeLayout`), pas de rotation auto : recadrage animé sur le centre du circuit à chaque changement, recul selon l'étalement des étapes |

## Structure

```
src/
  geo/                  # Fournisseur de géocodage (interface GeoProvider + Open-Meteo)
  hooks/                # usePlaceSearch, useItinerary, useViewOffset
  lib/                  # maths géo, génération des points, formatage
  components/Globe/     # scène 3D (globe, atmosphère, marqueurs, arcs, caméra)
  components/Itinerary/ # autocomplete + liste des étapes
```

### Changer de source géographique

Implémenter `GeoProvider` (`src/geo/types.ts`) puis l'exporter dans `src/geo/index.ts` :

```ts
export interface GeoProvider {
  search(query: string, signal?: AbortSignal): Promise<Place[]>
}
```
