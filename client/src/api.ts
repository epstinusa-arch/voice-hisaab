// Typed RPC client — standalone version.
//
// Same surface as the hosted version's @hatch/space-sdk createActionClient:
// `api.<action>(args)` POSTs `{ action, args }` to `./actions` and resolves
// with the action's typed JSON response. Types come straight from
// `server/src/actions.ts` (type-only import — no server runtime is bundled).

import type { Actions } from "../../server/src/actions";

export type ApiRequest<C, K extends keyof C> = C[K] extends (
  args: infer A,
) => unknown
  ? A
  : never;

export type ApiResponse<C, K extends keyof C> = C[K] extends (
  args: never,
) => Promise<infer R>
  ? R
  : never;

async function callAction(action: string, args: unknown): Promise<unknown> {
  const res = await fetch("./actions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, args }),
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      data && typeof data === "object" && "error" in data
        ? String((data as { error: unknown }).error)
        : `Action ${action} failed (HTTP ${res.status})`;
    throw new Error(message);
  }
  return data;
}

const ACTION_NAMES = [
  "parseSpeech",
  "addEntries",
  "listEntries",
  "getSummary",
  "listCustomers",
  "listPersonEntries",
  "updateEntry",
  "deleteEntry",
] as const;

export const api: Actions = Object.fromEntries(
  ACTION_NAMES.map((name) => [
    name,
    (args: unknown) => callAction(name, args),
  ]),
) as unknown as Actions;
