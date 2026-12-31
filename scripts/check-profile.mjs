#!/usr/bin/env node
// Checks that README.md links and images are well formed and live, that all
// local SVG assets are valid, and that the Tiny Analyst cache stamp matches.
// Run with: node scripts/check-profile.mjs

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const README = path.join(ROOT, "README.md");
const RAW_BASE = "https://raw.githubusercontent.com/parth-soni-10/parth-soni-10/main/";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const problems = [];
const lines = [];

function fail(message) {
  problems.push(message);
  lines.push(`FAIL ${message}`);
}

function ok(message) {
  lines.push(`ok   ${message}`);
}

function decodeEntities(value) {
  return value.replaceAll("&amp;", "&").replaceAll("&#38;", "&");
}

function extractTargets(markdown) {
  const found = [];
  const seen = new Set();
  const add = (kind, value) => {
    const key = `${kind}\u0000${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ kind, value });
  };
  for (const m of markdown.matchAll(/\b(src|href)\s*=\s*"([^"]*)"/gs)) {
    add(m[1].toLowerCase() === "src" ? "image" : "link", decodeEntities(m[2]));
  }
  for (const m of markdown.matchAll(/(!?)\[[^\]]*\]\(([^)]*)\)/gs)) {
    add(m[1] ? "image" : "link", decodeEntities(m[2]));
  }
  return found;
}

function hasWhitespace(value) {
  return /[\s\u00a0\u200b]/.test(value);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function curlOnce(url) {
  const result = spawnSync(
    "curl",
    [
      "-L",
      "-sS",
      "-m",
      "30",
      "-o",
      process.platform === "win32" ? "NUL" : "/dev/null",
      "-w",
      "%{http_code}",
      "-A",
      UA,
      "-H",
      "Accept: text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/svg+xml,*/*;q=0.8",
      "-H",
      "Accept-Language: en-US,en;q=0.9",
      url,
    ],
    { encoding: "utf8", timeout: 60000 },
  );
  const code = (result.stdout || "").trim();
  if (result.error) return { code: "000", error: result.error.message };
  if (result.status !== 0 && !code) return { code: "000", error: (result.stderr || "").trim() };
  return { code: code || "000", error: (result.stderr || "").trim() };
}

function curlStatus(url) {
  let last = { code: "000", error: "" };
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    last = curlOnce(url);
    if (last.code === "200") return last;
    // Some hosts, including Medium, answer bots with a temporary 403.
    if (!["403", "429", "500", "502", "503", "504", "000"].includes(last.code)) return last;
    if (attempt < 5) sleep(1500 * attempt);
  }
  return last;
}

function validateSvg(file, label) {
  if (!existsSync(file)) {
    fail(`${label} is missing`);
    return "";
  }
  const data = readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim();
  if (!statSync(file).isFile() || data.length < 200) {
    fail(`${label} is empty or too small`);
    return data;
  }
  if (!data.startsWith("<svg") || !data.endsWith("</svg>")) {
    fail(`${label} is not a complete SVG document`);
  }
  if (!/xmlns=["']http:\/\/www\.w3\.org\/2000\/svg["']/.test(data)) {
    fail(`${label} has no SVG namespace`);
  }
  if (!/\bviewBox=["'][^"']+["']/.test(data)) {
    fail(`${label} has no viewBox`);
  }
  if (/\uFFFD/.test(data)) {
    fail(`${label} contains replacement characters`);
  }
  const stack = [];
  for (const raw of data.match(/<[^>]+>/g) || []) {
    if (/^<[!?]/.test(raw) || /\/>$/.test(raw)) continue;
    const close = /^<\/([a-zA-Z][\w:-]*)/.exec(raw);
    if (close) {
      const open = stack.pop();
      if (open !== close[1]) {
        fail(`${label} has unbalanced tag </${close[1]}> (expected </${open || "none"}>)`);
        break;
      }
      continue;
    }
    const open = /^<([a-zA-Z][\w:-]*)/.exec(raw);
    if (open) stack.push(open[1]);
  }
  if (stack.length) fail(`${label} has unclosed tags: ${stack.slice(0, 5).join(", ")}`);
  return data;
}

function walkSvg(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walkSvg(full, out);
    else if (name.toLowerCase().endsWith(".svg")) out.push(full);
  }
  return out;
}

function main() {
  const markdown = readFileSync(README, "utf8");
  const targets = extractTargets(markdown);
  lines.push(`README targets: ${targets.length}`);

  for (const { kind, value } of targets) {
    if (!value) {
      fail(`${kind} has an empty URL`);
      continue;
    }
    if (hasWhitespace(value)) {
      fail(`${kind} URL has whitespace or a line break: ${JSON.stringify(value)}`);
      continue;
    }
    let url = value;
    if (!/^https?:\/\//i.test(value)) {
      const rel = value.split(/[?#]/)[0];
      const local = path.join(ROOT, rel);
      if (!existsSync(local)) {
        fail(`${kind} local target is missing: ${value}`);
        continue;
      }
      if (kind === "image" && rel.toLowerCase().endsWith(".svg")) {
        validateSvg(local, `local SVG ${rel}`);
      }
      url = RAW_BASE + value;
    }
    const { code, error } = curlStatus(url);
    if (code === "200") ok(`${kind} ${code} ${value}`);
    else fail(`${kind} ${code} ${value}${error ? ` (${error})` : ""}`);
  }

  const svgFiles = [
    ...walkSvg(path.join(ROOT, "assets")),
    ...walkSvg(path.join(ROOT, "profile-summary-card-output")),
  ].sort();
  lines.push(`Local SVG assets: ${svgFiles.length}`);
  for (const file of svgFiles) {
    const rel = path.relative(ROOT, file).replaceAll("\\", "/");
    const data = validateSvg(file, rel);
    if (data && !problems.some((p) => p.includes(rel))) ok(`SVG valid ${rel} (${data.length} bytes)`);
  }

  const tinyPath = path.join(ROOT, "assets", "tiny-analyst.svg");
  const tiny = validateSvg(tinyPath, "assets/tiny-analyst.svg");
  if (tiny) {
    if (!tiny.includes("Tiny Analyst card for Parth Soni")) fail("Tiny Analyst card title is missing");
    if (!tiny.includes("TINY ANALYST")) fail("Tiny Analyst card heading is missing");
    if (tiny.includes("a small pixel desk, fed by live GitHub data")) {
      fail("Tiny Analyst card still contains the removed second line");
    }
    if (!/LIVE · UPDATED \d{1,2} [A-Z]{3} \d{4}, \d{2}:\d{2} UTC/.test(tiny)) {
      fail("Tiny Analyst card has no update timestamp");
    }
    const stampReadme = /assets\/tiny-analyst\.svg\?v=(\d{12})/.exec(markdown);
    const stampSvg = /LIVE · UPDATED (\d{1,2}) ([A-Z]{3}) (\d{4}), (\d{2}):(\d{2}) UTC/.exec(tiny);
    if (!stampReadme) {
      fail("README has no assets/tiny-analyst.svg?v= cache stamp");
    } else if (stampSvg) {
      const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
      const month = months.indexOf(stampSvg[2]);
      const expected = `${stampSvg[3]}${String(month + 1).padStart(2, "0")}${String(Number(stampSvg[1])).padStart(2, "0")}${stampSvg[4]}${stampSvg[5]}`;
      if (stampReadme[1] !== expected) {
        fail(`Tiny Analyst cache stamp ${stampReadme[1]} does not match SVG update ${expected}`);
      } else {
        ok(`Tiny Analyst cache stamp ${stampReadme[1]} matches SVG update`);
      }
    }
  }

  for (const line of lines) console.log(line);
  if (problems.length) {
    console.error(`\n${problems.length} problem${problems.length === 1 ? "" : "s"} found.`);
    process.exit(1);
  }
  console.log(`\nProfile check passed: ${targets.length} README targets, ${svgFiles.length} local SVG assets.`);
}

main();
