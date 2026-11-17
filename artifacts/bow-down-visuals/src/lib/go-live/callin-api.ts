/**
 * callin-api.ts — the REST surface for fan call-ins (routes/
 * live-callins.ts), typed for its two callers: the fan's watch-page
 * panel and the host's go-live queue panel. Session-token auth for
 * both — call-ins are members-only by design. Errors carry the
 * server's honest message + machine code verbatim.
 */
import type { CallInEntry } from "../live-callin";
import type { IceConfig } from "../video-call";

export class CallInApiError extends Error {
  status: number;
  code: string | null;
  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function call<T>(
  path: string,
  opts: { method?: string; authToken?: string | null } = {},
): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.authToken) headers["Authorization"] = `Bearer ${opts.authToken}`;
  const res = await fetch(path, { method: opts.method ?? "GET", headers });
  const json = (await res.json().catch(() => null)) as (T & { error?: string; code?: string }) | null;
  if (!res.ok) {
    throw new CallInApiError(res.status, json?.error ?? "Something went wrong. Try again.", json?.code ?? null);
  }
  return json as T;
}

/* ── Fan doors ─────────────────────────────────────────────────────── */

export async function requestCallIn(
  streamId: string,
  authToken: string,
): Promise<{ request: CallInEntry; ice: IceConfig }> {
  return call(`/api/live-streams/${streamId}/call-ins`, { method: "POST", authToken });
}

export async function myCallIns(
  streamId: string,
  authToken: string,
): Promise<{ requests: CallInEntry[]; active: CallInEntry | null }> {
  return call(`/api/live-streams/${streamId}/call-ins/mine`, { authToken });
}

export async function cancelCallIn(
  streamId: string,
  requestId: string,
  authToken: string,
): Promise<{ request: CallInEntry }> {
  return call(`/api/live-streams/${streamId}/call-ins/${requestId}/cancel`, { method: "POST", authToken });
}

export async function leaveCallIn(
  streamId: string,
  requestId: string,
  authToken: string,
): Promise<{ request: CallInEntry }> {
  return call(`/api/live-streams/${streamId}/call-ins/${requestId}/leave`, { method: "POST", authToken });
}

/* ── Host doors ────────────────────────────────────────────────────── */

export async function listCallInQueue(
  streamId: string,
  authToken: string,
): Promise<{ requests: CallInEntry[]; waiting: CallInEntry[]; on_air: CallInEntry[] }> {
  return call(`/api/live-streams/${streamId}/call-ins`, { authToken });
}

export async function callInConfig(
  streamId: string,
  authToken: string,
): Promise<{ ice: IceConfig; relay_configured: boolean }> {
  return call(`/api/live-streams/${streamId}/call-in-config`, { authToken });
}

type HostAction = "accept" | "decline" | "mute" | "unmute" | "remove";

export async function actOnCallIn(
  streamId: string,
  requestId: string,
  action: HostAction,
  authToken: string,
): Promise<{ request: CallInEntry; ice?: IceConfig }> {
  return call(`/api/live-streams/${streamId}/call-ins/${requestId}/${action}`, { method: "POST", authToken });
}
