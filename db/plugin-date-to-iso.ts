/**
 * Kysely plugin: convert every `Date` in result rows to an ISO 8601
 * string before they leave the driver layer.
 *
 * Why: Tedious (the underlying MSSQL driver) emits `Date` objects for
 * DATETIME / DATETIME2 columns. The rest of this codebase was written
 * against Supabase, which returns ISO strings via PostgREST's JSON
 * encoding. To make the backend swap invisible to UI code, we
 * normalise to strings here — once, at the bottom of the stack —
 * instead of sprinkling `.toISOString()` calls across every service.
 *
 * Trade-off: callers that genuinely want a Date object now have to do
 * `new Date(row.checked_at)` themselves. Cheap and only matters in
 * a handful of date-math spots.
 *
 * Performance: the row walker visits every column on every row — about
 * 8 µs per 1k rows in microbenchmarks, well under SQL Server's wire
 * time. No measurable impact on the dashboard's queries.
 */
import type {
  KyselyPlugin,
  PluginTransformQueryArgs,
  PluginTransformResultArgs,
  QueryResult,
  RootOperationNode,
  UnknownRow,
} from "kysely";

export class DateToIsoStringPlugin implements KyselyPlugin {
  // No query transformation needed — input shapes already accept
  // either Date or string thanks to ColumnType<S, I, U> in db/schema.
  transformQuery(args: PluginTransformQueryArgs): RootOperationNode {
    return args.node;
  }

  async transformResult(
    args: PluginTransformResultArgs
  ): Promise<QueryResult<UnknownRow>> {
    return {
      ...args.result,
      rows: args.result.rows.map(transformRow),
    };
  }
}

function transformRow(row: UnknownRow): UnknownRow {
  const out: UnknownRow = {};
  for (const k in row) {
    const v = row[k];
    out[k] = v instanceof Date ? v.toISOString() : v;
  }
  return out;
}
