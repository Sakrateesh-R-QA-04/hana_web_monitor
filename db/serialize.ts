/**
 * Tedious returns DATETIME / DATETIME2 columns as JS `Date` objects;
 * Supabase's PostgREST returns ISO 8601 strings. Every page and
 * service in the codebase was written against the string shape, so
 * the MSSQL service layer normalises Date → string before returning
 * rows to consumers.
 *
 * This way the backend swap (Supabase ↔ MSSQL) is invisible to UI code.
 *
 * Usage:
 *   const rows = await db.selectFrom("hwm_websites").selectAll().execute();
 *   return rows.map(serializeDates);
 *
 * Trade-off: callers that genuinely want Date objects need to call
 * `new Date(row.checked_at)` themselves. Cheap, and only matters in
 * a handful of places.
 */

/**
 * Walks one row, converting any Date values to ISO strings. Leaves
 * everything else untouched, including nested objects (we don't have
 * nested Dates anywhere — JSON columns are pre-stringified). Returns
 * a new object; the input is not mutated.
 */
export function serializeDates<T extends Record<string, unknown>>(
  row: T
): { [K in keyof T]: T[K] extends Date ? string : T[K] } {
  const out: Record<string, unknown> = {};
  for (const k in row) {
    const v = row[k];
    out[k] = v instanceof Date ? v.toISOString() : v;
  }
  return out as never;
}

/** Convenience wrapper for arrays — saves a `.map(serializeDates)` */
export function serializeDatesAll<T extends Record<string, unknown>>(
  rows: T[]
): { [K in keyof T]: T[K] extends Date ? string : T[K] }[] {
  return rows.map(serializeDates);
}
