import { useState } from 'react';
import { Copy } from 'lucide-react';
import { useTranslation } from '@mish/i18n';
import styles from './ErrorLayout.module.css';

/** A fault the administrator can find in a log. */
export interface Fault {
  /**
   * What a person reads out: the first eight characters of the request id, or the code the application made and sent
   * with its report of the fault.
   */
  readonly code: string;
  /** X-Request-Id = Problem `instance`: the API's `trace.id`, or the gateway's `request_id` of its own answer. */
  readonly requestId?: string;
  readonly status?: number;
}

// A UUID (the API's), or 32 hex digits (nginx's).
const REQUEST_ID = /^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4,12}){0,4})$/i;

/** The request of a failed call; an ended session (401) is no fault. */
function requestOf(error: unknown): Fault | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { instance, status } = error as { instance?: unknown; status?: unknown };
  if (typeof status !== 'number' || status < 400 || status === 401) return undefined;
  if (typeof instance !== 'string' || !REQUEST_ID.test(instance)) return undefined;
  const short = instance.slice(0, 8).toUpperCase();
  return { code: `${short.slice(0, 4)}-${short.slice(4)}`, requestId: instance, status };
}

/** The request of the failed call, else the `code` the application made for a fault without one. */
export function faultOf(error: unknown, code?: string): Fault | undefined {
  return requestOf(error) ?? (code === undefined ? undefined : { code });
}

export interface FaultLabels {
  readonly code: string;
  readonly hint: string;
  readonly copy: string;
  readonly copied: string;
  readonly copyFailed: string;
  /** First line and field names of the copied text. */
  readonly report: string;
  readonly request: string;
  readonly answer: string;
  readonly time: string;
  readonly address: string;
}

/** The strip with the code of the fault and the button that copies what the administrator needs. */
export function FaultStrip({ fault, labels }: { fault: Fault; labels: FaultLabels }) {
  const [time] = useState(() => new Date().toISOString());
  const [said, setSaid] = useState('');
  const copy = async () => {
    // Content that does not exist and content this person may not open answer differently; what is copied does not
    // (D7), the log has the state.
    const told = fault.status !== undefined && ![400, 403, 404, 410].includes(fault.status);
    // Without the query and the fragment: they may hold what a person typed or a join code.
    const report = [
      labels.report,
      `${labels.code}: ${fault.code}`,
      ...(fault.requestId ? [`${labels.request}: ${fault.requestId}`] : []),
      ...(told ? [`${labels.answer}: ${fault.status}`] : []),
      `${labels.time}: ${time}`,
      `${labels.address}: ${window.location.origin}${window.location.pathname}`,
    ].join('\n');
    setSaid('');
    try {
      await navigator.clipboard.writeText(report);
      setSaid(labels.copied);
    } catch (error) {
      console.warn('[@mish/ui] the fault was not copied', (error as Error | undefined)?.name);
      setSaid(labels.copyFailed);
    }
  };
  return (
    <div className={styles.reference}>
      <p className={styles.fault}>
        <span>{labels.code}:</span> <code className={styles.code}>{fault.code}</code>
      </p>
      <button type="button" className={styles.copy} onClick={() => void copy()}>
        <Copy className={styles.copyIcon} aria-hidden="true" focusable="false" />
        {labels.copy}
      </button>
      <p className={styles.hint}>{labels.hint}</p>
      <p className={styles.said} role="status">
        {said}
      </p>
    </div>
  );
}

function Translated({ fault }: { fault: Fault }) {
  const { t } = useTranslation('common');
  return (
    <FaultStrip
      fault={fault}
      labels={{
        code: t('fault.code'),
        hint: t('fault.hint'),
        copy: t('fault.copy'),
        copied: t('fault.copied'),
        copyFailed: t('fault.copyFailed'),
        report: t('fault.report'),
        request: t('fault.request'),
        answer: t('fault.answer'),
        time: t('fault.time'),
        address: t('fault.address'),
      }}
    />
  );
}

/** The strip of a fault; nothing when there is neither a request nor a code to find it by. */
export function FaultReference({ error, code }: { error: unknown; code?: string | undefined }) {
  const fault = faultOf(error, code);
  return fault ? <Translated key={fault.requestId ?? fault.code} fault={fault} /> : null;
}
