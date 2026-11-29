// MOD-016: the models of a chapter for a picker, one per model id; the main one is the model under the key `main`.
export function modelsForSelect(
  byKey: Readonly<Record<string, string | null | undefined>>,
): { readonly id: string; readonly mainItem: boolean }[] {
  const out: { id: string; mainItem: boolean }[] = [];
  const main = byKey['main'];
  if (typeof main === 'string' && main !== '') out.push({ id: main, mainItem: true });
  for (const [key, id] of Object.entries(byKey)) {
    if (key === 'main' || typeof id !== 'string' || id === '' || out.some((m) => m.id === id)) continue;
    out.push({ id, mainItem: false });
  }
  return out;
}
