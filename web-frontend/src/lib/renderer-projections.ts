import type { BrowserProfile } from '../app-contracts';

export type TaskViewState = 'disconnected' | 'unavailable' | 'ready' | 'running' | 'stopped' | 'done';
export type PublicResultLabel = 'LIKELY ARTIFACT' | 'KNOWN OBJECT' | 'WATCH' | 'FOLLOW-UP CANDIDATE';

export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  if (/<(?:!doctype|html|style|svg)\b|content-type\s*[:=]\s*text\/html/i.test(raw)) {
    return 'Astragents returned an unreadable error response.';
  }
  if (/Astragents Site profile|LEGAL_ACCEPTANCE_(?:REQUIRED|STALE)/i.test(raw)) {
    return 'Open your Astragents profile in the browser and accept the current terms before continuing.';
  }
  if (
    /\bCloud\b.*(?:response|binding|identifier|cursor|assignment|artifact|submission).*\binvalid\b/i.test(raw)
    || /\bCloud returned invalid JSON\b/i.test(raw)
  ) {
    return 'Astragents returned an invalid response. Research is paused.';
  }
  const normalized = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return 'Something went wrong.';
  return normalized.length <= 220 ? normalized : `${normalized.slice(0, 217)}...`;
}

export function toBrowserProfile(profile: { name: string; handle: string; palette: readonly string[] }): BrowserProfile {
  if (profile.palette.length !== 3) throw new Error('An Astragents profile requires exactly three palette colors.');
  return {
    name: profile.name,
    handle: profile.handle,
    palette: [profile.palette[0], profile.palette[1], profile.palette[2]],
  };
}
