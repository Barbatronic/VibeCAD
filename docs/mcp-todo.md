# MCP VibeCAD : ce qui manque

Ces manques ont été relevés en construisant la tour Eiffel (découpe laser) et la voiture (impression 3D) depuis l'assistant. Aujourd'hui, chacun est contourné par un script Python.

## Connexion

- [x] **Serveur MCP qui démarre quel que soit le dossier de lancement.** (contourné : `testMCP/.mcp.json` avec chemin absolu) Le chemin dans `.mcp.json` est relatif, donc le serveur échoue si Claude Code est lancé depuis `testMCP/`. Utiliser un chemin absolu, ou résoudre le chemin depuis l'emplacement du script.

## Outils manquants (du plus rentable au moins rentable)

- [x] **Formes 2D dans une esquisse.** (fait : `rectangle` avec `radius`, `polygon` avec `corner_radius`, `regular_polygon`, `slot`, `ellipse`, `spline`, `offset`, `boolean` union/différence/intersection exacts — `src/sketch/boolean2d.ts`, testé) Coins arrondis d'un résultat de booléen : fait (`corner_radius` du booléen, `filletCorners`, testé : L, deux disques, encoche ronde, trou, rayon trop grand). Décalage d'une ellipse ou d'une spline fermée seule dans son contour : fait (`src/sketch/offset-smooth.ts`, spline qui passe par des points du vrai contour décalé, à 0,02 mm près, testé). Restant : contour mixte (spline raccordée à des segments).
- [x] **Répétition et symétrie de pièces** : `copy_part` (copie indépendante, variante symétrique liée XY/XZ/YZ, réseau linéaire ou circulaire avec `count` + `move`). Testé : le miroir de la roue avant droite coïncide avec la roue avant gauche. Pour répéter des étapes dans une pièce, `add_feature` pattern / mirror existait déjà.
- [x] **`new_part` qui renvoie l'id de la pièce créée.** Il le renvoyait déjà (`partId`) ; c'est maintenant écrit dans sa description.
- [x] **Supprimer et renommer une pièce** : `delete_part` (une ou plusieurs), `rename_part`.
- [x] **Plusieurs opérations en un seul appel** : `batch` (une seule action annulable, références `$N.chemin`, tout est annulé si une opération échoue). Un premier essai s'était bloqué longtemps avant de s'annuler : un lot qui échouait annulait ses actions une à une, avec un recalcul complet chacune (très long sur une grosse pièce). Corrigé : les actions sont regroupées puis annulées en une fois, un seul recalcul (lot de 8 opérations en échec sur une petite pièce : 2,5 s → 1,7 s ; état d'avant rétabli, rien à rétablir).
- [x] **Supprimer une étape et toute la suite** : `delete_feature` avec `with_following: true`.
- [x] **Paramètres du projet** : `get_parameters`, `set_parameters` ; équations dans les cotes (rectangle, cercle, contraintes, `set_values`) et dans les champs d'étapes (`expressions`). Testé : plaque entièrement contrainte, longueur 60 → 100 et trous liés à l'épaisseur, volumes exacts. Équations dans les formes exactes et les positions : fait (oblong, rectangle arrondi, polygone régulier construits avec des contraintes, coordonnées des positions liables ; testé : 0 degré de liberté, formes qui suivent L, W, X, y compris quand X change de signe). Corrigé au passage dans `src/features/parameters.ts` : une distance horizontale ou verticale devenue négative était ignorée, elle inverse maintenant sa cote (test dans `tests/unit/parameters.test.ts`). Booléen et polygone arrondi libre : équations calculées une fois, signalé dans `notes`.

## Bugs

- [x] **`npm run lint:arch` plantait sous Windows** (pathname d'URL utilisé comme chemin) : corrigé avec `fileURLToPath`.
- [x] **`screenshot` ignorait la vue demandée** : l'animation de caméra n'avance pas dans un onglet en arrière-plan, et `fitAll` repartait de l'ancienne direction. Corrigé dans le pont (vue posée sans animation, en passant par le `viewport` privé du contrôleur). `animate` est maintenant un paramètre de `controller.setView` et de `Viewport.setStandardView` (défaut : animé) ; le pont l'utilise au lieu du `viewport` privé.
- [~] **« Optimiser » (découpe laser) fige l'onglet sur les pièces très ajourées** (relevé le 2026-11-28 sur la tour Eiffel dentelle : 2 profils de 112 trous, 2 à 3 min de gel, le relais MCP abandonne). `rasterize` (`src/app/nesting.ts`) teste chaque case de la grille (~87 000 pour un profil) contre tous les bords (~1 800 segments), pour 4 rotations : plusieurs milliards d'opérations dans le fil principal. À faire : rastérisation par lignes de balayage (croisements par rangée, remplissage des intervalles) et marge de `grow` tracée le long des bords seulement ; éventuellement calcul dans un worker. Modifier ce fichier recharge la page : enregistrer le projet avant. Correctif sur la branche `fix/laser-nesting-perf` : rastérisation par rangées, 19,6 s → 1,3 s sur les pièces de la tour (placement identique), test de non-régression.
- [~] **Une pièce hors de la plaque laser ne donne aucun avertissement** (même jour : profil A déplacé à moitié hors de la plaque 300×300 et chevauchant le profil B, `warnings` vide). `placementProblems` (`src/app/nesting.ts`) n'est utilisé que pour l'affichage de l'atelier (`src/ui/LaserBoard.tsx`) : ses résultats ne remontent pas dans `LaserLayout.warnings` (`src/app/laser.ts`), donc ni `get_laser_layout` ni l'export ne préviennent. À faire : ajouter « hors plaque » et « chevauche … » aux avertissements, et refuser ou signaler l'export dans ce cas. **Côté MCP, fait** : `get_laser_layout` signale « dépasse de sa plaque » et les chevauchements (via `placementProblems`), `export_laser` refuse sauf `force: true` (testé sur le profil A de la tour). **Côté application, sur la branche `fix/laser-placement-warnings`** : avertissements dans l'atelier (`laserLayout`) et export refusé avec explication, testé.

- [~] **Annuler une action de découpe laser fige l'onglet 1 min 40 à 1 min 50** (tour Eiffel, 2 profils de 112 trous, profil A placé à la main). Mesuré dans l'onglet : recalcul géométrique 14 ms, mais un appel à `laserLayout()` prend 4 s, et l'atelier Fabrication l'appelle à chaque rendu depuis plusieurs composants (environ 12 fois par annuler). Avec une pièce placée à la main, chaque appel relance l'imbrication des autres pièces. Correctif sur la branche `fix/laser-layout-memo` (PR #4) : le contrôleur garde la dernière disposition tant que le projet et les maillages n'ont pas changé. À mesurer dans l'application une fois fusionnée, avec la PR #2.

## Fabrication (ajouté dans cette session, à valider)

- [x] `get_print_plates` / `set_print_plate` : plateaux d'impression 3D. Testé sur la voiture : 2 plateaux, 12 pièces, aucun avertissement.
- [x] `get_laser_layout` / `set_laser` / `export_laser` : découpe laser, testés sur la voiture (placement, optimisation sans popup, export SVG).
- [x] `get_print_plates` / `get_laser_layout` : numéro de la face posée (`down_face_index`, `face_index`).
- [x] Rechargement à chaud de `src/app/mcp-bridge.ts` (testé : le projet ouvert reste intact). Les autres fichiers de `src/` rechargent toujours la page : enregistrer le projet avant.
- [x] Mettre à jour `docs/assistant-mcp.md` avec les outils de fabrication.
- [x] `new_project` : nouveau projet vide, refusé si le projet ouvert a des modifications non enregistrées (sauf `force: true`). Testé : ouverture de « Tour Eiffel dentelle » après la voiture enregistrée.
- [x] **`set_laser` : imposer la position et l'angle des pièces** : `placements: [{ part, copy, sheet, x, y, angle }]` (centre de la pièce, angle quelconque), écrit dans `LaserMaterial.placements` ; les autres pièces gardent leur place. Testé : profil A de la tour posé à 90° au centre d'une 2e plaque, plus d'avertissement.
- [x] **Placement sur la diagonale de la plaque** : vérifié par le calcul (silhouette de la tour mise à l'échelle, tournée de 45°, 3 mm de marge) : au plus **322 mm de haut, pieds de 187 mm**, sur une planche de 300 × 300 (contre 290 mm posé droit). Le prompt de démo vise « environ 32 cm ». Reste à le vérifier dans VibeCAD lors de la démo (`set_laser` → `placements`, angle 45°).
- [ ] **Démo « tour Eiffel dentelle 2 planches »** : le prompt est prêt (`docs/prompt-demo-mcp.md`). À lancer une fois réglés `placements`, l'avertissement hors plaque et, de préférence, la lenteur d'« Optimiser ».

## Ce qui restera en Python

Les calculs propres à un modèle, comme la disposition des pièces de la tour Eiffel sur la planche ou le profil d'une roue. C'est le travail de conception, pas un manque du MCP.
