import { useState } from 'react';
import { useLocation } from 'react-router';

/** Longer than a chunk may take to fail (120 s). */
const SAVED_SAYS_MS = 5 * 60_000;

/**
 * A form's save led to the page shown (useLeaveGuard's `release`): a failure here must say that the changes were saved
 * (#716). Only for a while: the entry keeps its state, and a visit much later has nothing to say about that save.
 */
export function useJustSaved(): boolean {
  const savedAt = (useLocation().state as { savedAt?: number } | null)?.savedAt;
  const [now] = useState(Date.now);
  return savedAt !== undefined && now - savedAt < SAVED_SAYS_MS;
}
