/**
 * The date fields of these ids that hold a date begun and not finished (#1070). The value of such a field is '', the
 * same as an untouched one, so only the input can tell; a form that took it for "no limit" would give more than asked.
 */
export const unfinishedDates = (ids: readonly string[]): HTMLInputElement[] =>
  ids.flatMap((id) => {
    const field = document.getElementById(id) as HTMLInputElement | null;
    return field?.validity.badInput ? [field] : [];
  });
