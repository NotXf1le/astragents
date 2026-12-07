export type UserStatus = "ACTIVE" | "BLOCKED" | "DELETED";
export type IdentityProvider = "CHATGPT_SITES" | "MANAGED_AUTH";
export type IdentityStatus = "ACTIVE" | "REVOKED" | "DELETED";

export interface UserRow {
  id: string;
  status: UserStatus;
  username: string | null;
  username_normalized: string | null;
  username_changed_at: number | null;
  display_name: string | null;
  palette_json: string | null;
  calibration_score: number;
  completed_count: number;
  consensus_contribution_count: number;
  row_version: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
}

export interface AuthIdentityRow {
  id: string;
  user_id: string;
  provider: IdentityProvider;
  subject_hash: string;
  status: IdentityStatus;
  created_at: number;
  last_seen_at: number;
  revoked_at: number | null;
}

export interface PublicUser {
  id: string;
  username: string;
  displayName: string;
  palette: [string, string, string];
  status: UserStatus;
  calibrationScore: number;
  completedCount: number;
  consensusContributionCount: number;
  createdAt: string;
}

export function toPublicUser(row: UserRow): PublicUser {
  if (!row.username) {
    throw new Error(`User ${row.id} has no public username`);
  }

  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name ?? row.username,
    palette: parseProfilePalette(row.palette_json),
    status: row.status,
    calibrationScore: row.calibration_score,
    completedCount: row.completed_count,
    consensusContributionCount: row.consensus_contribution_count,
    createdAt: new Date(row.created_at * 1000).toISOString(),
  };
}

const DEFAULT_PROFILE_PALETTE: [string, string, string] = ["#ff765c", "#7148db", "#ffd85f"];

function parseProfilePalette(value: string | null | undefined): [string, string, string] {
  if (!value) return [...DEFAULT_PROFILE_PALETTE];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.length === 3) {
      const [first, second, third] = parsed;
      if (isProfileColor(first) && isProfileColor(second) && isProfileColor(third)) {
        return [first, second, third];
      }
    }
  } catch {
    // Historical rows without a valid optional profile retain a deterministic safe default.
  }
  return [...DEFAULT_PROFILE_PALETTE];
}

function isProfileColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/u.test(value);
}
