/** Panneau du générateur : roue dentée, crémaillère, poulie crantée, courroie ou engrenage conique. */
import { GEAR_NAMES, gearName, isDefaultGearName } from '../../domain/document';
import type { BeltProfile, BevelMember, GearFeature, GearKind } from '../../domain/model';
import { formatNumber, readNumber, MIN_POSITIVE } from '../../domain/units';
import { LengthField } from '../../ui/components/controls';
import { OperationField, PreviewStatus, withParams } from '../../ui/components/feature-fields';
import { useAppState } from '../../ui/context';
import { Icon } from '../../ui/icons';
import type { FeaturePanelProps } from '../panel-types';
import { beltSetup, BEVEL_MEMBERS, bevelSetup, COMMON_MODULES, GEAR_EXPLANATIONS, gearIssues } from './definition';
import { BELT_PROFILES, beltCenterDistance, pulleyOutsideDiameter, spurGeometry } from './profiles';

type NumericField = 'module' | 'pressureAngle' | 'teeth' | 'thickness' | 'bore' | 'rackHeight' | 'teeth2' | 'centerDistance' | 'spiralAngle' | 'backlash' | 'hubLength' | 'hubDiameter';

const FIELD_LABELS: Record<NumericField, string> = {
  module: 'Module',
  pressureAngle: 'Angle de pression',
  teeth: 'Nombre de dents',
  thickness: 'Épaisseur (Z)',
  bore: 'Alésage (Ø du trou central, 0 : aucun)',
  rackHeight: 'Hauteur du corps (sous les dents)',
  teeth2: 'Dents de la poulie 2',
  centerDistance: 'Entraxe des poulies (selon X)',
  spiralAngle: 'Angle de spirale',
  backlash: 'Jeu entre les dents',
  hubLength: 'Moyeu : longueur sous la face d’appui (0 : aucun)',
  hubDiameter: 'Moyeu : diamètre',
};

/** Angle de spirale proposé quand on passe aux dents spirales. */
const DEFAULT_SPIRAL = 35;

export function GearPanel(props: FeaturePanelProps<GearFeature>) {
  const { draft, update, setField } = props;
  const f = draft.feature;
  const p = f.params;
  const expert = useAppState((s) => s.level === 'expert');
  const n = (v: number, d = 2) => formatNumber(v, d);
  const numberField = (field: NumericField, opts: { unit?: string; step?: number; min?: number; help?: string; autoFocus?: boolean; label?: string } = {}) => (
    <LengthField
      key={field}
      id={`draft-${field}`}
      label={opts.label ?? FIELD_LABELS[field]}
      value={draft.fields[field] ?? ''}
      error={draft.errors[field] ?? null}
      {...(opts.unit ? { unit: opts.unit } : {})}
      {...(opts.step ? { step: opts.step } : {})}
      min={opts.min ?? MIN_POSITIVE}
      {...(opts.help ? { help: opts.help } : {})}
      {...(opts.autoFocus ? { autoFocus: true } : {})}
      onInput={(text) => {
        const v = readNumber(text);
        if (v === null) return setField(field, text, { error: `${FIELD_LABELS[field]} : saisissez un nombre.` });
        const next = withParams(f, { [field]: v } as Partial<GearFeature['params']>);
        const issue = gearIssues(next.params).find((i) => i.field === field);
        setField(field, text, issue ? { error: issue.message } : { feature: next });
      }}
      onEnter={props.confirm}
      onEscape={props.cancel}
    />
  );
  const coordinate = (axis: 'x' | 'y' | 'z') => (
    <LengthField
      key={axis}
      id={`draft-pos-${axis}`}
      label={axis.toUpperCase()}
      value={draft.fields[axis] ?? ''}
      error={draft.errors[axis] ?? null}
      onInput={(text) => {
        const v = readNumber(text);
        if (v === null) return setField(axis, text, { error: 'La position doit être un nombre de millimètres.' });
        setField(axis, text, { feature: withParams(f, { position: { ...p.position, [axis]: v } }) });
      }}
      onEnter={props.confirm}
      onEscape={props.cancel}
    />
  );
  const kinds: GearKind[] = ['spur', 'rack', 'pulley', 'belt', 'bevel'];
  const bevel = p.kind === 'bevel' ? bevelSetup(p) : null;
  const member = p.bevelMember ?? 'pinion';
  const spiral = (p.spiralAngle ?? 0) > 0;
  const deg = (rad: number) => formatNumber((rad * 180) / Math.PI, 2);
  const toothed = p.kind === 'pulley' || p.kind === 'belt';
  const spur = !toothed ? spurGeometry(p.module, p.teeth, p.pressureAngle) : null;
  const belt = p.kind === 'belt' ? beltSetup(p) : null;
  // Courroie du commerce : un nombre entier de dents ; l'entraxe qui y mène exactement.
  const roundTeeth = belt ? Math.max(1, Math.round(belt.teeth)) : 0;
  const exact = belt ? beltCenterDistance(p.belt, p.teeth, belt.teeth2, roundTeeth) : null;
  const t = (v: number) => formatNumber(v, 2);
  return (
    <>
      <div class="field" role="group" aria-label="Pièce à générer">
        <span class="field-label">Pièce à générer</span>
        <div class="choice-grid">
          {kinds.map((k) => (
            <button
              key={k}
              type="button"
              class="choice-card"
              aria-pressed={p.kind === k}
              title={GEAR_EXPLANATIONS[k]}
              // Le nom suit le choix tant qu'il n'a pas été changé à la main (« Roue dentée 1 » → « Poulie 1 »).
              onClick={() => {
                const rename = (x: GearFeature) => (isDefaultGearName(x.name) ? { ...x, name: gearName(props.part, k, x.id) } : x);
                // Engrenage conique : une roue deux fois plus grande que le pignon par défaut (rapport 1:2).
                if (k === 'bevel' && f.params.teeth2 === undefined) {
                  const teeth2 = Math.min(300, f.params.teeth * 2);
                  return setField('teeth2', String(teeth2), { feature: rename(withParams(f, { kind: k, teeth2 })) });
                }
                update((x) => rename(withParams(x, { kind: k })));
              }}
            >
              <Icon name={`gear-${k}`} />
              <span>{GEAR_NAMES[k]}</span>
            </button>
          ))}
        </div>
        <p class="field-help">{GEAR_EXPLANATIONS[p.kind]}</p>
      </div>
      <OperationField what="La pièce générée" value={p.operation} onChange={(operation) => update((x) => withParams(x, { operation }))} />
      {bevel ? (
        <>
          <div class="field" role="group" aria-label="Roue à générer">
            <span class="field-label">À générer</span>
            <div class="segmented">
              {(Object.keys(BEVEL_MEMBERS) as BevelMember[]).map((m) => (
                <button key={m} type="button" id={`draft-member-${m}`} aria-pressed={member === m} onClick={() => update((x) => withParams(x, { bevelMember: m }))}>
                  {BEVEL_MEMBERS[m]}
                </button>
              ))}
            </div>
            <p class="field-help">
              {member === 'pair'
                ? 'Pignon et roue en prise, pour vérifier l’engrènement (deux solides séparés). Pour les monter, générez-les plutôt chacun dans sa pièce.'
                : 'Générez le pignon et la roue dans deux pièces, avec le même module, les mêmes nombres de dents et la même largeur : ils engrènent.'}
            </p>
          </div>
          <div class="field" role="group" aria-label="Denture">
            <span class="field-label">Denture</span>
            <div class="segmented">
              <button type="button" id="draft-teeth-straight" aria-pressed={!spiral} onClick={() => setField('spiralAngle', '0', { feature: withParams(f, { spiralAngle: 0 }) })}>
                Droite
              </button>
              <button type="button" id="draft-teeth-spiral" aria-pressed={spiral} onClick={() => setField('spiralAngle', String(DEFAULT_SPIRAL), { feature: withParams(f, { spiralAngle: DEFAULT_SPIRAL }) })}>
                Spirale
              </button>
            </div>
          </div>
        </>
      ) : null}
      {toothed ? (
        <label class="field">
          <span class="field-label">Courroie</span>
          <select id="draft-belt" class="select" value={p.belt} onChange={(e) => update((x) => withParams(x, { belt: (e.target as HTMLSelectElement).value as BeltProfile }))}>
            {(Object.keys(BELT_PROFILES) as BeltProfile[]).map((b) => (
              <option key={b} value={b}>
                {BELT_PROFILES[b].label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <>
          {numberField('module', { unit: 'mm', step: 0.5, min: 0.2, help: `Taille des dents${bevel ? ' au grand bout' : ''} : pas = π × module. Modules courants : ${COMMON_MODULES.map((m) => n(m)).join(' ; ')}.`, autoFocus: true })}
          {expert ? numberField('pressureAngle', { unit: '°', step: 0.5, min: 14.5, help: '20° presque toujours. Deux pièces qui engrènent doivent avoir le même.' }) : null}
        </>
      )}
      {numberField('teeth', { unit: 'dents', step: 1, min: p.kind === 'rack' ? 1 : 6, ...(belt ? { label: 'Dents de la poulie 1' } : bevel ? { label: 'Dents du pignon' } : {}) })}
      {belt ? numberField('teeth2', { unit: 'dents', step: 1, min: 8 }) : null}
      {bevel ? numberField('teeth2', { unit: 'dents', step: 1, min: 6, label: 'Dents de la roue', help: `Rapport ${formatNumber(bevel.ratio, 3)} : la roue fait 1 tour quand le pignon en fait ${formatNumber(bevel.ratio, 3)}.` }) : null}
      {belt ? numberField('centerDistance', { unit: 'mm', step: 1 }) : null}
      {numberField('thickness', { unit: 'mm', step: 1, ...(belt ? { label: 'Largeur de la courroie (Z)' } : bevel ? { label: 'Largeur de denture (le long du cône)', help: `Un tiers de la génératrice au plus : ${formatNumber(bevel.pinion.coneDistance / 3, 1)} mm.` } : {}) })}
      {bevel && spiral ? numberField('spiralAngle', { unit: '°', step: 5, min: 0, help: '35° en général. Plus l’angle est grand, plus l’engrènement est doux (et plus la poussée sur les axes est forte).' }) : null}
      {bevel && spiral ? (
        <label class="field">
          <span class="field-label">Sens de la spirale du pignon</span>
          <select id="draft-spiralHand" class="select" value={p.spiralHand ?? 'left'} onChange={(e) => update((x) => withParams(x, { spiralHand: (e.target as HTMLSelectElement).value as 'left' | 'right' }))}>
            <option value="left">À gauche (la roue : à droite)</option>
            <option value="right">À droite (la roue : à gauche)</option>
          </select>
        </label>
      ) : null}
      {p.kind === 'rack' ? numberField('rackHeight', { unit: 'mm', step: 1 }) : belt ? null : numberField('bore', { unit: 'mm', step: 0.5, min: 0, help: 'Axe NEMA 17 : 5 mm · tige M8 : 8 mm' })}
      {bevel ? numberField('hubLength', { unit: 'mm', step: 1, min: 0 }) : null}
      {bevel && (p.hubLength ?? 0) > 0 ? numberField('hubDiameter', { unit: 'mm', step: 1, help: `Vide : ${formatNumber((member === 'wheel' ? bevel.wheel : bevel.pinion).hubDiameter, 1)} mm.` }) : null}
      {bevel && expert ? numberField('backlash', { unit: 'mm', step: 0.05, min: 0, help: 'Impression 3D : 0,1 à 0,2 mm. La moitié est prise sur chaque roue.' }) : null}
      {p.kind === 'pulley' ? (
        <label class="checkbox-row">
          <input id="draft-flanges" type="checkbox" checked={p.flanges} onChange={() => update((x) => withParams(x, { flanges: !p.flanges }))} />
          <span>Joues de chaque côté (la courroie ne glisse pas hors de la poulie)</span>
        </label>
      ) : null}
      {belt ? (
        <p class="field-help gear-figures" id="draft-gear-figures">
          Longueur primitive {t(belt.length)} mm · {formatNumber(belt.teeth, 1)} dents
          {exact !== null && Math.abs(belt.teeth - roundTeeth) > 0.01 ? (
            <>
              {' '}
              ·{' '}
              <button type="button" class="tl-link" onClick={() => setField('centerDistance', t(exact), { feature: withParams(f, { centerDistance: Math.round(exact * 100) / 100 }) })}>
                entraxe {t(exact)} mm pour {roundTeeth} dents
              </button>
            </>
          ) : null}
        </p>
      ) : (
        <p class="field-help gear-figures" id="draft-gear-figures">
          {bevel
            ? `Pignon : Ø primitif ${n(bevel.pinion.pitchDiameter)} mm, Ø extérieur ${n(bevel.pinion.tipDiameter)} mm, cône primitif ${deg(bevel.pinion.delta)}°, sommet à ${n(bevel.pinion.apexHeight)} mm de sa face d’appui. Roue : Ø primitif ${n(bevel.wheel.pitchDiameter)} mm, Ø extérieur ${n(bevel.wheel.tipDiameter)} mm, cône primitif ${deg(bevel.wheel.delta)}°, sommet à ${n(bevel.wheel.apexHeight)} mm de sa face d’appui. Génératrice ${n(bevel.pinion.coneDistance)} mm. Montage : les axes se coupent au sommet commun des cônes.`
            : p.kind === 'spur' && spur
            ? `Ø primitif ${n(spur.pitch)} mm, Ø extérieur ${n(spur.tip)} mm, Ø de pied ${n(spur.root)} mm. Avec une roue de z dents au même module : entraxe = ${n(p.module)} × (${p.teeth} + z) / 2.`
            : p.kind === 'rack'
              ? `Longueur ${n(p.teeth * Math.PI * p.module)} mm (pas ${n(Math.PI * p.module)} mm). Une roue de z dents au même module a son centre à ${n(p.module)} × z / 2 mm au-dessus de la ligne primitive (y = 0).`
              : `Ø extérieur ${n(pulleyOutsideDiameter(p.belt, p.teeth))} mm (Ø primitif ${n((p.teeth * BELT_PROFILES[p.belt].pitch) / Math.PI)} mm). Profil approché : faites une impression d’essai avec votre courroie.`}
        </p>
      )}
      <div class="field">
        <span class="field-label">{p.kind === 'rack' ? 'Début de la ligne primitive (mm)' : belt ? 'Centre de la poulie 1, face du bas (mm)' : bevel ? (member === 'wheel' ? 'Centre de la face d’appui de la roue (mm)' : 'Centre de la face d’appui du pignon (mm)') : 'Position du centre de la face du bas (mm)'}</span>
        <div class="limits-row three">{(['x', 'y', 'z'] as const).map(coordinate)}</div>
      </div>
      <PreviewStatus status={props.status} kind={p.operation === 'cut' ? 'cut' : p.operation === 'common' ? 'modify' : 'add'} />
    </>
  );
}
