import type { RefObject } from 'react';
import { useTranslation } from '@mish/i18n';
import { FindingList } from '@mish/ui/check-panel';
import { Notification } from '@mish/ui/notification';
import type { EditorFinding } from './check';
import { findingText } from './findingText';
import type { Intent } from './saveState';
import styles from './Editor.module.css';

export interface BlockedNoticeProps {
  noticeRef: RefObject<HTMLDivElement | null>;
  intent: Intent;
  findings: readonly EditorFinding[];
  /** What is said when no finding does: the server's refusal. */
  otherwise: string;
  onShow: (pointer: string) => void;
}

/** What keeps the quiz from being saved or published, in the action bar. */
export function BlockedNotice({ noticeRef, intent, findings, otherwise, onShow }: BlockedNoticeProps) {
  const { t } = useTranslation('quiz-editor');
  return (
    <div ref={noticeRef} tabIndex={-1} className={styles.blockedNotice}>
      <Notification tone="danger" title={intent === 'publish' ? t('blocked.titlePublish') : t('blocked.titleSave')}>
        {findings.length > 0 ? (
          <>
            <FindingList
              items={findings.slice(0, 5).map((f) => ({
                id: `${f.pointer}-${f.code}-${findingText(t, f)}`,
                severity: 'error',
                text: findingText(t, f),
                // A link for where it leads: to the field, without an address of its own.
                link: {
                  label: '',
                  href: `#${f.pointer}`,
                  onPress: (event) => {
                    event?.preventDefault();
                    onShow(f.pointer);
                  },
                },
              }))}
            />
            {t('blocked.text')}
          </>
        ) : (
          otherwise
        )}
      </Notification>
    </div>
  );
}
