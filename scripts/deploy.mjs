#!/usr/bin/env node
// Deploys the Worker to your own hostname without that hostname living in the repo.
// Reads it from vsmp.config.json (gitignored) or VSMP_HOSTNAME, writes wrangler.local.jsonc (gitignored)
// as a copy of wrangler.jsonc with the placeholder swapped, and runs `wrangler deploy` on that copy.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const PLACEHOLDER = "vsmp.example.com";
const fail = (msg) => {
  console.error(`deploy: ${msg}`);
  process.exit(1);
};

const config = existsSync("vsmp.config.json") ? JSON.parse(readFileSync("vsmp.config.json", "utf8")) : {};
const hostname = process.env.VSMP_HOSTNAME || config.hostname;
const panel = process.env.VSMP_PANEL || config.panel || "x";
if (panel !== "x" && panel !== "og") fail(`"panel" is "x" (TRMNL X) or "og" (TRMNL OG), not "${panel}".`);
if (!hostname) fail('no hostname. Copy vsmp.config.example.json to vsmp.config.json and set "hostname".');
if (hostname === PLACEHOLDER) fail(`"${PLACEHOLDER}" is the placeholder. Put your own hostname in vsmp.config.json.`);
// The device compares the server URL as typed with the image URL, so keep to a plain lowercase hostname.
if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(hostname)) {
  fail(`"${hostname}" is not a plain lowercase hostname (no https://, no path).`);
}

const base = readFileSync("wrangler.jsonc", "utf8");
if (!base.includes(PLACEHOLDER)) fail(`wrangler.jsonc no longer contains ${PLACEHOLDER}; restore the placeholder route.`);
writeFileSync("wrangler.local.jsonc", base.replaceAll(PLACEHOLDER, hostname));
console.log(`deploy: https://${hostname} (panel ${panel})`);
const args = ["wrangler", "deploy", "-c", "wrangler.local.jsonc", "--var", `PANEL:${panel}`, ...process.argv.slice(2)];
const run = spawnSync("npx", args, { stdio: "inherit" });
process.exit(run.status ?? 1);
