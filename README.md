# VSMP for TRMNL

A Very Slow Movie Player for the [TRMNL X](https://trmnl.com/products/x/spec-sheet) and the
[TRMNL OG](https://trmnl.com/products/og/spec-sheet): a film you own, shown one frame at a time on the e-ink
panel, so that it takes weeks to play through. A new frame arrives
about once a minute during the hours you choose; the rest of the time the screen holds still.

The idea is Bryan Boyer's [Very Slow Movie Player](https://bryan.medium.com/very-slow-movie-player-499f76c48b62).
Earlier builds, such as Tom Whitwell's [SlowMovie](https://github.com/TomWhitwell/SlowMovie), drive a small 1-bit
panel from a Raspberry Pi. This one has no Pi: the TRMNL X fetches each frame from a small server of your own, and
you steer it from your phone.

It is three pieces:

- **A Cloudflare Worker** (`src/`) that the TRMNL X talks to directly as its own server ("BYOS"), in place of
  TRMNL's cloud. It works out which frame should be on screen from a weekly schedule, tones and dithers that
  frame to 16 grays, and serves a phone page for steering it.
- **One R2 bucket** that holds the films (one panel-sized grayscale frame per film second) plus `state.json`
  (written by the phone), and `wiped.json` and `paired.json` (written by the device path).
- **`ingest/vsmp-add`**, one command on your computer that turns a video file into a film in the bucket. For
  every second of film it keeps the sharpest frame, so motion-blurred frames mostly stay off the screen.

The film only moves during the schedule. Outside it the screen holds its last frame and the next window carries
on from there. Speed is set as "the whole film takes N scheduled days".

## What you need

- A **TRMNL X** (1872×1404, 16 grays) or a **TRMNL OG** (800×480, 4 grays, firmware 1.6 or newer). This was
  built and run on an X. The OG path follows TRMNL's published image format and has not been run on a device
  yet; see "TRMNL OG" below.
- A **Cloudflare account** with a domain on it, **Workers Paid** ($5/month) and Zero Trust (free) for Access.
  Each new frame costs roughly 0.3–0.4 s of CPU (JPEG decode, dither, PNG encode), well past the free plan's
  10 ms. Films ingested with `--png` skip that work, so the free plan may be enough for those; that is untested.
- A Mac (or Linux machine) with Node 20+, `ffmpeg`, and `python3` with `numpy` and `pillow`.
- **A DRM-free video file of a film you own.** Films bought from Apple or Amazon are DRM-protected and can't be
  read by ffmpeg; this project doesn't do disc ripping or DRM removal. No films or frames are included here.

## Set it up with a coding agent

The quickest route is to let Claude Code (or another coding agent) do it. Clone the repo, open it in the agent,
and say: **"Read AGENTS.md and set this up for me."** It will ask you for a hostname, a time zone and a film
file, run the commands, and hand you the few steps only a person can do (logging in to Cloudflare, two dashboard
settings, tapping Pair a device on the phone page, and typing the server address into the device). The rest of this README is the same procedure by hand.

## Set up the server

1. `npm install`, then `npx wrangler login`.
2. Create the bucket: `npx wrangler r2 bucket create vsmp`
3. Copy `vsmp.config.example.json` to `vsmp.config.json` and put your hostname in it, e.g. `vsmp.yourdomain.com`
   (lowercase, no `https://`). The domain must be on your Cloudflare account. Set `"panel"` to `"x"` or `"og"`.
   The file is gitignored.
4. Set the device secret:
   ```sh
   npx wrangler secret put DEVICE_TOKEN   # any long random string, e.g. from: openssl rand -hex 24
   ```
   The device is given this token when you pair it (below) and sends it on every request after that.

   Don't rotate `DEVICE_TOKEN` without pairing the device again afterwards. The firmware only runs setup when
   it holds no key, so with a stale key every poll gets a 403 and it shows its API-error screen.
5. `npm run deploy`. Use this and not `npx wrangler deploy`: it fills your hostname into a local copy of
   `wrangler.jsonc` first. `workers_dev` and `preview_urls` stay off, so the custom domain is the only way in
   and Access can't be bypassed.

**How secure is this?** `/api/setup`, the route that hands out the token, answers 404 to everyone except
during a 10-minute pairing window, which you open from the phone page (behind Access). The first device to call
setup in that window gets the token and the window is used up. The other device routes check the token, and
image URLs carry it as `?t=`. Those routes expose the film frames and which frame is playing, nothing more; the
controls, state and preview are behind Access. What is left: someone who happens to be polling `/api/setup` while
a window is open can get the token before your device does. You would see it, because your own device fails to
pair and the phone page shows a MAC you don't recognise. The fix is to rotate `DEVICE_TOKEN` and pair again.

### Cloudflare Access (protects the phone page, control API and preview)

In Zero Trust → Access → Applications:

1. Add a **self-hosted** application for your hostname (no path). Policy: **Allow**, include your email.
   Set a long session duration (e.g. 1 month) so the home-screen page rarely asks you to log in again.
2. Add a second self-hosted application on the same hostname for the device paths, with one policy:
   **Bypass**, include **Everyone**. Paths: `/api/setup`, `/api/display`, `/api/log`, `/frame/*`.
   These authenticate by the device's `Access-Token` header instead (setup by the pairing window); the more
   specific paths win over the first application.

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

### Pair the TRMNL X with the server

Do this after Cloudflare Access is set up, because the pairing control is on the page Access protects.

First open `https://vsmp.example.com` on your phone, open Settings and, under Screen, tap **Pair a device**. That opens setup
for 10 minutes. Then, within that time, point the device at the server.

Open the device's Wi-Fi setup portal, and in its custom/API server field enter `https://vsmp.example.com`
exactly as in `vsmp.config.json`: lowercase, `https://`, no trailing slash or path. The firmware sends its `Access-Token` header on
image downloads only when the image URL starts with that string (`isSameOrigin` in the firmware's
`lib/trmnl/src/http_utils.cpp`), and `/frame` needs it.

Changing the server URL clears the device's stored key. On its next wake it calls `/api/setup`, receives
`DEVICE_TOKEN` because the window is open, and from then on polls `/api/display`: every 60 s during the schedule,
every 15 minutes outside it. The first device to call in gets the token and the window is used up; the phone page
then shows that device's MAC and when it paired.

If the device is ever reset, or pointed at another server and back, it has lost its key: tap **Pair a device**
again, then re-enter the server URL. If the window ran out before the device called in, do the same.

**Power.** Waking every 60 s during the schedule is meant for when the X sits on its dock. On battery, expect it
to last weeks rather than months.

With BYOS the server never offers firmware updates. To update, point the device back at TRMNL's server for a while
(this clears the key again, so pair it again afterwards), or flash it from <https://trmnl.com/flash>.

## Deploy from GitHub (optional)

`npm run deploy` from your own machine is all you need. If you would rather deploy by pushing, the repo includes
a workflow (`.github/workflows/deploy.yml`) that runs the tests and then `npm run deploy` whenever the
`production` branch is pushed.

Set it up once, in the repository's Settings → Secrets and variables → Actions:

- Secret `CLOUDFLARE_API_TOKEN`: a Cloudflare API token made from the "Edit Cloudflare Workers" template, limited
  to your account and the zone your hostname is on.
- Secret `CLOUDFLARE_ACCOUNT_ID`: your account ID, from the Cloudflare dashboard's Workers overview.
- Secret `VSMP_HOSTNAME`: the hostname from `vsmp.config.json`. It is a secret so that it is masked in run logs.
- Variable `VSMP_PANEL` (optional): `og` for a TRMNL OG; leave it unset for an X.

Then deploy with `git push origin main:production`. `DEVICE_TOKEN` stays where it is, as a secret on the Worker;
the workflow never sees it.

## Add a film

```sh
brew install ffmpeg
python3 -m pip install numpy pillow
ingest/vsmp-add --start 45 ~/Movies/Some\ Film.mkv "Some Film"
```

`--start 45` skips the first 45 seconds (studio logos), and `--end 7080` stops at 1:58:00, before the end
credits; both are positions in the video file, and both are optional. The film appears in the phone page's
film list when the upload finishes.

What it does: for every second of film it reads all the frames, drops blank ones (fades, cuts to black), keeps
the sharpest, and saves it letterboxed at exactly the panel's size in grayscale, under the firmware's size limit.
A blank second shows the picture before it. Anamorphic sources (DVDs) are stretched to square pixels, and HDR
sources are tone-mapped to SDR. Then it uploads every frame, and `meta.json` last.

- **Time.** A two-hour film takes roughly an hour to render and about as long to upload. The Mac is kept awake.
  Both steps can be stopped and run again with the same arguments; finished work is skipped.
- **Faster uploads.** By default it uploads with wrangler, which needs no extra credentials. With
  [rclone](https://rclone.org) it is several times faster: create an R2 API token (R2 → Manage R2 API tokens,
  Object Read & Write on the `vsmp` bucket), run `rclone config` (new remote `r2`, storage `s3`, provider
  `Cloudflare`, the token's key and secret, endpoint `https://<account-id>.r2.cloudflarestorage.com`,
  `no_check_bucket = true`), and set `VSMP_RCLONE_REMOTE=r2:vsmp`.
- **Size.** A two-hour film is about 7,200 frames: 1–2 GB in R2, inside its free 10 GB.
- `--png` tones and dithers on your computer and stores finished PNGs (needs `numba`). The Worker then sends them
  untouched, so the look can only be changed by ingesting again.
- `--no-upload` stops after rendering. Frames are under `.vsmp-work/r2/films/<id>/`.
- The film id is 6 characters of a hash of the title, so adding the same title again replaces that film.
- To remove a film, delete `films/<id>/` from the bucket in the Cloudflare dashboard, or
  `rclone purge r2:vsmp/films/<id>`.

## TRMNL OG

Set `"panel": "og"` in `vsmp.config.json` before deploying and before adding films. Then:

- `ingest/vsmp-add` renders 800×480 frames, dithered to 4 grays on your computer and stored as finished 2-bit
  PNGs under the OG's 90,000-byte limit (it needs `numba`: `python3 -m pip install numba`). The Worker sends them
  untouched, so there is no per-frame CPU cost, and the Dithering switch on the phone page does nothing.
- The device needs **firmware 1.6 or newer** for 4 grays. Update it through TRMNL before pointing it at your
  server; with BYOS the server never offers firmware updates.
- Keep it **plugged in**. Waking every minute during the schedule drains the battery far faster than normal use.
- A film is rendered for one panel. To show the same film on the other panel, add it again under another title.
- If the screen stays on the idle picture or shows an error after you pick a film, check `npx wrangler tail`:
  `/api/display` should answer 200 and be followed by a `/frame/...` request that also answers 200.

## Use it

Open the hostname on your phone, log in through Access, and add it to the home screen (Safari: Share → Add to Home
Screen). The page follows the phone's light or dark setting.

At the top is the frame currently on the device, cropped to the picture, with a progress bar under it, the title,
the position, and an estimate of when the film will finish (a day and an approximate hour, worked out from the
schedule). Under that:

- There is no Pause. To stop the film for a while, untick the days under Settings. If the film is ever paused, a **Resume** button appears here.
- A skip row: back to the start, and ±1 and ±10 minutes.
- The film list. Each film shows a thumbnail and its own place; tap one to switch to it.
- **Settings**, closed until you tap it: speed (3, 6, 13 or 39 scheduled days for the whole film, with a line
  saying how often the frame changes at that speed), the days and hours it plays, Server/Device dithering, and
  under Screen, **Clear ghosting** and **Pair a device**.

The page no longer has a Letterbox/Fill switch. The server still accepts the `framing` action.

**Set the schedule first**, in Settings. It starts as Tue–Thu, 09:00–18:00, Pacific time. Tick the days, set the
hours and press Save. If your phone is in another time zone, a button under the schedule offers to switch to it. For a
screen at home, every day from morning to evening works well.

Changes reach the device on its next poll: within 60 s during the schedule, within 15 minutes outside it.
Schedule and speed changes don't move the film. Tap a film in the list to switch to it: each film keeps its own
place, so switching back carries on where you left it. **⇤ Start** in the skip row goes back to the first frame.

**Clear ghosting** makes the device run its wipe cycle (2–3 minutes of black/white flashing) on its next wake,
once, then redraw the current frame.

## Tune the look

Tone and dither happen in the Worker, so changing the look costs a deploy, not a re-ingest.

- `TONE` in `src/render.ts`: `black` and `white` are the input levels mapped to pure black and white (raise
  `black` to deepen shadows, lower `white` to brighten highlights); `gamma` below 1 lifts the midtones, above 1
  darkens them. Judge on the panel, not on a monitor.
- The **Dithering** switch in Settings changes between the Worker's Floyd–Steinberg PNG (Server) and the stored JPEG, which the
  firmware dithers itself (Device). Compare the two on real frames and keep the better one.
- The device caches by filename, which doesn't include the tone settings: after a tone deploy, the change shows
  from the next frame onwards.

## Develop

```sh
npm test            # vitest: playhead, display, render, control, store, pairing
npm run typecheck   # tsc --noEmit
```

The render tests also decode each PNG with Pillow to check it independently of our encoder; they need `python3`
with Pillow (`pip3 install pillow`) and are skipped, with a warning, without it.

Local server: put `DEVICE_TOKEN=…` in `.dev.vars`, write a film locally with
`ingest/vsmp-add --no-upload clip.mkv "Test Film"`, copy it into local R2 with
`npx wrangler r2 object put vsmp/films/<id>/c/0.jpg --file .vsmp-work/r2/films/<id>/c/0.jpg --local` (and so on
for each file and `meta.json`), then `npm run dev` and call the API with the device's token:

```sh
curl -H "Access-Token: $TOKEN" http://localhost:8787/api/display
```

Locally, `wrangler dev` rewrites the request host to the custom-domain route, so `image_url` names
`vsmp.example.com`; swap in `localhost:8787` to fetch it.

`test/fixtures/make.sh` regenerates the renderer's test frames from 1872×1404 grayscale source images.

## Known limits

- Every new frame flashes the panel briefly (the X does a full refresh per update; every 8th is a slower clear).
- Controls land within 60 s during the schedule and within 15 minutes outside it.
- One device, one film at a time. No queue, no auto-advance: at the end the last frame stays up.
- `ingest/vsmp-add` stores the letterboxed framing only, so the `framing` action's Fill shows the same picture
  as Letterbox. The phone page no longer offers it.
- A very grainy frame can still make a PNG over the firmware's limit; then the Worker sends that frame's JPEG for
  the device to dither instead.
- The HDR tone-map and `--png` paths have had less use than the default path.

## Licence

MIT; see `LICENSE`. This is a personal project, provided as is, with no promise of support. It contains no
films or film frames: you bring a film you own.
