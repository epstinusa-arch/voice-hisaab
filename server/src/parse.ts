// Speech parsing for Voice Hisaab.
//
// Two engines, same output shape ({ entries: [{ type, amount, person, item }] }):
//
// 1. Gemini (preferred when GEMINI_API_KEY is set): calls the Gemini API with
//    the exact system prompt the hosted version used with ctx.inference.
// 2. Rule-based fallback (no key, or the API call fails): a small Hinglish
//    parser that understands the canonical kirana phrases — udhaar/jama/
//    bikri/kharcha/ghata keywords, "X ko …" / "X ne …" person patterns, digit
//    amounts and common Hindi number words (paanch sau = 500, hazaar = 1000,
//    dedh sau = 150). The app is fully usable with NO api key.
//
// The system prompt below is copied VERBATIM from the hosted version's
// server/src/actions.ts (parseSpeech handler).

import type { EntryType, ParsedEntry } from "./actions";

const SYSTEM_PROMPT =
  "You parse a kirana (grocery) shopkeeper's spoken Hindi/Hinglish ledger notes into structured entries. The shopkeeper speaks fast, mid-rush, so decide the type from the meaning of the whole sentence. " +
  "Types: sale = bikri / becha / cash sale (money in, no person). " +
  "credit = udhaar / udhaari — goods given on credit to a named person ('Ramesh ko 500 ka udhaar diya', 'uske naam likh lo'); that person now owes the shop. " +
  "payment = jama / de diya / wapas mila — a named person paid money back to the shop ('Suresh ne 300 de diye', 'usne purana udhaar jama kar diya'). " +
  "expense = kharcha — money spent running the shop (stock kharida, rent, bijli, doodh laaya). " +
  "loss = ghata / nuksan — goods lost, spoiled, broken or stolen, or a loss taken on a deal ('200 ka ghata ho gaya', 'doodh kharab ho gaya 150 ka nuksan'); person is null unless a named person caused the loss. " +
  "One sentence can contain several entries; return every entry mentioned, in order. " +
  "amount is the rupee amount as a plain number (convert Hindi number words like 'paanch sau' to 500, 'hazaar' to 1000, 'dedh sau' to 150). " +
  "person is the customer's name exactly as spoken, or null — keep every distinct name as its own entry's person so each customer gets their own khata. item is what was bought/spent on, in the speaker's words, or null.";

const ENTRY_TYPES: readonly string[] = [
  "sale",
  "credit",
  "payment",
  "expense",
  "loss",
];

function sanitizeEntries(raw: unknown): ParsedEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedEntry[] = [];
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    const rec = e as Record<string, unknown>;
    if (typeof rec.type !== "string" || !ENTRY_TYPES.includes(rec.type)) {
      continue;
    }
    const amount =
      typeof rec.amount === "number" && Number.isFinite(rec.amount)
        ? rec.amount
        : null;
    const person =
      typeof rec.person === "string" && rec.person.trim()
        ? rec.person.trim()
        : null;
    const item =
      typeof rec.item === "string" && rec.item.trim()
        ? rec.item.trim()
        : null;
    out.push({ type: rec.type as EntryType, amount, person, item });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Engine 1: Gemini
// ---------------------------------------------------------------------------

const GEMINI_MODEL = "gemini-2.0-flash";

async function parseWithGemini(
  text: string,
  apiKey: string,
): Promise<ParsedEntry[]> {
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT",
            properties: {
              entries: {
                type: "ARRAY",
                items: {
                  type: "OBJECT",
                  properties: {
                    type: {
                      type: "STRING",
                      enum: ["sale", "credit", "payment", "expense", "loss"],
                    },
                    amount: { type: "NUMBER", nullable: true },
                    person: { type: "STRING", nullable: true },
                    item: { type: "STRING", nullable: true },
                  },
                  required: ["type", "amount", "person", "item"],
                },
              },
            },
            required: ["entries"],
          },
        },
      }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!res.ok) throw new Error(`Gemini API HTTP ${res.status}`);
  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: unknown }[] } }[];
  };
  const out = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof out !== "string") throw new Error("Gemini API: no text part");
  const parsed = JSON.parse(out) as { entries?: unknown };
  return sanitizeEntries(parsed.entries);
}

// ---------------------------------------------------------------------------
// Engine 2: rule-based Hinglish parser (no key needed)
// ---------------------------------------------------------------------------

// Hindi number words (Roman Hinglish + a few common Devanagari spellings).
const NUMBER_WORDS: Record<string, number> = {
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6,
  chhah: 6, che: 6, saat: 7, aath: 8, ath: 8, nau: 9, das: 10, gyarah: 11,
  barah: 12, terah: 13, chaudah: 14, pandrah: 15, solah: 16, satrah: 17,
  atharah: 18, unnis: 19, bees: 20, ikkis: 21, bais: 22, teis: 23,
  chaubis: 24, pachees: 25, pachis: 25, chhabbis: 26, sattais: 27,
  athais: 28, untees: 29, tees: 30, iktees: 31, battees: 32, paintees: 35,
  chalees: 40, pachaas: 50, pachas: 50, saath: 60, sattar: 70, assi: 80,
  nabbe: 90, nabhey: 90,
  "एक": 1, "दो": 2, "तीन": 3, "चार": 4, "पाँच": 5, "पांच": 5, "छह": 6,
  "सात": 7, "आठ": 8, "नौ": 9, "दस": 10,
};

const MULTIPLIERS: Record<string, number> = {
  sau: 100, "सौ": 100,
  hazaar: 1000, hazar: 1000, "हज़ार": 1000, "हजार": 1000,
  lakh: 100000, "लाख": 100000,
};

// dedh = 1.5, sawa = 1.25, dhai = 2.5 (used before sau/hazaar/lakh)
const FRACTIONS: Record<string, number> = {
  dedh: 1.5, "डेढ़": 1.5,
  sawa: 1.25, "सवा": 1.25,
  dhai: 2.5, "ढाई": 2.5,
};

const DEVANAGARI_DIGITS = "०१२३४५६७८९";
function normalizeDigits(s: string): string {
  return s.replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)));
}

function tokenize(clause: string): string[] {
  return normalizeDigits(clause)
    .toLowerCase()
    .replace(/[₹,;:!?"'()]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => t.replace(/^(rs\.?|rupees?)$/, ""));
}

// First amount in the clause: digits, or Hindi number words, incl. compounds
// like "paanch sau" (500), "do hazaar" (2000), "dedh sau" (150).
function findAmount(tokens: string[]): number | null {
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (/^\d+(\.\d+)?$/.test(t)) {
      const n = Number(t);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const next = tokens[i + 1];
    if (next && t in FRACTIONS && next in MULTIPLIERS) {
      return FRACTIONS[t]! * MULTIPLIERS[next]!;
    }
    if (next && t in NUMBER_WORDS && next in MULTIPLIERS) {
      return NUMBER_WORDS[t]! * MULTIPLIERS[next]!;
    }
    if (t in MULTIPLIERS) return MULTIPLIERS[t]!;
    if (t in NUMBER_WORDS) return NUMBER_WORDS[t]!;
  }
  return null;
}

const TYPE_CUES =
  /udhaar|udhar|उधार|jama|जमा|bikri|बिक्री|becha|बेचा|kharcha|खर्चा|kharida|kharid|ghata|घाटा|nuksan|नुकसान|kharab|खराब|kiraya|rent|bijli/;

function hasCue(clause: string): boolean {
  const l = clause.toLowerCase();
  return /\d/.test(normalizeDigits(l)) || TYPE_CUES.test(l) ||
    tokenize(l).some((t) => t in NUMBER_WORDS || t in MULTIPLIERS);
}

// Split "A, B aur C" style speech into clauses. "X aur Y" only splits when
// both sides carry their own cue, so item lists ("cheeni aur atta") stay whole.
function splitClauses(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(",")) {
    const p = part.trim();
    if (!p) continue;
    const segs = p.split(/\s+aur\s+|\s+और\s+/i).map((s) => s.trim()).filter(Boolean);
    if (segs.length > 1 && segs.every(hasCue)) out.push(...segs);
    else out.push(p);
  }
  return out;
}

function detectType(l: string): EntryType | null {
  // Order matters: "purane udhaar ke 300 jama kiye" is a payment, not credit;
  // a bare "diya" (in "udhaar diya") must NOT count as payment.
  if (/ghata|घाटा|nuksan|नुकसान|nuksaan|kharab|खराब|toot|टूट|chori|चोरी/.test(l)) return "loss";
  if (/jama|जमा|de diye|de diya|दे दिए|दे दिया|wapas|वापस|chuka diya|bhar diya|bhar diye/.test(l)) return "payment";
  if (/udhaar|udhar|udhaari|उधार/.test(l)) return "credit";
  if (/kharcha|kharch|खर्चा|kharida|kharidi|kharid|खरीदा|kiraya|किराया|rent|bijli|बिजली/.test(l)) return "expense";
  if (/bikri|बिक्री|becha|bechi|बेचा|sale/.test(l)) return "sale";
  return null;
}

const NON_NAMES = new Set([
  "us", "is", "aaj", "kal", "subah", "shaam", "doodh", "stock", "purane",
  "purana", "usne", "isne", "unhone", "उस", "इस", "आज", "कल",
]);

function extractPerson(clause: string, type: EntryType): string | null {
  const koRe = /([A-Za-z\u0900-\u097F]+)\s+(?:ko|को)(?=\s|$)/i;
  const neRe = /([A-Za-z\u0900-\u097F]+)\s+(?:ne|ने)(?=\s|$)/i;
  const order = type === "payment" ? [neRe, koRe] : [koRe, neRe];
  for (const re of order) {
    const m = clause.match(re);
    if (m && m[1] && !NON_NAMES.has(m[1].toLowerCase())) {
      const name = m[1];
      return name.charAt(0).toUpperCase() + name.slice(1);
    }
  }
  return null;
}

// Leftover clauses ("subah doodh laaya tha") become the previous entry's item
// once filler verbs/words are stripped.
const FILLER = new Set([
  "subah", "shaam", "aaj", "kal", "tha", "thi", "the", "laaya", "laya",
  "laaye", "aaya", "aayi", "gaya", "gayi", "ho", "hua", "hui", "ka", "ki",
  "ke", "me", "mein", "aur", "kharab", "खराब",
]);
function cleanItemText(clause: string): string | null {
  const words = tokenize(clause).filter((w) => !FILLER.has(w));
  return words.length ? words.join(" ") : null;
}

export function parseWithRules(rawText: string): ParsedEntry[] {
  const entries: ParsedEntry[] = [];
  let pendingItem: string | null = null;

  for (const clause of splitClauses(rawText)) {
    const lower = clause.toLowerCase();
    const type = detectType(lower);
    const amount = findAmount(tokenize(clause));

    if (type && (amount !== null || entries.length === 0)) {
      const entry: ParsedEntry = {
        type,
        amount,
        person: extractPerson(clause, type),
        item: pendingItem,
      };
      // "doodh kharab ho gaya" style: the spoiled good is the item.
      if (!entry.item && type === "loss") {
        const m = clause.match(/([A-Za-z\u0900-\u097F]+)\s+(?:kharab|खराब)/i);
        if (m?.[1]) entry.item = m[1];
      }
      entries.push(entry);
      pendingItem = null;
    } else {
      // No amount/type of its own — it's describing the previous entry's item
      // (or the next one's, if nothing has been parsed yet).
      const item = cleanItemText(clause);
      if (item) {
        const last = entries[entries.length - 1];
        if (last && !last.item) last.item = item;
        else if (!last) pendingItem = item;
      }
    }
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Entry point: Gemini when a key is configured, rules otherwise / on failure.
// ---------------------------------------------------------------------------

export async function parseSpeechText(
  text: string,
): Promise<{ entries: ParsedEntry[] }> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (apiKey) {
    try {
      const entries = await parseWithGemini(text, apiKey);
      if (entries.length > 0) return { entries };
    } catch {
      // Fall through to the rule-based parser — the app must keep working.
    }
  }
  return { entries: parseWithRules(text) };
}
