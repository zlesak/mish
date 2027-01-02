import { useId, useState } from 'react';
import { passPoints, QUIZ_LIMITS } from '@mish/quiz-core';
import { useFormat, useTranslation } from '@mish/i18n';
import { Checkbox } from '@mish/ui/checkbox';
import { DateField } from '@mish/ui/date-field';
import { Notification } from '@mish/ui/notification';
import { TextField } from '@mish/ui/text-field';
import { DUE_TIME_DEFAULT, dueInstant, totalPoints, type Draft } from './draft';
import { ChapterField, type ChapterChoice } from './ChapterField';
import { BASICS, Field, NUMBER_INPUT_MAX, TextArea } from './fields';
import styles from './Editor.module.css';

export interface BasicsPanelProps {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  /** Finding sentences by pointer (shown after a refused save). */
  messages: ReadonlyMap<string, string>;
  /** The linked chapter with its name; null = none. */
  chapter: ChapterChoice | null;
  onChapter: (chapter: ChapterChoice | null) => void;
  chaptersFailed: boolean;
  /** The chapter the stored quiz is joined to. */
  joinedChapter?: ChapterChoice | undefined;
  /** The limit of the stored quiz; absent while a new one is written. */
  stored?: { passPercent: string } | undefined;
}

/** The date of the quiz (QZ-093): off until ticked, then a day, a time and whether it closes the quiz. */
function DueFields({
  draft,
  onChange,
  error,
}: Pick<BasicsPanelProps, 'draft' | 'onChange'> & { error: string | undefined }) {
  const { t } = useTranslation('quiz-editor');
  // Read once per render of the form: the note does not have to appear the very minute the date passes.
  const [now] = useState(Date.now);
  const instant = draft.due ? dueInstant(draft.dueDay, draft.dueTime) : '';
  const past = instant !== '' && Date.parse(instant) < now;
  // The finding is of the date as a whole: it is said at the time only when the day alone is one.
  const atTime = instant === '' && dueInstant(draft.dueDay, DUE_TIME_DEFAULT) !== '';
  const dayError = !atTime && error ? { errorMessage: error } : {};
  const timeError = atTime && error ? { isInvalid: true, errorMessage: error } : {};
  return (
    <fieldset className={styles.fieldset}>
      <legend className={styles.legend}>{t('basics.due.legend')}</legend>
      <Checkbox
        label={t('basics.due.label')}
        description={t('basics.due.hint')}
        checked={draft.due}
        onChange={(due) => onChange({ due })}
      />
      {draft.due ? (
        <div className={styles.grid2}>
          <Field pointer={atTime ? '/dueDay' : '/dueAt'}>
            <DateField
              label={t('basics.due.day')}
              value={draft.dueDay}
              isRequired
              {...dayError}
              onChange={(dueDay) => onChange({ dueDay })}
            />
          </Field>
          <Field pointer={atTime ? '/dueAt' : '/dueTime'}>
            <TextField
              type="time"
              label={t('basics.due.time')}
              value={draft.dueTime}
              isRequired
              {...timeError}
              onChange={(dueTime) => onChange({ dueTime })}
            />
          </Field>
        </div>
      ) : null}
      {past ? (
        <p className={styles.hint} role="status">
          {draft.closeAfterDue ? t('basics.due.pastClosing') : t('basics.due.past')}
        </p>
      ) : null}
      {draft.due ? (
        <Field pointer="/closeAfterDue">
          <Checkbox
            label={t('basics.due.close')}
            description={t('basics.due.closeHint')}
            checked={draft.closeAfterDue}
            onChange={(closeAfterDue) => onChange({ closeAfterDue })}
          />
        </Field>
      ) : null}
    </fieldset>
  );
}

/** "Název a nastavení" (board KvizEditor): name, description, time limit, attempts, chapter and the answers (R47). */
export function BasicsPanel(props: BasicsPanelProps) {
  const { draft, onChange, messages, chapter, onChapter, chaptersFailed, joinedChapter, stored } = props;
  const { t } = useTranslation('quiz-editor');
  const format = useFormat();
  const id = useId();
  const error = (pointer: string) => {
    const message = messages.get(pointer);
    return message ? { isInvalid: true, errorMessage: message } : {};
  };
  const nameError = error('/name');
  const timeLimitError = error('/timeLimit');
  const attemptsError = error('/maxAttempts');
  const passError = error('/passPercent');
  const points = totalPoints(draft);
  const typed = /^\d+$/.test(draft.passPercent.trim()) ? Number(draft.passPercent) : 0;
  const passHint =
    points > 0 && typed >= QUIZ_LIMITS.passPercentMin && typed <= QUIZ_LIMITS.passPercentMax
      ? t('basics.passPoints', { percent: format.percentage(typed), points: passPoints(points, typed), max: points })
      : t('basics.passPercentHint');
  return (
    <section className={styles.panel} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} tabIndex={-1} data-field={BASICS} className={styles.panelTitle}>
        {t('basics.title')}
      </h2>
      <div className={styles.grid2}>
        <Field pointer="/name">
          <TextField
            label={t('basics.name')}
            value={draft.name}
            maxLength={QUIZ_LIMITS.nameMax}
            isRequired
            onChange={(name) => onChange({ name })}
            {...nameError}
          />
        </Field>
        <TextArea
          pointer="/description"
          label={t('basics.description')}
          description={t('basics.descriptionHint')}
          value={draft.description}
          isRequired
          maxLength={QUIZ_LIMITS.descriptionMax}
          errorMessage={messages.get('/description')}
          onChange={(description) => onChange({ description })}
        />
      </div>
      <div className={styles.grid3}>
        <Field pointer="/timeLimit">
          <TextField
            label={t('basics.timeLimit')}
            description={t('basics.timeLimitHint')}
            value={draft.timeLimit}
            inputMode="numeric"
            maxLength={NUMBER_INPUT_MAX}
            onChange={(timeLimit) => onChange({ timeLimit })}
            {...timeLimitError}
          />
        </Field>
        <Field pointer="/maxAttempts">
          <TextField
            label={t('basics.maxAttempts')}
            description={t('basics.maxAttemptsHint')}
            value={draft.maxAttempts}
            inputMode="numeric"
            maxLength={NUMBER_INPUT_MAX}
            onChange={(maxAttempts) => onChange({ maxAttempts })}
            {...attemptsError}
          />
        </Field>
        <ChapterField
          chapter={chapter}
          joined={joinedChapter}
          errorMessage={messages.get('/chapterId')}
          onChange={onChapter}
        />
      </div>
      {chaptersFailed ? <Notification tone="warning" title={t('basics.chapterFailed')} /> : null}
      <div className={styles.grid2}>
        <Field pointer="/passPercent">
          <TextField
            label={t('basics.passPercent')}
            description={passHint}
            value={draft.passPercent}
            inputMode="numeric"
            maxLength={NUMBER_INPUT_MAX}
            onChange={(passPercent) => onChange({ passPercent })}
            {...passError}
          />
        </Field>
        {/* The page cannot know of attempts still being written, so the note is said with every change (ASM-075). */}
        {stored ? (
          <p className={styles.hint} role="status">
            {draft.passPercent !== stored.passPercent ? t('basics.passAttempts') : null}
          </p>
        ) : null}
      </div>
      <DueFields draft={draft} onChange={onChange} error={messages.get('/dueAt')} />
      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>{t('basics.show.legend')}</legend>
        <Field pointer="/showCorrectAnswers">
          <Checkbox
            label={t('basics.show.label')}
            description={t('basics.show.short')}
            checked={draft.showCorrectAnswers}
            onChange={(showCorrectAnswers) => onChange({ showCorrectAnswers })}
          />
        </Field>
        <details className={styles.more}>
          <summary>{t('basics.show.more')}</summary>
          <p className={styles.hint}>{t('basics.show.hint')}</p>
        </details>
      </fieldset>
    </section>
  );
}
