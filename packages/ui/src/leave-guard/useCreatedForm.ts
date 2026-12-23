import { useState } from 'react';

/**
 * One form for "new" and for the edit page of what it has created: the address changes (`setCreated`, then a
 * navigation) and the form stays, with its text, focus and undo. Any other change of `id` starts another form, under
 * another `key`. `own` = the form of this page is the one that created `id`, until the page `release`s it (data of `id`
 * arrived).
 */
export function useCreatedForm(id: string | undefined) {
  const [created, setCreated] = useState<string>();
  const [form, setForm] = useState({ id, n: 0, own: false });
  if (form.id !== id) {
    const own = form.id === undefined && id === created;
    setForm({ id, n: own ? form.n : form.n + 1, own });
    setCreated(undefined);
  }
  return { key: `new-${form.n}`, own: form.own, setCreated, release: () => setForm((f) => ({ ...f, own: false })) };
}
