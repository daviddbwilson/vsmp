export const PAIR_WINDOW_MS = 600_000;

// paired.json: the device that last ran setup. `window` is the state.pairUntil it used up. Before any device
// has paired it holds a placeholder (nulls, window 0), which the phone's pair action creates.
export type Paired = { mac: string | null; at: number | null; window: number };
export const NOT_PAIRED: Paired = { mac: null, at: null, window: 0 };

// The device's ID header is stored and shown on the phone page. Not only MACs: any short plain token may pair.
const DEVICE_ID = /^[0-9A-Za-z:._-]{1,64}$/;

type SetupResponse = { status: number; body: object; paired?: Paired };
export const SETUP_CLOSED: SetupResponse = { status: 404, body: { status: 404 } };

// A window opened from the phone page lets one device run setup, then it is used up. With no paired.json at all
// it is closed: the setup path needs an existing object to make its write conditional.
export function pairingOpen(pairUntil: number | undefined, paired: Paired | null, now: number): boolean {
  return pairUntil !== undefined && now < pairUntil && paired !== null && paired.window !== pairUntil;
}

type SetupInput = { pairUntil: number | undefined; paired: Paired | null; now: number; id: string | null; token: string | undefined };

// What /api/setup answers. Every refusal looks the same, so a caller can't tell a closed window from a bad request.
// On success the caller must store `paired` before sending the body.
export function setupResponse({ pairUntil, paired, now, id, token }: SetupInput): SetupResponse {
  if (pairUntil === undefined || !pairingOpen(pairUntil, paired, now) || !id || !DEVICE_ID.test(id) || !token) {
    return SETUP_CLOSED;
  }
  return {
    status: 200,
    body: { status: 200, api_key: token, friendly_id: "VSMP", message: "VSMP" },
    paired: { mac: id, at: now, window: pairUntil },
  };
}
