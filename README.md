# Very Slow Movie Player for TRMNL

This plays a film you own on a [TRMNL X](https://trmnl.com/x) or [TRMNL OG](https://trmnl.com/og) e-ink screen, one frame at a time, so that the film takes weeks to finish. A new frame arrives about once a minute during the hours you choose. The rest of the time the screen holds still.

You control it from a page on your phone: switch films, skip back and forward, change the speed, and set the days and hours it plays.

The idea is Bryan Boyer's [Very Slow Movie Player](https://bryan.medium.com/very-slow-movie-player-499f76c48b62), which drove an e-paper panel from a Raspberry Pi. This one has no Pi. The TRMNL fetches each frame from a small server that you run on Cloudflare. See [Prior art](#prior-art).

## The screens

[TRMNL](https://trmnl.com) makes e-ink displays that wake on a timer, fetch one image from a server, show it, and go back to sleep. Normally that server is TRMNL's own. The firmware also lets you point the device at a server of your own, and that is what this project uses.

| | [TRMNL X](https://trmnl.com/x) | [TRMNL OG](https://trmnl.com/og) |
| --- | --- | --- |
| Screen | 10.3 inches, 1872×1404 | 7.5 inches, 800×480 |
| Grays | 16 | 4, with firmware 1.6 or newer |
| Here | Built and run on this one | Supported, not yet run on a device |

The X shows far more of a film: about seven times the pixels and four times the grays. The OG gives a coarser picture, closer to the look of the original e-paper players. The colour models, the OG BWRY and the Frame, are not supported.

## What you need

- A TRMNL X or a TRMNL OG. The OG path follows TRMNL's published image format and has not been run on a device yet; see [TRMNL OG](#trmnl-og).
- A Cloudflare account with a domain on it. An X also needs the Workers Paid plan at $5/month. See [What Cloudflare does here](#what-cloudflare-does-here).
- A Mac or Linux machine with Node 20 or newer, `ffmpeg`, and `python3` with `numpy` and `pillow`. An OG also needs `numba`.
- A DRM-free video file of a film you own. Films bought from Apple or Amazon are DRM-protected and ffmpeg can't read them. This project doesn't rip discs or remove DRM, and it includes no films or frames.

Setting up takes an evening. Most of that is waiting: a two-hour film takes about an hour to render and about as long to upload.

## What Cloudflare does here

Everything that isn't the screen or your computer runs on Cloudflare, in your own account. Nothing is shared with anyone else's.

| Cloudflare product | What it does here | Cost |
| --- | --- | --- |
| Workers | Runs the server in `src/`. The screen asks it for the current frame, and it serves the phone page. | Free plan, or $5/month for an X (see below) |
| R2 | Stores the frames, 1–2 GB per film. | 10 GB free |
| A domain | Gives the server its address, such as `vsmp.yourdomain.com`. The domain must be on your Cloudflare account, bought there or moved there. | The price of the domain |
| Zero Trust Access | Puts a login in front of the phone page, so only you can steer the film. | Free |

An X needs the Workers Paid plan because of how its frames are made. When the device asks for a frame, the server adjusts its contrast and dithers it (imitates the in-between grays with dot patterns). That takes 0.3–0.4 s of CPU, and the free plan allows 10 ms. An OG gets frames that were finished on your computer, so the free plan may be enough for it; that is untested.

You work with Cloudflare through `wrangler`, its command-line tool, which `npm install` puts in this folder. It deploys the server and uploads the frames. The Zero Trust login and one security setting are set in Cloudflare's dashboard.

## Set it up with a coding agent

The quickest route is to let Claude Code, or another coding agent, do it. Clone the repo, open it in the agent, and say:

> Read AGENTS.md and set this up for me.

It asks which device you have, a hostname, a time zone and a film file. It runs the commands and hands you the steps only a person can do: logging in to Cloudflare, two dashboard settings, tapping Pair a device on the phone page, and typing the server address into the device.

The next section is the same procedure by hand.

## Set it up by hand

The examples use `vsmp.example.com`. Use your own hostname wherever it appears.

### 1. Install and log in

```sh
git clone https://github.com/daviddbwilson/vsmp.git
cd vsmp
npm install
npx wrangler login
```

### 2. Create the bucket and the config

```sh
npx wrangler r2 bucket create vsmp
cp vsmp.config.example.json vsmp.config.json
```

Edit `vsmp.config.json`:

- `hostname`: where the server will live, for example `vsmp.yourdomain.com`. Lowercase, no `https://`. The domain must be on your Cloudflare account.
- `panel`: `x` or `og`.

The file is gitignored, so your hostname stays out of the repo.

### 3. Set the device token and deploy

The token is the password the device uses on every request. Any long random string works:

```sh
openssl rand -hex 24 | npx wrangler secret put DEVICE_TOKEN
npm run deploy
```

If wrangler says the Worker doesn't exist yet and offers to create it, accept.

Deploy with `npm run deploy`, not `npx wrangler deploy`. The script fills your hostname into a local copy of `wrangler.jsonc` first.

Once this is deployed, anyone who finds the address can open the phone page and its controls. Do step 4 straight away.

If you change `DEVICE_TOKEN` later, pair the device again (step 6). Until you do, the device gets a 403 on every request and shows its error screen.

### 4. Put the phone page behind a login

In the Cloudflare dashboard, go to Zero Trust → Access → Applications and add two self-hosted applications on your hostname.

1. The whole hostname, with no path. Policy: Allow, include your email. Set a long session, such as a month, so the page rarely asks you to log in.
2. The device paths: `/api/setup`, `/api/display`, `/api/log` and `/frame/*`. Policy: Bypass, include Everyone. The device can't log in through Access. `/api/setup` works only during a pairing window (step 6), and the other three check the device token.

Check it from a terminal:

```sh
H=https://vsmp.example.com
for p in / /api/state /preview; do curl -s -o /dev/null -w "$p %{http_code}\n" $H$p; done   # a redirect to the login, never 200
curl -s -o /dev/null -w "%{http_code}\n" -X POST $H/api/control                             # the same
curl -s -o /dev/null -w "%{http_code}\n" $H/frame/idle                                      # 403
curl -s -o /dev/null -w "%{http_code}\n" $H/api/display                                     # 403
```

Also check that `https://vsmp.<your-subdomain>.workers.dev` does not reach the server. The config turns that address off so that nothing can get around the login.

### 5. Turn off Bot Fight Mode

Bot Fight Mode can challenge the device, and the device can't answer a challenge. On Cloudflare's Free plan, turn it off for this domain under Security → Bots. On Pro and above you can keep Super Bot Fight Mode and add a rule that skips the four device paths.

While the device makes its first few requests, watch Security → Events for anything blocked.

### 6. Pair the device

The server gives the token only to a device that calls in during a pairing window, and you open that window from the phone page. Do it in this order:

1. Open `https://vsmp.example.com` on your phone and log in. Open Settings and, under Screen, tap **Pair a device**. The window stays open for 10 minutes.
2. Open the device's Wi-Fi setup portal. In the custom server field, enter `https://vsmp.example.com`.

Type `https://` followed by the hostname from `vsmp.config.json`, in lowercase, with no trailing slash. The device only sends its token with image downloads when the image address starts with the same string.

The first device to call in gets the token, and the window then closes. The phone page shows the device's MAC address and when it paired. The screen shows an idle picture until you choose a film.

Pair again, in the same order, if the device is reset, if it is pointed at another server and back, or if the 10 minutes ran out before it called in.

### 7. Add a film

```sh
brew install ffmpeg
python3 -m pip install numpy pillow      # for a TRMNL OG, add: numba
ingest/vsmp-add --start 45 --end 7080 ~/Movies/Some\ Film.mkv "Some Film"
```

`--start` and `--end` are positions in the video file, in seconds. This example skips 45 seconds of studio logos and stops at 1:58:00, before the end credits. Both are optional. To find them for your film, see [Find the start and the end](#find-the-start-and-the-end).

The command renders one frame for every second of film and uploads them. If it stops, run it again with the same arguments and it carries on where it left off. The film shows up in the phone page's film list when the upload finishes.

[More about adding films](#more-about-adding-films) covers the other options and a faster way to upload.

### 8. Set the schedule and choose the film

On the phone page, open Settings, set the days and hours the film should play, and tap Save. It starts as Tuesday to Thursday, 09:00 to 18:00, Pacific time. If your phone is in another time zone, a button under the hours offers to switch to it. For a screen at home, every day from morning to evening works well.

Then tap the film in the list. The device picks it up the next time it checks in.

## Use the phone page

Add the page to your home screen (in Safari: Share → Add to Home Screen). It follows the phone's light or dark setting.

At the top is the frame on the device now, with a progress bar, the title, the position in the film, and an estimate of the day and hour the film will finish.

Below that:

- A skip row: back to the first frame, and back or forward by 1 or 10 minutes of film.
- The film list. Tap a film to switch to it. Each film keeps its own place, so switching back carries on where you left it.
- Settings, which holds the speed, the days and hours, the dithering switch, **Clear ghosting** and **Pair a device**.

Speed is set as how many playing days the whole film takes: 3, 6, 13 or 39. The buttons show that as weeks at your schedule, and a line under them says how often the frame changes at that speed. Changing the speed or the schedule doesn't move the film.

There is no pause button. To stop the film for a while, untick every day in Settings and tap Save.

Clear ghosting makes the device flash black and white for 2–3 minutes the next time it wakes, then redraw the frame. Use it if old frames leave a faint trace.

A change reaches the device the next time it checks in. That is within a minute during the schedule and within 15 minutes outside it.

## TRMNL OG

Set `"panel": "og"` in `vsmp.config.json` before you deploy and before you add films.

- `ingest/vsmp-add` renders 800×480 frames, dithers them to 4 grays on your computer, and stores finished images under the OG's 90,000-byte limit. This needs one more Python package: `python3 -m pip install numba`.
- The server sends those frames as they are, so the dithering switch on the phone page does nothing.
- The device needs firmware 1.6 or newer to show 4 grays. Update it through TRMNL before you point it at your server.
- Keep it plugged in. Waking every minute drains the battery far faster than normal use.
- A film is rendered for one panel. To show the same film on the other kind of device, add it again under another title.

If the screen stays on the idle picture or shows an error after you choose a film, run `npx wrangler tail`. A working device shows `/api/display` answering 200, followed by a `/frame/...` request that also answers 200.

## More about adding films

### What goes in

Any video file `ffmpeg` can read: MKV, MP4, MOV and the rest, at any resolution, in standard or high dynamic range. It must be free of DRM. One file is one film.

### What comes out

One picture for every second of film, numbered from 0, in the size and format the screen needs:

| | TRMNL X | TRMNL OG |
| --- | --- | --- |
| Size | 1872×1404 | 800×480 |
| Stored as | Grayscale JPEG; the server dithers it to 16 grays when the device asks | PNG, already dithered to 4 grays |
| Limit per frame | 750,000 bytes | 90,000 bytes |

You never make these by hand. `ingest/vsmp-add` does all of it and uploads the result.

### Find the start and the end

```sh
ingest/vsmp-sheet ~/Movies/Some\ Film.mkv
```

This writes two contact sheets to `.vsmp-work/sheets/`: the first 3 minutes of the file and the last 20. Each small picture is labelled with its position in seconds. Find the first picture after the studio logos and the last picture before the credits. To look closer, a frame every second:

```sh
ingest/vsmp-sheet ~/Movies/Some\ Film.mkv --from 40 --to 70
```

The number on the first real picture is your `--start`. The number just after the last real picture is your `--end`.

A coding agent can do this for you. The repo includes a skill, `.claude/skills/add-film/`, that Claude Code picks up by itself: ask it to "add this film" and give it the file. It reads the contact sheets, proposes the two times, test-renders ten seconds, and then runs the full job.

### How a frame is chosen

For every second of film, `ingest/vsmp-add` reads all the frames, drops blank ones (fades and cuts to black), and keeps the sharpest, so motion-blurred frames mostly stay off the screen. A blank second shows the picture before it. Each frame is saved in grayscale at the panel's size, with black bars above and below a widescreen picture, and kept under the size the device accepts. DVD sources are stretched to the right shape, and HDR sources are converted to standard range.

### Options

- Size: a two-hour film is about 7,200 frames, which is 1–2 GB. R2 stores 10 GB free.
- `--no-upload` stops after rendering. The frames are under `.vsmp-work/r2/films/<id>/`.
- `--upload-only "Title"` uploads a film that is already rendered.
- `--png` dithers on your computer and stores finished images for an X as well (needs `numba`). The server then sends them as they are, so changing the look means adding the film again with `--fresh`.
- `VSMP_PYTHON` names the Python to use, if `numpy` and `pillow` live in a virtualenv.
- Adding the same title again replaces that film. If the video file, `--start`, the panel or `--png` has changed, the film is rendered and uploaded from scratch; otherwise the command carries on from where it stopped. `--fresh` forces a clean start. The film's id is 6 characters taken from a hash of its title.
- To remove a film, delete `films/<id>/` from the bucket in the Cloudflare dashboard, or run `rclone purge r2:vsmp/films/<id>`.

### Faster uploads

By default the command uploads with wrangler, which needs no extra credentials. [rclone](https://rclone.org) is several times faster.

1. In the Cloudflare dashboard, go to R2 → Manage R2 API tokens and create a token with Object Read & Write on the `vsmp` bucket.
2. Run `rclone config` and add a remote named `r2`: storage `s3`, provider `Cloudflare`, the token's key and secret, endpoint `https://<account-id>.r2.cloudflarestorage.com`, and `no_check_bucket = true`.
3. Set `VSMP_RCLONE_REMOTE=r2:vsmp` when you run `ingest/vsmp-add`.

## Change the look

On an X the server tones and dithers each frame, so you can change the look with a deploy and without adding the film again.

- `TONE` in `src/render.ts` holds three numbers. `black` and `white` are the input levels that become pure black and pure white: raise `black` to deepen the shadows, lower `white` to brighten the highlights. `gamma` below 1 lifts the midtones and above 1 darkens them.
- The dithering switch in Settings chooses between Server, where the server dithers with Floyd–Steinberg, and Device, where the device dithers the stored JPEG itself. Compare them on real frames and keep the one you prefer.

Judge the result on the panel, not on a monitor. After a deploy, the new look appears from the next frame onward.

## How it works

- A Cloudflare Worker (`src/`). The device talks to it in place of TRMNL's own cloud. TRMNL calls this BYOS, for bring your own server. From the schedule and the speed, the Worker works out which frame should be on screen at this moment. It serves that frame, and it serves the phone page.
- An R2 bucket. It holds the films, one frame per second of film, and three small files: `state.json` (the settings and the position, written by the phone page), `paired.json` (which device is paired) and `wiped.json` (whether a requested ghost-clearing has run).
- `ingest/vsmp-add`, which runs on your computer and turns a video file into a film in the bucket.

The film only moves during the schedule. The Worker stores a position and when it was set, and counts only scheduled time since then.

The device checks in every 60 seconds during the schedule and every 15 minutes outside it. The server never offers firmware updates. To update the device, point it back at TRMNL's server for a while or flash it from <https://trmnl.com/flash>, then pair it again.

## Security

The phone page, its controls and the preview are behind your Cloudflare Access login.

The device can't log in, so its routes are outside Access. All but `/api/setup` check the device token. `/api/setup` is the route that hands out the token: it answers 404 to everyone except during a pairing window, and only the first caller in a window gets the token. Image addresses also carry the token, as `?t=`.

Someone holding the token could download film frames and see which frame is playing. They could not reach the controls.

There is one gap: someone who is calling `/api/setup` at the moment you open a window could get the token before your device does. You would notice, because your device fails to pair and the phone page shows a MAC address you don't recognise. If that happens, set a new `DEVICE_TOKEN` and pair again.

## Deploy from GitHub (optional)

`npm run deploy` from your own machine is all you need. If you would rather deploy by pushing, fork or copy the repo. It includes a workflow, `.github/workflows/deploy.yml`, that runs the tests and the typecheck and then `npm run deploy` whenever the `production` branch is pushed. You can also start it by hand from the Actions tab.

Set it up once in the repository's Settings → Secrets and variables → Actions:

- Secret `CLOUDFLARE_API_TOKEN`: a Cloudflare API token made from the "Edit Cloudflare Workers" template, limited to your account and your hostname's domain.
- Secret `CLOUDFLARE_ACCOUNT_ID`: your account ID, shown on the Workers overview in the Cloudflare dashboard.
- Secret `VSMP_HOSTNAME`: the hostname from `vsmp.config.json`. Making it a secret keeps it out of the run logs.
- Variable `VSMP_PANEL`: `og` for a TRMNL OG. Leave it unset for an X.

Then deploy with `git push origin main:production`. The workflow never sees `DEVICE_TOKEN`, which stays on the Worker.

## Develop

```sh
npm test            # vitest
npm run typecheck   # tsc --noEmit
```

Some render tests decode each image with Pillow to check it against a second decoder. They need `python3` with Pillow and are skipped, with a warning, without it.

To run the server locally:

1. Put `DEVICE_TOKEN=…` in `.dev.vars`.
2. Render a film without uploading: `ingest/vsmp-add --no-upload clip.mkv "Test Film"`.
3. Copy each file into local R2, `meta.json` included: `npx wrangler r2 object put vsmp/films/<id>/c/0.jpg --file .vsmp-work/r2/films/<id>/c/0.jpg --local`.
4. Run `npm run dev` and call the API as the device would, with the token from `.dev.vars`:

```sh
curl -H "Access-Token: <your token>" http://localhost:8787/api/display
```

Until a film is chosen, the reply points at the idle picture. Open `http://localhost:8787/` and tap the film to choose it.

Locally, `wrangler dev` rewrites the request's host to the configured hostname, so the `image_url` in the reply names `vsmp.example.com`. Swap in `localhost:8787` to fetch the image.

`test/fixtures/make.sh DIR` regenerates the renderer's test images from a folder of sample PNGs; the script's header says which. `AGENTS.md` holds the rules for coding agents working in the repo, and `design.md` holds the phone page's design decisions.

## Known limits

- Every new frame flashes the panel briefly.
- It runs one device and one film at a time. When a film ends, its last frame stays up until you choose another.
- A wide film always shows with black bars. There is no option to crop it to fill the screen.
- On an X, a very grainy frame can come out larger than the device accepts. The server then sends the stored JPEG and the device dithers it.
- The HDR conversion and `--png` have had less use than the default path.
- On battery, waking every minute drains an X in weeks. Keep it on its dock.

## Prior art

- Bryan Boyer's [Very Slow Movie Player](https://bryan.medium.com/very-slow-movie-player-499f76c48b62) (2018) is where this comes from: a Raspberry Pi and an e-paper panel showing a film at 24 frames an hour instead of 24 a second, so that it becomes something you live alongside. The name and the idea are his.
- TRMNL's open-source [firmware](https://github.com/usetrmnl/trmnl-firmware) and its [documentation for running your own server](https://docs.trmnl.com/go/diy/byod-s) are what the server here is written against. The request and reply formats, the image formats and the size limits all come from reading them.

## Licence

MIT; see `LICENSE`. This is a personal project, provided as is, with no promise of support.
