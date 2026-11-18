# VSMP for the TRMNL X

A Very Slow Movie Player for the [TRMNL X](https://trmnl.com/products/x/spec-sheet): a film you own, shown one
frame at a time on the 1872×1404, 16-gray e-ink panel, so that it takes weeks of office days to play through.

It is three pieces:

- **A Cloudflare Worker** (`src/`) that the TRMNL X talks to directly as its own server ("BYOS"), in place of
  TRMNL's cloud. It works out which frame should be on screen from a weekly schedule, tones and dithers that
  frame to 16 grays, and serves a phone page for steering it.
- **One R2 bucket** that holds the films (every frame twice, as 1872×1404 grayscale JPEGs: letterboxed and
  centre-cropped) plus `state.json` (written by the phone) and `wiped.json` (written by the device path).
- **`ingest/vsmp-add`**, a bash script for the Mac that turns a video file into a film in the bucket.

The film only moves during the schedule (default Tue–Thu, 09:00–18:00 Pacific). Outside it the screen holds its
last frame and the next window carries on from there. Speed is set as "the whole film takes N office days".

## Requirements

- **Workers Paid** ($5/month). Each new frame costs roughly 0.3–0.4 s of CPU (JPEG decode, dither, PNG encode),
  well past the free plan's 10 ms.
- A domain on your Cloudflare account for the Worker's custom domain, and Cloudflare Zero Trust (free) for Access.
- Node 20+ on the machine you deploy from; `ffmpeg` and `rclone` on the Mac you ingest from.

## Set up the server

1. `npm install`
2. Create the bucket: `npx wrangler r2 bucket create vsmp`
3. In `wrangler.jsonc`, replace `vsmp.example.com` in `routes` with your hostname. Leave `workers_dev` and
   `preview_urls` off: the custom domain must be the only way in, or Access could be bypassed.
4. Set the device secrets:
   ```sh
   npx wrangler secret put DEVICE_MAC     # the X's Wi-Fi MAC, e.g. AA:BB:CC:DD:EE:FF (case doesn't matter)
   npx wrangler secret put DEVICE_TOKEN   # any long random string, e.g. from: openssl rand -hex 24
   ```
   The device sends its MAC as the `ID` header. If you don't know it, deploy, point the device at the server, and
   look for `setup from unknown ID …` in `npx wrangler tail`.

   Don't rotate `DEVICE_TOKEN` without re-entering the server URL on the device afterwards. The firmware only
   runs setup when it holds no key, so with a stale key every poll gets a 403 and it shows its API-error screen.
5. `npx wrangler deploy`
6. After the first deploy, open the phone page, pick a film (or tap any control), and check that `state.json` now
   exists in the bucket: the first control action creates it.

**How secure is this?** `/api/setup` gives the token to anyone who sends the right MAC in the `ID` header, so the
device routes are effectively protected by the MAC plus an unpublished hostname. They expose the film frames and
which frame is playing, nothing more; the controls, state and preview are behind Access.

### Cloudflare Access (protects the phone page, control API and preview)

In Zero Trust → Access → Applications:

1. Add a **self-hosted** application for your hostname (no path). Policy: **Allow**, include your email.
   Set a long session duration (e.g. 1 month) so the home-screen page rarely asks you to log in again.
2. Add a second self-hosted application on the same hostname for the device paths, with one policy:
   **Bypass**, include **Everyone**. Paths: `/api/setup`, `/api/display`, `/api/log`, `/frame/*`.
   These authenticate by the device's `ID` and `Access-Token` headers instead; the more specific paths win
   over the first application.

Check it:

```sh
H=https://vsmp.example.com
for p in / /api/state /preview; do curl -s -o /dev/null -w "$p %{http_code}\n" $H$p; done   # redirect to Access, never 200
curl -s -o /dev/null -w "%{http_code}\n" -X POST $H/api/control                             # same
curl -s -o /dev/null -w "%{http_code}\n" $H/frame/idle                                      # 403
curl -s -o /dev/null -w "%{http_code}\n" $H/api/display                                     # 403
```

and that `https://vsmp.<your-subdomain>.workers.dev` does not resolve to the Worker.

### Bot Fight Mode

The device is a plain ESP32 HTTP client, and Bot Fight Mode can challenge it, which the firmware can't pass. On the
Free plan custom rules can't skip Bot Fight Mode, so turn it off for this zone (Security → Bots). On Pro and up you
can keep Super Bot Fight Mode and add a skip rule for the four device paths. Either way, watch Security → Events
for blocked requests while the device makes its first few polls.

### Point the TRMNL X at the server

Open the device's Wi-Fi setup portal, and in its custom/API server field enter `https://vsmp.example.com`
exactly: lowercase, `https://`, no trailing slash or path. The firmware sends its `ID`/`Access-Token` headers on
image downloads only when the image URL starts with that string (`isSameOrigin` in the firmware's
`lib/trmnl/src/http_utils.cpp`), and `/frame` needs them.

Changing the server URL clears the device's stored key. On its next wake it calls `/api/setup`, receives
`DEVICE_TOKEN`, and from then on polls `/api/display`: every 60 s during the schedule, every 15 minutes outside it.

**Power.** Waking every 60 s during the schedule is meant for when the X sits on its dock. On battery, expect it
to last weeks rather than months.

With BYOS the server never offers firmware updates. To update, point the device back at TRMNL's server for a while
(this clears the key again), or flash it from <https://trmnl.com/flash>.

### Troubleshooting: `/frame` answers 403

If the installed firmware doesn't send `ID`/`Access-Token` with image downloads (`npx wrangler tail` shows
`/api/display` succeeding and `/frame` getting 403), put the token in `image_url` as `?t=…` in `src/display.ts`
and accept that query parameter in `isDevice` in `src/index.ts`.

## Add a film (on the Mac)

```sh
brew install ffmpeg rclone
rclone config   # once: see below
ingest/vsmp-add ~/Movies/Some\ Film.mkv "Some Film"
```

The film appears in the phone page's film list when the upload finishes (`meta.json` goes up last).

**rclone remote for R2.** In the Cloudflare dashboard, R2 → Manage R2 API tokens → create a token with Object
Read & Write on the `vsmp` bucket. Then `rclone config` → new remote named `r2`, storage `s3`, provider
`Cloudflare`, the token's access key ID and secret, endpoint `https://<account-id>.r2.cloudflarestorage.com`.
A token scoped to one bucket can't check or create buckets, so also set `no_check_bucket = true` on the remote.
The script uploads to `r2:vsmp`; set `VSMP_RCLONE_REMOTE` to use another remote or bucket.

What the script does: reads duration, sample aspect ratio and colour transfer with `ffprobe`; runs `cropdetect`
at 20 points and takes the most common crop (removing baked-in letterbox bars); corrects anamorphic pixels;
tone-maps HDR (PQ/HLG) to SDR with `zscale` + `tonemap`; takes one frame per film second; and writes each frame
twice at exactly 1872×1404 in grayscale, letterboxed (`c/`) and centre-cropped (`f/`). Any JPEG at or over
740,000 bytes is re-encoded at lower quality. The film id is 6 characters of a hash of the title, so adding the
same title again replaces that film (the upload is an `rclone sync`, so a shorter cut leaves no stale frames).

- `--out DIR` writes the same `films/{id}/…` layout under `DIR` and uploads nothing (useful for testing).
- A two-hour film is 7,200 frames × 2 framings: a few GB in R2, around $0.10 a month.
- To remove a film: `rclone purge r2:vsmp/films/<id>`.

The script works from DRM-free video files you already have. Films bought from Apple or Amazon are DRM-protected
and can't be read by ffmpeg; this project doesn't do disc ripping or DRM removal.

## Use it

Open the hostname on your phone, log in through Access, and add it to the home screen (Safari: Share → Add to Home
Screen). The page shows the frame currently on the device, the title, the position, and office days left at this
speed. Under that: play/pause, jumps of ±1 and ±10 minutes, four speed presets (3, 6, 13 or 39 office days for the
whole film, labelled by weeks at your schedule), the film list, Letterbox/Fill, Server/Device dither, the schedule,
and Clear ghosting.

Changes reach the device on its next poll: within 60 s during the schedule, within 15 minutes outside it.
Schedule and speed changes don't move the film; choosing a different film starts it from the beginning.

**Clear ghosting** makes the device run its wipe cycle (2–3 minutes of black/white flashing) on its next wake,
once, then redraw the current frame.

## Tune the look

Tone and dither happen in the Worker, so changing the look costs a deploy, not a re-ingest.

- `TONE` in `src/render.ts`: `black` and `white` are the input levels mapped to pure black and white (raise
  `black` to deepen shadows, lower `white` to brighten highlights); `gamma` below 1 lifts the midtones, above 1
  darkens them. Judge on the panel, not on a monitor.
- The **Dither** toggle switches between the Worker's Floyd–Steinberg PNG (Server) and the stored JPEG, which the
  firmware dithers itself (Device). Compare the two on real frames and keep the better one.
- The device caches by filename, which doesn't include the tone settings: after a tone deploy, the change shows
  from the next frame onwards.

## Develop

```sh
npm test            # vitest: playhead, display, render, control, store
npm run typecheck   # tsc --noEmit
```

The render tests also decode each PNG with Pillow to check it independently of our encoder; they need `python3`
with Pillow (`pip3 install pillow`) and are skipped, with a warning, without it.

Local server: put `DEVICE_MAC=…` and `DEVICE_TOKEN=…` in `.dev.vars`, write a film locally with
`ingest/vsmp-add --out /tmp/vsmp-out clip.mkv "Test Film"`, copy it into local R2 with
`npx wrangler r2 object put vsmp/films/<id>/c/0.jpg --file /tmp/vsmp-out/films/<id>/c/0.jpg --local` (and so on
for each file and `meta.json`), then `npm run dev` and call the API with the device headers:

```sh
curl -H "ID: AA:BB:CC:DD:EE:FF" -H "Access-Token: $TOKEN" http://localhost:8787/api/display
```

Locally, `wrangler dev` rewrites the request host to the custom-domain route, so `image_url` names
`vsmp.example.com`; swap in `localhost:8787` to fetch it.

`test/fixtures/make.sh` regenerates the renderer's test frames from 1872×1404 grayscale source images.

## Known limits

- Every new frame flashes the panel briefly (the X does a full refresh per update; every 8th is a slower clear).
- Controls land within 60 s during the schedule and within 15 minutes outside it.
- One device, one film at a time. No queue, no auto-advance: at the end the last frame stays up.
- The schedule's time zone is `America/Los_Angeles`; the phone page edits days and times, not the zone.
  To change it, edit `schedule.tz` in `state.json` in the bucket.
- A very grainy frame can still make a PNG over the firmware's limit; then the Worker sends that frame's JPEG for
  the device to dither instead.
