# Instructions for coding agents

This repo is a Very Slow Movie Player for the TRMNL X: a Cloudflare Worker (`src/`), one R2 bucket, and an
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

1. **Hostname** for the server, on a domain that is already on their Cloudflare account (e.g. `vsmp.theirdomain.com`).
   If they have no domain on Cloudflare, stop: they need to add or buy one first.
2. **Where the screen will live and when it should play**: time zone (IANA name), days of the week, start and
   end time. For a screen at home, suggest every day, 08:00–21:00.
3. **The film**: path to a DRM-free video file, the title to show, and how many seconds of studio logos to skip
   at the start (they can scrub the file to find out; 0 is fine).
4. Whether they are on **Workers Paid** ($5/month). The default pipeline needs it.

### 2. Check the machine

```sh
node -v                                  # 20 or newer
ffmpeg -version | head -1                # else: brew install ffmpeg
python3 -c 'import numpy, PIL'           # else: python3 -m pip install numpy pillow
npm install
npx wrangler whoami                      # if not logged in, the person runs: npx wrangler login
```

`wrangler login` opens a browser, so the person does it. If `whoami` lists more than one account, ask which one
and set `CLOUDFLARE_ACCOUNT_ID` for the commands below.

### 3. Server

```sh
npx wrangler r2 bucket create vsmp
printf '{ "hostname": "%s" }\n' "<hostname>" > vsmp.config.json
openssl rand -hex 24 | npx wrangler secret put DEVICE_TOKEN
printf %s "<MAC or 00:00:00:00:00:00 for now>" | npx wrangler secret put DEVICE_MAC
npm run deploy
```

If `secret put` says the Worker doesn't exist yet, let it create it, or deploy once first and then set the
secrets.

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

1. **Cloudflare Access** (README: "Cloudflare Access"): two self-hosted applications on the hostname. One allows
   their email; one bypasses Access for `/api/setup`, `/api/display`, `/api/log` and `/frame/*`.
2. **Bot Fight Mode** off for the zone on the Free plan (README: "Bot Fight Mode").
3. **Point the device at the server** (README: "Point the TRMNL X at the server"): in the device's Wi-Fi setup
   portal, the server field is exactly `https://<hostname>`, lowercase, no trailing slash.

Then check Access from your side; the first three must not print `200`, the last two must print `403`:

```sh
H=https://<hostname>
for p in / /api/state /preview; do curl -s -o /dev/null -w "$p %{http_code}\n" $H$p; done
curl -s -o /dev/null -w "%{http_code}\n" $H/frame/idle
curl -s -o /dev/null -w "%{http_code}\n" $H/api/display
```

### 6. The device's MAC

If the MAC was a placeholder, run `npx wrangler tail` while the device wakes. It logs
`setup from unknown ID AA:BB:…`. Set that as `DEVICE_MAC` (step 3's command; no redeploy needed) and have the
person restart the device. The tail should then show `/api/setup` once and `/api/display` every minute or every
15 minutes. The screen shows the idle picture until a film is chosen.

### 7. The film

```sh
ingest/vsmp-add --start <seconds> "<path to file>" "<Title>"
```

This runs for one to two hours for a feature film (rendering, then uploading). Run it in the background, report
progress now and then, and if it stops, run the same command again: it resumes. It ends with `Added "<Title>"`.

### 8. Hand over

Tell the person to open `https://<hostname>` on their phone, log in, add it to the home screen, tap the film
in the film list, and check the schedule and time zone shown there. The device picks it up on its next poll.
Finish by telling them what is running, where (account, hostname, bucket), and what it costs.

## When something is wrong

| Symptom | Likely cause |
| --- | --- |
| Device shows an API error, tail shows 403 on `/api/display` | `DEVICE_TOKEN` changed after setup, or the MAC is wrong. Fix the secret, then re-enter the server URL on the device. |
| Tail shows nothing at all | Bot Fight Mode is challenging the device, or Access has no bypass for the device paths. Check Security → Events. |
| Phone page loads without a login | The Access application is missing or on the wrong hostname. |
| Film not in the list | The upload has not finished; `meta.json` goes up last. Run `vsmp-add` again. |
| Screen never changes | Outside the schedule, paused, or wrong time zone. The phone page says which. |
| `npm run deploy` fails on the route | The hostname's domain is not on this Cloudflare account, or the hostname is already used by something else. |
