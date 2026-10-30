// Model + prompt eval: scores Gemini against hand-checked answer keys, to pick a model and prompt.
//
// What it does: sends every photo in test-photos/ that has an answer key next to it
// (test0.jpeg + test0.expected.json, a list of { "title", "author" }) straight to the
// Gemini API, 3 times, and prints precision, recall, F1, author accuracy and flag
// honesty for each run plus the average.
// Calls: @google/genai directly (no retry), then parseExtraction (src/lib/extraction.ts)
// so results are cleaned up exactly as the app would show them. Uses fold (src/lib/search.ts).
// Run: npm run eval -- [--model <name>] [--prompt <file.txt>] [--photos <dir>]
//   Defaults: the app's model and prompt (src/lib/gemini.ts) and test-photos/.
//   Needs GEMINI_API_KEY in .env. Not part of `npm test`, because it costs API calls.
//
// Scoring, per run, pooled over all photos:
// - A returned book matches an expected one when the titles are equal, ignoring case,
//   accents, punctuation and spacing. Each expected book can be matched once.
// - "missing" rows have no title, so they don't count as guesses.
// - precision = matched / returned, recall = matched / expected, F1 = their harmonic mean.
// - author accuracy = share of matched books whose author also matches.
// - flag honesty = share of "ok" (green) rows that match.

import { readdir, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { parseArgs } from "node:util";
import { GoogleGenAI } from "@google/genai";
import { DEFAULT_MODEL, PROMPT } from "../src/lib/gemini";
import { extractionJsonSchema, parseExtraction, type ExtractedBook } from "../src/lib/extraction";
import { fold } from "../src/lib/search";

const RUNS = 3;
const MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
};

type Expected = { title: string; author: string };
type Counts = { returned: number; expected: number; matched: number; authorOk: number; green: number; greenOk: number };

const { values: args } = parseArgs({
  options: { model: { type: "string" }, prompt: { type: "string" }, photos: { type: "string" } },
});
const model = args.model || process.env.GEMINI_MODEL || DEFAULT_MODEL;
const prompt = args.prompt ? await readFile(args.prompt, "utf8") : PROMPT;
const dir = args.photos ?? "test-photos";

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error("GEMINI_API_KEY is not set; add it to .env");
  process.exit(1);
}
const ai = new GoogleGenAI({ apiKey });

// Test cases: photos that have an answer key.
const cases: { name: string; mime: string; image: Buffer; expected: Expected[] }[] = [];
for (const name of (await readdir(dir)).sort()) {
  const mime = MIME[extname(name).toLowerCase()];
  if (!mime) continue;
  const keyPath = join(dir, `${basename(name, extname(name))}.expected.json`);
  const key = await readFile(keyPath, "utf8").catch(() => null);
  if (key === null) {
    console.warn(`skipping ${name}: no ${keyPath}`);
    continue;
  }
  cases.push({ name, mime, image: await readFile(join(dir, name)), expected: JSON.parse(key) });
}
if (cases.length === 0) {
  console.error(`No test cases: add a <photo>.expected.json next to a photo in ${dir}/`);
  process.exit(1);
}

async function extract(image: Buffer, mimeType: string): Promise<ExtractedBook[]> {
  const response = await ai.models.generateContent({
    model,
    contents: [{ role: "user", parts: [{ inlineData: { mimeType, data: image.toString("base64") } }, { text: prompt }] }],
    config: {
      responseMimeType: "application/json",
      responseJsonSchema: extractionJsonSchema,
      temperature: 0,
      httpOptions: { timeout: 60_000 },
    },
  });
  return parseExtraction(JSON.parse(response.text ?? ""));
}

const norm = (s: string | null) => fold(s ?? "").replace(/\s+/g, " ").trim();

function score(got: ExtractedBook[], expected: Expected[]): Counts {
  const unmatched = expected.map((e) => ({ title: norm(e.title), author: norm(e.author) }));
  const c: Counts = { returned: 0, expected: expected.length, matched: 0, authorOk: 0, green: 0, greenOk: 0 };
  for (const book of got) {
    if (book.status === "missing") continue;
    c.returned++;
    if (book.status === "ok") c.green++;
    const i = unmatched.findIndex((e) => e.title === norm(book.title));
    if (i === -1) continue;
    const [hit] = unmatched.splice(i, 1);
    c.matched++;
    if (book.status === "ok") c.greenOk++;
    if (hit.author === norm(book.author)) c.authorOk++;
  }
  return c;
}

const pct = (n: number) => (Number.isNaN(n) ? "–" : `${(n * 100).toFixed(1)}%`);
const mean = (xs: number[]) => {
  const ok = xs.filter((x) => !Number.isNaN(x));
  return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : NaN;
};

console.log(`model:  ${model}\nprompt: ${args.prompt ?? "app default"}\ncases:  ${cases.length} photos × ${RUNS} runs\n`);

const runs: { precision: number; recall: number; f1: number; author: number; honesty: number }[] = [];
for (let run = 1; run <= RUNS; run++) {
  const t: Counts = { returned: 0, expected: 0, matched: 0, authorOk: 0, green: 0, greenOk: 0 };
  for (const c of cases) {
    const started = performance.now();
    try {
      const s = score(await extract(c.image, c.mime), c.expected);
      for (const k of Object.keys(t) as (keyof Counts)[]) t[k] += s[k];
      const secs = ((performance.now() - started) / 1000).toFixed(1);
      console.log(`run ${run}  ${c.name}: ${s.matched}/${s.expected} found, ${s.returned - s.matched} wrong, ${secs}s`);
    } catch (err) {
      // A failed photo is left out of this run's scores, so watch for these lines.
      console.error(`run ${run}  ${c.name}: FAILED, ${(err as Error).message}`);
    }
  }
  const precision = t.matched / t.returned;
  const recall = t.matched / t.expected;
  runs.push({
    precision,
    recall,
    f1: precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall),
    author: t.authorOk / t.matched,
    honesty: t.greenOk / t.green,
  });
}

const row = (r: (typeof runs)[number]) => ({
  precision: pct(r.precision),
  recall: pct(r.recall),
  F1: pct(r.f1),
  "author accuracy": pct(r.author),
  "flag honesty": pct(r.honesty),
});
const average = {
  precision: mean(runs.map((r) => r.precision)),
  recall: mean(runs.map((r) => r.recall)),
  f1: mean(runs.map((r) => r.f1)),
  author: mean(runs.map((r) => r.author)),
  honesty: mean(runs.map((r) => r.honesty)),
};
console.log();
console.table({ ...Object.fromEntries(runs.map((r, i) => [`run ${i + 1}`, row(r)])), average: row(average) });
