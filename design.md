# Design of the phone page

`src/page.html` is a remote control for a quiet object: an e-ink panel that changes once a minute at most.
Start from these decisions before changing it.

## Decisions

- **Monochrome and plain.** No colour apart from the error text, no decoration. The film frame is the only picture.
- **Daily controls first.** The frame, the skip row and the film list are what gets used; they are at the
  top and always visible.
- **Set-once controls under a collapsed Settings.** Speed, days and hours, dithering, Clear ghosting and
  Pair a device.
- **The preview is cropped to the picture.** The device shows black bars above and below a wide film; the page
  hides them.
- **Square corners on the frame and thumbnails**, because the panel is square-cornered. Rounded corners on controls.
- **Status is said in plain terms.** A finish day and approximate hour, not a count of scheduled days. How often
  the frame changes, not a rate.
- **Every action confirms with a line of text** under the status, saying when it will reach the screen.
- **Dark mode follows the system.**
- There is no Pause button. The skip row sits under the status lines, with back-to-start at its left. To stop the film, untick every day in Settings; the schedule may have no days.
- A film that has not started shows a frame from one minute in as its thumbnail, not its first frame.

## David's reactions

His stated feedback on the first mock, 20 Dec 2026:

- No corner radius on the frame.
- Liked the progress bar.
- Wanted a more specific finish time than "afternoon", even if approximate.
- Found Pause sitting in the same row as the skip buttons poor design: playing/paused is a different kind of
  control from skipping.
- A not-started film should not show a blank first frame as its thumbnail.
- Speed needs a statement of what it means for how often frames change.
- Call it dithering, not shading.
- Restart belongs near the top with the skip controls.
- Liked dark mode.
- Skip row (20 Dec 2026): the gap that split back from forward looked ugly; the five buttons are evenly spaced.
- Pause button (20 Dec 2026): a filled Pause read as a status ("this is paused"). Filled means selected or on; actions are outlined. Pause/Play is outlined, with a heavier border as the main control.
- Pause removed (20 Dec 2026): "this doesn't need it". The page has no Pause. A Resume button appears only if the film is already paused, so that state is never a dead end. To stop the film for a while, untick every day in Settings (a schedule with no days is allowed).
