import { FILM_ID, reduce, type Action } from "./control";
import { NOT_PAIRED, type Paired } from "./pairing";
import { DEFAULT_STATE, validZone, type State } from "./playhead";

export type Meta = { title: string; frameCount: number };
export type Playhead = { state: State; etag: string | null; frameCount: number }; // frameCount 0: no film

export async function readMeta(bucket: R2Bucket, id: string): Promise<Meta | null> {
  const obj = await bucket.get(`films/${id}/meta.json`);
  return obj ? obj.json() : null;
}

// state.json may be missing or hand-edited: fill gaps from the defaults, and keep a usable time zone.
export function normalizeState(raw: Partial<State>): State {
  const schedule = { ...DEFAULT_STATE.schedule, ...raw.schedule };
  if (!validZone(schedule.tz)) schedule.tz = DEFAULT_STATE.schedule.tz;
  return { ...DEFAULT_STATE, ...raw, schedule };
}

export async function loadPlayhead(bucket: R2Bucket): Promise<Playhead> {
  const obj = await bucket.get("state.json");
  const state = normalizeState(obj ? await obj.json<Partial<State>>() : {});
  const frameCount = (state.filmId && (await readMeta(bucket, state.filmId))?.frameCount) || 0;
  return { state, etag: obj?.etag ?? null, frameCount };
}

// wiped.json is written only by the device path and state.json only by the control path, so the two never race.
export async function readWipedGen(bucket: R2Bucket): Promise<number> {
  const obj = await bucket.get("wiped.json");
  return obj ? (await obj.json<{ gen: number }>()).gen : 0;
}

export async function writeWipedGen(bucket: R2Bucket, gen: number): Promise<void> {
  await bucket.put("wiped.json", JSON.stringify({ gen }));
}

// /api/setup writes paired.json conditionally on the copy it read, so two setup calls in one window can't both
// succeed. That needs the object to exist, so the phone's pair action creates a placeholder first.
export async function ensurePaired(bucket: R2Bucket): Promise<void> {
  if (await bucket.head("paired.json")) return;
  await bucket.put("paired.json", JSON.stringify(NOT_PAIRED), { httpMetadata: { contentType: "application/json" } });
}

export async function readPaired(bucket: R2Bucket): Promise<{ record: Paired; etag: string } | null> {
  const obj = await bucket.get("paired.json");
  return obj ? { record: await obj.json<Paired>(), etag: obj.etag } : null;
}

export async function writePaired(bucket: R2Bucket, record: Paired, etag: string): Promise<boolean> {
  const put = await bucket.put("paired.json", JSON.stringify(record), {
    onlyIf: { etagMatches: etag },
    httpMetadata: { contentType: "application/json" },
  });
  return !!put;
}

export async function listFilms(bucket: R2Bucket): Promise<({ id: string } & Meta)[]> {
  const listing = await bucket.list({ prefix: "films/", delimiter: "/" });
  const films = await Promise.all(
    listing.delimitedPrefixes.map(async (prefix) => {
      const id = prefix.slice("films/".length, -1);
      const meta = FILM_ID.test(id) ? await readMeta(bucket, id) : null;
      return meta ? { id, title: meta.title, frameCount: meta.frameCount } : null;
    }),
  );
  return films.filter((f) => f !== null);
}

// ETag-conditional so two phone taps can't overwrite each other; retries once. Returns null if both attempts
// lost the race. The very first write (no state.json yet) is unconditional.
export async function applyControl(bucket: R2Bucket, a: Action, now: number): Promise<State | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { state, etag, frameCount } = await loadPlayhead(bucket);
    const next = reduce(state, a, frameCount, now);
    const put = await bucket.put("state.json", JSON.stringify(next), {
      ...(etag ? { onlyIf: { etagMatches: etag } } : {}),
      httpMetadata: { contentType: "application/json" },
    });
    if (put) return next;
  }
  return null;
}
