export const PAIR_WINDOW_MS = 600_000;

// paired.json: the device that last ran setup. `window` is the state.pairUntil it used up.
export type Paired = { mac: string; at: number; window: number };

// A window opened from the phone page lets one device run setup, then it is used up.
export function pairingOpen(pairUntil: number | undefined, paired: Paired | null, now: number): boolean {
  return pairUntil !== undefined && now < pairUntil && paired?.window !== pairUntil;
}

type SetupInput = { pairUntil: number | undefined; paired: Paired | null; now: number; id: string | null; token: string | undefined };

// What /api/setup answers. Every refusal looks the same, so a caller can't tell a closed window from a bad request.
// On success the caller must store `paired` before sending the body.
export function setupResponse({ pairUntil, paired, now, id, token }: SetupInput): { status: number; body: object; paired?: Paired } {
  if (pairUntil === undefined || !pairingOpen(pairUntil, paired, now) || !id || !token) {
    return { status: 404, body: { status: 404 } };
  }
  return {
    status: 200,
    body: { status: 200, api_key: token, friendly_id: "VSMP", message: "VSMP" },
    paired: { mac: id, at: now, window: pairUntil },
  };
}
