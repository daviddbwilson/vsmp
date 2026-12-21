import page from "./page.html";
import idleXPng from "../assets/idle.png";
import idleOgPng from "../assets/idle-og.png";
import { FILM_ID_PATTERN, parseAction } from "./control";
import { currentFrame, displayResponse, type Frame } from "./display";
import { pairingOpen, SETUP_CLOSED, setupResponse } from "./pairing";
import { daysLeft, finishAt, inWindow, position, type State } from "./playhead";
import { render } from "./render";
import { applyControl, ensurePaired, listFilms, loadPlayhead, normalizeState, readMeta, readPaired, readWipedGen, writePaired, writeWipedGen } from "./store";

interface Env {
  BUCKET: R2Bucket;
  DEVICE_TOKEN: string;
  PANEL?: string; // "x" (TRMNL X, the default) or "og" (TRMNL OG); set by scripts/deploy.mjs
}

// The picture shown before a film is chosen has to match the panel's size.
const idleFor = (env: Env) => (env.PANEL === "og" ? idleOgPng : idleXPng);

const THUMB_ROUTE = new RegExp(`^/thumb/(${FILM_ID_PATTERN})$`);
const FRAME_ROUTE = new RegExp(`^/frame/(${FILM_ID_PATTERN})/([cf])/(\\d+)$`);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
const image = (body: Uint8Array | ArrayBuffer, type: string) =>
  new Response(body, { headers: { "Content-Type": type, "Cache-Control": "no-store" } });
const forbidden = () => new Response("forbidden", { status: 403 });

const isDevice = (req: Request, env: Env) => !!env.DEVICE_TOKEN && req.headers.get("Access-Token") === env.DEVICE_TOKEN;

// Image downloads: the device's header, or the token that /api/display put in the image URL.
const mayFetchFrame = (req: Request, url: URL, env: Env) =>
  isDevice(req, env) || (!!env.DEVICE_TOKEN && url.searchParams.get("t") === env.DEVICE_TOKEN);

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const route = `${req.method} ${url.pathname}`;

    // Device routes (Access bypasses these; they authenticate by the device's token).
    // Setup hands out that token, so it is closed except in a pairing window opened from the phone page.
    if (route === "GET /api/setup") {
      const now = Date.now();
      const id = req.headers.get("ID");
      const obj = await env.BUCKET.get("state.json");
      const { pairUntil } = normalizeState(obj ? await obj.json<Partial<State>>() : {});
      const found = pairUntil !== undefined && now < pairUntil ? await readPaired(env.BUCKET) : null;
      let res = setupResponse({ pairUntil, paired: found?.record ?? null, now, id, token: env.DEVICE_TOKEN });
      // Send the token only if this call's record was the one stored.
      if (res.paired && !(found && (await writePaired(env.BUCKET, res.paired, found.etag)))) res = SETUP_CLOSED;
      if (res.status !== 200) console.log("setup refused for ID", id);
      return json(res.body, res.status);
    }
    if (route === "GET /api/display") {
      if (!isDevice(req, env)) return forbidden();
      const [{ state, frameCount }, wipedGen] = await Promise.all([loadPlayhead(env.BUCKET), readWipedGen(env.BUCKET)]);
      const { json: body, markWiped } = displayResponse({
        state,
        frameCount,
        wipedGen,
        now: Date.now(),
        origin: url.origin,
        specialFunction: req.headers.get("special_function"),
        token: env.DEVICE_TOKEN,
      });
      if (markWiped) await writeWipedGen(env.BUCKET, state.wipeGen);
      return json(body);
    }
    if (route === "POST /api/log") {
      if (!isDevice(req, env)) return forbidden();
      console.log("device log", await req.text());
      return new Response(null, { status: 204 });
    }
    if (route === "GET /frame/idle") {
      return mayFetchFrame(req, url, env) ? image(idleFor(env), "image/png") : forbidden();
    }
    const m = req.method === "GET" ? url.pathname.match(FRAME_ROUTE) : null;
    if (m) {
      if (!mayFetchFrame(req, url, env)) return forbidden();
      const framing = m[2] as Frame["framing"];
      return frameResponse(env.BUCKET, { id: m[1], framing, i: Number(m[3]), dither: url.searchParams.get("d") === "d" ? "d" : "s" });
    }

    // Phone routes (behind Cloudflare Access).
    if (route === "GET /") {
      return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    }
    if (route === "GET /manifest.webmanifest") {
      return new Response(
        JSON.stringify({ name: "Very Slow Movie", short_name: "VSMP", start_url: "/", display: "standalone", background_color: "#ffffff", theme_color: "#ffffff" }),
        { headers: { "Content-Type": "application/manifest+json" } },
      );
    }
    if (route === "GET /preview") {
      const { state, frameCount } = await loadPlayhead(env.BUCKET);
      const f = currentFrame(state, frameCount, Date.now());
      return f ? frameResponse(env.BUCKET, f) : image(idleFor(env), "image/png");
    }
    // Film list thumbnails: the frame `p` minutes into a film, at full size.
    const thumb = req.method === "GET" ? url.pathname.match(THUMB_ROUTE) : null;
    if (thumb) {
      const [meta, { state }] = await Promise.all([readMeta(env.BUCKET, thumb[1]), loadPlayhead(env.BUCKET)]);
      if (!meta || !(meta.frameCount > 0)) return new Response("no such film", { status: 404 });
      const p = url.searchParams.get("p") ?? "1";
      const i = Math.min((/^\d{1,6}$/.test(p) ? Number(p) : 1) * 60, meta.frameCount - 1);
      const res = await frameResponse(env.BUCKET, { id: thumb[1], framing: "c", i, dither: state.dither });
      if (res.ok) res.headers.set("Cache-Control", "private, max-age=86400");
      return res;
    }
    if (route === "GET /api/state") {
      const { state, frameCount } = await loadPlayhead(env.BUCKET);
      return json(await view(env.BUCKET, state, frameCount));
    }
    if (route === "POST /api/control") {
      // A cross-site form post can't send application/json, so this is a cheap CSRF guard.
      if (!(req.headers.get("Content-Type") ?? "").startsWith("application/json")) {
        return json({ error: "Content-Type must be application/json" }, 415);
      }
      const action = parseAction(await req.json().catch(() => null));
      if (typeof action === "string") return json({ error: action }, 400);
      if (action.action === "film" && !(await readMeta(env.BUCKET, action.id))) return json({ error: "no such film" }, 404);
      // The phone path creates paired.json so the setup path always has an etag to make its write conditional.
      if (action.action === "pair") await ensurePaired(env.BUCKET);
      if (!(await applyControl(env.BUCKET, action, Date.now()))) return json({ error: "busy, try again" }, 409);
      const { state, frameCount } = await loadPlayhead(env.BUCKET);
      return json(await view(env.BUCKET, state, frameCount));
    }
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

async function frameResponse(bucket: R2Bucket, f: Frame): Promise<Response> {
  // ingest/vsmp-add stores only the letterboxed framing, so Fill falls back to it when a film has no f/ frames.
  // A film ingested with --png is stored as finished 4-bit PNGs, which are sent as they are.
  const framings = [...new Set([f.framing, "c"])];
  for (const framing of framings) {
    const png = await bucket.get(`films/${f.id}/${framing}/${f.i}.png`);
    if (png) return image(await png.arrayBuffer(), "image/png");
  }
  let obj: R2ObjectBody | null = null;
  for (const framing of framings) {
    obj = await bucket.get(`films/${f.id}/${framing}/${f.i}.jpg`);
    if (obj) break;
  }
  if (!obj) return new Response("no such frame", { status: 404 });
  const jpeg = new Uint8Array(await obj.arrayBuffer());
  if (f.dither === "d") return image(jpeg, "image/jpeg");
  const out = await render(jpeg);
  return image(out.body, out.type);
}

async function view(bucket: R2Bucket, state: State, frameCount: number) {
  const now = Date.now();
  const [films, paired] = await Promise.all([listFilms(bucket), readPaired(bucket)]);
  const live = position(state, frameCount, now);
  return {
    state,
    title: films.find((f) => f.id === state.filmId)?.title ?? null,
    position: live,
    duration: frameCount,
    daysLeft: daysLeft(state, frameCount, now),
    finishAt: finishAt(state, frameCount, now),
    inWindow: inWindow(state.schedule, now),
    films: films.map((f) => ({ ...f, position: f.id === state.filmId ? live : (state.positions?.[f.id] ?? 0) })),
    pairing: {
      open: pairingOpen(state.pairUntil, paired?.record ?? null, now),
      mac: paired?.record.mac ?? null,
      at: paired?.record.at ?? null,
    },
  };
}
