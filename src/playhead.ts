export type Schedule = { tz: string; days: number[]; start: string; end: string };

export type State = {
  filmId: string | null;
  anchorPos: number; // film seconds at anchorAt
  anchorAt: number; // epoch ms
  officeDays: number; // speed: the whole film takes this many scheduled days
  paused: boolean;
  framing: "c" | "f";
  dither: "s" | "d"; // s = server dither (PNG), d = device dither (raw JPEG)
  schedule: Schedule;
  wipeGen: number;
  positions?: Record<string, number>; // where each other film was left, in film seconds, by film id
  pairUntil?: number; // epoch ms; /api/setup is open until then, for one device (see pairing.ts)
};

export const DEFAULT_STATE: State = {
  filmId: null,
  anchorPos: 0,
  anchorAt: 0,
  officeDays: 13,
  paused: false,
  framing: "c",
  dither: "s",
  schedule: { tz: "America/Los_Angeles", days: [2, 3, 4], start: "09:00", end: "18:00" },
  wipeGen: 0,
};

export function validZone(tz: unknown): tz is string {
  if (typeof tz !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const DAY_MS = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(tz, f);
  }
  return f;
}

// Local wall-clock fields of an instant, packed as if they were UTC.
function localAsUtc(t: number, tz: string): number {
  const p: Record<string, number> = {};
  for (const { type, value } of formatter(tz).formatToParts(t)) p[type] = Number(value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

function offsetAt(t: number, tz: string): number {
  return localAsUtc(t, tz) - Math.floor(t / 1000) * 1000;
}

// The instant at which the wall clock in tz reads `local` (local fields packed as UTC).
function zonedToUtc(local: number, tz: string): number {
  // Two passes: the first guess uses the offset at the wrong instant and can land across a DST change.
  const guess = local - offsetAt(local, tz);
  const offset = offsetAt(guess, tz);
  return local - offset;
}

function minutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function windowSeconds(s: Schedule): number {
  return Math.max(0, minutes(s.end) - minutes(s.start)) * 60;
}

// Seconds of scheduled time between two instants. Each local day's window is converted to UTC with that
// day's own offset, so DST days count their real length.
export function scheduledSeconds(s: Schedule, from: number, to: number): number {
  if (to <= from || windowSeconds(s) === 0) return 0;
  const startMin = minutes(s.start);
  const endMin = minutes(s.end);
  const firstDay = Math.floor(localAsUtc(from, s.tz) / DAY_MS) * DAY_MS;
  const lastDay = Math.floor(localAsUtc(to, s.tz) / DAY_MS) * DAY_MS;
  let ms = 0;
  for (let day = firstDay; day <= lastDay; day += DAY_MS) {
    if (!s.days.includes(new Date(day).getUTCDay())) continue;
    const winStart = zonedToUtc(day + startMin * 60_000, s.tz);
    const winEnd = zonedToUtc(day + endMin * 60_000, s.tz);
    ms += Math.max(0, Math.min(to, winEnd) - Math.max(from, winStart));
  }
  return ms / 1000;
}

export function inWindow(s: Schedule, now: number): boolean {
  return scheduledSeconds(s, now, now + 1) > 0;
}

// Film seconds per scheduled second.
export function rate(duration: number, officeDays: number, s: Schedule): number {
  const w = windowSeconds(s);
  return w === 0 || officeDays <= 0 ? 0 : duration / (officeDays * w);
}

export function position(state: State, duration: number, now: number): number {
  // Skip the day walk when nothing can move: DEFAULT_STATE's anchorAt is 1970.
  const r = state.paused ? 0 : rate(duration, state.officeDays, state.schedule);
  const advance = r === 0 ? 0 : r * scheduledSeconds(state.schedule, state.anchorAt, now);
  return Math.min(Math.max(state.anchorPos + advance, 0), duration);
}

export function reanchor(state: State, duration: number, now: number): State {
  return { ...state, anchorPos: position(state, duration, now), anchorAt: now };
}

export function daysLeft(state: State, duration: number, now: number): number {
  return duration === 0 ? 0 : (state.officeDays * (duration - position(state, duration, now))) / duration;
}

// The instant at which the film reaches its end if nothing changes, or null if it never will as things stand
// (paused, no film, already at the end, no scheduled time) or not within 400 days.
export function finishAt(state: State, duration: number, now: number): number | null {
  const s = state.schedule;
  const r = state.paused ? 0 : rate(duration, state.officeDays, s);
  if (!state.filmId || duration <= 0 || r === 0) return null;
  let left = ((duration - position(state, duration, now)) / r) * 1000; // scheduled ms still to play
  if (left <= 0) return null;
  const startMin = minutes(s.start);
  const endMin = minutes(s.end);
  const firstDay = Math.floor(localAsUtc(now, s.tz) / DAY_MS) * DAY_MS;
  for (let day = firstDay; day <= firstDay + 400 * DAY_MS; day += DAY_MS) {
    if (!s.days.includes(new Date(day).getUTCDay())) continue;
    const from = Math.max(now, zonedToUtc(day + startMin * 60_000, s.tz));
    const open = Math.max(0, zonedToUtc(day + endMin * 60_000, s.tz) - from);
    if (left <= open) return Math.round(from + left);
    left -= open;
  }
  return null;
}
