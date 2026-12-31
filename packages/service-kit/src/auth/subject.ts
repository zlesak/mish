import { z } from 'zod';

/**
 * The longest subject (`sub`) of a person: OIDC Core §2 allows 255 characters. The one limit of sign-in, of every input
 * that names a person, of the events and of the contracts in docs/api (#951).
 */
export const SUBJECT_MAX_LENGTH = 255;

/** A subject in an input or an event. */
export const subjectSchema = z.string().min(1).max(SUBJECT_MAX_LENGTH);
