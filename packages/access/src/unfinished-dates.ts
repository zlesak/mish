/**
 * The date fields of these ids that hold a date begun and not finished (#1070). The value of such a field is '', the
 * same as an untouched one, so only the input can tell; a form that took it for "no limit" would give more than asked.
 * A year not typed to the end is a whole date to Chromium ("202" is the year 0202): no year below 1000 is meant.
 */
export const unfinishedDates = (ids: readonly string[]): HTMLInputElement[] =>
  ids.flatMap((id) => {
    const field = document.getElementById(id) as HTMLInputElement | null;
    if (!field) return [];
    return field.validity.badInput || (field.value !== '' && field.value < '1000') ? [field] : [];
  });
