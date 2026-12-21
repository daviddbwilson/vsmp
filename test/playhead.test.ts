import { describe, expect, it } from "vitest";
import { reduce } from "../src/control";
import { DEFAULT_STATE, daysLeft, finishAt, inWindow, position, reanchor, scheduledSeconds, type State } from "../src/playhead";

const T = (iso: string) => Date.parse(iso);
const S = DEFAULT_STATE.schedule; // America/Los_Angeles, Tue–Thu 09:00–18:00
const sundays = (start: string, end: string) => ({ ...S, days: [0], start, end });

describe("scheduledSeconds", () => {
  it("Thu 17:00 -> Tue 10:00 counts Thu 17–18 and Tue 09–10", () => {
    expect(scheduledSeconds(S, T("2026-11-05T17:00:00-08:00"), T("2026-11-10T10:00:00-08:00"))).toBe(7200);
  });

  it("is zero outside the window and for reversed ranges", () => {
    expect(scheduledSeconds(S, T("2026-11-06T09:00:00-08:00"), T("2026-11-09T23:00:00-08:00"))).toBe(0);
    expect(scheduledSeconds(S, T("2026-11-10T12:00:00-08:00"), T("2026-11-10T11:00:00-08:00"))).toBe(0);
  });

  it("spring-forward day: 00:00–06:00 is 5 real hours, 09:00–18:00 is 9", () => {
    const day = [T("2026-03-08T00:00:00-08:00"), T("2026-03-09T00:00:00-07:00")] as const;
    expect(scheduledSeconds(sundays("00:00", "06:00"), ...day)).toBe(5 * 3600);
    expect(scheduledSeconds(sundays("09:00", "18:00"), ...day)).toBe(9 * 3600);
    expect(scheduledSeconds(sundays("09:00", "18:00"), T("2026-03-08T09:00:00-07:00"), T("2026-03-08T10:00:00-07:00"))).toBe(3600);
  });

  it("fall-back day: 00:00–06:00 is 7 real hours, 09:00–18:00 is 9", () => {
    const day = [T("2026-11-01T00:00:00-07:00"), T("2026-11-02T00:00:00-08:00")] as const;
    expect(scheduledSeconds(sundays("00:00", "06:00"), ...day)).toBe(7 * 3600);
    expect(scheduledSeconds(sundays("09:00", "18:00"), ...day)).toBe(9 * 3600);
    expect(scheduledSeconds(sundays("09:00", "18:00"), T("2026-11-01T09:00:00-08:00"), T("2026-11-01T10:00:00-08:00"))).toBe(3600);
  });

  it("uses each day's own offset across a DST change", () => {
    // Tue 3 Mar (PST) to Tue 10 Mar 09:30 PDT: three full days + 30 min
    expect(scheduledSeconds(S, T("2026-03-03T00:00:00-08:00"), T("2026-03-10T09:30:00-07:00"))).toBe(27 * 3600 + 1800);
  });
});

describe("inWindow", () => {
  it("follows local days and times", () => {
    expect(inWindow(S, T("2026-11-10T10:00:00-08:00"))).toBe(true);
    expect(inWindow(S, T("2026-11-10T08:59:59-08:00"))).toBe(false);
    expect(inWindow(S, T("2026-11-10T18:00:00-08:00"))).toBe(false);
    expect(inWindow(S, T("2026-11-06T10:00:00-08:00"))).toBe(false); // Friday
    expect(inWindow(S, T("2026-03-10T09:30:00-07:00"))).toBe(true); // 08:30 if the PST offset were used
  });
});

const film = 7200; // a two-hour film, in seconds
const anchored = (over: Partial<State> = {}): State => ({
  ...DEFAULT_STATE,
  filmId: "abc123",
  anchorAt: T("2026-11-10T09:00:00-08:00"),
  ...over,
});

describe("position", () => {
  it("advances so the film takes officeDays scheduled days", () => {
    const s = anchored();
    // 13 Tue–Thu days from 10 Nov: the 13th is Tue 8 Dec
    expect(position(s, film, T("2026-12-08T18:00:00-08:00"))).toBeCloseTo(film, 6);
    expect(position(s, film, T("2026-11-10T18:00:00-08:00"))).toBeCloseTo(film / 13, 6);
    expect(daysLeft(s, film, T("2026-11-10T18:00:00-08:00"))).toBeCloseTo(12, 6);
  });

  it("holds outside the window", () => {
    const s = anchored();
    const thuEnd = position(s, film, T("2026-11-12T18:00:00-08:00"));
    expect(position(s, film, T("2026-11-16T12:00:00-08:00"))).toBe(thuEnd);
  });

  it("does not move while paused", () => {
    const s = anchored({ paused: true, anchorPos: 1234 });
    expect(position(s, film, T("2026-11-26T12:00:00-08:00"))).toBe(1234);
  });

  it("clamps to [0, duration]", () => {
    expect(position(anchored({ anchorPos: 7000 }), film, T("2027-06-01T12:00:00-07:00"))).toBe(film);
    expect(position(anchored({ anchorPos: -50, paused: true }), film, T("2026-11-10T12:00:00-08:00"))).toBe(0);
  });
});

describe("re-anchoring keeps the frame", () => {
  const s = anchored();
  const now = T("2026-11-19T14:23:00-08:00");
  const before = position(s, film, now);

  it("reanchor alone", () => {
    expect(position(reanchor(s, film, now), film, now)).toBeCloseTo(before, 9);
  });
  it("schedule edit", () => {
    const next = reduce(s, { action: "schedule", days: [1, 5], start: "07:30", end: "12:00" }, film, now);
    expect(position(next, film, now)).toBeCloseTo(before, 9);
  });
  it("speed change", () => {
    const next = reduce(s, { action: "speed", officeDays: 39 }, film, now);
    expect(position(next, film, now)).toBeCloseTo(before, 9);
  });
  it("picking the film already playing", () => {
    const next = reduce(s, { action: "film", id: "abc123" }, film, now);
    expect(position(next, film, now)).toBeCloseTo(before, 9);
  });
  it("switching to another film starts it at 0 and keeps the office-days speed", () => {
    const next = reduce(s, { action: "film", id: "zzz999" }, film, now);
    expect(position(next, 3600, now)).toBe(0);
    expect(next.officeDays).toBe(s.officeDays);
  });
});

describe("finishAt", () => {
  // A state at `now` with this many scheduled hours of the film still to play.
  const hoursLeft = (now: number, hours: number, over: Partial<State> = {}) =>
    anchored({ anchorAt: now, anchorPos: film - (film / (13 * 9)) * hours, ...over });
  const near = (got: number | null, iso: string) => expect(Math.abs((got ?? 0) - T(iso))).toBeLessThan(1000);

  it("later in the same window", () => {
    const now = T("2026-11-10T10:00:00-08:00");
    near(finishAt(hoursLeft(now, 2), film, now), "2026-11-10T12:00:00-08:00");
  });

  it("on a later scheduled day, across unscheduled days", () => {
    const now = T("2026-11-12T17:00:00-08:00"); // Thu: one hour left today, the next is Tue 09–10
    const s = hoursLeft(now, 2);
    near(finishAt(s, film, now), "2026-11-17T10:00:00-08:00");
    expect(position(s, film, finishAt(s, film, now)!)).toBeCloseTo(film, 3);
  });

  it("counts from the next window when asked outside one", () => {
    const now = T("2026-11-13T12:00:00-08:00"); // Friday
    near(finishAt(hoursLeft(now, 2), film, now), "2026-11-17T11:00:00-08:00");
  });

  it("is null when paused, finished, without a film, or with no speed", () => {
    const now = T("2026-11-10T10:00:00-08:00");
    expect(finishAt(hoursLeft(now, 2, { paused: true }), film, now)).toBeNull();
    expect(finishAt(anchored({ anchorAt: now, anchorPos: film }), film, now)).toBeNull();
    expect(finishAt(hoursLeft(now, 2, { filmId: null }), 0, now)).toBeNull();
    expect(finishAt(hoursLeft(now, 2, { officeDays: 0 }), film, now)).toBeNull();
  });

  it("is null when the end is more than 400 days away", () => {
    const now = T("2026-11-10T10:00:00-08:00");
    expect(finishAt(anchored({ anchorAt: now, officeDays: 1000 }), film, now)).toBeNull();
  });

  it("lands at the right wall-clock time across a DST change", () => {
    const now = T("2026-03-05T17:00:00-08:00"); // Thu in PST; clocks go forward on Sun 8 Mar
    near(finishAt(hoursLeft(now, 2), film, now), "2026-03-10T10:00:00-07:00");
  });
});
