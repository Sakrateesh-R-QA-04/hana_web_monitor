/**
 * Supabase impl of the app_settings helpers.
 *
 * The Supabase backend doesn't actually have an `app_settings` table
 * (the feature lives in MSSQL). When the app runs against Supabase
 * we degrade to "always empty" — getSetting returns null, setSetting
 * throws. The dashboard pages render an "unavailable" banner in that
 * case.
 *
 * Keeping the file so the barrel pattern stays uniform.
 */
export type AppSettingName = "slack_webhook_url";

const NOT_AVAILABLE_MSG =
  "App settings are only available when USE_MSSQL=1 — the Supabase backend has no app_settings table.";

export async function getSetting(_name: AppSettingName): Promise<string | null> {
  return null;
}

export async function setSetting(
  _name: AppSettingName,
  _value: string | null
): Promise<void> {
  throw new Error(NOT_AVAILABLE_MSG);
}
