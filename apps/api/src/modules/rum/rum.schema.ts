import {
  errorType,
  FAULT_CODE,
  isRelease,
  isRouteTemplate,
  MAX_ROUTE_LENGTH,
  RUM_REMOTES,
  scrubMessage,
} from '@mish/rum/privacy';
import { z } from 'zod';
import { RUM_MAX_EVENTS } from './options';

/**
 * docs/api/rum.yaml `RumBatch`, strict (T-B1-06, FE-07): an unknown field (`sub`, `email`, `url`, …) rejects the whole
 * batch with 400 and nothing is written (in the batch and in every event). Logged fields have closed formats (F4):
 * release version and route template are refused otherwise, the error class becomes `Other`; the error text, the one
 * free-text field, is scrubbed again here, because the endpoint takes requests from anyone.
 */
const vital = z.strictObject({
  type: z.literal('vital'),
  name: z.enum(['LCP', 'INP', 'CLS', 'FCP', 'TTFB']),
  value: z.number().min(0).max(600_000),
  rating: z.enum(['good', 'needs-improvement', 'poor']),
});

const error = z.strictObject({
  type: z.literal('error'),
  source: z.enum(['error', 'unhandledrejection', 'boundary']),
  // Closed format (F4): a plain identifier or `Other`; the sent text never reaches the log.
  name: z.string().max(100).transform(errorType),
  message: z.string().max(500).transform(scrubMessage).optional(),
  // #993: the code the page showed; a browser that does not send one is taken as before.
  fault: z.string().regex(FAULT_CODE).optional(),
});

export const rumBatchSchema = z.strictObject({
  release: z.string().max(40).refine(isRelease, 'not a release version'),
  route: z.string().max(MAX_ROUTE_LENGTH).refine(isRouteTemplate, 'not a route template'),
  // Closed set (round 3): the shell, the Module Federation remotes, or `Other` from the collector; else 400.
  remote: z.enum([...RUM_REMOTES, 'Other']).optional(),
  events: z
    .array(z.discriminatedUnion('type', [vital, error]))
    .min(1)
    .max(RUM_MAX_EVENTS),
});

export type RumBatch = z.output<typeof rumBatchSchema>;
