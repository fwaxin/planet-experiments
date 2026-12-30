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
| Continents en pointillés | Grille en nid d'abeille répartie sur la sphère (icosaèdre subdivisé, `lib/hexGrid.ts`), filtrée par un masque des terres dessiné depuis `world-atlas/land-110m`. Trois niveaux emboîtés apparaissent en fondu selon le zoom (16 000, 65 000 puis 260 000 points). `DotField.tsx` : bords lissés, halo discret, éclairage selon la pente du terrain, points plus petits le long des côtes. Quand les points deviennent plus fins que l'écran, le sol prend leur teinte moyenne (`dotShading.ts`) pour éviter le moiré |
| Relief | Carte d'altitude `public/textures/earth-topology.png` (2048 × 1024, données topographiques NASA, issue de l'exemple du paquet [three-globe](https://github.com/vasturiano/three-globe)) : les points s'élèvent (relief exagéré), grossissent et s'éclaircissent en altitude ; le sol des terres suit aussi le relief (sphère 512 × 256 déformée dans le vertex shader par une version adoucie de la carte, `lib/elevation.ts`) et reçoit un ombrage. Points et marqueurs restent toujours au-dessus du sol |
| Frontières | Option désactivée par défaut (`Borders.tsx`), en trois styles : perles posées sur le tracé ; points de la grille illuminés, en une chaîne large d'un seul point ; ou « Dense », où la grille se resserre autour des frontières (jusqu'à 12 km, `borderZone.ts`) pour un tracé plus précis. Tracés [Natural Earth](https://www.naturalearthdata.com) 1:50 M (via `world-atlas`), chargés à l'activation (`lib/borders.ts`). Une vague les dessine depuis le centre de la vue. Les frontières sont celles contrôlées sur le terrain : les zones contestées ne sont pas signalées |
| Océan | Shader « vu d'orbite » (`DottedEarth.tsx`) : houle lue dans une texture 3D précalculée (`waveNoise.ts`), les vagues plus fines qu'un pixel étant converties en rugosité ; reflet du soleil physique (microfacettes GGX) modulé par des nappes de courants ; bleu nuit au large, turquoise sur les plateaux continentaux ; reflet du ciel (Fresnel), voile atmosphérique vers le bord, vagues qui déferlent sur les côtes (masque de rivage net) |
| Fonds marins | Carte de profondeur `public/textures/earth-bathymetry.jpg` (2048 × 1024, réduite depuis l'original) : imagerie de Jesse Allen, [NASA Earth Observatory](https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/topography-bathymetry-maps), d'après les données GEBCO du British Oceanographic Data Centre. Chargée en arrière-plan (`lib/bathymetry.ts`) ; sans elle, simple halo le long des côtes |
| Nuages | `cloudMap.ts` calcule sur le GPU une carte des nuages réellement transportée par le vent (advection semi-lagrangienne d'un champ de coordonnées, deux jeux décalés qui repartent de zéro à tour de rôle) et calquée sur la circulation réelle : dépressions des latitudes moyennes qui s'enroulent (sens inverse des aiguilles d'une montre au nord, sens des aiguilles au sud), dérivent vers l'est et traînent fronts froid et chaud ; cyclones tropicaux avec œil et mur de nuages ; bande orageuse de la ZCIT ; anticyclones subtropicaux dégagés ; vents d'est sous les tropiques et d'ouest aux latitudes moyennes, par bandes d'une image à l'autre avec un fondu entre deux cartes, pour un coût faible et régulier. Aux niveaux Léger et Équilibré, `Clouds.tsx` la lit par raymarching dans une couche autour du globe : sommets éclairés par le soleil (teinte chaude de la palette), ombres et bords teintés par l'atmosphère, voile vers le bord du disque. La même carte donne l'ombre portée sur la mer et les terres. Au niveau Réaliste, la carte ne donne que les grandes formes (couverture, type de nuage, cirrus) : `cloudPass.ts` sculpte le volume avec un bruit 3D précalculé (`cloudNoise.ts`), hors écran et à demi-résolution, puis reconstitue l'image complète en accumulant les images précédentes, reprojetées selon le mouvement de la caméra |
| Réglages graphiques | Menu en haut à droite (`components/Settings`) : nuages activables, détail des nuages et de la mer en trois niveaux (Léger, Équilibré, Réaliste), mémorisés dans le navigateur ; fréquence d'image limitée à 30, 60 ou 120 images/s (`FrameLoop.tsx`), ou automatique (`lib/frameRate.ts`) : 60 au départ, 30 si la machine ne suit pas ou si la batterie est sous 20 %, 120 seulement sur secteur avec un écran assez rapide (l'état de la batterie n'est connu que des navigateurs Chromium ; ailleurs, plafond à 60) ; compteur des images rendues avec la pire image de la dernière demi-seconde. Les niveaux passent aux shaders par `#define` (`QUALITY`, `OCEAN_Q`) et, pour les nuages, changent aussi la taille et la finesse de la carte calculée |
| Ciel | `Sky.tsx` : 14 000 étoiles (éclats et teintes variés) et Voie lactée calculée une seule fois dans une texture cube (`skyBake.ts`). Le tout est ancré dans l'espace : il défile quand on tourne autour de la planète, et dérive lentement |
| Atmosphère | `Atmosphere.tsx` : mince liseré d'air vu par la tranche, bleu côté jour, orangé au crépuscule, presque éteint côté nuit ; son épaisseur varie le long de la planète et tourne avec elle |
| Arcs de vol | Interpolation sur le grand cercle + altitude en cloche proportionnelle à la distance (`lib/geo.ts`), tracé progressif via `instanceCount`, « avion » lumineux en boucle |
| Recherche de villes | API [Open-Meteo Geocoding](https://open-meteo.com/en/docs/geocoding-api) (gratuite, sans clé), avec debounce, annulation des requêtes et cache |
| Vol en direct | Onglet du panneau : suivi d'un avion par numéro de vol (BA117) ou indicatif radio. Positions [adsb.lol](https://www.adsb.lol/) (ODbL, actualisées toutes les 30 s), compagnies et trajets [adsbdb](https://www.adsbdb.com/). Entre deux mesures l'avion avance selon son cap et sa vitesse ; sans signal depuis 90 s, la position est signalée comme estimée (`lib/flight.ts`) |
| Tous les avions en vol | Instantané mondial [OpenSky Network](https://opensky-network.org/) (usage non commercial), actualisé toutes les 60 s sans compte (400 crédits par jour, 4 par relevé) ou 20 s avec un compte gratuit (4 000 crédits, voir `.env.example`) ; la cadence ralentit quand le quota s'épuise. À chaque relevé, les avions glissent vers leur position mesurée. Un seul mesh instancié (`AirTraffic.tsx`), chaque avion avançant sur son grand cercle dans le vertex shader ; clic sur un avion pour le suivre |
| Position de l'utilisateur | API Geolocation du navigateur (rien n'est envoyé à un tiers) : centre de la vue tant qu'aucune étape n'est choisie. En dev, `?home=45.5,-73.6` simule une position |
| Caméra | Globe placé en bas à droite (décalage de projection, `useGlobeLayout`), pas de rotation auto : recadrage animé sur le centre du circuit à chaque changement, recul selon l'étalement des étapes |

## Structure

```
src/
  geo/                  # Fournisseur de géocodage (interface GeoProvider + Open-Meteo)
  flights/              # Sources de vols (FlightProvider, TrafficProvider)
  hooks/                # usePlaceSearch, useItinerary, useFlightTracking, useAirTraffic, useGlobeLayout…
  lib/                  # maths géo, génération des points, formatage
  components/Globe/     # scène 3D (globe, atmosphère, marqueurs, arcs, caméra)
  components/Itinerary/ # autocomplete + liste des étapes
  components/Flight/    # onglet « Vol en direct »
```

### Mise en production du suivi des vols

adsb.lol et OpenSky n'autorisent pas les appels directs depuis un navigateur. `npm run dev` et `npm run preview` les relaient (`vite.config.ts`) ; l'hébergement doit fournir les mêmes relais, `/api/adsb` → `https://api.adsb.lol/v2` et `/api/opensky` → `https://opensky-network.org/api`, ou d'autres adresses via `VITE_ADSB_URL` et `VITE_OPENSKY_URL`. Les quotas étant comptés par adresse IP, y ajouter un cache.

### Changer de source géographique

Implémenter `GeoProvider` (`src/geo/types.ts`) puis l'exporter dans `src/geo/index.ts` :

```ts
export interface GeoProvider {
  search(query: string, signal?: AbortSignal): Promise<Place[]>
}
```
