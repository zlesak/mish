import type { RefObject } from 'react';
import { useTranslation } from '@mish/i18n';
import { FindingList, type CheckItem } from '@mish/ui/check-panel';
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
  /** Leads to the whole list, when the notice does not say all of it. */
  onShowAll: () => void;
}

/** How many sentences the notice says. */
const SAID = 5;

/** What keeps the quiz from being saved or published, in the action bar. */
export function BlockedNotice({ noticeRef, intent, findings, otherwise, onShow, onShowAll }: BlockedNoticeProps) {
  const { t } = useTranslation('quiz-editor');
  // A question with two empty options has one sentence to say.
  const sentences = new Map<string, EditorFinding>();
  for (const f of findings) {
    const text = findingText(t, f);
    if (!sentences.has(text)) sentences.set(text, f);
  }
  /** With an address a link, without one a button; none of them has a label of its own. */
  const item = (text: string, href: string | undefined, go: () => void): CheckItem => ({
    id: text,
    severity: 'error',
    text,
    link: {
      label: '',
      ...(href ? { href } : null),
      onPress: (event) => {
        event?.preventDefault();
        go();
      },
    },
  });
  const items = [...sentences].slice(0, SAID).map(([text, f]) => item(text, `#${f.pointer}`, () => onShow(f.pointer)));
  if (sentences.size > SAID)
    items.push(item(t('blocked.more', { count: sentences.size - SAID }), undefined, onShowAll));
  return (
    <div ref={noticeRef} tabIndex={-1} className={styles.blockedNotice}>
      <Notification tone="danger" title={intent === 'publish' ? t('blocked.titlePublish') : t('blocked.titleSave')}>
        {findings.length > 0 ? (
          <>
            <FindingList items={items} />
            {t('blocked.text')}
          </>
        ) : (
          otherwise
        )}
      </Notification>
    </div>
  );
}
