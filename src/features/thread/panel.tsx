/** Panneau du filetage : diamètre, pas (ISO tant qu'il n'est pas saisi), longueur, axe, position, matière. */
import type { ThreadFeature } from '../../domain/model';
import { formatLength, readNumber, MIN_POSITIVE } from '../../domain/units';
import { LengthField, Segmented } from '../../ui/components/controls';
import { OperationField, PreviewStatus, withParams } from '../../ui/components/feature-fields';
import type { FeaturePanelProps } from '../panel-types';
import { isoCoarsePitch, THREAD_DEPTH, threadIssues, threadPitch } from './definition';

const text = (v: number) => String(v).replace('.', ',');

export function ThreadPanel(props: FeaturePanelProps<ThreadFeature>) {
  const { draft, update, setField } = props;
  const f = draft.feature;
  const p = f.params;
  /** Saisie d'une dimension : erreur de saisie, ou étape modifiée avec son éventuel défaut. */
  const dimension = (name: 'diameter' | 'length', label: string, autoFocus: boolean) => (
    <LengthField
      min={MIN_POSITIVE}
      id={`draft-${name}`}
      label={label}
      value={draft.fields[name] ?? ''}
      error={draft.errors[name] ?? null}
      autoFocus={autoFocus}
      selectOnFocus
      onInput={(t) => {
        const v = readNumber(t);
        if (v === null) return setField(name, t, { error: `${label} doit être un nombre de millimètres.` });
        const next = withParams(f, { [name]: v });
        const issue = threadIssues(next.params).find((i) => i.field === name);
        setField(name, t, issue ? { error: issue.message } : { feature: next });
        // Pas jamais saisi : le champ suit le pas ISO du nouveau diamètre.
        if (name === 'diameter' && !issue && p.pitch === undefined) setField('pitch', text(isoCoarsePitch(v)), { feature: next });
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
      onInput={(t) => {
        const v = readNumber(t);
        if (v === null) return setField(axis, t, { error: 'La position doit être un nombre de millimètres.' });
        setField(axis, t, { feature: withParams(f, { position: { ...p.position, [axis]: v } }) });
      }}
      onEnter={props.confirm}
      onEscape={props.cancel}
    />
  );
  const iso = isoCoarsePitch(p.diameter);
  const pitchIssue = draft.errors.pitch ?? threadIssues(p).find((i) => i.field === 'pitch')?.message ?? null;
  return (
    <>
      {dimension('diameter', 'Diamètre extérieur', true)}
      <LengthField
        min={MIN_POSITIVE}
        step={0.05}
        id="draft-pitch"
        label="Pas"
        value={draft.fields.pitch ?? ''}
        error={pitchIssue}
        help={p.pitch === undefined ? `Pas ISO du Ø ${formatLength(p.diameter)} : ${formatLength(iso)}, il suit le diamètre tant qu’il n’est pas saisi.` : `Pas saisi (ISO : ${formatLength(iso)}) ; vider le champ pour revenir au pas ISO.`}
        selectOnFocus
        onInput={(t) => {
          // Champ vidé : retour au pas ISO, qui suit le diamètre.
          if (t.trim() === '') {
            const { pitch: _, ...params } = p;
            return setField('pitch', '', { feature: { ...f, params } });
          }
          const v = readNumber(t);
          if (v === null) return setField('pitch', t, { error: 'Le pas doit être un nombre de millimètres.' });
          const next = withParams(f, { pitch: v });
          const issue = threadIssues(next.params).find((i) => i.field === 'pitch');
          setField('pitch', t, issue ? { error: issue.message } : { feature: next });
        }}
        onEnter={props.confirm}
        onEscape={props.cancel}
      />
      {dimension('length', 'Longueur', false)}
      <Segmented<'X' | 'Y' | 'Z'> label="Axe" value={p.axis} options={(['X', 'Y', 'Z'] as const).map((a) => ({ value: a, label: a }))} onChange={(axis) => update((x) => withParams(x, { axis }))} />
      <div class="field">
        <span class="field-label">Centre de la base (mm)</span>
        <div class="limits-row three">{(['x', 'y', 'z'] as const).map(coordinate)}</div>
      </div>
      <OperationField what="Le filetage" value={p.operation} onChange={(operation) => update((x) => withParams(x, { operation }))} />
      <p class="field-help">
        {p.operation === 'cut'
          ? 'Taraudage : prévoir 0,3 à 0,5 mm de plus que la vis pour l’impression 3D.'
          : `Fond de filet Ø ${formatLength(p.diameter - 2 * THREAD_DEPTH * threadPitch(p))}, bouts chanfreinés.`}
      </p>
      <PreviewStatus status={props.status} kind={p.operation === 'cut' ? 'cut' : p.operation === 'common' ? 'modify' : 'add'} />
    </>
  );
}
