# Instructions for coding agents

This repo is a Very Slow Movie Player for the [TRMNL X](https://trmnl.com/x) and [TRMNL OG](https://trmnl.com/og), two
e-ink screens that fetch an image from a server on a timer. It is a Cloudflare Worker (`src/`), one R2 bucket, and an
ingest command (`ingest/vsmp-add`). `README.md` explains each part in full. This file is the procedure for
setting it up for someone on their own Cloudflare account, and the rules for working in the repo.

## Rules

- Deploy only with `npm run deploy`, and only when the person has asked for a deploy. Never run
  `npx wrangler deploy` directly: it would use the placeholder hostname.
- Never commit `vsmp.config.json`, `wrangler.local.jsonc`, `.dev.vars` or anything under `.vsmp-work/`.
- Never print `DEVICE_TOKEN` into the conversation or write it to a file. Generate it and pipe it straight into
  `wrangler secret put`. Do not rotate it once the device is connected (the device would have to be set up again).
- Use only video files the person gives you. Do not download films, rip discs or remove DRM. If ffmpeg cannot
  read their file, say so and stop.
- `state.json` in the bucket holds the playhead. Never overwrite it once it exists.
- Run `npm test` and `npm run typecheck` after changing anything in `src/`.

## Setting it up for someone

### 1. Ask first

Ask these in one go, before running anything:

1. **Which device**: a TRMNL X or a TRMNL OG. For an OG, also ask them to confirm its firmware is 1.6 or newer
   (shown in their TRMNL account) and that it will stay plugged in.
2. **Hostname** for the server, on a domain that is already on their Cloudflare account (e.g. `vsmp.theirdomain.com`).
   If they have no domain on Cloudflare, stop: they need to add or buy one first.
3. **Where the screen will live and when it should play**: time zone (IANA name), days of the week, start and
   end time. For a screen at home, suggest every day, 08:00–21:00.
4. **The film**: path to a DRM-free video file, the title to show, how many seconds of studio logos to skip
   at the start, and where the end credits begin (they can scrub the file to find out; both are optional).
5. Whether they are on **Workers Paid** ($5/month). The X's default pipeline needs it. An OG gets finished
   frames, so try the free plan first for an OG.

### 2. Check the machine

```sh
node -v                                  # 20 or newer
ffmpeg -version | head -1                # else: brew install ffmpeg
python3 -c 'import numpy, PIL'           # else: python3 -m pip install numpy pillow
python3 -c 'import numba'                # TRMNL OG only; else: python3 -m pip install numba
npm install
npx wrangler whoami                      # if not logged in, the person runs: npx wrangler login
```

`wrangler login` opens a browser, so the person does it. If `whoami` lists more than one account, ask which one
and set `CLOUDFLARE_ACCOUNT_ID` for the commands below.

### 3. Server

```sh
npx wrangler r2 bucket create vsmp
printf '{ "hostname": "%s", "panel": "%s" }\n' "<hostname>" "<x or og>" > vsmp.config.json
openssl rand -hex 24 | npx wrangler secret put DEVICE_TOKEN
npm run deploy
```

If `secret put` says the Worker doesn't exist yet, let it create it, or deploy once first and then set the
secret.

Check: `curl -s -o /dev/null -w "%{http_code}\n" https://<hostname>/api/display` prints `403`.

### 4. Starting schedule

Only if `state.json` does not exist in the bucket yet, write the person's schedule so the screen behaves from
the first minute (days are 0 = Sunday … 6 = Saturday):

```sh
npx wrangler r2 object get vsmp/state.json --remote --pipe >/dev/null 2>&1 && echo "exists: leave it" || {
  printf '{"schedule":{"tz":"%s","days":[0,1,2,3,4,5,6],"start":"08:00","end":"21:00"}}' "<IANA zone>" > /tmp/vsmp-state.json
  npx wrangler r2 object put vsmp/state.json --file /tmp/vsmp-state.json --content-type application/json --remote
}
```

Missing fields are filled from the defaults. After this the schedule is edited from the phone page.

### 5. Steps only the person can do

Give them these as a short checklist, with the README section for each, and wait for them to confirm:

1. **Cloudflare Access** (README: "4. Put the phone page behind a login"): two self-hosted applications on the hostname. One allows
   their email; one bypasses Access for `/api/setup`, `/api/display`, `/api/log` and `/frame/*`.
2. **Bot Fight Mode** off for the zone on the Free plan (README: "5. Turn off Bot Fight Mode").
3. **Pair the device**, in this order (README: "6. Pair the device"):
   1. Open `https://<hostname>` on their phone, log in, open Settings and, under Screen, tap **Pair a device**. This opens
      setup for 10 minutes.
   2. Then point the device at the server: in the device's Wi-Fi setup portal, the server field is exactly
      `https://<hostname>`, lowercase, no trailing slash.

Then check Access from your side; the first three must not print `200`, the last two must print `403`:

```sh
H=https://<hostname>
for p in / /api/state /preview; do curl -s -o /dev/null -w "$p %{http_code}\n" $H$p; done
curl -s -o /dev/null -w "%{http_code}\n" $H/frame/idle
curl -s -o /dev/null -w "%{http_code}\n" $H/api/display
```

### 6. Check the device paired

Run `npx wrangler tail` while the device wakes. It should show `/api/setup` once and then `/api/display` every
minute or every 15 minutes, and the phone page shows the device's MAC under Settings. The screen shows the idle
picture until a film is chosen.

If the tail logs `setup refused for ID …`, the device called in when no pairing window was open (not tapped yet,
more than 10 minutes ago, or already used). Have the person tap **Pair a device** again and then re-enter the
server URL on the device. You never need the MAC yourself.

### 7. The film

Follow `.claude/skills/add-film/SKILL.md`. Claude Code loads it as a skill; any other agent should read the file. In
short: run `ingest/vsmp-sheet "<path to file>"`, look at the two contact sheets it writes to find the second where
the logos end and the second where the credits begin, tell the person what you chose, then:

```sh
ingest/vsmp-add --start <seconds> --end <seconds> "<path to file>" "<Title>"
```

It reads the panel from `vsmp.config.json`. Before the full run, render ten seconds with
`--no-upload --end <start + 10>` under a throwaway title and look at one frame: it should be the panel's size
(1872×1404 for the X, 800×480 for the OG) with the picture undistorted.

This runs for one to two hours for a feature film (rendering, then uploading). Run it in the background, report
progress now and then, and if it stops, run the same command again: it resumes. It ends with `Added "<Title>"`.

### 8. Hand over

Tell the person to open `https://<hostname>` on their phone, log in, add it to the home screen, tap the film
in the film list, and check the schedule and time zone shown there. The device picks it up on its next poll.
Finish by telling them what is running, where (account, hostname, bucket), and what it costs.

## First run on a TRMNL OG

The OG path has not been run on a real device by this repo's author. You are the first hardware test, so check
each of these and tell the person plainly which passed:

1. After the device is pointed at the server and before a film is chosen, the screen shows the idle picture
   (a 1-bit 800×480 PNG). If it shows an error instead, the device is rejecting the image or not reaching `/frame`.
2. After a film is chosen, `npx wrangler tail` shows `/api/display` 200 then `/frame/<id>/c/<n>` 200, and the
   screen shows a film frame in 4 grays.
3. If the frame is drawn in pure black and white, or not at all, the firmware is older than 1.6. The person
   updates it through TRMNL, then re-enters the server URL.
4. If frames fail to draw, compare one stored frame with TRMNL's format: `magick identify` should report an
   800x480 2-bit grayscale PNG under 90,000 bytes. The format is produced in `png_gray` in
   `ingest/vsmp-frames.py`; the panel table at the top of that file holds the sizes and limits.

Report anything you had to change back to the repo's owner so the fix lands upstream.

## When something is wrong

| Symptom | Likely cause |
| --- | --- |
| Device shows an API error, tail shows 403 on `/api/display` | `DEVICE_TOKEN` changed after the device paired. The person taps **Pair a device** on the phone page, then re-enters the server URL on the device. |
| Tail shows `setup refused for ID …` and 404 on `/api/setup` | No pairing window was open when the device called in. Same fix: **Pair a device**, then re-enter the server URL. |
| Phone page shows a MAC the person doesn't recognise, and their device didn't pair | Something else called setup during the window. Rotate `DEVICE_TOKEN` (step 3's command) and pair again. |
| Tail shows nothing at all | Bot Fight Mode is challenging the device, or Access has no bypass for the device paths. Check Security → Events. |
| Phone page loads without a login | The Access application is missing or on the wrong hostname. |
| Film not in the list | The upload has not finished; `meta.json` goes up last. Run `vsmp-add` again. |
| Screen never changes | Outside the schedule, paused, or wrong time zone. The phone page says which. |
| `npm run deploy` fails on the route | The hostname's domain is not on this Cloudflare account, or the hostname is already used by something else. |
