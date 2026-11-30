// Actions for Voice Hisaab — standalone server implementation.
//
// Same action names, request shapes and response shapes as the hosted
// version (which used @hatch/space-sdk + drizzle + ctx.inference). Here each
// action is a plain async function over bun:sqlite, dispatched by
// server/src/index.ts from POST /actions with a { action, args } body.
//
// The `Actions` interface below is the shared type contract: the client
// imports it type-only (import type { Actions } from "../../server/src/actions")
// exactly as it did in the hosted version.

import { db, type EntryRow } from "./db";
import { parseSpeechText } from "./parse";

export type EntryType = "sale" | "credit" | "payment" | "expense" | "loss";

export interface ParsedEntry {
  type: EntryType;
  amount: number | null;
  person: string | null;
  item: string | null;
}

export interface EntryOut {
  id: number;
  type: EntryType;
  amount: number;
  person: string | null;
  item: string | null;
  raw_text: string;
  created_at: string; // ISO string
}

export interface SummaryOut {
  today_sale: number;
  today_expense: number;
  today_credit: number;
  today_payment: number;
  today_loss: number;
  outstanding_total: number;
  people: { person: string; balance: number }[];
}

export interface CustomerOut {
  person: string;
  total_credit: number;
  total_payment: number;
  balance: number;
  entry_count: number;
  last_at: string; // ISO string
}

export interface AddEntryInput {
  type: EntryType;
  amount: number;
  person?: string | null;
  item?: string | null;
}

export interface Actions {
  parseSpeech(args: { text: string }): Promise<{ entries: ParsedEntry[] }>;
  addEntries(args: {
    rawText: string;
    entries: AddEntryInput[];
  }): Promise<{ ids: number[] }>;
  listEntries(args: { limit?: number }): Promise<{ entries: EntryOut[] }>;
  getSummary(args: Record<string, never>): Promise<SummaryOut>;
  listCustomers(args: Record<string, never>): Promise<{
    customers: CustomerOut[];
  }>;
  listPersonEntries(args: { person: string }): Promise<{ entries: EntryOut[] }>;
  updateEntry(args: {
    id: number;
    type: EntryType;
    amount: number;
    person: string | null;
    item: string | null;
  }): Promise<{ ok: true }>;
  deleteEntry(args: { id: number }): Promise<{ ok: true }>;
}

// --- validation helpers (mirroring the hosted version's zod constraints) ---

export class ActionError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const ENTRY_TYPES: readonly string[] = [
  "sale",
  "credit",
  "payment",
  "expense",
  "loss",
];

function reqObj(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new ActionError("args must be an object");
  }
  return args as Record<string, unknown>;
}

function reqText(
  v: unknown,
  field: string,
  max: number,
  { allowEmpty = false }: { allowEmpty?: boolean } = {},
): string {
  if (typeof v !== "string") throw new ActionError(`${field} must be a string`);
  const t = v.trim();
  if (!allowEmpty && t.length === 0) {
    throw new ActionError(`${field} must not be empty`);
  }
  if (t.length > max) throw new ActionError(`${field} is too long (max ${max})`);
  return t;
}

function optText(v: unknown, field: string, max: number): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") {
    throw new ActionError(`${field} must be a string or null`);
  }
  const t = v.trim();
  if (t.length > max) throw new ActionError(`${field} is too long (max ${max})`);
  return t ? t : null;
}

function reqAmount(v: unknown, field = "amount"): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 100_000_000) {
    throw new ActionError(`${field} must be a positive number up to 100000000`);
  }
  return v;
}

function reqType(v: unknown): EntryType {
  if (typeof v !== "string" || !ENTRY_TYPES.includes(v)) {
    throw new ActionError(`type must be one of ${ENTRY_TYPES.join(", ")}`);
  }
  return v as EntryType;
}

function reqId(v: unknown): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) {
    throw new ActionError("id must be a positive integer");
  }
  return v;
}

// --- row mapping -------------------------------------------------------------

function toOut(row: EntryRow): EntryOut {
  return {
    id: row.id,
    type: row.type as EntryType,
    amount: row.amount,
    person: row.person,
    item: row.item,
    raw_text: row.raw_text,
    created_at: new Date(row.created_at).toISOString(),
  };
}

function allRows(): EntryRow[] {
  return db.query("SELECT * FROM ledger_entries ORDER BY id ASC").all() as EntryRow[];
}

// Start of today in Asia/Kolkata (fixed UTC+05:30, no DST) as ms epoch.
function kolkataTodayStartMs(): number {
  const todayStr = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  return new Date(`${todayStr}T00:00:00+05:30`).getTime();
}

// --- handlers ------------------------------------------------------------------

export const handlers: { [K in keyof Actions]: (args: never) => Promise<unknown> } = {
  // Parses one spoken or typed Hinglish ledger sentence into structured
  // khata entries (bikri, udhaar, jama, kharcha) without saving anything.
  async parseSpeech(rawArgs: unknown) {
    const args = reqObj(rawArgs);
    const text = reqText(args.text, "text", 500);
    return parseSpeechText(text);
  },

  // Saves confirmed khata entries to the ledger and returns their ids.
  async addEntries(rawArgs: unknown) {
    const args = reqObj(rawArgs);
    const rawText = reqText(args.rawText, "rawText", 500);
    if (!Array.isArray(args.entries) || args.entries.length < 1 || args.entries.length > 10) {
      throw new ActionError("entries must be an array of 1 to 10 items");
    }
    const entries = (args.entries as unknown[]).map((e) => {
      const o = reqObj(e);
      return {
        type: reqType(o.type),
        amount: reqAmount(o.amount),
        person: optText(o.person, "person", 60),
        item: optText(o.item, "item", 120),
      };
    });
    const insert = db.query(
      "INSERT INTO ledger_entries (type, amount, person, item, raw_text, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
    );
    const now = Date.now();
    const ids: number[] = [];
    db.transaction(() => {
      for (const e of entries) {
        const row = insert.get(e.type, e.amount, e.person, e.item, rawText, now) as {
          id: number;
        };
        ids.push(row.id);
      }
    })();
    return { ids };
  },

  // Lists ledger entries, newest first.
  async listEntries(rawArgs: unknown) {
    const args = reqObj(rawArgs ?? {});
    let limit = 200;
    if (args.limit !== undefined) {
      if (typeof args.limit !== "number" || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 500) {
        throw new ActionError("limit must be an integer between 1 and 500");
      }
      limit = args.limit;
    }
    const rows = db
      .query("SELECT * FROM ledger_entries ORDER BY id DESC LIMIT ?")
      .all(limit) as EntryRow[];
    return { entries: rows.map(toOut) };
  },

  // Today's totals (bikri, kharcha, udhaar, jama, ghata) and each customer's
  // outstanding udhaar balance.
  async getSummary() {
    const rows = allRows();
    const todayStart = kolkataTodayStartMs();
    const sum = (type: string) =>
      rows
        .filter((r) => r.created_at >= todayStart && r.type === type)
        .reduce((acc, r) => acc + r.amount, 0);

    const balances = new Map<string, { person: string; balance: number }>();
    for (const row of rows) {
      if (row.type !== "credit" && row.type !== "payment") continue;
      if (!row.person) continue;
      const key = row.person.trim().toLowerCase();
      if (!key) continue;
      const cur = balances.get(key) ?? { person: row.person.trim(), balance: 0 };
      cur.balance += row.type === "credit" ? row.amount : -row.amount;
      balances.set(key, cur);
    }
    const people = [...balances.values()]
      .filter((p) => p.balance > 0)
      .sort((a, b) => b.balance - a.balance);

    return {
      today_sale: sum("sale"),
      today_expense: sum("expense"),
      today_credit: sum("credit"),
      today_payment: sum("payment"),
      today_loss: sum("loss"),
      outstanding_total: people.reduce((acc, p) => acc + p.balance, 0),
      people,
    };
  },

  // Every named customer as their own khata column: total udhaar diya, total
  // jama, balance still owed, entry count and last activity.
  async listCustomers() {
    const rows = allRows();
    const map = new Map<
      string,
      {
        person: string;
        total_credit: number;
        total_payment: number;
        entry_count: number;
        last_at: number;
      }
    >();
    for (const row of rows) {
      if (!row.person) continue;
      const key = row.person.trim().toLowerCase();
      if (!key) continue;
      const cur = map.get(key) ?? {
        person: row.person.trim(),
        total_credit: 0,
        total_payment: 0,
        entry_count: 0,
        last_at: row.created_at,
      };
      if (row.type === "credit") cur.total_credit += row.amount;
      if (row.type === "payment") cur.total_payment += row.amount;
      cur.entry_count += 1;
      if (row.created_at > cur.last_at) cur.last_at = row.created_at;
      map.set(key, cur);
    }
    const customers = [...map.values()]
      .map((c) => ({
        person: c.person,
        total_credit: c.total_credit,
        total_payment: c.total_payment,
        balance: c.total_credit - c.total_payment,
        entry_count: c.entry_count,
        last_at: new Date(c.last_at).toISOString(),
      }))
      .sort((a, b) => b.last_at.localeCompare(a.last_at));
    return { customers };
  },

  // One customer's own khata: every entry under that name, newest first.
  async listPersonEntries(rawArgs: unknown) {
    const args = reqObj(rawArgs);
    const person = reqText(args.person, "person", 60);
    const key = person.toLowerCase();
    const rows = db
      .query("SELECT * FROM ledger_entries ORDER BY id DESC LIMIT 500")
      .all() as EntryRow[];
    return {
      entries: rows
        .filter((row) => row.person?.trim().toLowerCase() === key)
        .map(toOut),
    };
  },

  // Corrects one saved ledger entry's type, amount, person or item.
  async updateEntry(rawArgs: unknown) {
    const args = reqObj(rawArgs);
    const id = reqId(args.id);
    const type = reqType(args.type);
    const amount = reqAmount(args.amount);
    const person = optText(args.person, "person", 60);
    const item = optText(args.item, "item", 120);
    db.query(
      "UPDATE ledger_entries SET type = ?, amount = ?, person = ?, item = ? WHERE id = ?",
    ).run(type, amount, person, item, id);
    return { ok: true as const };
  },

  // Deletes one ledger entry by id.
  async deleteEntry(rawArgs: unknown) {
    const args = reqObj(rawArgs);
    const id = reqId(args.id);
    db.query("DELETE FROM ledger_entries WHERE id = ?").run(id);
    return { ok: true as const };
  },
};

// Value-space twin of the `Actions` interface above. In the hosted version,
// `Actions` was the action map itself and client code does
// `actionFields<typeof Actions>()`; here the name simply points at the
// handler map so that expression keeps meaning "the type of the actions".
export const Actions = handlers;
