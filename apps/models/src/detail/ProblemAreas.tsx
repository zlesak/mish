import { useId } from 'react';
import { useGetModelProblemAreas } from '@mish/api-client/analytics';
import { useFormat, useTranslation } from '@mish/i18n';
import { Notification } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import { ScrollRegion } from '@mish/ui/scroll-region';
import { useProblemText } from '../common/problem';
import styles from './ProblemAreas.module.css';

/**
 * "Problémové oblasti" of a model (AN-5, ADR 0008 R75 point 2), for whoever manages the model: the areas of its textures
 * where students make the most mistakes, from the quizzes the model's owner owns (AN-028). A table first, sorted by the
 * share of mistakes as the API sends it; the colour is only a swatch beside its name and hex value, the bar only for the
 * eye (`aria-hidden`). A group trend, not an assessment of a student.
 */
export default function ProblemAreas({ modelId }: { modelId: string }) {
  const { t } = useTranslation('analytics');
  const format = useFormat();
  const problemText = useProblemText();
  const captionId = useId();
  const query = useGetModelProblemAreas(modelId, { query: { enabled: modelId !== '', retry: false } });
  const data = query.data;
  return (
    <section aria-labelledby="problem-areas-title" className={styles.panel}>
      <h2 id="problem-areas-title" className={styles.title}>
        {t('areas.title')}
      </h2>
      <p className={styles.intro}>{t('areas.intro')}</p>
      {data ? (
        data.areas.length === 0 ? (
          <Notification tone="info" title={t('areas.empty.title')}>
            {t('areas.empty.text')}
          </Notification>
        ) : (
          <>
            <p className={styles.count}>{t('areas.quizzes', { count: data.quizCount })}</p>
            <ScrollRegion aria-labelledby={captionId}>
              <table className={styles.table}>
                <caption id={captionId} className={styles.caption}>
                  {t('areas.caption')}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">{t('areas.area')}</th>
                    <th scope="col" className={styles.number}>
                      {t('areas.answers')}
                    </th>
                    <th scope="col" className={styles.number}>
                      {t('areas.errors')}
                    </th>
                    <th scope="col">
                      <span className={styles.visuallyHidden}>{t('areas.chart')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.areas.map((area) => (
                    <tr key={area.color}>
                      <th scope="row">
                        <span className={styles.swatch} style={{ background: area.color }} aria-hidden="true" />
                        <span>{area.areaName ?? t('areas.unknownArea')}</span>{' '}
                        <span className={styles.hex}>{t('areas.color', { color: area.color })}</span>
                      </th>
                      <td className={styles.number}>{format.number(area.answerCount)}</td>
                      <td className={styles.number}>
                        {format.percentage(area.errorShare * 100, { maximumFractionDigits: 0 })}
                      </td>
                      <td className={styles.bar}>
                        <meter min={0} max={1} value={area.errorShare} aria-hidden="true" tabIndex={-1} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollRegion>
          </>
        )
      ) : query.isError ? (
        <Notification tone="danger" title={t('areas.error')}>
          {problemText(query.error)}
        </Notification>
      ) : (
        <Skeleton label={t('areas.loading')} rows={3} />
      )}
    </section>
  );
}
