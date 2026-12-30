import type { RefObject } from 'react';
import { useTranslation } from '@mish/i18n';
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
            <ul className={styles.dialogList}>
              {findings.slice(0, 5).map((f) => (
                <li key={`${f.pointer}-${f.code}-${findingText(t, f)}`}>
                  {/* A link for where it leads: to the field, without an address of its own. */}
                  <a
                    className={styles.findingLink}
                    href={`#${f.pointer}`}
                    onClick={(event) => {
                      event.preventDefault();
                      onShow(f.pointer);
                    }}
                  >
                    {findingText(t, f)}
                  </a>
                </li>
              ))}
            </ul>
            {t('blocked.text')}
          </>
        ) : (
          otherwise
        )}
      </Notification>
    </div>
  );
}
