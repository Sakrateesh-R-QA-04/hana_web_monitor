/**
 * MSSQL impl of the app_settings helpers — singleton key/value store
 * for application-wide config. See db/migrations/006_app_settings.sql.
 *
 * Reads are NOT cached: the table is tiny (one row per setting today)
 * and the access pattern is rare (per long-down tick, per test ping).
 * If we ever add hot-path settings, slap a 30-second cache here.
 */
import { sql } from "kysely";
import { db } from "@/db";
import { pgError } from "@/lib/utils";

export type { AppSettingName } from "./appSettings.supabase";
import type { AppSettingName } from "./appSettings.supabase";

export async function getSetting(name: AppSettingName): Promise<string | null> {
  try {
    const row = await db
      .selectFrom("hwm_app_settings")
      .select(["value"])
      .where("name", "=", name)
      .executeTakeFirst();
    if (!row) return null;
    const v = row.value;
    return v && v.trim() ? v : null;
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "appSettings.getSetting"
    );
  }
}

/**
 * Upsert. Pass `null` to clear the value (the row stays so the
 * `updated_at` history isn't lost).
 */
export async function setSetting(
  name: AppSettingName,
  value: string | null
): Promise<void> {
  // Normalise: empty/whitespace string === null
  const v = value && value.trim() ? value.trim() : null;

  try {
    const existing = await db
      .selectFrom("hwm_app_settings")
      .select(["name"])
      .where("name", "=", name)
      .executeTakeFirst();

    if (existing) {
      await db
        .updateTable("hwm_app_settings")
        .set({
          value: v,
          updated_at: sql`SYSUTCDATETIME()` as never,
        })
        .where("name", "=", name)
        .execute();
    } else {
      await db
        .insertInto("hwm_app_settings")
        .values({ name, value: v })
        .execute();
    }
  } catch (e) {
    throw pgError(
      e as { code?: string; message?: string },
      "appSettings.setSetting"
    );
  }
}
