import type { Env } from "../env.js";
import { hmacSha256, randomHumanCode } from "../auth/crypto.js";

export function createRecoveryCode(): string {
  const raw = randomHumanCode(20);
  return `ASR-${raw.match(/.{1,4}/gu)?.join("-") ?? raw}`;
}

export async function hashRecoveryCode(env: Pick<Env, "RECOVERY_CODE_PEPPER">, rawCode: string): Promise<string> {
  const normalized = rawCode.toUpperCase().replace(/[^A-Z0-9]/gu, "");
  return hmacSha256(env.RECOVERY_CODE_PEPPER, `recovery:${normalized}`);
}
