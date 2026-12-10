/**
 * Réglages d'un texte d'esquisse : avec l'outil Texte, ceux du prochain texte posé ; avec un
 * texte sélectionné, ses lettres, sa hauteur, son inclinaison, son alignement sur l'ancrage, sa
 * longueur maximale et le paramètre texte qui peut fournir ses lettres (appliqués à chaque frappe
 * valide, la saisie invalide est conservée avec son message).
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { SketchText, TextAlign, TextVerticalAlign } from '../domain/model';
import { formatLength, parseLength, readNumber } from '../domain/units';
import { resolveParameters } from '../features/parameters';
import type { TextPatch } from '../sketch/model';
import { editText, setTextOptions, type SketchSession } from '../sketch/session';
import { LengthField, Segmented } from './components/controls';
import { useAppState, useController } from './context';

const fmt = (v: number) => formatLength(v, 2, false);

export function useField(value: string, key: string): [string, (t: string) => void, string | null, (e: string | null) => void] {
  const [text, setText] = useState(value);
  const [error, setError] = useState<string | null>(null);
  // Autre texte sélectionné, ou valeur changée ailleurs (annuler) : on reprend la valeur réelle.
  useEffect(() => {
    setText(value);
    setError(null);
  }, [key, value]);
  return [text, setText, error, setError];
}

export function SketchTextFields({ session }: { session: SketchSession }) {
  const c = useController();
  const selected = session.selection.map((id) => session.sketch.entities.find((e) => e.id === id)).filter((e): e is SketchText => e?.type === 'text');
  const target = session.tool === 'text' ? null : selected.length === 1 ? selected[0]! : null;
  if (session.tool !== 'text' && !target) return null;
  const key = target?.id ?? 'tool';
  const value: TextValue = target
    ? { text: target.text, height: target.height, angle: target.angle ?? 0, align: target.align ?? 'left', verticalAlign: target.verticalAlign ?? 'baseline', maxWidth: target.maxWidth ?? 0, parameter: target.parameter ?? '' }
    : { ...session.textOptions, angle: 0, align: 'left', verticalAlign: 'baseline', maxWidth: 0, parameter: '' };
  const apply = (patch: TextPatch) =>
    c.updateSession((s) => (target ? editText(s, target.id, patch) : setTextOptions(s, { ...(patch.text !== undefined ? { text: patch.text } : {}), ...(patch.height !== undefined ? { height: patch.height } : {}) })));
  return <TextForm key={key} id={key} value={value} withAngle={!!target} onApply={apply} />;
}

type TextValue = { text: string; height: number; angle: number; align: TextAlign; verticalAlign: TextVerticalAlign; maxWidth: number; parameter: string };

const VERTICAL: { value: TextVerticalAlign; label: string; title: string }[] = [
  { value: 'baseline', label: 'Ligne de base', title: 'Le point d’ancrage est sous les lettres, sur la ligne de base' },
  { value: 'middle', label: 'Milieu', title: 'Le point d’ancrage est au milieu des majuscules : un texte réduit reste centré en hauteur' },
];

const ALIGNS: { value: TextAlign; label: string; title: string }[] = [
  { value: 'left', label: 'Début', title: 'Le point d’ancrage est au début du texte' },
  { value: 'center', label: 'Milieu', title: 'Le point d’ancrage est au milieu du texte : il reste centré quand les lettres changent' },
  { value: 'right', label: 'Fin', title: 'Le point d’ancrage est à la fin du texte' },
];

function TextForm(props: { id: string; value: TextValue; withAngle: boolean; onApply: (p: TextPatch) => void }) {
  const { value, onApply } = props;
  const params = useAppState((s) => s.doc.parameters);
  // Paramètres texte du projet (valeur entre guillemets), par nom tel qu'écrit.
  const textParams = useMemo(() => {
    const { texts } = resolveParameters(params ?? []);
    return (params ?? []).filter((p) => texts.has(p.name.toLowerCase())).map((p) => ({ name: p.name, value: texts.get(p.name.toLowerCase())! }));
  }, [params]);
  const linked = value.parameter ? textParams.find((p) => p.name.toLowerCase() === value.parameter.toLowerCase()) : undefined;
  const [maxWidth, setMaxWidth, maxWidthError, setMaxWidthError] = useField(value.maxWidth > 0 ? fmt(value.maxWidth) : '', props.id);
  const [text, setText] = useState(value.text);
  useEffect(() => setText(value.text), [value.text]);
  const [height, setHeight, heightError, setHeightError] = useField(fmt(value.height), props.id);
  const [angle, setAngle, angleError, setAngleError] = useField(fmt(value.angle), props.id);
  const textError = text.trim() === '' ? 'Écrivez au moins une lettre.' : null;
  return (
    <div class="sketch-text-fields">
      <div class="field">
        <label class="field-label" for="sketch-text-content">
          {props.withAngle ? 'Texte sélectionné' : 'Texte à poser'}
        </label>
        <div class={`input-with-unit${textError ? ' has-error' : ''}`}>
        <input
          id="sketch-text-content"
          type="text"
          value={text}
          maxLength={60}
          spellcheck={false}
          disabled={!!linked}
          aria-invalid={!!textError}
          onInput={(e) => {
            const t = (e.target as HTMLInputElement).value;
            setText(t);
            if (t.trim() !== '') onApply({ text: t });
          }}
        />
        </div>
        {textError ? <span class="field-error" role="alert">{textError}</span> : null}
        {value.parameter ? (
          <span class="field-help">
            {linked ? `Lettres données par le paramètre « ${linked.name} » (panneau Paramètres).` : `Le paramètre texte « ${value.parameter} » n’existe plus : le texte garde ses dernières lettres.`}
          </span>
        ) : null}
      </div>
      <LengthField
        id="sketch-text-height"
        label="Hauteur des majuscules"
        value={height}
        error={heightError}
        min={0.5}
        onInput={(t) => {
          setHeight(t);
          const r = parseLength(t, { label: 'La hauteur', min: 0.5 });
          setHeightError(r.ok ? null : r.error);
          if (r.ok) onApply({ height: r.value });
        }}
      />
      {props.withAngle ? (
        <LengthField
          id="sketch-text-angle"
          label="Inclinaison"
          unit="°"
          step={5}
          value={angle}
          error={angleError}

          onInput={(t) => {
            setAngle(t);
            const v = readNumber(t);
            const ok = v !== null && Math.abs(v) <= 360;
            setAngleError(ok ? null : 'L’inclinaison doit être un nombre de degrés entre −360 et 360.');
            if (ok) onApply({ angle: v });
          }}
        />
      ) : (
        <p class="field-help">Cliquez pour poser le texte.</p>
      )}
      {props.withAngle ? (
        <>
          <Segmented label="Point d’ancrage (longueur)" value={value.align} options={ALIGNS} onChange={(align) => onApply({ align })} />
          <Segmented label="Point d’ancrage (hauteur)" value={value.verticalAlign} options={VERTICAL} onChange={(verticalAlign) => onApply({ verticalAlign })} />
          <LengthField
            id="sketch-text-max-width"
            label="Longueur maximale"
            help="Vide : pas de limite. Un texte plus long est réduit pour y tenir."
            value={maxWidth}
            error={maxWidthError}
            min={0}
            onInput={(t) => {
              setMaxWidth(t);
              if (t.trim() === '') {
                setMaxWidthError(null);
                onApply({ maxWidth: 0 });
                return;
              }
              const r = parseLength(t, { label: 'La longueur maximale', min: 1 });
              setMaxWidthError(r.ok ? null : r.error);
              if (r.ok) onApply({ maxWidth: r.value });
            }}
          />
          <label class="field">
            <span class="field-label">Lettres données par un paramètre</span>
            <select
              id="sketch-text-parameter"
              class="select"
              value={linked?.name ?? ''}
              disabled={textParams.length === 0 && !value.parameter}
              onChange={(e) => {
                const name = (e.target as HTMLSelectElement).value;
                const p = textParams.find((q) => q.name === name);
                onApply(p ? { parameter: p.name, ...(p.value.trim() ? { text: p.value } : {}) } : { parameter: '' });
              }}
            >
              <option value="">Aucun (lettres tapées ici)</option>
              {textParams.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} = « {p.value} »
                </option>
              ))}
            </select>
            {textParams.length === 0 ? <span class="field-help">Créez d’abord un paramètre texte, par exemple prenom = "Léa".</span> : null}
          </label>
        </>
      ) : null}
    </div>
  );
}
