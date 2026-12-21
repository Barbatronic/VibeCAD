import { GEAR_NAMES, makeGearFeature } from '../../domain/document';
import type { GearFeature, GearKind } from '../../domain/model';
import { formatLength, formatNumber } from '../../domain/units';
import type { FeatureDefinition, ParamIssue } from '../definition';
import { bevelGeometry, bevelInputs, bevelTipLand, coneDistance } from './bevel';
import { BELT_PROFILES, beltLength, pitchRadius, pulleyOutsideDiameter, spurGeometry } from './profiles';

export const GEAR_EXPLANATIONS: Record<GearKind, string> = {
  spur: 'Entraxe = module × (dents 1 + dents 2) / 2',
  rack: 'Engrène avec une roue de même module',
  pulley: 'Courroie GT2 ou T',
  belt: 'Courroie fermée entre deux poulies',
  bevel: 'Renvoi d’angle à 90° : pignon et roue coniques, dents droites ou spirales',
};

/** Ce que génère un engrenage conique. */
export const BEVEL_MEMBERS = { pinion: 'Pignon', wheel: 'Roue', pair: 'Les deux' } as const;

/** Erreurs propres à l'engrenage conique (après les contrôles communs du module et de l'angle). */
function bevelIssues(p: GearFeature['params']): ParamIssue[] {
  const issues: ParamIssue[] = [];
  const z2 = p.teeth2 ?? p.teeth;
  if (!Number.isInteger(p.teeth) || p.teeth < 6 || p.teeth > 300) issues.push({ field: 'teeth', message: 'Le nombre de dents du pignon doit être un entier entre 6 et 300.' });
  if (!Number.isInteger(z2) || z2 < 6 || z2 > 300) issues.push({ field: 'teeth2', message: 'Le nombre de dents de la roue doit être un entier entre 6 et 300.' });
  if (!(p.module >= 0.2) || p.module > 50) issues.push({ field: 'module', message: 'Le module doit être compris entre 0,2 et 50 mm.' });
  if (!(p.pressureAngle >= 14.5) || p.pressureAngle > 30) issues.push({ field: 'pressureAngle', message: 'L’angle de pression doit être compris entre 14,5° et 30° (20° en général).' });
  if (issues.length > 0) return issues;
  const R = coneDistance(p.module, p.teeth, z2);
  if (!(p.thickness > 0) || p.thickness > R / 2) issues.push({ field: 'thickness', message: `La largeur de denture doit être comprise entre 0 et ${formatNumber(R / 2, 1)} mm (la moitié de la génératrice ; ${formatNumber(R / 3, 1)} mm au plus conseillés).` });
  const spiral = p.spiralAngle ?? 0;
  if (!(spiral >= 0) || spiral > 45) issues.push({ field: 'spiralAngle', message: 'L’angle de spirale doit être compris entre 0° (dents droites) et 45° (35° en général).' });
  const backlash = p.backlash ?? 0;
  if (!(backlash >= 0) || backlash > p.module / 2) issues.push({ field: 'backlash', message: `Le jeu doit être compris entre 0 et ${formatNumber(p.module / 2, 2)} mm (la moitié du module).` });
  const hub = p.hubLength ?? 0;
  if (!(hub >= 0) || hub > 500) issues.push({ field: 'hubLength', message: 'La longueur du moyeu doit être comprise entre 0 et 500 mm.' });
  if (p.bore < 0 || !Number.isFinite(p.bore)) issues.push({ field: 'bore', message: 'L’alésage doit être positif (0 : pas d’alésage).' });
  if (issues.length > 0) return issues;
  const { pinion, wheel } = bevelInputs(p);
  const member = p.bevelMember ?? 'pinion';
  const shown = member === 'pinion' ? [pinion] : member === 'wheel' ? [wheel] : [pinion, wheel];
  for (const input of shown) {
    const geo = bevelGeometry(input);
    const who = shown.length > 1 ? (input === pinion ? ' du pignon' : ' de la roue') : '';
    // L'alésage traverse la face avant : il doit rester sous le pied du petit bout.
    if (p.bore > 0 && p.bore >= geo.innerRootDiameter - 2) {
      issues.push({ field: 'bore', message: `L’alésage est trop grand : il doit rester sous le pied des dents${who} au petit bout (moins de ${formatNumber(geo.innerRootDiameter - 2, 1)} mm).` });
      break;
    }
    if (hub > 0 && p.hubDiameter !== undefined && p.hubDiameter > 0 && (p.hubDiameter <= p.bore + 1 || p.hubDiameter > geo.outerRootDiameter - p.module)) {
      issues.push({ field: 'hubDiameter', message: `Le diamètre du moyeu${who} doit dépasser l’alésage d’au moins 1 mm et rester sous ${formatNumber(geo.outerRootDiameter - p.module, 1)} mm.` });
      break;
    }
    if (bevelTipLand(input, geo) <= 0) {
      issues.push({ field: 'teeth', message: `Les dents${who} sont pointues : augmentez le nombre de dents ou réduisez le jeu.` });
      break;
    }
  }
  return issues;
}

/** Couple conique : chiffres utiles du pignon et de la roue. */
export function bevelSetup(p: GearFeature['params']) {
  const { pinion, wheel } = bevelInputs(p);
  return { pinion: bevelGeometry(pinion), wheel: bevelGeometry(wheel), ratio: (p.teeth2 ?? p.teeth) / p.teeth };
}

/** Modules courants (série ISO 54) proposés dans le panneau. */
export const COMMON_MODULES = [0.5, 0.8, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5];

/** Courroie : seconde poulie et entraxe, avec des valeurs par défaut (poulies identiques, 3 diamètres d'écart). */
export function beltSetup(p: GearFeature['params']): { teeth2: number; centerDistance: number; length: number; teeth: number } {
  const teeth2 = p.teeth2 ?? p.teeth;
  const ra = pitchRadius(p.belt, p.teeth);
  const rb = pitchRadius(p.belt, teeth2);
  const centerDistance = p.centerDistance ?? Math.round(3 * (ra + rb));
  const length = beltLength(ra, rb, centerDistance);
  return { teeth2, centerDistance, length, teeth: length / BELT_PROFILES[p.belt].pitch };
}

export function gearIssues(p: GearFeature['params']): ParamIssue[] {
  const issues: ParamIssue[] = [];
  if (p.kind === 'belt') {
    const s = beltSetup(p);
    if (!Number.isInteger(p.teeth) || p.teeth < 8 || p.teeth > 300) issues.push({ field: 'teeth', message: 'Le nombre de dents doit être un entier entre 8 et 300.' });
    if (!Number.isInteger(s.teeth2) || s.teeth2 < 8 || s.teeth2 > 300) issues.push({ field: 'teeth2', message: 'Le nombre de dents doit être un entier entre 8 et 300.' });
    if (!(p.thickness > 0) || p.thickness > 200) issues.push({ field: 'thickness', message: 'La largeur doit être comprise entre 0 et 200 mm.' });
    // Les poulies ne doivent pas se toucher.
    const min = pulleyOutsideDiameter(p.belt, p.teeth) / 2 + pulleyOutsideDiameter(p.belt, s.teeth2) / 2 + 2;
    if (!(s.centerDistance >= min) || s.centerDistance > 10000) issues.push({ field: 'centerDistance', message: `L’entraxe doit dépasser ${formatNumber(min, 1)} mm : sinon les poulies se touchent.` });
    return issues;
  }
  if (p.kind === 'bevel') return bevelIssues(p);
  const minTeeth = p.kind === 'rack' ? 1 : p.kind === 'pulley' ? 8 : 6;
  if (!Number.isInteger(p.teeth) || p.teeth < minTeeth || p.teeth > 300) issues.push({ field: 'teeth', message: `Le nombre de dents doit être un entier entre ${minTeeth} et 300.` });
  if (!(p.thickness > 0) || p.thickness > 1000) issues.push({ field: 'thickness', message: 'L’épaisseur doit être comprise entre 0 et 1 000 mm.' });
  if (p.kind !== 'pulley') {
    if (!(p.module >= 0.2) || p.module > 50) issues.push({ field: 'module', message: 'Le module doit être compris entre 0,2 et 50 mm.' });
    if (!(p.pressureAngle >= 14.5) || p.pressureAngle > 30) issues.push({ field: 'pressureAngle', message: 'L’angle de pression doit être compris entre 14,5° et 30° (20° en général).' });
  }
  if (p.kind === 'rack' && (!(p.rackHeight > 0) || p.rackHeight > 1000)) issues.push({ field: 'rackHeight', message: 'La hauteur du corps doit être supérieure à 0 mm.' });
  if (p.kind !== 'rack' && (p.bore < 0 || !Number.isFinite(p.bore))) issues.push({ field: 'bore', message: 'L’alésage doit être positif (0 : pas d’alésage).' });
  // L'alésage doit laisser de la matière sous les dents.
  const inner = p.kind === 'spur' ? spurGeometry(p.module, p.teeth, p.pressureAngle).root : p.kind === 'pulley' ? pulleyOutsideDiameter(p.belt, p.teeth) - 2 * BELT_PROFILES[p.belt].depth : Infinity;
  if (p.kind !== 'rack' && p.bore > 0 && p.bore >= inner - 1) issues.push({ field: 'bore', message: `L’alésage est trop grand : il doit rester sous le pied des dents (moins de ${formatNumber(inner - 1, 1)} mm).` });
  return issues;
}

/** Ce qui décrit la pièce générée (historique, panneau). */
export function gearSummary(p: GearFeature['params']): string {
  const n = (v: number) => formatNumber(v, 2);
  if (p.kind === 'spur') return `m ${n(p.module)}, ${p.teeth} dents, Ø ${n(spurGeometry(p.module, p.teeth, p.pressureAngle).tip)} × ${formatLength(p.thickness)}`;
  if (p.kind === 'rack') return `m ${n(p.module)}, ${p.teeth} dents, ${formatLength(p.teeth * Math.PI * p.module)} de long`;
  if (p.kind === 'bevel') {
    const z2 = p.teeth2 ?? p.teeth;
    const member = p.bevelMember ?? 'pinion';
    const teeth = member === 'pinion' ? `pignon ${p.teeth} dents (roue ${z2})` : member === 'wheel' ? `roue ${z2} dents (pignon ${p.teeth})` : `${p.teeth} et ${z2} dents`;
    const spiral = (p.spiralAngle ?? 0) > 0 ? `, spirale ${n(p.spiralAngle!)}°` : '';
    return `m ${n(p.module)}, ${teeth}${spiral}, largeur ${formatLength(p.thickness)}`;
  }
  if (p.kind === 'belt') {
    const s = beltSetup(p);
    return `${BELT_PROFILES[p.belt].label}, poulies ${p.teeth} et ${s.teeth2} dents, entraxe ${formatLength(s.centerDistance)}, ${formatNumber(s.teeth, 1)} dents`;
  }
  return `${BELT_PROFILES[p.belt].label}, ${p.teeth} dents, Ø ${n(pulleyOutsideDiameter(p.belt, p.teeth))} × ${formatLength(p.thickness)}`;
}

export const gearDefinition: FeatureDefinition<GearFeature> = {
  type: 'gear',
  label: 'Engrenage',
  namePrefix: 'Engrenage',
  explanation: 'Générateur : roue dentée, crémaillère, poulie crantée, courroie ou engrenage conique, calculée à partir de quelques nombres (module, dents, courroie).',
  icon: 'gear',
  affectsSolid: true,
  dependencies: () => [],
  validate: (feature) => gearIssues(feature.params),
  summary(feature) {
    return `${GEAR_NAMES[feature.params.kind]} ${gearSummary(feature.params)}${feature.params.operation === 'cut' ? ' (creusée)' : ''}`;
  },
  tool: {
    input: 'part',
    requiresSolid: false,
    previewKind: 'modify',
    create: (doc, part) => makeGearFeature(doc, part),
    initialFields: (feature) => {
      const t = (v: number) => String(v).replace('.', ',');
      const p = feature.params;
      return {
        module: t(p.module),
        pressureAngle: t(p.pressureAngle),
        teeth: String(p.teeth),
        thickness: t(p.thickness),
        bore: t(p.bore),
        rackHeight: t(p.rackHeight),
        teeth2: String(beltSetup(p).teeth2),
        spiralAngle: t(p.spiralAngle ?? 0),
        backlash: t(p.backlash ?? 0),
        hubLength: t(p.hubLength ?? 0),
        hubDiameter: p.hubDiameter !== undefined ? t(p.hubDiameter) : '',
        centerDistance: t(beltSetup(p).centerDistance),
        x: t(p.position.x),
        y: t(p.position.y),
        z: t(p.position.z),
      };
    },
  },
};
