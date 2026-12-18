import { describe, expect, it } from "vitest";
import { parseAction, reduce } from "../src/control";
import { DEFAULT_STATE, position, type State } from "../src/playhead";

describe("schedule time zone", () => {
  const schedule = { days: [0, 1, 2, 3, 4, 5, 6], start: "08:00", end: "21:00" };

  it("accepts a valid zone and rejects an unknown one", () => {
    expect(parseAction({ action: "schedule", ...schedule, tz: "Europe/London" })).toEqual({ action: "schedule", ...schedule, tz: "Europe/London" });
    expect(typeof parseAction({ action: "schedule", ...schedule, tz: "Mars/Olympus" })).toBe("string");
    expect(parseAction({ action: "schedule", ...schedule })).toEqual({ action: "schedule", ...schedule });
  });

  it("changes the zone without moving the film", () => {
    const now = Date.UTC(2026, 11, 16, 20, 0, 0); // Wed noon Pacific, inside the default window
    const s: State = { ...DEFAULT_STATE, filmId: "abc123", anchorPos: 1000, anchorAt: now - 3_600_000 };
    const before = position(s, 7200, now);
    expect(before).toBeGreaterThan(1000);
    const next = reduce(s, { action: "schedule", ...schedule, tz: "Europe/London" }, 7200, now);
    expect(next.schedule).toEqual({ ...schedule, tz: "Europe/London" });
    expect(position(next, 7200, now)).toBeCloseTo(before, 6);
  });
});
