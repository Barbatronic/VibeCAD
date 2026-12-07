import { makePrimitiveFeature } from '../../domain/document';
import type { PrimitiveFeature, PrimitiveShape } from '../../domain/model';
import { formatLength, formatNumber } from '../../domain/units';
import type { FeatureDefinition, ParamIssue } from '../definition';

export const PRIMITIVE_LABELS: Record<PrimitiveShape, string> = {
  box: 'Boîte',
  cylinder: 'Cylindre',
  sphere: 'Boule',
  torus: 'Anneau',
  cone: 'Cône',
  pyramid: 'Pyramide',
  prism: 'Prisme',
  wedge: 'Rampe',
  thread: 'Filetage',
};

export const PRIMITIVE_EXPLANATIONS: Record<PrimitiveShape, string> = {
  box: 'Largeur, profondeur et hauteur',
  cylinder: 'Diamètre et hauteur',
  sphere: 'Diamètre',
  torus: 'Diamètre et épaisseur du tube',
  cone: 'Diamètre du bas, du haut (0 : pointe) et hauteur',
  pyramid: 'Nombre de côtés, diamètre de la base, du haut (0 : pointe) et hauteur',
  prism: 'Nombre de côtés, diamètre et hauteur (hexagone, octogone…)',
  wedge: 'Longueur de la pente, largeur et hauteur',
  thread: 'Vis ou tige filetée (ajoutée), taraudage (creusé) : diamètre, pas et longueur',
};

export type PrimitiveField = 'width' | 'depth' | 'height' | 'diameter' | 'topDiameter' | 'thickness' | 'pitch';

/** Dimensions utiles de chaque forme (les autres sont ignorées). */
export const PRIMITIVE_FIELDS: Record<PrimitiveShape, PrimitiveField[]> = {
  box: ['width', 'depth', 'height'],
  cylinder: ['diameter', 'height'],
  sphere: ['diameter'],
  torus: ['diameter', 'thickness'],
  cone: ['diameter', 'topDiameter', 'height'],
  pyramid: ['diameter', 'topDiameter', 'height'],
  prism: ['diameter', 'height'],
  wedge: ['width', 'depth', 'height'],
  thread: ['diameter', 'pitch', 'height'],
};

/** Formes à base polygonale (nombre de côtés réglable). */
export const POLYGON_SHAPES: readonly PrimitiveShape[] = ['pyramid', 'prism'];

export const PRIMITIVE_FIELD_LABELS: Record<PrimitiveField, string> = {
  width: 'Largeur (X)',
  depth: 'Profondeur (Y)',
  height: 'Hauteur (Z)',
  diameter: 'Diamètre',
  topDiameter: 'Diamètre du haut',
  thickness: 'Épaisseur du tube',
  pitch: 'Pas',
};

/** Libellé d'une dimension selon la forme (pyramide, prisme : diamètre du cercle passant par les sommets). */
export function primitiveFieldLabel(shape: PrimitiveShape, field: PrimitiveField): string {
  if (field === 'diameter' && (shape === 'cone' || shape === 'pyramid')) return 'Diamètre du bas';
  if (field === 'diameter' && shape === 'prism') return 'Diamètre (sur les sommets)';
  if (field === 'width' && shape === 'wedge') return 'Longueur de la pente (X)';
  if (shape === 'thread' && field === 'diameter') return 'Diamètre extérieur';
  if (shape === 'thread' && field === 'height') return 'Longueur';
  return PRIMITIVE_FIELD_LABELS[field];
}

/**
 * Hauteur d'une pyramide régulière (toutes les arêtes égales au côté de la base) : √(c² − R²),
 * c = 2R·sin(π/n). Null au-delà de 5 côtés (la pyramide serait plate ou impossible).
 */
export function regularPyramidHeight(sides: number, diameter: number): number | null {
  const r = diameter / 2;
  const side = 2 * r * Math.sin(Math.PI / sides);
  const h2 = side * side - r * r;
  return sides >= 3 && sides <= 5 && h2 > 0 ? Math.sqrt(h2) : null;
}

/** Pas ISO à gros filet (M3 : 0,5 … M24 : 3), celui de la taille juste inférieure au diamètre. */
const ISO_COARSE: readonly (readonly [number, number])[] = [[1, 0.25], [2, 0.4], [3, 0.5], [4, 0.7], [5, 0.8], [6, 1], [8, 1.25], [10, 1.5], [12, 1.75], [16, 2], [20, 2.5], [24, 3], [30, 3.5], [36, 4], [42, 4.5], [48, 5]];
export function isoCoarsePitch(diameter: number): number {
  let pitch = ISO_COARSE[0]![1];
  for (const [d, p] of ISO_COARSE) if (diameter >= d - 1e-9) pitch = p;
  return pitch;
}

/** Pas d'un filetage (donné, ou ISO gros d'après le diamètre). */
export function threadPitch(p: Pick<PrimitiveFeature['params'], 'pitch' | 'diameter'>): number {
  return p.pitch ?? isoCoarsePitch(p.diameter);
}

/** Dimensions réellement construites : pyramide régulière, hauteur calculée et pointe ; pas du filetage. */
export function effectivePrimitive<P extends PrimitiveFeature['params']>(p: P): P {
  if (p.shape === 'thread') return p.pitch === undefined ? { ...p, pitch: threadPitch(p) } : p;
  if (p.shape !== 'pyramid' || !p.regular) return p;
  const h = regularPyramidHeight(primitiveSides(p), p.diameter);
  return h === null ? p : { ...p, height: Math.round(h * 1e6) / 1e6, topDiameter: 0 };
}

/** Nombre de côtés d'une pyramide ou d'un prisme (4 et 6 par défaut). */
export function primitiveSides(p: Pick<PrimitiveFeature['params'], 'shape' | 'sides'>): number {
  return p.sides ?? (p.shape === 'prism' ? 6 : 4);
}

export function primitiveIssues(p: PrimitiveFeature['params']): ParamIssue[] {
  const issues: ParamIssue[] = [];
  for (const field of PRIMITIVE_FIELDS[p.shape]) {
    const v = field === 'topDiameter' ? (p.topDiameter ?? 0) : field === 'pitch' ? threadPitch(p) : p[field];
    const label = primitiveFieldLabel(p.shape, field);
    // Le haut d'un cône ou d'une pyramide peut être nul (pointe).
    if (field === 'topDiameter' ? !Number.isFinite(v) || v < 0 : !Number.isFinite(v) || v <= 0) issues.push({ field, message: field === 'topDiameter' ? `${label} ne peut pas être négatif (0 : pointe).` : `${label} doit être supérieur(e) à 0 mm.` });
    else if (v > 10000) issues.push({ field, message: `${label} ne doit pas dépasser 10 000 mm.` });
  }
  if (POLYGON_SHAPES.includes(p.shape)) {
    const n = primitiveSides(p);
    if (!Number.isInteger(n) || n < 3 || n > 24) issues.push({ field: 'sides', message: 'Le nombre de côtés doit être un entier de 3 à 24.' });
    else if (p.shape === 'pyramid' && p.regular && n > 5) issues.push({ field: 'sides', message: 'Une pyramide régulière a au plus 5 côtés : à partir de 6, des arêtes toutes égales la rendraient plate.' });
  }
  if (p.shape === 'thread' && issues.length === 0 && threadPitch(p) > p.diameter / 3) issues.push({ field: 'pitch', message: 'Le pas doit être au plus le tiers du diamètre (sinon le filet mange tout le noyau).' });
  if (p.shape === 'thread' && issues.length === 0 && p.height < 2 * threadPitch(p)) issues.push({ field: 'height', message: 'La longueur doit faire au moins deux pas.' });
  if (p.shape === 'torus' && p.thickness >= p.diameter) issues.push({ field: 'thickness', message: 'L’épaisseur du tube doit être plus petite que le diamètre de l’anneau.' });
  return issues;
}

export const primitiveDefinition: FeatureDefinition<PrimitiveFeature> = {
  type: 'primitive',
  label: 'Forme',
  namePrefix: 'Forme',
  explanation: 'Forme toute faite : boîte, cylindre, boule, anneau, cône, pyramide, prisme, rampe ou filetage (vis, taraudage), à ajouter à la pièce ou à creuser dedans.',
  icon: 'primitive',
  affectsSolid: true,
  dependencies: () => [],
  validate: (feature) => primitiveIssues(feature.params),
  summary(feature) {
    const p = effectivePrimitive(feature.params);
    const n = (v: number) => formatNumber(v, 2);
    const top = p.topDiameter ?? 0;
    const dims =
      p.shape === 'box' || p.shape === 'wedge'
        ? `${n(p.width)} × ${n(p.depth)} × ${formatLength(p.height)}`
        : p.shape === 'cylinder'
          ? `Ø ${n(p.diameter)} × ${formatLength(p.height)}`
          : p.shape === 'sphere'
            ? `Ø ${formatLength(p.diameter)}`
            : p.shape === 'cone' || p.shape === 'pyramid'
              ? `${p.shape === 'pyramid' ? `${p.regular ? 'régulière, ' : ''}${primitiveSides(p)} côtés, ` : ''}Ø ${n(p.diameter)}${top > 0 ? ` → ${n(top)}` : ''} × ${formatLength(p.height)}`
              : p.shape === 'prism'
                ? `${primitiveSides(p)} côtés, Ø ${n(p.diameter)} × ${formatLength(p.height)}`
                : p.shape === 'thread'
                  ? `Ø ${n(p.diameter)} au pas de ${n(threadPitch(p))} × ${formatLength(p.height)}${p.axis && p.axis !== 'Z' ? ` selon ${p.axis}` : ''}`
                : `Ø ${n(p.diameter)}, tube ${formatLength(p.thickness)}`;
    return `${PRIMITIVE_LABELS[p.shape]} ${dims}${p.operation === 'cut' ? (p.shape === 'thread' ? ' (taraudage)' : ' (creusée)') : ''}`;
  },
  tool: {
    input: 'part',
    requiresSolid: false,
    previewKind: 'modify',
    create: (doc, part) => makePrimitiveFeature(doc, part),
    initialFields: (feature) => {
      const t = (v: number) => String(v).replace('.', ',');
      const p = feature.params;
      return {
        width: t(p.width),
        depth: t(p.depth),
        height: t(p.height),
        diameter: t(p.diameter),
        thickness: t(p.thickness),
        topDiameter: t(p.topDiameter ?? 0),
        sides: String(primitiveSides(p)),
        pitch: t(threadPitch(p)),
        x: t(p.position.x),
        y: t(p.position.y),
        z: t(p.position.z),
      };
    },
  },
};
