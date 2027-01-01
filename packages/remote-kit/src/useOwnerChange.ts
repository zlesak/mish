import { useEffect, useRef, useState } from 'react';
import { failureOutcome, isApiError, MAX_USER_QUERY, shortenQuery, useAction } from '@mish/api-client';
import { useFurtherPages } from '@mish/api-client/further-pages';
import { getListUsersQueryOptions, useListUsers } from '@mish/api-client/users';

export type OwnerChangeStep = null | 'pick' | 'confirm';

/** Pages of 100 teachers the picker reads at most (#724). */
const TEACHER_PAGES = 5;

/** The 422 of an owner who is not a known teacher (`errors[].code`, common.yaml OwnerChange). */
export const isNotTeacher = (error: unknown): boolean =>
  isApiError(error) && error.status === 422 && !!error.errors?.some((e) => e.code === 'OWNER_NOT_TEACHER');

/** One try of the change: who was to be the owner, over which version, and what else the remote asked for. */
export interface OwnerTry<X> {
  ownerId: string;
  name: string;
  version: number;
  extra: X;
}

interface Owned {
  id?: string | null;
  version?: number | null;
  ownerId?: string | null;
}

export interface OwnerChangeOptions<T extends Owned, X> {
  /** As the page shows it. */
  object: T;
  isAdmin: boolean;
  read: (id: string) => Promise<T>;
  send: (id: string, asked: OwnerTry<X>) => Promise<T>;
  /**
   * Which of the tries whose owner and version are stored is the stored one; false = none. Without it the first. A
   * rejection means that it cannot be told.
   */
  storedTry?: (id: string, tries: OwnerTry<X>[]) => Promise<OwnerTry<X> | false>;
  /** The change is made; `stored` = the try found by reading back, after `asked` got no answer or was refused. */
  onDone: (asked: OwnerTry<X>, stored?: OwnerTry<X>) => void;
  /** The page may show an older one than there is (also when nothing could be read): the remote makes it read again. */
  onStale: () => void;
  /**
   * Read the page again also after a conflict that may be with a lost try when nothing can be read. An option, because
   * the chapters' reread unticks their co-author box, which has to stay for the next try.
   */
  staleOnUnreadConflict?: boolean;
  /** The steps start or are over: what the remote's dialog holds of its own goes back to the default. */
  onReset?: () => void;
  texts: { offline: string; unknown: string; conflict: string; earlier: (owner: string) => string };
}

/**
 * The workflow of "Změnit vlastníka" (#113): pick a teacher, confirm, send; a lost answer is read back and a conflict
 * is said, so that a next press goes over what there is (#679). The dialogs are `OwnerDialog`, their texts the remote's.
 */
export function useOwnerChange<T extends Owned, X = null>({
  object,
  isAdmin,
  read,
  send,
  storedTry,
  onDone,
  onStale,
  staleOnUnreadConflict = false,
  onReset,
  texts,
}: OwnerChangeOptions<T, X>) {
  const [step, setStep] = useState<OwnerChangeStep>(null);
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const change = useAction();
  const [error, setError] = useState<unknown>(null);
  /** #679: what is said when there is no answer about the change, or nothing could be sent. */
  const [unsure, setUnsure] = useState('');
  /**
   * What the tries without an answer asked for. All were sent over one version, so the server holds at most one of them,
   * whatever a later try is told or asks for.
   */
  const lostRef = useRef<OwnerTry<X>[]>([]);
  // Back on the button however the steps end: a picker reached by "Zpět" has nothing to give the keyboard back to.
  const stepBeforeRef = useRef<OwnerChangeStep>(null);
  useEffect(() => {
    if (step === null && stepBeforeRef.current) {
      const back = () => document.querySelector<HTMLElement>('[data-opens="owner"]')?.focus();
      back();
      // Once more a frame later when nothing took it: the dialog that closes may hold the focus until then.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) back();
      });
    }
    stepBeforeRef.current = step;
  }, [step]);
  /** As this workflow last read or changed it, while the page may show an older one: the next press goes from there. */
  const [seenLast, setSeenLast] = useState<T>();
  const now = seenLast && (seenLast.version ?? 1) > (object.version ?? 1) ? seenLast : object;

  useEffect(() => {
    // #415: listUsers `q` is at most 100 characters (a longer one is a 400); cut silently at a word, the box keeps all.
    const timer = setTimeout(() => setDebounced(shortenQuery(search, MAX_USER_QUERY).text), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const teacherParams = { role: 'teacher', size: 100, ...(debounced ? { q: debounced } : {}) } as const;
  const users = useListUsers(teacherParams, { query: { enabled: isAdmin && step === 'pick' } });
  // #724: the further pages too, so a teacher far down the list (the present owner) is there.
  const { elements: teachers, read: teachersRead } = useFurtherPages(
    users.data,
    (page) => getListUsersQueryOptions({ ...teacherParams, page }),
    { maxPages: TEACHER_PAGES, enabled: step === 'pick' },
  );
  // Offline the load waits for the connection: it is not under way.
  const offline = users.isPending && users.isPaused;
  const loading = users.isPending && !offline;
  /** Names of the teachers listed before the last search: a choice made among them stays chosen. */
  const namesRef = useRef(new Map<string, string>());

  const clear = () => {
    setPicked(null);
    setError(null);
    setUnsure('');
    onReset?.();
  };
  const close = () => {
    setStep(null);
    clear();
  };

  const attempt = async (picked: { id: string; name: string }, extra: X) => {
    setError(null);
    setUnsure('');
    // Offline before anything is sent: nothing reaches the server.
    if (!navigator.onLine) return setUnsure(texts.offline);
    // The page shows another version than the lost tries were sent over: they are over.
    if (lostRef.current[0] && lostRef.current[0].version !== (now.version ?? 1)) lostRef.current = [];
    const id = object.id ?? '';
    const asked: OwnerTry<X> = { ownerId: picked.id, name: picked.name, version: now.version ?? 1, extra };
    const done = (changed: T | undefined, stored?: OwnerTry<X>) => {
      setSeenLast(changed);
      lostRef.current = [];
      close();
      onDone(asked, stored);
    };
    let seen: T | undefined;
    const readAgain = async () => {
      // eslint-disable-next-line mish/no-dropped-rejection -- no answer leaves the outcome unknown, which is said below
      const found = seen ?? (await read(id).catch(() => undefined));
      if (found) setSeenLast(found);
      onStale();
      return found;
    };
    // Read back: which try is stored (its owner, one version on); undefined = it cannot be read.
    const readBack = async (tries: OwnerTry<X>[]) => {
      try {
        const found = await read(id);
        seen = found;
        const owned = tries.filter((o) => found.ownerId === o.ownerId && found.version === o.version + 1);
        return storedTry ? await storedTry(id, owned) : (owned[0] ?? false);
      } catch {
        return undefined; // It cannot be read.
      }
    };
    try {
      done(await send(id, asked));
    } catch (failure) {
      const unanswered = failureOutcome(failure) === 'unanswered';
      // A refusal of a later try may be of the version that a lost one has already moved.
      if (unanswered) lostRef.current = [...lostRef.current, asked];
      const tries = lostRef.current;
      const found = tries.length > 0 ? await readBack(tries) : undefined;
      const conflict = isApiError(failure) && failure.status === 409;
      if (found) {
        if (found.ownerId === asked.ownerId) return done(seen, found);
        // An earlier try made somebody else the owner: that is read, and the next press goes on from there.
        lostRef.current = [];
        await readAgain();
        return setUnsure(texts.earlier(found.name));
      }
      // Without an answer, or a conflict that may be with a lost try itself and nothing can be read.
      if (unanswered || (tries.length > 0 && found === undefined && conflict)) {
        setUnsure(texts.unknown);
        if (staleOnUnreadConflict && !unanswered) onStale();
        return;
      }
      // Refused, and what is there is not what a lost try asked for: those are over.
      if (found === false) lostRef.current = [];
      // Somebody else's change.
      if (conflict && (await readAgain())) return setUnsure(texts.conflict);
      setError(failure);
    }
  };
  const confirm = (extra: X): Promise<void> => (picked ? change.run(() => attempt(picked, extra)) : Promise.resolve());

  return {
    step,
    /** As last read, here or by the page: the version the next try goes over. */
    now,
    picked,
    busy: change.pending !== null,
    error,
    unsure,
    open: () => {
      setSearch('');
      clear();
      setStep('pick');
    },
    /** From the confirmation back to the picker. */
    back: () => setStep('pick'),
    close,
    /** The picker is closed; after a choice the step is the confirmation already, which stays. */
    dismissPicker: () => setStep((current) => (current === 'pick' ? null : current)),
    choose: (ownerId: string) => {
      const name = teachers.find((u) => u.id === ownerId)?.name ?? namesRef.current.get(ownerId);
      // Only the present owner, chosen for the dialog, can be without a name (their page is not there): nothing changes
      // then, and no confirmation names an id (#724).
      if (name === undefined) return;
      setPicked({ id: ownerId, name });
      setUnsure('');
      setError(null);
      setStep('confirm');
    },
    searchFor: (value: string) => {
      for (const user of teachers) namesRef.current.set(user.id, user.name);
      setSearch(value);
    },
    /** Whether the name of this teacher is known, so that the choice can be confirmed. */
    isNamed: (ownerId: string) => teachers.some((u) => u.id === ownerId) || namesRef.current.has(ownerId),
    users,
    /** No answer for this search yet, and the connection does not hold it up; also true while nothing is asked. */
    loading,
    /** There is no first answer to wait for until the connection is back. */
    offline,
    items: teachers.map((user) => ({ id: user.id, label: user.name })),
    teachersRead,
    confirm,
  };
}
