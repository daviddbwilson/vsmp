import { describe, expect, it } from "vitest";
import { parseAction, reduce } from "../src/control";
import { PAIR_WINDOW_MS } from "../src/pairing";
import { DEFAULT_STATE, type State } from "../src/playhead";

const now = Date.parse("2026-11-10T12:00:00-08:00");
const s: State = { ...DEFAULT_STATE, filmId: "abc123", anchorAt: now, anchorPos: 100 };

describe("reduce", () => {
  it("play/pause", () => {
    const paused = reduce(s, { action: "pause" }, 7200, now);
    expect(paused.paused).toBe(true);
    expect(reduce(paused, { action: "play" }, 7200, now + 3600_000)).toMatchObject({ paused: false, anchorPos: 100 });
  });
  it("jump clamps to the film", () => {
    expect(reduce(s, { action: "jump", seconds: 600 }, 7200, now).anchorPos).toBe(700);
    expect(reduce(s, { action: "jump", seconds: -600 }, 7200, now).anchorPos).toBe(0);
    expect(reduce(s, { action: "jump", seconds: 9999 }, 7200, now).anchorPos).toBe(7200);
  });
  it("speed, framing, dither, wipe change one field", () => {
    expect(reduce(s, { action: "speed", officeDays: 3 }, 7200, now).officeDays).toBe(3);
    expect(reduce(s, { action: "framing", framing: "f" }, 7200, now).framing).toBe("f");
    expect(reduce(s, { action: "dither", dither: "d" }, 7200, now).dither).toBe("d");
    expect(reduce(s, { action: "wipe" }, 7200, now).wipeGen).toBe(1);
  });
  it("schedule keeps the time zone", () => {
    const next = reduce(s, { action: "schedule", days: [1, 2], start: "08:00", end: "17:00" }, 7200, now);
    expect(next.schedule).toEqual({ tz: "America/Los_Angeles", days: [1, 2], start: "08:00", end: "17:00" });
  });
  it("a film seen for the first time starts at 0, and the one left behind keeps its place", () => {
    const next = reduce(s, { action: "film", id: "def456" }, 7200, now);
    expect(next).toMatchObject({ filmId: "def456", anchorPos: 0, anchorAt: now, positions: { abc123: 100 } });
    const back = reduce({ ...next, anchorPos: 40 }, { action: "film", id: "abc123" }, 7200, now);
    expect(back).toMatchObject({ filmId: "abc123", anchorPos: 100, positions: { def456: 40 } });
  });

  it("a finished film starts again when chosen later", () => {
    const done = reduce({ ...s, anchorPos: 7200 }, { action: "film", id: "def456" }, 7200, now);
    expect(done.positions).toEqual({});
    expect(reduce(done, { action: "film", id: "abc123" }, 7200, now).anchorPos).toBe(0);
  });

  it("restart goes back to the first frame", () => {
    expect(reduce(s, { action: "restart" }, 7200, now)).toMatchObject({ filmId: "abc123", anchorPos: 0 });
  });
  it("pair opens a window and leaves the film where it was", () => {
    expect(reduce(s, { action: "pair" }, 7200, now)).toMatchObject({ pairUntil: now + PAIR_WINDOW_MS, anchorPos: 100 });
  });
  it("re-anchors to now", () => {
    expect(reduce(s, { action: "framing", framing: "f" }, 7200, now + 60_000).anchorAt).toBe(now + 60_000);
  });
});

describe("parseAction", () => {
  it("accepts valid actions", () => {
    expect(parseAction({ action: "jump", seconds: -60 })).toEqual({ action: "jump", seconds: -60 });
    expect(parseAction({ action: "pair" })).toEqual({ action: "pair" });
    expect(parseAction({ action: "schedule", days: [4, 2, 2, 3], start: "09:00", end: "18:00" })).toEqual({
      action: "schedule", days: [2, 3, 4], start: "09:00", end: "18:00",
    });
  });
  it("rejects bad input", () => {
    for (const b of [
      null,
      { action: "nope" },
      { action: "jump", seconds: "60" },
      { action: "speed", officeDays: 0 },
      { action: "film", id: "../x" },
      { action: "framing", framing: "x" },
      { action: "schedule", days: [7], start: "09:00", end: "18:00" },
      { action: "schedule", days: [2], start: "18:00", end: "09:00" },
      { action: "schedule", days: [2], start: "9:00", end: "18:00" },
    ]) expect(typeof parseAction(b)).toBe("string");
  });
  it("rejects non-string times and empty days", () => {
    // ["09:00"] passes HHMM.test via string coercion, so the type check matters
    expect(typeof parseAction({ action: "schedule", days: [2], start: ["09:00"], end: "18:00" })).toBe("string");
    expect(parseAction({ action: "schedule", days: [], start: "09:00", end: "18:00" })).toEqual({ action: "schedule", days: [], start: "09:00", end: "18:00" });
    expect(typeof parseAction({ action: "schedule", start: "09:00", end: "18:00" })).toBe("string");
  });
});
