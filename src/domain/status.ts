import type { Id } from './model';

/**
 * État de validité d'une fonction après recalcul. Il n'est pas enregistré dans le fichier :
 * il est toujours recalculé à partir du modèle.
 */
export type FeatureState = 'ok' | 'warning' | 'error' | 'blocked';

export type FeatureIssueCode =
  | 'PROFILE_EMPTY'
  | 'PROFILE_OPEN'
  | 'PROFILE_BRANCHED'
  | 'PROFILE_SELF_INTERSECTING'
  | 'PROFILE_OVERLAPPING'
  | 'SKETCH_CONFLICT'
  | 'SKETCH_NOT_SOLVED'
  | 'SUPPORT_LOST'
  | 'SUPPORT_NOT_PLANAR'
  | 'SUPPORT_AMBIGUOUS'
  | 'SUPPORT_AFTER_SKETCH'
  | 'SKETCH_MISSING'
  | 'SKETCH_FAILED'
  | 'INVALID_PARAMETER'
  | 'POCKET_WITHOUT_SOLID'
  | 'ENGRAVE_WITHOUT_SOLID'
  | 'POCKET_REMOVES_NOTHING'
  | 'POCKET_REMOVES_EVERYTHING'
  | 'DISJOINT_SOLID'
  | 'INVALID_SOLID'
  | 'RESOURCE_MISSING'
  | 'IMPORT_FAILED'
  | 'KERNEL_FAILURE'
  | 'EDGES_EMPTY'
  | 'EDGE_LOST'
  | 'REFERENCE_LOST'
  | 'REVOLVE_CROSSES_AXIS'
  | 'PATTERN_SOURCE_MISSING'
  | 'PATTERN_AXIS_INVALID'
  | 'PATTERN_COPIES_OUTSIDE'
  | 'MIRROR_PLANE_LOST'
  | 'SPLIT_PLANE_LOST'
  | 'DRAFT_NO_FACE'
  | 'THICKEN_FAILED'
  | 'EXTRUDE_FACE_LOST'
  | 'EXTRUDE_FACE_PARALLEL'
  | 'EXTRUDE_FACE_MISSED'
  | 'DRAFT_FACE_LOST'
  | 'DRAFT_NEUTRAL_LOST'
  | 'DRAFT_FAILED'
  | 'SPLIT_OUTSIDE'
  | 'SPLIT_NOTHING_LEFT'
  | 'SHELL_FACE_LOST'
  | 'SHELL_FAILED'
  | 'LOFT_PROFILE'
  | 'COMMON_EMPTY'
  | 'MIRROR_NOTHING_ADDED'
  | 'MIRROR_EDGES_MISSING'
  | 'MIRROR_HALF_EMPTY'
  | 'MOVE_WITHOUT_SOLID'
  | 'MOVE_NOTHING'
  | 'HOLE_WITHOUT_SOLID'
  | 'PLANE_BASE_LOST'
  | 'PLANE_HINGE_LOST'
  | 'AXIS_EDGE_LOST'
  | 'AXIS_LOST'
  | 'HOLE_NO_CENTER'
  | 'HOLE_REMOVES_NOTHING'
  | 'SERVO_WITHOUT_SOLID'
  | 'SERVO_TARGET_LOST'
  | 'SERVO_NOT_ROUND'
  | 'SERVO_REMOVES_NOTHING'
  | 'BLEND_FAILED'
  | 'SHEET_REQUIRED'
  | 'SHEET_ALREADY'
  | 'SHEET_AFTER_FOLD'
  | 'SHEET_BEND_LIMIT'
  | 'SHEET_FOLD_LINE'
  | 'SHEET_FLANGE_EDGE'
  | 'SHEET_FOLD_FAILED'
  | 'SHEET_FOLD_CROSSING'
  | 'SHEET_CUT_ON_BEND'
  | 'PART_CYCLE'
  | 'BLOCKED_BY_PREVIOUS';

export interface FeatureStatus {
  featureId: Id;
  state: FeatureState;
  code?: FeatureIssueCode;
  /** Message destiné à l'utilisateur, en français, sans jargon technique. */
  message?: string;
  /** Détail technique facultatif (affiché replié : « Détails techniques »). */
  detail?: string;
  /** Pour une fonction bloquée : l'étape en cause. */
  blockedBy?: Id;
  /** Étape à modifier pour corriger le problème (ex. l'esquisse d'un contour ouvert). */
  relatedFeatureId?: Id;
  /** Points d'esquisse à mettre en évidence (ex. extrémités d'un contour ouvert). */
  highlightPoints?: string[];
}

export const ISSUE_MESSAGES: Record<FeatureIssueCode, string> = {
  PROFILE_EMPTY: "L’esquisse ne contient aucun contour fermé. Dessinez un rectangle, un cercle ou un contour de segments reliés.",
  PROFILE_OPEN: "Le contour n’est pas fermé. Reliez les deux points indiqués pour créer le volume.",
  PROFILE_BRANCHED:
    'Plus de deux segments se rejoignent au point indiqué. Un contour doit former une boucle simple : supprimez le segment en trop.',
  PROFILE_SELF_INTERSECTING: 'Le contour se croise lui-même. Déplacez les points pour que les segments ne se coupent pas.',
  PROFILE_OVERLAPPING: 'Deux contours se chevauchent. Ils doivent être séparés, ou l’un entièrement à l’intérieur de l’autre.',
  SKETCH_CONFLICT:
    'Certaines contraintes sont incompatibles entre elles. Supprimez ou modifiez la dernière cote ou contrainte ajoutée.',
  SKETCH_NOT_SOLVED: "L’esquisse n’a pas pu être résolue avec ces cotes. Essayez une autre valeur.",
  SUPPORT_LOST:
    "La face sur laquelle l’esquisse était posée n’existe plus. Choisissez une nouvelle face ou un plan pour réparer l’esquisse.",
  SUPPORT_NOT_PLANAR: "La face choisie n’est pas plane : une esquisse doit être posée sur une face plate ou sur un plan.",
  SUPPORT_AMBIGUOUS:
    "La face de référence de l’esquisse ne peut plus être identifiée sans ambiguïté. Choisissez à nouveau la face pour réparer l’esquisse.",
  SUPPORT_AFTER_SKETCH: "L’esquisse s’appuie sur une étape placée après elle dans l’historique.",
  SKETCH_MISSING: "L’esquisse utilisée par cette opération n’existe plus. Choisissez une autre esquisse.",
  SKETCH_FAILED: "L’esquisse utilisée par cette opération contient une erreur. Corrigez d’abord l’esquisse.",
  INVALID_PARAMETER: 'Un paramètre de cette opération n’est pas valide.',
  POCKET_WITHOUT_SOLID: "Une poche retire de la matière : créez d’abord un volume avec une extrusion.",
  ENGRAVE_WITHOUT_SOLID: 'Une gravure se fait sur une pièce : créez d’abord un volume avec une extrusion.',
  POCKET_REMOVES_NOTHING:
    "La poche ne retire aucune matière. Vérifiez le sens (bouton « Inverser ») ou la position du contour.",
  POCKET_REMOVES_EVERYTHING: 'Cette poche retirerait toute la matière de la pièce.',
  DISJOINT_SOLID: "Ce volume ne touche pas le reste de la pièce : la pièce est maintenant faite de plusieurs morceaux séparés.",
  INVALID_SOLID: "Le résultat n’est pas un solide valide. Essayez une autre valeur ou un autre contour.",
  RESOURCE_MISSING: 'Les données du fichier importé sont absentes du projet.',
  IMPORT_FAILED: "Le solide importé n’a pas pu être lu.",
  KERNEL_FAILURE: 'Le calcul géométrique a échoué pour cette étape. Essayez une autre valeur.',
  EDGES_EMPTY: 'Choisissez au moins une arête : cliquez-la dans la vue 3D.',
  EDGE_LOST:
    'Une des arêtes choisies n’existe plus (une étape précédente a changé la pièce). Retirez-la ou choisissez-en une autre.',
  REVOLVE_CROSSES_AXIS:
    'Le profil traverse l’axe de révolution : il doit rester entièrement d’un seul côté de l’axe (il peut le toucher). Choisissez un autre axe ou déplacez le dessin.',
  PATTERN_SOURCE_MISSING:
    'L’étape à répéter n’a pas de volume à copier : elle a échoué, a été supprimée ou se trouve après la répétition. Choisissez une extrusion, une poche ou une révolution placée avant.',
  PATTERN_AXIS_INVALID: 'Cette arête ne donne pas de direction : choisissez une arête droite ou le bord d’un trou, ou un axe X, Y ou Z.',
  PATTERN_COPIES_OUTSIDE: 'Certains exemplaires tombent en dehors de la pièce ou n’y trouvent pas leur arête : réduisez l’espacement ou le nombre.',
  SHELL_FACE_LOST: 'Une des faces à ouvrir n’existe plus (une étape précédente a changé la pièce) : retirez-la ou cliquez-en une autre.',
  COMMON_EMPTY: 'La pièce et ce volume n’ont aucune matière en commun : avec « Garder », rien ne resterait. Déplacez le volume ou choisissez « Ajouter ».',
  LOFT_PROFILE: 'Chaque esquisse d’un lissage doit avoir un seul contour fermé, sans trou, sur un plan différent des autres.',
  SHELL_FAILED: 'Coque impossible sur cette forme. Essayez une autre épaisseur, d’autres faces ouvertes, ou placez la coque plus tôt dans l’historique.',
  MIRROR_PLANE_LOST: 'La face choisie comme plan de symétrie n’existe plus ou n’est pas plane : choisissez un autre plan.',
  EXTRUDE_FACE_LOST: 'La face d’arrivée de l’extrusion n’existe plus ou n’est pas plane : choisissez-en une autre, ou une longueur.',
  EXTRUDE_FACE_PARALLEL: 'La face d’arrivée est parallèle à la direction d’extrusion : l’extrusion ne l’atteint jamais. Choisissez une face en face de l’esquisse.',
  EXTRUDE_FACE_MISSED: 'L’extrusion n’atteint pas la face d’arrivée (elle est dans le plan de l’esquisse) : choisissez une autre face.',
  THICKEN_FAILED: 'La pièce n’a pas pu être épaissie ou amincie de cette valeur : essayez une valeur plus petite (en amincissant, elle doit rester plus petite que les parties fines).',
  DRAFT_NO_FACE: 'Cliquez dans la vue 3D les faces à incliner (les côtés de la pièce).',
  DRAFT_FACE_LOST: 'Une face à incliner n’existe plus : retirez-la ou cliquez-en une autre.',
  DRAFT_NEUTRAL_LOST: 'La face choisie comme plan neutre n’existe plus ou n’est pas plane : choisissez un autre plan.',
  DRAFT_FAILED: 'La dépouille n’a pas pu être faite : seules les faces planes ou cylindriques, non parallèles au plan neutre, peuvent être inclinées. Essayez aussi un angle plus petit.',
  SPLIT_PLANE_LOST: 'La face choisie pour la découpe n’existe plus ou n’est pas plane : choisissez un autre plan.',
  SPLIT_OUTSIDE: 'Le plan de découpe ne traverse pas la pièce : rien n’est coupé. Changez sa position.',
  SPLIT_NOTHING_LEFT: 'Il ne reste rien de ce côté du plan : gardez l’autre côté ou déplacez le plan.',
  MOVE_WITHOUT_SOLID: 'Il n’y a encore aucun volume à déplacer : construisez d’abord la pièce.',
  MOVE_NOTHING: 'Le déplacement est nul : indiquez un décalage ou un angle.',
  PLANE_BASE_LOST: 'Le plan ou la face de départ de ce plan de construction n’existe plus : choisissez-en un autre.',
  PLANE_HINGE_LOST: 'L’arête choisie comme charnière n’existe plus ou n’est pas droite : choisissez un axe X, Y, Z ou une autre arête.',
  AXIS_EDGE_LOST: 'L’arête de cet axe n’existe plus ou n’est ni droite ni ronde : choisissez-en une autre, ou un axe par un point.',
  AXIS_LOST: 'L’axe de construction utilisé n’existe plus ou n’a pas pu être calculé : choisissez un autre axe.',
  HOLE_WITHOUT_SOLID: 'Un perçage retire de la matière : créez d’abord un volume avec une extrusion.',
  HOLE_NO_CENTER: 'L’esquisse n’a ni point ni cercle : posez un point (outil Point) ou un petit cercle à l’endroit de chaque trou.',
  HOLE_REMOVES_NOTHING: 'Le perçage ne touche pas la pièce : vérifiez la position des cercles et le sens (« Côté opposé »).',
  SERVO_WITHOUT_SOLID: 'La cannelure se creuse dans la matière : créez d’abord le volume du palonnier (une extrusion).',
  SERVO_TARGET_LOST: 'Le bord rond ou l’élément d’esquisse qui centre la cannelure n’existe plus : cliquez un autre bord rond, ou choisissez un point d’esquisse.',
  SERVO_NOT_ROUND: 'Le bord choisi n’est pas rond : cliquez le bord circulaire d’un bossage ou d’un trou.',
  SERVO_REMOVES_NOTHING: 'La cannelure ne touche pas la pièce : vérifiez l’emplacement et le sens (« Côté opposé »).',
  MIRROR_NOTHING_ADDED: 'La copie symétrique se superpose à la pièce : rien n’a changé. Choisissez un autre plan (par exemple une face du bord).',
  MIRROR_EDGES_MISSING: 'Certaines arêtes du congé ou du chanfrein n’ont pas de reflet sur la pièce : elles ne sont pas reproduites. Reflétez aussi l’étape qui crée ces arêtes, avant le congé.',
  MIRROR_HALF_EMPTY: 'Rien de la pièce ne se trouve du côté gardé : inversez le côté.',
  REFERENCE_LOST:
    'Une arête reprise de la pièce n’existe plus : elle garde sa dernière position. Supprimez-la de l’esquisse ou reprenez une autre arête.',
  BLEND_FAILED: 'Cette valeur est trop grande pour les arêtes choisies : essayez une valeur plus petite.',
  SHEET_REQUIRED: 'Il faut d’abord une tôle : créez-la avec l’outil « Tôle » à partir d’un contour fermé.',
  SHEET_ALREADY: 'La pièce est déjà une tôle, ou a déjà un volume : une tôle commence une nouvelle pièce (bouton + du panneau Pièces).',
  SHEET_AFTER_FOLD:
    'Une étape qui ajoute de la matière à la pièce déjà pliée (extrusion, forme…) est placée avant ce pli : elle ne serait pas dans le développé. Faites-la après les plis, ou retirez-la.',
  SHEET_BEND_LIMIT: 'Ce pli est difficile à réaliser dans ce matériau.',
  SHEET_FOLD_LINE: 'L’esquisse doit contenir un trait, dessiné sur la tôle : c’est la ligne de pli.',
  SHEET_FLANGE_EDGE: 'Choisissez une arête droite du bord de la tôle (entre le dessus, ou le dessous, et un côté).',
  SHEET_FOLD_CROSSING: 'Ce pli traverse l’arrondi d’un pli précédent : on ne peut pas plier à travers un pli. Déplacez la ligne de pli, ou faites ce pli avant l’autre en le raccourcissant.',
  PART_CYCLE:
    'Boucle entre pièces : cette esquisse reprend une autre pièce qui, elle-même, reprend (directement ou non) celle-ci. Choisissez une face ou des arêtes d’une pièce qui ne dépend pas de celle-ci.',
  SHEET_CUT_ON_BEND:
    'Cette étape retire de la matière dans l’arrondi d’un pli : cette partie n’est pas dans le développé (à plat). Éloignez-la du pli, ou faites-la à plat avant de plier.',
  SHEET_FOLD_FAILED: 'Le pli n’a pas pu être construit : vérifiez que la ligne de pli traverse la tôle et que les plis ne se croisent pas.',
  BLOCKED_BY_PREVIOUS: 'Cette étape attend la correction d’une étape précédente.',
};

export function issue(
  featureId: Id,
  state: Exclude<FeatureState, 'ok'>,
  code: FeatureIssueCode,
  extra: Partial<Omit<FeatureStatus, 'featureId' | 'state' | 'code'>> = {},
): FeatureStatus {
  return { featureId, state, code, message: ISSUE_MESSAGES[code], ...extra };
}

export const okStatus = (featureId: Id): FeatureStatus => ({ featureId, state: 'ok' });
