import { inWindow, position, type State } from "./playhead";

export const WIPER = "screen_wiper.png";

export type Frame = { id: string; framing: "c" | "f"; i: number; dither: "s" | "d" };

export type DisplayJson = {
  status: number;
  image_url: string;
  filename: string;
  refresh_rate: number;
  reset_firmware: boolean;
  update_firmware: boolean;
  firmware_url: null;
  action?: string;
};

export type DisplayInput = {
  state: State;
  frameCount: number; // 0 when no film is chosen or its meta is missing
  wipedGen: number;
  now: number;
  origin: string;
  specialFunction: string | null;
  // Added to image URLs as ?t= so /frame still authenticates if the firmware omits its headers on image downloads.
  token?: string;
};

export function currentFrame(state: State, frameCount: number, now: number): Frame | null {
  if (!state.filmId || frameCount <= 0) return null;
  const i = Math.min(Math.floor(position(state, frameCount, now)), frameCount - 1);
  return { id: state.filmId, framing: state.framing, i, dither: state.dither };
}

// The firmware mangles filenames over 31 chars and treats a trailing 10-digit run as a timestamp
// (trmnl-firmware src/filesystem.cpp). A wipe doesn't clear its cache, so every name carries the wipe
// generation; % 100 keeps it to two digits after a letter, so names stay ≤ 31 chars.
export function frameFilename(f: Frame | null, wipeGen: number): string {
  const gen = wipeGen % 100;
  return f ? `${f.id}-${f.i}-${f.framing}${f.dither}${gen}` : `vsmp-idle-${gen}`;
}

export function displayResponse(input: DisplayInput): { json: DisplayJson; markWiped: boolean } {
  const { state, now, origin } = input;
  // status and refresh_rate must be JSON integers: ArduinoJson reads "60" as 0, and 0 means "wake now".
  const base = {
    status: 0,
    refresh_rate: inWindow(state.schedule, now) ? 60 : 900,
    reset_firmware: false,
    update_firmware: false,
    firmware_url: null,
    ...(input.specialFunction ? { action: input.specialFunction } : {}),
  };
  const t = input.token ? `t=${encodeURIComponent(input.token)}` : "";
  const idleUrl = `${origin}/frame/idle${t && `?${t}`}`;

  // !== rather than >: if state.json is reset (wipeGen back to 0), Clear ghosting keeps working.
  if (state.wipeGen !== input.wipedGen) {
    return { json: { ...base, image_url: idleUrl, filename: WIPER }, markWiped: true };
  }
  const f = currentFrame(state, input.frameCount, now);
  const image_url = f ? `${origin}/frame/${f.id}/${f.framing}/${f.i}?d=${f.dither}${t && `&${t}`}` : idleUrl;
  return { json: { ...base, image_url, filename: frameFilename(f, state.wipeGen) }, markWiped: false };
}
