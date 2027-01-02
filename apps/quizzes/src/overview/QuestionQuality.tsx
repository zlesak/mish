import { Fragment, useId, useState } from 'react';
import type { QuizResultsOverview, QuizResultsOverviewQuestionsItem } from '@mish/api-client/assessment';
import { useFormat, useTranslation } from '@mish/i18n';
import { ScrollRegion } from '@mish/ui/scroll-region';
import { EarlierMark, StrictMark } from './EarlierMark';
import { DETAIL_MIN_STUDENTS, DISCRIMINATION_MIN_STUDENTS, discriminationLevel, numbered } from './quality';
import styles from './Overview.module.css';

/** The text of a chosen option, as the students of this wording read it (ASM-080); undefined when not known. */
function optionText(question: QuizResultsOverviewQuestionsItem, itemId: string): string | undefined {
  return question.options?.find((o) => o.itemId === itemId)?.text;
}

/**
 * "Kvalita otázek" of the quiz overview (AN-5, ADR 0008 R75 point 1; AN-020…AN-024): per question the success, the
 * discrimination with a word for it, unanswered and time-ran-out, and on request the most common wrong answers and, for
 * a texture question, which areas students chose. Everything is computed by the API from the students' first attempts
 * and withheld there below 5 (details) and 10 (discrimination) students; this only says why a figure is missing. Tables
 * first, colour only beside its text, the bars `aria-hidden`. A trend of the group, never an assessment of a student.
 */
export default function QuestionQuality({ overview }: { overview: QuizResultsOverview }) {
  const { t } = useTranslation('quiz-results');
  const format = useFormat();
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const captionId = useId();
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const percent = (share: number) => format.percentage(share * 100, { maximumFractionDigits: 0 });
  // Absent when the question is in no student's first attempt (AN-024).
  const share = (value: number | undefined) => (value === undefined ? t('overview.quality.notEnough') : percent(value));
  const students = overview.studentCount;
  return (
    <section aria-labelledby="overview-quality" className={styles.section}>
      <h2 id="overview-quality" className={styles.h2}>
        {t('overview.quality.title')}
      </h2>
      <p className={styles.note}>{t('overview.quality.intro')}</p>
      <p className={styles.note}>{t('overview.quality.basis', { count: students })}</p>
      <p className={styles.note}>{t('overview.quality.levelHint')}</p>
      <ScrollRegion className={styles.tableBox} aria-labelledby={captionId}>
        {/* Narrow, a question is a block (CSS): the roles keep the table, the labels say the columns there. */}
        <table className={`${styles.table} ${styles.blocks}`} role="table">
          <caption id={captionId} className={styles.caption}>
            {t('overview.quality.caption')}
          </caption>
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">
                {t('overview.quality.question')}
              </th>
              <th role="columnheader" scope="col" className={styles.number}>
                {t('overview.quality.success')}
              </th>
              <th role="columnheader" scope="col">
                {t('overview.quality.discrimination')}
              </th>
              <th role="columnheader" scope="col" className={styles.number}>
                {t('overview.quality.unanswered')}
              </th>
              <th role="columnheader" scope="col" className={styles.number}>
                {t('overview.quality.timedOut')}
              </th>
              <th role="columnheader" scope="col">
                <span className={styles.visuallyHidden}>{t('overview.quality.details')}</span>
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {numbered(overview.questions).map(({ question, key, earlier, version }, index) => {
              const { number } = question;
              // Nothing to open where nobody met the wording in a first attempt, or the type has no detail.
              const detailed =
                question.firstCorrectShare !== undefined &&
                question.type !== 'MATCHING' &&
                question.type !== 'ORDERING';
              const isOpen = detailed && open.has(key);
              const panelId = `quality-detail-${index}`;
              const analysed = question.analysedStudents ?? students;
              // One name of an earlier wording for the row, its button and the captions of its details.
              const wording = !earlier
                ? undefined
                : version
                  ? t('overview.questions.earlierNumbered', { version })
                  : t('overview.questions.earlier');
              return (
                <Fragment key={key}>
                  <tr role="row">
                    <th role="rowheader" scope="row">
                      <span className={styles.questionNumber}>{number}.</span> {question.questionText}
                      {wording ? <EarlierMark name={wording} changed={question.changed} /> : null}
                      {question.requireDiacritics ? <StrictMark /> : null}
                    </th>
                    <td role="cell" className={styles.number}>
                      <span className={styles.cellLabel} aria-hidden="true">
                        {t('overview.quality.success')}
                      </span>
                      {share(question.firstCorrectShare)}
                    </td>
                    <td role="cell">
                      <span className={styles.cellLabel} aria-hidden="true">
                        {t('overview.quality.discrimination')}
                      </span>
                      {question.discrimination == null ? (
                        <span>
                          {analysed < DISCRIMINATION_MIN_STUDENTS
                            ? t('overview.quality.needsStudents', { count: DISCRIMINATION_MIN_STUDENTS })
                            : t('overview.quality.notEnough')}
                        </span>
                      ) : (
                        <span>
                          {format.number(question.discrimination, {
                            maximumFractionDigits: 2,
                            minimumFractionDigits: 2,
                          })}{' '}
                          ({levelWord(discriminationLevel(question.discrimination), t)})
                        </span>
                      )}
                    </td>
                    <td role="cell" className={styles.number}>
                      <span className={styles.cellLabel} aria-hidden="true">
                        {t('overview.quality.unanswered')}
                      </span>
                      {share(question.firstUnansweredShare)}
                    </td>
                    <td role="cell" className={styles.number}>
                      <span className={styles.cellLabel} aria-hidden="true">
                        {t('overview.quality.timedOut')}
                      </span>
                      {share(question.timedOutShare)}
                    </td>
                    <td role="cell">
                      {detailed ? (
                        <button
                          type="button"
                          className={styles.toggle}
                          aria-expanded={isOpen}
                          aria-controls={isOpen ? panelId : undefined}
                          aria-label={
                            wording
                              ? isOpen
                                ? t('overview.quality.collapseEarlier', { number, wording })
                                : t('overview.quality.expandEarlier', { number, wording })
                              : isOpen
                                ? t('overview.quality.collapse', { number })
                                : t('overview.quality.expand', { number })
                          }
                          onClick={() => toggle(key)}
                        >
                          {t('overview.quality.details')}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                  {isOpen ? (
                    <tr role="row" id={panelId}>
                      <td role="cell" colSpan={6} className={styles.detail}>
                        <QuestionDetail question={question} number={number} students={analysed} wording={wording} />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </ScrollRegion>
    </section>
  );
}

function levelWord(level: ReturnType<typeof discriminationLevel>, t: (key: string) => string): string {
  switch (level) {
    case 'good':
      return t('overview.quality.level.good');
    case 'fair':
      return t('overview.quality.level.fair');
    case 'weak':
      return t('overview.quality.level.weak');
    case 'negative':
      return t('overview.quality.level.negative');
  }
}

function QuestionDetail({
  question,
  number,
  students,
  wording,
}: {
  question: QuizResultsOverviewQuestionsItem;
  number: number;
  students: number;
  wording: string | undefined;
}) {
  const { t } = useTranslation('quiz-results');
  const format = useFormat();
  const tooFew = students < DETAIL_MIN_STUDENTS;
  const wrong = question.wrongAnswers ?? [];
  const confusion = question.areaConfusion;
  const peak = Math.max(1, ...(confusion ?? []).map((c) => c.count));
  return (
    <div className={styles.detailGrid}>
      {question.type === 'MATCHING' || question.type === 'ORDERING' || question.type === 'TEXTURE_CLICK' ? null : (
        <div>
          <h3 className={styles.h3}>{t('overview.quality.wrong.title')}</h3>
          {tooFew ? (
            <p className={styles.note}>{t('overview.quality.wrong.tooFew', { count: DETAIL_MIN_STUDENTS })}</p>
          ) : wrong.length === 0 ? (
            <p className={styles.note}>{t('overview.quality.wrong.none')}</p>
          ) : (
            <table className={styles.table}>
              <caption className={styles.caption}>
                {wording
                  ? t('overview.quality.wrong.captionEarlier', { number, wording })
                  : t('overview.quality.wrong.caption', { number })}
              </caption>
              <thead>
                <tr>
                  <th scope="col">{t('overview.quality.wrong.answer')}</th>
                  <th scope="col" className={styles.number}>
                    {t('overview.quality.wrong.count')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {wrong.map((w, i) => (
                  <tr key={`${w.kind}-${w.itemId ?? w.text ?? i}`}>
                    <th scope="row">
                      {w.kind === 'text'
                        ? t('overview.quality.wrong.text', { text: w.text ?? '' })
                        : optionText(question, w.itemId ?? '') !== undefined
                          ? t('overview.quality.wrong.item', { text: optionText(question, w.itemId ?? '') })
                          : t('overview.quality.wrong.itemUnknown', { id: (w.itemId ?? '').slice(-6) })}
                    </th>
                    <td className={styles.number}>{format.number(w.count)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      {confusion == null ? null : (
        <div>
          <h3 className={styles.h3}>{t('overview.quality.confusion.title')}</h3>
          {tooFew ? (
            <p className={styles.note}>{t('overview.quality.confusion.tooFew', { count: DETAIL_MIN_STUDENTS })}</p>
          ) : confusion.length === 0 ? (
            <p className={styles.note}>{t('overview.quality.confusion.none')}</p>
          ) : (
            <table className={styles.table}>
              <caption className={styles.caption}>
                {wording
                  ? t('overview.quality.confusion.captionEarlier', { number, wording })
                  : t('overview.quality.confusion.caption', { number })}
              </caption>
              <thead>
                <tr>
                  <th scope="col">{t('overview.quality.confusion.area')}</th>
                  <th scope="col" className={styles.number}>
                    {t('overview.quality.confusion.count')}
                  </th>
                  <th scope="col">
                    <span className={styles.visuallyHidden}>{t('overview.distribution.chart')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {confusion.map((c) => (
                  <tr key={c.chosenAreaId}>
                    <th scope="row">{c.areaName ?? t('overview.quality.confusion.unknownArea')}</th>
                    <td className={styles.number}>{format.number(c.count)}</td>
                    <td className={styles.bar}>
                      <meter min={0} max={peak} value={c.count} aria-hidden="true" tabIndex={-1} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
