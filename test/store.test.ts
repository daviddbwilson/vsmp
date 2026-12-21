import { describe, expect, it } from "vitest";
import { DEFAULT_STATE, type State } from "../src/playhead";
import { applyControl, ensurePaired, loadPlayhead, normalizeState, readPaired, writePaired } from "../src/store";

const now = Date.parse("2026-11-10T12:00:00-08:00");
const s: State = { ...DEFAULT_STATE, filmId: "abc123", anchorAt: now, anchorPos: 100 };
const meta = JSON.stringify({ title: "T", frameCount: 7200 });

// Just enough of R2 for the store: ETags, conditional puts, and a hook to simulate a concurrent write.
function fakeBucket(objects: Record<string, string>, beforePut: () => void = () => {}) {
  let version = 0;
  const etags: Record<string, string> = {};
  const set = (k: string, v: string) => ((objects[k] = v), (etags[k] = `e${++version}`));
  for (const k of Object.keys(objects)) set(k, objects[k]);
  const bucket = {
    async get(key: string) {
      if (!(key in objects)) return null;
      const body = objects[key];
      return { etag: etags[key], json: async () => JSON.parse(body) };
    },
    async head(key: string) {
      return key in objects ? { etag: etags[key] } : null;
    },
    async put(key: string, value: string, opts: { onlyIf?: { etagMatches: string } }) {
      beforePut();
      if (opts.onlyIf && etags[key] !== opts.onlyIf.etagMatches) return null;
      set(key, value);
      return {};
    },
  };
  return { bucket: bucket as unknown as R2Bucket, objects, write: (k: string, v: string) => set(k, v) };
}

describe("normalizeState", () => {
  it("merges a partial schedule over the default and falls back on a bad time zone", () => {
    expect(normalizeState({ schedule: { days: [1] } as State["schedule"] }).schedule).toEqual({ ...DEFAULT_STATE.schedule, days: [1] });
    expect(normalizeState({ schedule: { ...DEFAULT_STATE.schedule, tz: "Mars/Olympus" } }).schedule.tz).toBe("America/Los_Angeles");
    expect(normalizeState({ schedule: { ...DEFAULT_STATE.schedule, tz: "Europe/London" } }).schedule.tz).toBe("Europe/London");
  });
});

describe("loadPlayhead", () => {
  it("uses frameCount 0 with no film or a missing meta.json", async () => {
    expect((await loadPlayhead(fakeBucket({}).bucket)).frameCount).toBe(0);
    expect((await loadPlayhead(fakeBucket({ "state.json": JSON.stringify(s) }).bucket)).frameCount).toBe(0);
    const both = fakeBucket({ "state.json": JSON.stringify(s), "films/abc123/meta.json": meta });
    expect(await loadPlayhead(both.bucket)).toMatchObject({ frameCount: 7200, etag: "e1" });
  });
});

describe("applyControl", () => {
  it("creates state.json, then writes conditionally", async () => {
    const { bucket, objects } = fakeBucket({ "films/abc123/meta.json": meta });
    expect(await applyControl(bucket, { action: "film", id: "abc123" }, now)).toMatchObject({ filmId: "abc123" });
    await applyControl(bucket, { action: "wipe" }, now);
    expect(JSON.parse(objects["state.json"])).toMatchObject({ filmId: "abc123", wipeGen: 1 });
  });
  it("retries once when another write lands in between", async () => {
    let races = 1;
    const f = fakeBucket({ "films/abc123/meta.json": meta, "state.json": JSON.stringify(s) }, () => {
      if (races-- > 0) f.write("state.json", JSON.stringify({ ...s, wipeGen: 5 }));
    });
    expect(await applyControl(f.bucket, { action: "wipe" }, now)).toMatchObject({ wipeGen: 6 });
  });
  it("gives up after two lost races", async () => {
    const f = fakeBucket({ "state.json": JSON.stringify(s) }, () => f.write("state.json", JSON.stringify(s)));
    expect(await applyControl(f.bucket, { action: "pause" }, now)).toBeNull();
  });
});

describe("paired.json", () => {
  const first = { mac: "AA:BB:CC:DD:EE:FF", at: now, window: now + 1 };
  it("ensurePaired creates a placeholder and never overwrites", async () => {
    const f = fakeBucket({});
    await ensurePaired(f.bucket);
    expect((await readPaired(f.bucket))?.record).toEqual({ mac: null, at: null, window: 0 });
    f.write("paired.json", JSON.stringify(first));
    await ensurePaired(f.bucket);
    expect((await readPaired(f.bucket))?.record).toEqual(first);
  });
  it("writePaired only replaces the copy that was read", async () => {
    const f = fakeBucket({});
    await ensurePaired(f.bucket);
    const read = (await readPaired(f.bucket))!;
    expect(await writePaired(f.bucket, first, read.etag)).toBe(true);
    expect(await writePaired(f.bucket, { ...first, mac: "other" }, read.etag)).toBe(false);
    expect(JSON.parse(f.objects["paired.json"])).toEqual(first);
  });
});
