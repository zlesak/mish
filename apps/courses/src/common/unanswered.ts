import { isApiError } from '@mish/api-client';

/** No usable answer (lost, outage, timeout): the server may have done what was asked all the same. */
export const unanswered = (error: unknown) => !isApiError(error) || error.status >= 500 || error.status === 408;
