/**
 * What the audit log keeps of a record about people. The log can never be cleaned, and they may ask to be
 * forgotten, so it says which of these fields changed, not what they are.
 */
export function withoutDetails<T extends object>(record: T, hidden: readonly (keyof T)[], before?: T | null): object {
  const shown = Object.fromEntries(Object.entries(record).filter(([field]) => !hidden.includes(field as keyof T)));
  const changed = before ? hidden.filter((field) => record[field] !== before[field]) : [];
  return changed.length > 0 ? { ...shown, changed } : shown;
}
