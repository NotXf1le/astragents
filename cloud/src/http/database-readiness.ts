import type { Env } from "../env.js";

export const DATABASE_SCHEMA_VERSION = 36;

const REQUIRED_TABLES = [
  "users", "user_profiles", "auth_identities", "legal_acceptances",
  "artifacts", "source_receipts", "object_rounds", "object_round_order",
  "scientific_bundles", "protocol_releases", "web_research_jobs",
  "web_research_admissions", "web_research_credits", "web_research_vault",
  "web_research_credential_refs", "web_research_publication_intents",
  "web_candidate_refills", "web_candidate_signals", "web_candidate_probe_receipts",
  "web_research_qstash_receipts", "web_research_qstash_outbox", "web_mw_receipts",
] as const;

const REQUIRED_TRIGGERS = [
  "artifacts_no_delete", "source_receipts_no_update", "scientific_bundles_content_immutable",
  "web_research_starter", "web_research_admission_guard", "web_research_admission_commit",
  "web_research_admission_immutable", "web_research_admission_no_delete",
  "web_research_credits_no_update", "web_research_credits_no_delete",
  "web_research_unused_refund", "web_research_denied_refund",
  "web_research_credential_owner_guard", "web_research_credential_identity_immutable",
  "web_research_credential_no_reactivate", "web_research_erase_deleted_account_key",
  "web_research_qstash_receipt_immutable", "web_research_qstash_outbox_immutable",
  "web_mw_receipt_immutable", "web_candidate_admission_guard", "web_candidate_admitted",
  "web_candidate_round_reserved", "web_candidate_user_pending", "web_candidate_prefill_no_admission",
  "web_temporary_platform_cap", "retired_windows_posts_no_insert", "retired_windows_posts_no_republish",
] as const;

const REQUIRED_COLUMNS = {
  web_research_jobs: ["id","user_id","request_key","phase","snapshot","generation","revision","model_calls","max_model_calls","lease_owner","lease_until"],
  web_research_admissions: ["id","user_id","request_key","round_id","packet_id","packet_hash","funding","credential_id","model_provider"],
  web_research_credits: ["user_id","job_id","amount","kind"],
  web_candidate_refills: ["id","state","reserved_for_user_id","runner_id","lease_expires_at","request_key","funding","model_provider","prefill_only","resolved_at"],
  web_research_publication_intents: ["user_id","request_key","created_at","explicit_existing"],
} as const;

export const REQUIRED_SCHEMA_TABLE_COUNT = REQUIRED_TABLES.length;
export const REQUIRED_SCHEMA_TRIGGER_COUNT = REQUIRED_TRIGGERS.length;
export const REQUIRED_SCHEMA_COLUMN_COUNT = Object.values(REQUIRED_COLUMNS).reduce((total, columns) => total + columns.length, 0);

export async function databaseReadiness(db: Env["DB"]) {
  const names = (items: readonly string[]) => items.map(() => "?").join(",");
  const [tables, triggers, ...columnResults] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name IN (${names(REQUIRED_TABLES)})`).bind(...REQUIRED_TABLES).first<{count:number}>(),
    db.prepare(`SELECT COUNT(*) AS count FROM sqlite_master WHERE type='trigger' AND name IN (${names(REQUIRED_TRIGGERS)})`).bind(...REQUIRED_TRIGGERS).first<{count:number}>(),
    ...Object.entries(REQUIRED_COLUMNS).map(([table, columns]) =>
      db.prepare(`SELECT COUNT(*) AS count FROM pragma_table_info('${table}') WHERE name IN (${names(columns)})`).bind(...columns).first<{count:number}>()),
  ]);
  const readyTableCount = tables?.count ?? 0;
  const readyTriggerCount = triggers?.count ?? 0;
  const readyColumnCount = columnResults.reduce((total, row) => total + (row?.count ?? 0), 0);
  return {
    ready: readyTableCount === REQUIRED_SCHEMA_TABLE_COUNT && readyTriggerCount === REQUIRED_SCHEMA_TRIGGER_COUNT && readyColumnCount === REQUIRED_SCHEMA_COLUMN_COUNT,
    readyTableCount, readyTriggerCount, readyColumnCount,
  };
}
