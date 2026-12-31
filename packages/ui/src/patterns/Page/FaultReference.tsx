import { useState } from 'react';
import { Copy } from 'lucide-react';
import { useTranslation } from '@mish/i18n';
import styles from './ErrorLayout.module.css';

/** A request the API's log holds (X-Request-Id = Problem `instance` = `trace.id`). */
export interface Fault {
  /** What a person reads out: the first eight characters of the request id, which the log can be searched by. */
  readonly code: string;
  readonly requestId: string;
  readonly status: number;
}

const REQUEST_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4,12}){0,4}$/i;

/**
 * The fault of an API error, when the administrator can find it: the API answered it with its request id. The
 * gateway's own answers (429, 502, 504) carry none, and an ended session (401) or a rate limit is no fault.
 */
export function faultOf(error: unknown): Fault | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { instance, status } = error as { instance?: unknown; status?: unknown };
  if (typeof status !== 'number' || status < 400 || status === 401 || status === 429) return undefined;
  if (typeof instance !== 'string' || !REQUEST_ID.test(instance)) return undefined;
  const short = instance.slice(0, 8).toUpperCase();
  return { code: `${short.slice(0, 4)}-${short.slice(4)}`, requestId: instance, status };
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
    const told = ![400, 403, 404, 410].includes(fault.status);
    // Without the query and the fragment: they may hold what a person typed or a join code.
    const report = [
      labels.report,
      `${labels.code}: ${fault.code}`,
      `${labels.request}: ${fault.requestId}`,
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

/** The strip for a failed request; nothing when its error names no request the log holds. */
export function FaultReference({ error }: { error: unknown }) {
  const fault = faultOf(error);
  return fault ? <Translated key={fault.requestId} fault={fault} /> : null;
}
