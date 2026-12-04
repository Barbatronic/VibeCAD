# VibeCAD — CAO 3D paramétrique dans le navigateur

VibeCAD est un petit logiciel de **CAO 3D paramétrique** qui fonctionne entièrement dans le
navigateur : esquisses cotées et contraintes, étapes de construction modifiables, assemblage avec
liaisons, préparation de la fabrication et simulation, avec une interface en français.

Le résultat se reprend dans **FreeCAD** : export **STEP** (solides exacts, en millimètres, avec
le nom et la couleur de chaque pièce), document **.FCStd**, ou **script FreeCAD** qui reconstruit
le projet avec son historique (esquisses cotées, étapes Part Design, paramètres) ; voir
[docs/export-freecad.md](docs/export-freecad.md).

> Les fichiers de projet gardent l'extension `.vibecad` (nom de développement de l'application) :
> les projets déjà enregistrés s'ouvrent sans conversion ([décision 0007](docs/decisions/0007-nom-application.md)).

![Assemblage : quadrilatère articulé par liaisons pivot, avec sa visserie (vis et écrous)](docs/images/assemblage-visserie.png)

![Platine d'un support de moteur NEMA 17 isolée, avec son historique : esquisse, extrusion, congés, perçages](docs/images/piece-historique.png)

![Capot en tôle d'acrylique 3 mm : développé à plat avec ses lignes de pli et ses fentes d'aération](docs/images/tolerie-deplie.png)

![Découpe laser : capots développés imbriqués sur une plaque d'acrylique 3 mm](docs/images/laser-plaques.png)

![Simulation : un bras en acier chargé de 4 kg, coloré du bleu (tranquille) au rouge (très sollicité)](docs/images/simulation-bras.png)

![Parcours guidé : chaque étape se valide toute seule](docs/images/parcours-guide.png)

## Ce que l'on peut faire

- **Projets** : nouveau, ouvrir, enregistrer (dans le navigateur), enregistrer sous (fichier
  `.vibecad`), sauvegarde automatique et récupération après fermeture inattendue.
- **Pièces** : une ou plusieurs pièces indépendantes dans un document ; nom, visibilité, couleur,
  matière.
- **Esquisses** sur les plans XY, XZ, YZ ou sur une face plane : segment, rectangle (par deux
  coins ou par le centre, qui reste au milieu quand on cote), cercle, **arc de cercle** (centre,
  départ, arrivée, ou bien par 3 points : départ, arrivée et un point de passage ; les contours mêlant segments et arcs donnent de vrais volumes), **polygone
  régulier** (centre et sommet, 3 à 32 côtés, inscrit dans un cercle de construction qu'on cote),
  **oblong** (rainure : deux centres et une largeur) ;
  sélection, déplacement, suppression ; accrochage à l'origine, aux axes, aux points et à la
  grille avec repères visuels et textuels (un point posé sur un axe y reste lié par une
  contrainte « point sur »). Les **axes X et Y** de l'esquisse se cliquent comme des segments
  fixes : cote d'un point ou d'un cercle depuis un axe, angle avec un axe, parallèle,
  perpendiculaire, colinéaire, point sur l'axe. Outil **Couper** (T) : retirer le morceau d'un trait jusqu'aux
  croisements voisins (le morceau est montré en rouge au survol), pour réunir deux formes en un
  seul contour ; les nouvelles extrémités restent posées sur le trait qui coupe. Outil
  **Décalage** (niveau Expert) : recopier un contour fermé à une distance choisie à la souris
  (arrondie au demi-millimètre) ou tapée, à l'extérieur ou à l'intérieur ; le contour recopié reste
  parallèle à l'original, à distance cotée (un cadre, une paroi d'épaisseur régulière).
  **Ellipse** et **spline** (niveau Expert) : ellipse par son centre, le bout du grand axe et sa
  largeur ; spline lisse passant par des points cliqués, ouverte ou fermée, modelée en faisant
  glisser ses points ; extrudables, et une spline peut servir de chemin de balayage.
  Outil **Tampon** : une forme de la galerie (fleur, cœur, étoile, chat…) posée en un clic par son
  centre, avec sa taille et sa rotation, en un seul élément toujours fermé, prêt pour l'extrusion
  ou la poche. **Importer un dessin…** en fait autant d'un fichier SVG, d'une photo ou d'un scan
  (PNG, JPEG, WebP) : la fenêtre règle le noir et blanc, retire les taches, épaissit et lisse les
  traits, gomme ce qui gêne, et donne une forme pleine ou les traits seuls. Un SVG garde son tracé
  exact, ou se retravaille de la même façon, ce qui accepte aussi les formes qui se chevauchent.
  Tout se calcule dans le navigateur, et le contour est enregistré dans le projet. Voir [Ajouter un tampon](docs/ajouter-une-fonction.md#ajouter-un-tampon).
  Outil **Texte** : une ligne de lettres (police Open Sans Bold, accents français compris) posée
  d'un clic par son coin bas gauche ; contenu, hauteur des majuscules et inclinaison se changent
  dans le panneau quand le texte est sélectionné. Les lettres forment de vrais contours (trous
  des « o », « a »… compris) : extrusion pour des lettres en relief, poche pour graver un nom.
  Le point d'ancrage se cote et se contraint comme un point.
- **Cotes** : longueur, diamètre, rayon, distances horizontale / verticale / alignée, distance
  d'un point à un segment ou entre segments parallèles, **angle** entre deux segments. Les deux
  éléments se cliquent l'un après l'autre. Saisie au clavier (virgule décimale acceptée), petites
  flèches ▲▼ ou molette de la souris (Maj : ×10, Alt : ×0,1) dans tous les champs de valeur.
- **Tablette tactile** (Chrome sur Android) : dessin au doigt, zoom et déplacement à deux doigts,
  y compris dans l'esquisse, double toucher sur une face pour y ouvrir une esquisse. Voir
  [docs/navigateurs.md](docs/navigateurs.md#tablette-tactile).
- **Paramètres et équations** (niveau Intermédiaire) : tous les champs de valeur et les cotes
  acceptent un calcul (`60/2`, `(largeur - 2*marge)/2`, `pi`). Les **paramètres du projet**
  (panneau de gauche, sous les pièces) sont des nombres nommés, qui peuvent dépendre les uns des
  autres (`largeur = ep*12`) : changer un paramètre met à jour toutes les étapes et les cotes qui
  l'utilisent. Renommer un paramètre suit dans toutes les équations ; un paramètre utilisé ne peut
  pas être supprimé (la liste de ce qui l'utilise est affichée). Les noms ne tiennent pas compte
  des majuscules (`Largeur` et `largeur` sont le même paramètre). Sous chaque champ, une liste
  propose les paramètres dès qu'on tape le début d'un nom (triée du plus proche au plus lointain,
  ↑ ↓ puis Entrée ou Tab), ou par le bouton **ƒ** du champ. Une cote calculée par une équation
  s'affiche dans une autre couleur, précédée d'un petit **ƒ**.
- **Contraintes** : coïncidence, horizontal, vertical, parallèle, perpendiculaire, égalité,
  colinéaire, tangence, point sur une courbe, milieu, concentrique, **symétrie** (deux points, ou
  les extrémités d'un segment, symétriques par rapport à un point ou à un axe : un segment ou un
  axe de l'esquisse) ; par clics successifs ou sur la sélection. Affichage du nombre de degrés de liberté (vert = entièrement contraint).
- **Points** (outil Point) : un point seul, placé par des cotes depuis l'origine ; il sert de
  centre à un perçage et d'accroche pour une liaison d'assemblage.
- **Construction et projection** : traits de construction (pointillés, ignorés pour le volume) ;
  arêtes de la pièce **projetées** dans l'esquisse (bord, trou…) comme repères fixes qui suivent
  la pièce quand elle change.
- **Volumes** : extrusion et poche (profondeur cotée ou traversante, sens normal / opposé /
  symétrique, ou **deux côtés** avec une longueur différente de chaque côté) avec **aperçu** avant
  validation. Un perçage simple est une poche circulaire traversante.
  Au niveau Expert, une extrusion peut aller **jusqu'à une face** plane cliquée (même inclinée).
- **Perçage normalisé** (bouton « Poche ▾ », niveau Intermédiaire) : un trou à chaque **point**
  (outil Point de l'esquisse) et au centre de chaque cercle d'une esquisse (sa taille ne compte
  pas), pour une vis M2 à M12 ou d'un **diamètre libre** : **passage** (sans jeu, jeu serré,
  normal ou large d'ISO 273, ou jeu choisi, utile en impression 3D), **lamé** pour cacher une tête
  de vis CHC, **fraisé** à 90° pour une vis FHC qui affleure, ou **fileté** (perçage avant
  taraudage ISO, ou trou où la vis forme son filet dans le plastique imprimé : 0,9 × d) ;
  traversant ou à une profondeur donnée. Les dimensions de la tête sont proposées par la norme et
  modifiables.
- **Révolution** : faire tourner un profil autour d'un axe de l'esquisse (axe X, Y ou un segment,
  souvent de construction), tour complet ou partiel, avec aperçu ; elle ajoute de la matière ou la
  **creuse** (gorge, perçage conique), et au niveau Expert peut garder la partie commune.
- **Lissage** (niveau Expert) : un volume qui passe d'un contour fermé à un autre, dessinés sur
  des plans différents (d'un carré à un rond…), surface lisse ou raccords droits, ajouté ou creusé.
- **Balayage** (niveau Expert) : un contour fermé qui suit un chemin dessiné dans une autre esquisse
  (segments et arcs bout à bout, ou un cercle) : tube coudé, anse, rainure ; ajouté ou creusé.
- **Formes toutes faites** : boîte, cylindre, boule et anneau, placées par leurs coordonnées,
  ajoutées à la pièce ou creusées dedans (comme un trou), sans passer par une esquisse ; au niveau
  Expert, « Garder » ne conserve que la matière commune (intersection).
- **Générateurs** (bouton « Forme ▾ », niveau Intermédiaire) : **roue dentée** droite à
  développante de cercle (module, nombre de dents, angle de pression, alésage), **crémaillère**,
  **poulie crantée** pour courroie GT2 (pas 2, 3, 5 mm) ou T (T2.5, T5, T10) avec joues. Le panneau
  donne les diamètres et l'entraxe ; deux roues de même module engrènent (vérifié par le calcul :
  à l'entraxe théorique, elles ne se rentrent pas dedans). Profils de poulie approchés : impression
  d'essai recommandée.
- **Cannelure servo** (secteur « Générer », niveau Intermédiaire) : l'empreinte crantée de l'axe
  d'un servomoteur et le trou de sa vis, pour imprimer un palonnier ou un bras qui se monte
  directement sur le servo. Elle se centre sur le bord rond d'un bossage ou d'un trou cliqué dans
  la vue 3D (et entre d'elle-même dans la matière), ou sur un point ou un cercle d'esquisse.
  Réglages tout faits : **MG90S** (21 dents, relevés sur un palonnier imprimé qui tient) et
  **25 dents** (MG996R, MG995 : à confirmer par une impression d'essai) ; toutes les cotes restent
  modifiables.
- **Charnière** (secteur « Générer », niveau Intermédiaire) : entre deux pièces, une boîte et son
  couvercle par exemple. On clique l'arête droite où elles se rejoignent et on choisit l'autre
  pièce : les charnons se partagent en alternance entre les deux, avec du jeu (0,4 mm par défaut)
  et un trou pour l'axe (Ø 2 pour du filament de 1,75 mm, Ø 3,2 pour une vis M3), ou un **axe
  imprimé en place** : des pointes coniques à 45° qui entrent avec le jeu dans des creux, pour une
  charnière qui sort de l'imprimante déjà montée (à valider par un essai). Chaque pièce a
  son étape « Charnière » ; modifier l'une met l'autre à jour. Les pièces peuvent être dessinées
  chacune à l'origine puis posées dans l'Assemblage : la charnière suit leur place. Deux plaques
  écartées : cliquer l'arête de l'une puis celle d'en face sur l'autre place l'axe au milieu, et
  des pattes relient les charnons à leur plaque. Les deux pièces sont aussi reliées
  dans l'Assemblage par un **pivot** sur l'axe de la charnière, qui s'ouvre jusqu'à 180° du côté où
  le couvercle s'éloigne de la boîte.
- **Répétition** d'une extrusion, d'une poche (un trou…) ou d'une révolution : en ligne, en
  grille (deux directions) ou en cercle, le long d'un axe X / Y / Z ou d'une arête cliquée (bord
  droit, ou bord d'un trou pour tourner autour de son axe), avec aperçu. Plusieurs étapes peuvent
  être répétées ensemble (un plot et son trou) : on les coche dans la liste des étapes à répéter.
- **Plans de construction** (menu « Répétition ▾ », niveau Intermédiaire) : un plan décalé d'un plan
  d'origine, d'une face ou d'un autre plan, éventuellement incliné autour d'un axe X, Y, Z ou d'une
  arête cliquée (comme une porte sur ses gonds). Il est montré dans la vue 3D et sert de support
  d'esquisse là où il n'y a pas de face, de miroir pour une symétrie, de plan de découpe ou de
  plan neutre d'une dépouille. **Axes de construction** (même menu) : une droite parallèle à X, Y
  ou Z passant par un point, ou reprise d'une arête (l'axe d'un trou), autour de laquelle faire
  une répétition en cercle ou incliner un plan.
- **Symétrie** : ajouter le reflet de toute la pièce, ou d'une seule étape (un trou, un plot…),
  par rapport au plan XY, XZ, YZ, à une face plane cliquée ou à un plan de construction.
- **Déplacer** (niveau Intermédiaire) : décaler toute la pièce et/ou la faire pivoter autour d'un
  axe X, Y ou Z passant par un point choisi (le centre de la pièce par défaut), au clavier ou avec
  le **manipulateur** de la vue (flèches et anneaux), ou en ajouter une copie déplacée ; les faces gardent
  leurs références (un congé ou une esquisse posés ensuite restent valables).
- **Découpe** (niveau Expert) : couper la pièce en deux par le plan XY, XZ, YZ (à la position
  choisie) ou par une face plane cliquée (décalée), et garder un côté ou les deux morceaux écartés
  (par exemple pour imprimer une pièce trop grande en deux fois).
- **Coque** : vider la pièce en gardant une paroi d'épaisseur choisie (vers l'intérieur ou
  l'extérieur), en cliquant les faces à laisser ouvertes (un pot, une boîte) ; sans face ouverte, la
  pièce est creuse et fermée.
- **Épaissir** (niveau Expert) : grossir ou amincir toute la pièce d'une même épaisseur (coins
  arrondis ou vifs), par exemple 0,2 mm de moins pour laisser du jeu entre deux pièces imprimées.
- **Dépouille** (niveau Expert) : incliner de quelques degrés les côtés cliqués (plans ou
  cylindriques) autour d'un plan neutre (XY, XZ, YZ ou une face plane), comme une pièce qui doit
  sortir d'un moule.
- **Congés et chanfreins** sur des arêtes choisies à la souris, avec aperçu ; les arêtes sont
  mémorisées par leurs deux faces voisines et survivent aux modifications des cotes.
- **Historique de construction** visible et modifiable : double-clic sur une étape pour la
  modifier, recalcul des étapes suivantes, erreurs expliquées et réparables. **Frise de
  l'historique** en bas de la vue : faire glisser le repère pour revenir en arrière (rejouer la
  construction pas à pas) ; une nouvelle étape s'insère à cet endroit.
- **Annuler / rétablir** (Ctrl+Z / Ctrl+Y), y compris pendant l'édition d'une esquisse.
- **Assemblage** (onglet à part) : insérer les pièces du projet (la première est fixe), les relier
  par des **liaisons** posées sur des repères (centre d'une face, bord d'un trou, arête) : fixe,
  pivot, glissière, pivot glissant. Curseurs par mouvement, limites, et glisser à la souris (la
  pièce ne suit que le mouvement permis). **Boucles fermées** (quadrilatère articulé,
  bielle-manivelle) : une liaison de plus referme la boucle, et quand on tourne une pièce les
  autres suivent. **Engrenages et crémaillères** entre liaisons : deux pivots couplés selon le
  nombre de dents (sens opposé, ou même sens pour une courroie), ou un pivot qui fait avancer une
  glissière ; la roue menée suit quand on tourne ou anime la menante, et inversement.
  **Sous-assemblages** (niveau Expert) : un bloc assemblé une fois (roue sur son axe…) et inséré
  plusieurs fois comme un ensemble rigide (ou souple, réglé à chaque insertion), relié par une de
  ses pièces, ou importé d'un autre projet ; vue, collisions, exports et nomenclature le
  déplient, l'export STEP garde l'arborescence. **Vue éclatée** (bouton « Éclater ») : les pièces s'écartent le long de l'axe de leur liaison,
  avec un curseur d'écartement, sans rien changer au projet. Export STEP / 3MF de l'assemblage. Recherche des **collisions** (volume en
  commun en rouge). **Visserie** normalisée (vis CHC, BHC, FHC, H, écrous, rondelles, de M2 à
  M12, sans filetage) posée d'un clic dans les trous : la taille vient du trou (passage ISO 273
  ou taraudage), les longueurs sont celles de la norme, et elle apparaît dans la nomenclature.
  Voir [docs/assemblage.md](docs/assemblage.md).
- **Matières** (atelier Fabrication › Matières) : pour chaque pièce, une **fiche matière** (« PLA
  blanc », « Acrylique transparent 3 mm »…) qui dit comment elle est fabriquée et donne sa couleur
  réelle, sa masse et son matériau de simulation ; fiches livrées, **catalogue personnel**
  réutilisable d'un projet à l'autre (import / export), et affichage « **Matières réelles** » dans
  tous les ateliers. Voir [docs/conception-matieres.md](docs/conception-matieres.md).
- **Fabrication** (onglet à part) : préparer le plateau d'impression 3D (face posée, exemplaires,
  échelle, taille du plateau, plusieurs plateaux si besoin, estimation de matière), puis **l'envoyer
  au slicer** en un clic (téléchargement que le navigateur peut ouvrir tout seul) ou l'exporter en 3MF ; préparer la découpe laser par matériau (épaisseurs différentes dans un même projet,
  préréglages contreplaqué et acrylique 3 et 5 mm en 300 × 200 mm ; contour d'une face, trait de
  coupe compensé, placement sur plaques, imbrication optimisée, « Plaques en grand » pour déplacer
  et tourner les pièces à la souris) en SVG et DXF ;
  documents : mise en plan cotée (3 vues, PDF / SVG), gabarit papier 1:1 (PDF), nomenclature (CSV).
  Voir [docs/fabrication.md](docs/fabrication.md).
- **Simulation** (onglet à part, niveau Intermédiaire) : choisir le matériau, cliquer les faces
  fixées et celles où appuie une charge (masse en kg ou force en N, dans le sens choisi : appuyer
  ou tirer sur la face, un axe, ou une direction au choix), puis calculer : la pièce
  apparaît déformée (exagérée) et colorée du bleu au rouge selon l'effort, avec un verdict
  (« La pièce tient », « C'est juste », « Risque de casser »). Résultat indicatif, calculé par
  éléments finis dans un worker. **Alléger la pièce** (optimisation topologique) : avec les mêmes
  appuis et la même charge, le calcul ne garde que la matière utile (part choisie) ; la forme
  obtenue s'exporte en STL ou devient une nouvelle pièce. Voir [docs/simulation.md](docs/simulation.md).
- **Références entre pièces** : une esquisse peut se poser sur la face d'une autre pièce du projet
  et reprendre ses arêtes (« Projeter ») ; elle suit les changements de cette pièce. Voir
  [docs/references-entre-pieces.md](docs/references-entre-pieces.md).
- **Images de référence** (secteur Esquisse) : poser une photo ou un plan scanné sur un plan, la
  redresser (perspective, d'après un rectangle connu) et la mettre à l'échelle (deux points d'une
  distance connue), puis redessiner la pièce par-dessus dans une esquisse. Voir
  [docs/images-reference.md](docs/images-reference.md).
- **Tôlerie et pliage** (secteur « Tôle », niveau Intermédiaire) : une tôle dans un matériau
  pliable (acier, inox, aluminium, laiton, acrylique, PETG, polypropylène, carton), des bords
  pliés sur ses bords et des plis sur des traits, avec les limites du matériau (rayon minimal,
  angle maximal) ; « Déplier » montre la forme à plat et ses lignes de pli, et la découpe laser
  part du développé. Voir [docs/tolerie.md](docs/tolerie.md).
- **Couple sur une liaison** (atelier Simulation, étude « Mécanisme ») : couple (pivot) ou force
  (glissière) nécessaire pour faire bouger l'assemblage sur toute la plage de la liaison motrice,
  d'après le poids des pièces, l'accélération voulue et le frottement ; courbe, couple à fournir
  et comparaison avec des moteurs courants. Voir [docs/mecanisme.md](docs/mecanisme.md).
- **Bibliothèques de composants** : roulements, moteurs NEMA 17, poulies GT2, accouplements…
  insérés en un clic avec leur historique paramétrique, depuis des dépôts GitHub (un dossier par
  collection, chaque composant en .vibecad et .step avec sa vignette) ; par défaut
  [VibeCAD-Components](https://github.com/Barbatronic/VibeCAD-Components). Voir
  [docs/bibliotheques.md](docs/bibliotheques.md).
- **Propriétés** de la pièce (secteur Contrôler, ou rappel dans la barre d'état) : matière (PLA,
  PETG, ABS, TPU, contreplaqué, acrylique, aluminium, acier), volume, masse, encombrement et
  centre de gravité, qui peut être montré dans la vue (symbole des plans). La matière est
  enregistrée avec la pièce et proposée par défaut dans l'atelier Simulation.
- **Vue en coupe** (bouton « Coupe » de la vue) : la pièce est coupée par un plan XY, XZ ou YZ
  réglable au curseur, la face de coupe hachurée en rouge ; affichage seulement, la pièce n'est pas
  modifiée.
- **Vue 3D** : rotation, déplacement, zoom vers le curseur, vues standard, cadrage, projection
  orthographique, repère d'orientation, sélection de faces et d'arêtes, **mesure**. **Modes
  d'affichage** (bouton « Affichage ») : ombré avec ou sans arêtes, arêtes cachées en pointillés
  (comme un dessin technique), transparent, fil de fer, noir et blanc, et épaisseur des arêtes
  (0,5 à 4 px) ; les choix sont retenus sur l'appareil.
- **Échanges** : export STEP (une ou plusieurs pièces), **export FreeCAD** (script qui reconstruit
  l'historique modifiable, ou document .FCStd des formes), import STEP et **STL** (niveau Expert)
  comme « Solide importé » (contenu conservé dans le projet ; les petits défauts de précision d'un
  STEP sont réparés à la lecture, et un STEP surfacique fait de coques fermées est reconstitué en
  volume ; un STL est cousu en volume, ses faces
  planes sont reconstituées, 30 000 triangles au plus, maillage fermé exigé), export **3MF**
  (impression 3D : unité, noms et couleurs des pièces), STL (en mm) et **GLB** (glTF 2.0, pour
  montrer le modèle dans une page web, une présentation ou une visionneuse : pièces colorées,
  assemblage à sa place avec sa visserie).
- **Bulles d'explication** au survol de chaque outil (désactivables dans l'Aide).
- **Niveaux** Débutant, Intermédiaire, Expert : chaque niveau montre plus d'outils (choix en bas à
  droite ou par l'adresse `?niveau=expert`) ; voir [docs/niveaux-et-parcours.md](docs/niveaux-et-parcours.md).
- **Préférences** (menu Fichier, ouvert par le logo) : niveau, bulles d'explication,
  assistant (le chat Java), thème automatique / clair / sombre, aimantation à la grille
  des esquisses ; retenues sur
  l'appareil, jamais dans le projet, avec un retour aux réglages par défaut.
- **Parcours guidés**, au choix : « la plaque percée » (première pièce), « assembler et faire
  bouger » (insérer, relier par un pivot, faire tourner) et « préparer la fabrication »
  (impression 3D, découpe laser, documents). Chaque étape se valide toute seule en observant le
  modèle ; aide intégrée (navigation, vocabulaire, raccourcis).
- **Java, le chat de VibeCAD** (mascotte noir et blanc, **désactivée par défaut** ; à activer dans
  Préférences › Assistant) : il présente les étapes du parcours, signale quand une étape est
  validée et, quand une étape a un souci, l'explique en une phrase avec un bouton pour
  le corriger. Discret (réductible, masquable), sans réseau, il ne modifie jamais la pièce tout
  seul. Ce n'est pas le logo de l'application : le logo (onglet du navigateur, application
  installée, en-tête) est un cube provisoire, dans `public/icons` (`npm run icons` refait les PNG).
- **Hors ligne** : application installable (PWA) ; après la première visite, tout fonctionne
  sans réseau. Aucun compte, aucun serveur de calcul, aucune transmission de vos modèles.

## Démarrer

### Prérequis

- **Node.js 22** ou plus récent (testé avec 22.22.1) et **npm** (testé avec 9.2 et 10.9).
- Un navigateur récent avec WebGL 2 et WebAssembly : Firefox, Chrome, Edge, Safari récents
  (voir [docs/navigateurs.md](docs/navigateurs.md)).
- Recommandé : **Visual Studio Code** (les extensions conseillées sont proposées à l'ouverture).

### Installation et lancement

```bash
npm install        # installe les dépendances (versions exactes verrouillées)
npm run dev        # serveur de développement : http://localhost:5173
```

Dans VS Code : ouvrir le dossier, puis **Terminal → Exécuter la tâche… → « Développement »**,
ou appuyer sur **F5** pour lancer le serveur et ouvrir le navigateur en mode débogage.

> L'application doit être servie par un serveur web (localhost en développement, HTTPS en
> production). Un double-clic sur `index.html` (`file://`) ne fonctionne pas : les navigateurs
> y interdisent les workers et le WebAssembly.

### Commandes

| Commande | Rôle |
| --- | --- |
| `npm run dev` | Serveur de développement avec rechargement à chaud |
| `npm run build` | Vérification des types puis compilation de production dans `dist/` |
| `npm run preview` | Sert le build de production (http://localhost:4173), service worker compris |
| `npm run check` | Types + règles d'architecture + tests unitaires et géométriques |
| `npm test` | Tests unitaires et géométriques (Vitest, noyau WASM réel sous Node) |
| `npm run test:e2e` | Parcours navigateur (Playwright, Chromium) |
| `npm run test:e2e:firefox` | Mêmes parcours sous Firefox |
| `npm run bench` | Mesures de durée et de mémoire (résultats dans `tests/output/`) |
| `npm run verify:freecad` | Ouverture des STEP exportés dans FreeCAD (voir [docs/verification-freecad.md](docs/verification-freecad.md)) |
| `npm run lint:arch` | Vérifie les couches et l'absence de dépendances circulaires |

Avant la première exécution des tests navigateur : `npx playwright install chromium firefox`.

## Organisation du code

```text
index.html               page principale
src/
  main.tsx               composition : état, worker de calcul, stockage, interface
  meta.ts                nom et version de l'application
  app/                   contrôleur, état, raccourcis, disponibilité des commandes, hors ligne
  domain/                document, pièces, fonctions, unités, tolérances, statuts (sans DOM ni noyau)
  commands/              annuler / rétablir
  sketch/                modèle d'esquisse, solveur de contraintes, profils, accrochages, éditeur
  stamps/                galerie de tampons : un fichier .svg par forme, chargé automatiquement
  geometry/              interface du noyau, protocole du worker, client ; occt/ = adaptateur Open CASCADE
  workers/               worker de calcul, service géométrique, service worker (hors ligne)
  features/              une fonction = un dossier : définition, évaluation, panneau (sketch, extrude, pocket, imported)
  io/                    format natif .vibecad, ressources STEP embarquées, STL
  persistence/           IndexedDB (projets, sauvegarde automatique), fichiers
  viewport/              vue 3D Three.js : caméra, grille, pièces, esquisses, sélection
  ui/                    composants Preact : barres, panneaux, dialogues, aide, parcours
  tutorials/             parcours guidés (plaque percée, assemblage, fabrication)
  styles/                jetons visuels (thèmes clair et sombre) et styles
public/                  manifeste PWA et icônes
tests/                   unit/ (domaine, solveur…), geometry/ (noyau réel), e2e/ (navigateur), perf/
docs/                    architecture, format, décisions, performances, navigateurs, niveaux et parcours
scripts/                 plugins de build, vérification d'architecture, script FreeCAD
```

Pour aller plus loin :

- [Architecture](docs/architecture.md) — couches, flux de données, worker, recalcul, références
  persistantes, tolérances.
- [Format natif `.vibecad`](docs/format-natif.md) et son [schéma JSON](docs/vibecad.schema.json).
- [Ajouter un outil, une fonction ou un format](docs/ajouter-une-fonction.md).
- [Décisions techniques](docs/decisions/) — choix du noyau, de la pile, du format, du solveur…
- [Performances et mémoire](docs/performance.md) — mesures sur la machine de référence.
- [Niveaux et parcours](docs/niveaux-et-parcours.md) — niveaux de l'interface, bulles, assistant, parcours guidés.

## Héberger en ligne

`npm run build` produit un site statique dans `dist/`, à déposer sur n'importe quel hébergement
HTTPS (GitHub Pages, serveur de l'établissement…). Les chemins sont relatifs : un sous-dossier
convient. Les documents restent dans le navigateur de chaque utilisateur ; rien n'est envoyé au
serveur. Le fichier WebAssembly (23 Mo, 7 Mo compressé) est servi avec l'application ; activer
la compression gzip ou brotli côté serveur réduit le premier chargement.

## Publier sur GitHub Pages

Le dépôt contient un workflow à lancement manuel ; marche à suivre pas à pas : [docs/publication-github.md](docs/publication-github.md).

## Licences

Le code de VibeCAD est sous **licence MIT** ([LICENSE](LICENSE)). L'application construite
embarque le noyau **Open CASCADE Technology (LGPL 2.1)**, three.js (MIT) et Preact (MIT) :
obligations et provenance du fichier WASM dans [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
Le choix de la licence MIT est provisoire et peut être revu
([décision 0006](docs/decisions/0006-licence.md)).

## Limites connues (version 0.1)

Chantiers prévus : voir la [feuille de route](docs/feuille-de-route.md).

- Congés et chanfreins : rayon / distance constants ; une arête est désignée par ses deux faces
  voisines, donc deux arêtes séparées entre les mêmes faces sont traitées ensemble.
- Tampon : le tracé exact d'un SVG exige des formes qui ne se chevauchent pas, sinon il faut le
  retravailler (contour recalculé depuis une image de 900 pixels, donc moins précis) ; les formes
  importées se retrouvent dans leur projet, pas d'un projet à l'autre.
- Texte : une seule ligne et une seule police ; les caractères absents de la police (hors
  français et ASCII) sont remplacés par « ? ». Les outils Couper et Décalage ne s'appliquent pas
  à un texte.
- Projection : segments et cercles parallèles au plan de l'esquisse (pas encore d'ellipses ni de
  courbes quelconques). Une arête projetée qui disparaît garde sa dernière position (signalé).
- La position de la frise de l'historique n'est pas enregistrée dans le fichier : un projet
  rouvert montre toutes les étapes.
- Assemblage : pas de contact entre pièces ni d'engrenages ; la visserie n'est pas encore
  incluse dans les exports STEP et 3MF.
- L'export STEP contient les formes finales, pas l'historique. Pour retrouver l'historique dans
  FreeCAD, utiliser l'export « FreeCAD » (script) : les étapes sans équivalent Part Design y sont
  reprises comme formes figées et les liaisons d'assemblage ne sont pas traduites. L'historique
  complet reste dans le fichier `.vibecad`.
- Un STEP importé n'apporte pas les esquisses ni les étapes de construction d'origine.
- Le STL ne contient pas d'unité : le fichier est en millimètres (préférer le 3MF).
