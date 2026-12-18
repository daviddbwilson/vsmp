import { reanchor, validZone, type State } from "./playhead";

export type Action =
  | { action: "play" }
  | { action: "pause" }
  | { action: "jump"; seconds: number }
  | { action: "speed"; officeDays: number }
  | { action: "film"; id: string }
  | { action: "framing"; framing: "c" | "f" }
  | { action: "dither"; dither: "s" | "d" }
  | { action: "schedule"; days: number[]; start: string; end: string; tz?: string }
  | { action: "wipe" };

export const FILM_ID_PATTERN = "[a-z0-9]{6}";
export const FILM_ID = new RegExp(`^${FILM_ID_PATTERN}$`);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

// Returns the action, or an error message for a 400.
export function parseAction(b: any): Action | string {
  switch (b?.action) {
    case "play":
    case "pause":
    case "wipe":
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
      if (days.length === 0 || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) {
        return "days are one or more integers 0–6";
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
    case "film":
      return a.id === s.filmId ? s : { ...s, filmId: a.id, anchorPos: 0 };
    case "framing":
      return { ...s, framing: a.framing };
    case "dither":
      return { ...s, dither: a.dither };
    case "schedule":
      return { ...s, schedule: { ...s.schedule, days: a.days, start: a.start, end: a.end, ...(a.tz ? { tz: a.tz } : {}) } };
    case "wipe":
      return { ...s, wipeGen: s.wipeGen + 1 };
  }
}
