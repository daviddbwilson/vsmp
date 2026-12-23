import { PAIR_WINDOW_MS } from "./pairing";
import { reanchor, validZone, type State } from "./playhead";

export type Action =
  | { action: "play" }
  | { action: "pause" }
  | { action: "jump"; seconds: number }
  | { action: "speed"; officeDays: number }
  | { action: "film"; id: string }
  | { action: "restart" }
  | { action: "framing"; framing: "c" | "f" }
  | { action: "dither"; dither: "s" | "d" }
  | { action: "schedule"; days: number[]; start: string; end: string; tz?: string }
  | { action: "wipe" }
  | { action: "pair" };

export const FILM_ID_PATTERN = "[a-z0-9]{6}";
export const FILM_ID = new RegExp(`^${FILM_ID_PATTERN}$`);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

// Returns the action, or an error message for a 400.
export function parseAction(b: any): Action | string {
  switch (b?.action) {
    case "play":
    case "pause":
    case "wipe":
    case "restart":
    case "pair":
      return { action: b.action };
    case "jump":
      return Number.isFinite(b.seconds) ? { action: "jump", seconds: b.seconds } : "seconds must be a number";
    case "speed":
      return Number.isFinite(b.officeDays) && b.officeDays > 0 && b.officeDays <= 1000
        ? { action: "speed", officeDays: b.officeDays }
        : "officeDays must be in (0, 1000]";
    case "film":
      return typeof b.id === "string" && FILM_ID.test(b.id) ? { action: "film", id: b.id } : "bad film id";
    case "framing":
      return b.framing === "c" || b.framing === "f" ? { action: "framing", framing: b.framing } : "framing is c or f";
    case "dither":
      return b.dither === "s" || b.dither === "d" ? { action: "dither", dither: b.dither } : "dither is s or d";
    case "schedule": {
      const days = Array.isArray(b.days) ? [...new Set<number>(b.days)].sort((x, y) => x - y) : [];
      // No days at all is allowed: it is how the film is stopped for a while.
      if (!Array.isArray(b.days) || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) {
        return "days are integers 0–6";
      }
      const { start, end } = b;
      if (typeof start !== "string" || typeof end !== "string" || !HHMM.test(start) || !HHMM.test(end) || start >= end) {
        return "start/end are HH:MM, start < end";
      }
      if (b.tz !== undefined && !validZone(b.tz)) return "tz is an IANA time zone name";
      return { action: "schedule", days, start, end, ...(b.tz ? { tz: b.tz } : {}) };
    }
    default:
      return "unknown action";
  }
}

// Re-anchor under the old state, then change one thing. `duration` is the current film's, in seconds.
export function reduce(state: State, a: Action, duration: number, now: number): State {
  const s = reanchor(state, duration, now);
  switch (a.action) {
    case "play":
      return { ...s, paused: false };
    case "pause":
      return { ...s, paused: true };
    case "jump":
      return { ...s, anchorPos: Math.min(Math.max(s.anchorPos + a.seconds, 0), duration) };
    case "speed":
      return { ...s, officeDays: a.officeDays };
    case "film": {
      if (a.id === s.filmId) return s;
      // Remember where the current film was left, so switching back carries on from there. A finished film
      // is forgotten, so it starts again.
      const positions = { ...s.positions };
      if (s.filmId) {
        if (s.anchorPos < duration) positions[s.filmId] = s.anchorPos;
        else delete positions[s.filmId];
      }
      const anchorPos = positions[a.id] ?? 0;
      delete positions[a.id];
      return { ...s, filmId: a.id, anchorPos, positions };
    }
    case "restart":
      return { ...s, anchorPos: 0 };
    case "framing":
      return { ...s, framing: a.framing };
    case "dither":
      return { ...s, dither: a.dither };
    case "schedule":
      return { ...s, schedule: { ...s.schedule, days: a.days, start: a.start, end: a.end, ...(a.tz ? { tz: a.tz } : {}) } };
    case "wipe":
      return { ...s, wipeGen: s.wipeGen + 1 };
    case "pair":
      return { ...s, pairUntil: now + PAIR_WINDOW_MS };
  }
}
