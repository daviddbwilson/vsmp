---
name: add-film
description: Turn a video file into a film for the Very Slow Movie Player and upload it. Finds where the studio logos end and the end credits begin, test-renders a few seconds, then renders and uploads the whole film. Use when someone asks to add, convert, ingest, re-do or replace a film.
---

# Add a film

You are turning one video file into one frame per second of film, sized for the person's TRMNL screen, and uploading the frames to their R2 bucket. Two scripts in `ingest/` do the work. Your job is to choose the right start and end, check the result before the long run, and report plainly.

## Rules

- Use only a video file the person gives you. Do not download films, rip discs or remove DRM. If `ffprobe` cannot read the file, say so and stop; films bought from Apple or Amazon are DRM-protected and will not work.
- Never delete or modify the person's video file.
- Never run a deploy. Adding a film does not need one.
- The server and bucket must already exist (see `AGENTS.md`). If `npx wrangler whoami` fails, ask the person to run `npx wrangler login`.

## 1. Ask

Ask for the path to the file and the title to show on the phone page. Ask whether they want the studio logos and the end credits left out; most people do.

## 2. Look at the file

```sh
ingest/vsmp-sheet "<path to file>"
```

This prints the film's length and shape and writes two contact sheets to `.vsmp-work/sheets/`: the first 3 minutes and the last 20. Every tile is labelled with its position in the file, in seconds. Open both sheets and look at them.

- **Start**: the first tile that belongs to the film, after the studio and production logos. Some films open with a scene before the logos. Then the start is still after the logos, unless the person wants that opening kept.
- **End**: the last tile of the film before the credits. Cast and crew names over black, or scrolling text, are credits. A scene in the middle of the credits is lost with them; tell the person if you see one.

Then look closer at each boundary, a frame every second:

```sh
ingest/vsmp-sheet "<path to file>" --from <about 10 s before> --to <about 10 s after>
```

Choose `--start` as the second of the first real picture, and `--end` as the second after the last real picture. Blank seconds inside the film are fine: the renderer fills each with the picture before it.

Tell the person the two times you chose, as h:mm:ss, and what is on screen at each, before you render.

## 3. Test ten seconds

```sh
ingest/vsmp-add --no-upload --start <start> --end <start + 10> "<path to file>" "vsmp test"
```

Open one frame from `.vsmp-work/r2/films/<id>/c/`. It must be the panel's size (1872×1404 for a TRMNL X, 800×480 for an OG), with the picture undistorted and black bars above and below a widescreen film. The panel comes from `vsmp.config.json`. Delete the test folder afterwards.

If the script says a Python package is missing, install it (`python3 -m pip install numpy pillow`, plus `numba` for an OG) or set `VSMP_PYTHON` to an interpreter that has them.

## 4. Render and upload

```sh
ingest/vsmp-add --start <start> --end <end> "<path to file>" "<Title>"
```

A two-hour film takes about an hour to render and about as long to upload. Run it in the background and report progress now and then. If it stops, run the same command again and it carries on. It is finished when it prints `Added "<Title>"`.

To redo a film with a different start, a different file or a different panel, run the command again: it notices the change and starts that film over. `--fresh` forces a clean start. A changed `--end` alone does not need one.

## 5. Hand over

Tell the person:

- the film is in the list on the phone page, and tapping it puts it on the screen;
- the start and end you used, and how long the film now runs;
- that the local copy of the frames in `.vsmp-work/r2/films/<id>/` can be deleted, and offer to delete it.

## If something is wrong

| Symptom | Cause |
| --- | --- |
| The film is not in the list | The upload has not finished. `meta.json` is uploaded last. Run the same command again. |
| The script stops, saying the film is HDR and ffmpeg has no `zscale` filter | Install an ffmpeg built with libzimg (`brew install ffmpeg`), then run the same command again. |
| The picture is stretched | Report it with the output of `ingest/vsmp-sheet`; the pixel shape was read wrongly. |
| Uploads fail repeatedly | Look at `.vsmp-work/upload-errors.log`. If wrangler is logged in to several accounts, set `CLOUDFLARE_ACCOUNT_ID`. |
