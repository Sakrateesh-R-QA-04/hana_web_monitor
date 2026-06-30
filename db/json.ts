/**
 * Helpers for working with JSON-stored-as-text columns.
 *
 * Postgres has native jsonb; SQL Server stores JSON as nvarchar(max)
 * with optional ISJSON() validation. So when the app reads a row, the
 * JSON column comes back as a string (e.g. '{"foo":"bar"}'), not an
 * object. These helpers parse on the way out and stringify on the way
 * in, with sensible fallbacks for nulls and already-parsed values.
 */

/**
 * Parse a JSON column from MSSQL. Accepts:
 *   * `null` / `undefined` → returns `fallback` (default null)
 *   * a string             → JSON.parse
 *   * an already-parsed object → returns as-is
 *
 * Bad JSON becomes the fallback (we don't crash the page on one
 * malformed row — log and move on).
 */
export function parseJson<T>(
  raw: unknown,
  fallback: T | null = null
): T | null {
  if (raw == null) return fallback;
  if (typeof raw !== "string") return raw as T;
  try {
    return JSON.parse(raw) as T;
  } catch (e) {
    console.warn("[db] failed to parse JSON column:", e);
    return fallback;
  }
}

/**
 * Stringify a value for insert/update into a JSON column.
 *   * `null` / `undefined` → null (lets the column stay NULL)
 *   * already a string     → trust it (caller may have done their own
 *                            validation; we don't double-encode)
 *   * everything else      → JSON.stringify
 */
export function stringifyJson(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}
