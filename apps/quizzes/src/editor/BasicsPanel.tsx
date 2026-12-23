import { useId } from 'react';
import { QUIZ_LIMITS } from '@mish/quiz-core';
import { useTranslation } from '@mish/i18n';
import { Checkbox } from '@mish/ui/checkbox';
import { Notification } from '@mish/ui/notification';
import { TextField } from '@mish/ui/text-field';
import type { Draft } from './draft';
import { Field, NativeSelect, NUMBER_INPUT_MAX, TextArea } from './fields';
import styles from './Editor.module.css';

const NO_CHAPTER = '__none__';

export interface BasicsPanelProps {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  /** Finding sentences by pointer (shown after a refused save). */
  messages: ReadonlyMap<string, string>;
  chapters: { id: string; name: string }[];
  chaptersFailed: boolean;
}

/** "Základní údaje" (board KvizEditor): name, description, time limit, attempts, chapter and the answers setting (R47). */
export function BasicsPanel({ draft, onChange, messages, chapters, chaptersFailed }: BasicsPanelProps) {
  const { t } = useTranslation('quiz-editor');
  const id = useId();
  const error = (pointer: string) => {
    const message = messages.get(pointer);
    return message ? { isInvalid: true, errorMessage: message } : {};
  };
  const nameError = error('/name');
  const timeLimitError = error('/timeLimit');
  const attemptsError = error('/maxAttempts');
  return (
    <section className={styles.panel} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className={styles.panelTitle}>
        {t('basics.title')}
      </h2>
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
      <div className={styles.grid2}>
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
      </div>
      <NativeSelect
        pointer="/chapterId"
        label={t('basics.chapter')}
        description={t('basics.chapterHint')}
        options={[
          { id: NO_CHAPTER, label: t('basics.chapterNone') },
          ...chapters.map((c) => ({ id: c.id, label: c.name })),
        ]}
        value={draft.chapterId ?? NO_CHAPTER}
        onChange={(id) => onChange({ chapterId: id === NO_CHAPTER ? null : id })}
        errorMessage={messages.get('/chapterId')}
      />
      {chaptersFailed ? <Notification tone="warning" title={t('basics.chapterFailed')} /> : null}
      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>{t('basics.show.legend')}</legend>
        <Field pointer="/showCorrectAnswers">
          <Checkbox
            label={t('basics.show.label')}
            description={t('basics.show.hint')}
            checked={draft.showCorrectAnswers}
            onChange={(showCorrectAnswers) => onChange({ showCorrectAnswers })}
          />
        </Field>
      </fieldset>
    </section>
  );
}
