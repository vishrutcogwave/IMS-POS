// Search displayed fields, including the contents of line-item lists.
export function matchesReport(query: string, ...values: unknown[]): boolean {
  const normalize = (value: string) => value.toLowerCase().replaceAll('_', ' ').replace(/(\d),(?=\d)/g, '$1').replace(/₹\s*/g, '').trim();
  const term = normalize(query);
  function matches(value: unknown): boolean {
    if (value == null) return false;
    if (typeof value === 'object') return Object.entries(value)
      .some(([key, part]) => !/(^id$|_id$|Id$)/.test(key) && matches(part));
    return normalize(String(value)).includes(term);
  }
  return !term || values.some(matches);
}

// Keep individual requests bounded while including matches beyond the first API page.
export async function reportPages<T extends { id: string }>(
  load: (offset: number) => Promise<T[]>, size: number, stop?: (last: T) => boolean,
): Promise<T[]> {
  const rows = new Map<string, T>();
  for (let offset = 0; ; offset += size) {
    const batch = await load(offset);
    const before = rows.size;
    for (const row of batch) rows.set(row.id, row);
    if (batch.length < size || stop?.(batch[batch.length - 1])) return [...rows.values()];
    if (rows.size === before) throw new Error('Could not load the next report page. Please refresh.');
  }
}
