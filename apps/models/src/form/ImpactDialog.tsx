import { useId, useRef, useState } from 'react';
import type { AreaMapping, Model, ModelImpact } from '@mish/api-client/models';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification } from '@mish/ui/notification';
import { LazyDialog } from '../common/LazyDialog';
import { areaNames, splitRelinked, targetsOf, toAreaMapping } from './impact';
import styles from './ModelForm.module.css';

/** What a file replacement would do (MOD-019, MOD-032), waiting for "Zpět k úpravám" / "Uložit i tak". */
export interface PendingImpact {
  publish: boolean;
  impact: ModelImpact;
  /** DEVCR-PV-6 MINOR-3: the proposed main texture was another texture (it loses its id). */
  promotes: boolean;
}

export interface ImpactDialogProps {
  pending: PendingImpact | null;
  /** The model detail: the preview names areas by id only, their current names come from here. */
  model: Pick<Model, 'mainTexture' | 'otherTextures'> | undefined;
  /** The preview again with the teacher's manual assignment (MOD-031, PV-7: MINOR-4). */
  recheck: (areaMapping: AreaMapping[]) => Promise<ModelImpact>;
  onBack: () => void;
  onSave: (publish: boolean, areaMapping: AreaMapping[]) => void;
}

/**
 * MOD-019 dialog (board MStavy2 "Odebraná oblast je odpovědí v kvízu"), with ADR 0009 R88 (MOD-031, MOD-032, PV-7):
 * the quiz questions and chapter links a file replacement would break, each with a link to its editor in a new tab
 * (the form keeps its uploads); the areas relinked automatically (S5: never silently); the removed areas, each of which
 * may be assigned to a new area of the same texture (sent as `areaMapping` with the save). The API gives numbers and
 * reasons only, never the area a question names (the quiz's key).
 */
export function ImpactDialog(props: ImpactDialogProps) {
  if (!props.pending) return null;
  return <ImpactBody {...props} pending={props.pending} />;
}

function ImpactBody({ pending, model, recheck, onBack, onSave }: ImpactDialogProps & { pending: PendingImpact }) {
  const { t } = useTranslation('models');
  const id = useId();
  const base = pending.impact;
  // removed area id → the colour of the new area it is assigned to ('' = not assigned)
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [current, setCurrent] = useState<ModelImpact>(base);
  const [rechecking, setRechecking] = useState(false);
  const [recheckFailed, setRecheckFailed] = useState(false);
  const latestRef = useRef(0);

  const choose = (areaId: string, color: string) => {
    const next = { ...choices, [areaId]: color };
    setChoices(next);
    // The preview with the assignment says which questions and links stay broken (the client cannot: it never learns
    // which area a question names). The newest answer wins; a failed one keeps the last lists (the save checks again).
    const request = ++latestRef.current;
    setRechecking(true);
    recheck(toAreaMapping(next)).then(
      (found) => {
        if (request !== latestRef.current) return;
        setCurrent(found);
        setRecheckFailed(false);
        setRechecking(false);
      },
      () => {
        if (request !== latestRef.current) return;
        setRecheckFailed(true);
        setRechecking(false);
      },
    );
  };

  const { quizzes, chapters } = current;
  const questions = quizzes.reduce((sum, q) => sum + q.questions.length, 0);
  const links = chapters.reduce((sum, c) => sum + c.links, 0);
  const textureRemoved = quizzes.some((q) => q.questions.some((x) => x.reason === 'TEXTURE_REMOVED'));
  // A mapped area is listed once, at its removed row with the assignment.
  const relinked = splitRelinked(current.relinked.filter((r) => !choices[r.areaId]));
  // MOD-031: a target is a colour within the texture of the removed area (DEVCR-PV-7 MAJOR-1), so the same colour in
  // another texture is another target.
  const targetKey = (textureId: string, color: string) => `${textureId}|${color.toLowerCase()}`;
  const taken = new Set(
    base.removed.filter((r) => choices[r.areaId]).map((r) => targetKey(r.textureId, choices[r.areaId]!)),
  );
  const names = (textureId: string, areaId: string) => {
    const found = areaNames(model, textureId, areaId);
    return {
      name: found.area ?? t('form.impact.unnamedArea'),
      texture: found.texture ?? t('form.impact.unnamedTexture'),
    };
  };
  const changeText = (change: 'color' | 'name' | 'texture') =>
    change === 'color'
      ? t('form.impact.relinked.color')
      : change === 'name'
        ? t('form.impact.relinked.name')
        : t('form.impact.relinked.texture');
  const summary = [
    questions > 0 ? t('form.impact.questions', { count: questions, quizzes: quizzes.length }) : null,
    links > 0 ? t('form.impact.links', { count: links, chapters: chapters.length }) : null,
  ].filter(Boolean);

  return (
    <LazyDialog
      isOpen
      onOpenChange={(open) => !open && onBack()}
      role="alertdialog"
      title={t('form.impact.title')}
      closeLabel={t('common.close')}
      actions={() => (
        <>
          <Button variant="secondary" onPress={onBack}>
            {t('form.impact.back')}
          </Button>
          <Button onPress={() => onSave(pending.publish, toAreaMapping(choices))}>{t('form.impact.save')}</Button>
        </>
      )}
    >
      {summary.length > 0 ? <p>{summary.join(' ')}</p> : null}
      {quizzes.length + chapters.length > 0 ? (
        <ul className={styles.impact}>
          {quizzes.map((quiz) => (
            <li key={`q-${quiz.quizId}`}>
              <span className={styles.kind}>{t('form.impact.quiz')}</span>{' '}
              <a href={`/quizzes/${encodeURIComponent(quiz.quizId)}/upravit`} target="_blank" rel="noopener noreferrer">
                {quiz.name}
                <span className={styles.visuallyHidden}> {t('form.impact.newWindow')}</span>
              </a>
              {', '}
              {t('form.impact.questionNumbers', {
                count: quiz.questions.length,
                numbers: quiz.questions.map((q) => q.number).join(', '),
              })}
            </li>
          ))}
          {chapters.map((chapter) => (
            <li key={`c-${chapter.chapterId}`}>
              <span className={styles.kind}>{t('form.impact.chapter')}</span>{' '}
              <a
                href={`/chapters/${encodeURIComponent(chapter.chapterId)}/upravit`}
                target="_blank"
                rel="noopener noreferrer"
              >
                {chapter.name ?? t('detail.usage.unnamedChapter', { id: chapter.chapterId })}
                <span className={styles.visuallyHidden}> {t('form.impact.newWindow')}</span>
              </a>
              {', '}
              {t('form.impact.linkCount', { count: chapter.links })}
            </li>
          ))}
        </ul>
      ) : null}
      {pending.promotes ? <Notification tone="warning" title={t('form.impact.mainTexture')} /> : null}

      {relinked.shown.length + relinked.textureOnly > 0 ? (
        <section aria-labelledby={`${id}-relinked`} className={styles.impactSection}>
          <h3 id={`${id}-relinked`} className={styles.impactHeading}>
            {t('form.impact.relinked.title')}
          </h3>
          {relinked.shown.length > 0 ? (
            <>
              <p>{t('form.impact.relinked.text')}</p>
              <ul className={styles.impact}>
                {relinked.shown.map((area) => (
                  <li key={area.areaId}>
                    {t('form.impact.relinked.item', {
                      ...names(area.textureId, area.areaId),
                      changes: area.changes.map(changeText).join(', '),
                    })}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {relinked.textureOnly > 0 ? (
            <p>{t('form.impact.relinked.textureOnly', { count: relinked.textureOnly })}</p>
          ) : null}
        </section>
      ) : null}

      {base.removed.length > 0 ? (
        <section aria-labelledby={`${id}-removed`} className={styles.impactSection}>
          <h3 id={`${id}-removed`} className={styles.impactHeading}>
            {t('form.impact.removed.title')}
          </h3>
          <p>{t('form.impact.removed.text')}</p>
          <ul className={styles.impact}>
            {base.removed.map((area) => {
              const label = t('form.impact.removed.area', {
                name: area.name,
                texture: names(area.textureId, '').texture,
              });
              const targets = targetsOf(base, area.textureId);
              const selectId = `${id}-assign-${area.areaId}`;
              return (
                <li key={area.areaId}>
                  {targets.length === 0 ? (
                    <>
                      {label}: {t('form.impact.removed.noTarget')}
                    </>
                  ) : (
                    <div className={styles.assign}>
                      <label htmlFor={selectId}>
                        {label} – {t('form.impact.removed.assign')}
                      </label>
                      <select
                        id={selectId}
                        value={choices[area.areaId] ?? ''}
                        onChange={(event) => choose(area.areaId, event.currentTarget.value)}
                      >
                        <option value="">{t('form.impact.removed.keep')}</option>
                        {targets.map((option) => (
                          <option
                            key={option.color}
                            value={option.color}
                            disabled={
                              taken.has(targetKey(area.textureId, option.color)) &&
                              choices[area.areaId] !== option.color
                            }
                          >
                            {option.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <p role="status" className={styles.recheck}>
        {rechecking ? t('form.impact.rechecking') : ''}
      </p>
      {recheckFailed ? <Notification tone="warning" title={t('form.impact.recheckFailed')} /> : null}
      {textureRemoved ? <p>{t('form.impact.textureIds')}</p> : null}
      {quizzes.length > 0 ? <p>{t('form.impact.after')}</p> : null}
    </LazyDialog>
  );
}
