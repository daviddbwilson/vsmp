import { describe, expect, it } from "vitest";
import { displayResponse, frameFilename, WIPER } from "../src/display";
import { DEFAULT_STATE, type State } from "../src/playhead";

const T = (iso: string) => Date.parse(iso);
const inside = T("2026-11-10T10:00:00-08:00"); // Tue
const outside = T("2026-11-13T10:00:00-08:00"); // Fri
const s: State = { ...DEFAULT_STATE, filmId: "abc123", anchorAt: T("2026-11-10T09:00:00-08:00") };
const base = { state: s, frameCount: 7200, wipedGen: 0, now: inside, origin: "https://vsmp.example.com", specialFunction: null };

describe("displayResponse", () => {
  it("sends integers and never refresh 0", () => {
    for (const now of [inside, outside]) {
      const { json } = displayResponse({ ...base, now });
      expect(Number.isInteger(json.status) && Number.isInteger(json.refresh_rate)).toBe(true);
      expect(json.refresh_rate).toBeGreaterThan(0);
    }
    expect(displayResponse(base).json.refresh_rate).toBe(60);
    expect(displayResponse({ ...base, now: outside }).json.refresh_rate).toBe(900);
  });

  it("points at the frame for now", () => {
    const { json } = displayResponse(base);
    expect(json.image_url).toBe("https://vsmp.example.com/frame/abc123/c/61?d=s");
    expect(json.filename).toBe("abc123-61-cs0");
  });

  it("adds the token to image URLs when given one", () => {
    const withToken = { ...base, token: "s3cret" };
    expect(displayResponse(withToken).json.image_url).toBe("https://vsmp.example.com/frame/abc123/c/61?d=s&t=s3cret");
    expect(displayResponse({ ...withToken, state: DEFAULT_STATE }).json.image_url).toBe("https://vsmp.example.com/frame/idle?t=s3cret");
    expect(displayResponse(withToken).json.filename).toBe(displayResponse(base).json.filename);
  });

  it("keeps the longest filename within the firmware's limits", () => {
    const name = frameFilename({ id: "zz99zz", i: 999999, framing: "f", dither: "d" }, 12345);
    expect(name.length).toBeLessThanOrEqual(31);
    expect(name).not.toMatch(/\d{10}$/);
  });

  it("keeps the filename outside the window", () => {
    const fri = displayResponse({ ...base, now: outside }).json.filename;
    const mon = displayResponse({ ...base, now: T("2026-11-16T23:00:00-08:00") }).json.filename;
    expect(mon).toBe(fri);
  });

  it("changes the filename with framing, dither and wipeGen", () => {
    const names = new Set(
      [s, { ...s, framing: "f" as const }, { ...s, dither: "d" as const }, { ...s, wipeGen: 1 }].map(
        (state) => displayResponse({ ...base, state, wipedGen: state.wipeGen }).json.filename,
      ),
    );
    expect(names.size).toBe(4);
    expect(displayResponse({ ...base, state: { ...s, dither: "d" } }).json.image_url).toMatch(/\?d=d$/);
  });

  it("serves the wiper once per generation, then a new filename", () => {
    const state = { ...s, wipeGen: 1 };
    const first = displayResponse({ ...base, state, wipedGen: 0 });
    expect(first.json.filename).toBe(WIPER);
    expect(first.markWiped).toBe(true);
    const after = displayResponse({ ...base, state, wipedGen: 1 });
    expect(after.markWiped).toBe(false);
    expect(after.json.filename).not.toBe(displayResponse(base).json.filename);
  });

  it("still wipes after state.json is reset below the last wiped generation", () => {
    expect(displayResponse({ ...base, wipedGen: 5 }).json.filename).toBe(WIPER);
  });

  it("echoes special_function as action", () => {
    expect(displayResponse({ ...base, specialFunction: "rewind" }).json.action).toBe("rewind");
    expect(displayResponse({ ...base, state: { ...s, wipeGen: 1 }, specialFunction: "rewind" }).json).toMatchObject({
      action: "rewind",
      filename: WIPER,
    });
    expect(displayResponse(base).json).not.toHaveProperty("action");
  });

  it("shows the idle image with no film, under a new name after a wipe", () => {
    const idle = { ...base, state: DEFAULT_STATE, frameCount: 0 };
    const before = displayResponse(idle).json;
    expect(before.image_url).toBe("https://vsmp.example.com/frame/idle");
    const after = displayResponse({ ...idle, state: { ...DEFAULT_STATE, wipeGen: 1 }, wipedGen: 1 }).json;
    expect(after.image_url).toBe(before.image_url);
    expect(after.filename).not.toBe(before.filename);
  });

  it("holds the last frame at the end of the film", () => {
    const { json } = displayResponse({ ...base, now: T("2027-06-01T10:00:00-07:00") });
    expect(json.filename).toBe("abc123-7199-cs0");
  });
});
