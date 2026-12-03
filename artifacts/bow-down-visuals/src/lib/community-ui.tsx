import { plainErrorText } from "./api-error";
import { useCallback, useEffect, useState } from "react";
import { Share2, Check, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useTranslation } from "react-i18next";

/* ─── Community UI shared kit (Worker 9: groups / events / DMs / explore) ──
   Gold/black luxury, cheat-code voice. Link-graph helpers keep every
   surface wired: profiles -> /artist/:slug, groups -> /groups/:slug,
   events -> /events/:id. Every card shareable with ?ref=CODE.
   Difficulty ladder (Creator Level): data-min-stars="4" on moderation +
   analytics, "5" on broadcast. Join / RSVP / chat are NEVER gated. */

export const profileLink = (slug: string) => `/artist/${slug}`;

export function timeAgo(iso: string | Date | null): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  const s = Math.max(1, Math.floor((Date.now() - t) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString();
}

/* Bound API caller (auth header attached when signed in). */
export function useCommunityApi() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const call = useCallback(
    async (path: string, opts: { method?: string; body?: unknown } = {}) => {
      const token = await getAccessToken();
      const res = await fetch(path, {
        method: opts.method ?? "GET",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: string };
      if (!res.ok) {
        /* The error message stays the contract every caller already
           reads; the full payload rides along (err.data) so surfaces
           with a structured refusal — e.g. a tier-gated channel's
           knock door (tier_gate) — can render it instead of a bare
           error line. */
        const err = new Error(data.error ?? t("communityUi.something_glitched_try_again")) as Error & { data?: unknown; status?: number };
        err.data = data;
        err.status = res.status;
        throw err;
      }
      return data;
    },
    [getAccessToken],
  );
  return {
    get: useCallback((p: string) => call(p), [call]),
    post: useCallback((p: string, body?: unknown) => call(p, { method: "POST", body: body ?? {} }), [call]),
    put: useCallback((p: string, body?: unknown) => call(p, { method: "PUT", body: body ?? {} }), [call]),
    patch: useCallback((p: string, body?: unknown) => call(p, { method: "PATCH", body: body ?? {} }), [call]),
    del: useCallback((p: string) => call(p, { method: "DELETE" }), [call]),
  };
}

/* Share button: copies a ?ref=CODE link (referral loop). */
export function ShareButton({ path, label }: { path: string; label?: string }) {
  const { t } = useTranslation();
  const buttonLabel = label ?? t("common.share");
  const api = useCommunityApi();
  const [code, setCode] = useState<string>("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api.get("/api/referrals/me").then(
      (d) => setCode(String((d as { code?: string }).code ?? "")),
      () => setCode(""),
    );
  }, [api]);
  const url = `${window.location.origin}${path}${code ? `?ref=${encodeURIComponent(code)}` : ""}`;
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(url);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          window.prompt(t("communityUi.copy_your_link"), url);
        }
      }}
      className="inline-flex items-center gap-1.5 rounded-full border border-[#e8c86a]/30 bg-[#e8c86a]/10 px-3 py-1.5 text-xs font-semibold text-[#e8c86a] hover:bg-[#e8c86a]/20 transition"
      title={t("communityUi.copy_a_shareable_link_your_referral_code")}
    >
      {copied ? <Check className="h-3.5 w-3.5" /> : <Share2 className="h-3.5 w-3.5" />}
      {copied ? t("home.copied") : buttonLabel}
    </button>
  );
}

/* Live countdown to a future date. */
export function Countdown({ to, className = "" }: { to: string | Date; className?: string }) {
  const { t } = useTranslation();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const ms = Math.max(0, new Date(to).getTime() - now);
  const d = Math.floor(ms / 86400000);
  const h = Math.floor((ms % 86400000) / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const cell = (v: number, label: string) => (
    <span className="flex flex-col items-center rounded-lg border border-[#e8c86a]/25 bg-black/60 px-3 py-2 min-w-[64px]">
      <span className="text-2xl font-bold text-[#e8c86a] tabular-nums">{String(v).padStart(2, "0")}</span>
      <span className="text-[10px] uppercase tracking-wider text-white/50">{label}</span>
    </span>
  );
  if (ms === 0) return <span className={`text-[#e8c86a] font-semibold ${className}`}>{t("communityUi.live_now")}</span>;
  return (
    <div className={`flex gap-2 ${className}`}>
      {cell(d, "days")}{cell(h, "hrs")}{cell(m, "min")}{cell(s, "sec")}
    </div>
  );
}

export function Loading({ label }: { label?: string }) {
  const { t } = useTranslation();
  const labelText = label ?? t("communityUi.loading");
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-white/60">
      <Loader2 className="h-5 w-5 animate-spin text-[#e8c86a]" /> {labelText}…
    </div>
  );
}

/* Page-load failures get friendly, actionable copy — never the server's raw
 * error string. A bare "Unauthorized" (or an internal message) as the whole
 * page is a dead end for a visitor. Action errors (join, post, create) do
 * NOT use this: they keep their server copy, which is user-facing validation. */
export function friendlyLoadError(e: unknown, what: string): string {
  const raw = plainErrorText(e, "");
  if (/unauthori|not authenticated|invalid jwt|jwt expired|session/i.test(raw)) {
    return `Your session needs a refresh — please sign in again to see ${what}.`;
  }
  if (/not found/i.test(raw)) {
    return `That ${what} couldn't be found — it may have been moved or removed.`;
  }
  return `Couldn't load ${what} right now — check your connection and try again.`;
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-xl rounded-xl border border-red-500/30 bg-red-950/30 p-6 text-center">
      <p role="alert" className="text-red-200">{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-3 rounded-full bg-[#e8c86a] px-4 py-1.5 text-sm font-bold text-black hover:bg-[#f5d67e]"
        >
          {t("shop.retryLoad")}
        </button>
      )}
    </div>
  );
}

export const goldInput =
  "w-full rounded-lg border border-white/15 bg-black/60 px-3 py-2 text-sm text-white placeholder:text-white/50 focus:border-[#e8c86a]/60 focus:outline-none";

export const goldButton =
  "rounded-full bg-[#e8c86a] px-5 py-2 text-sm font-bold text-black hover:bg-[#f5d67e] transition disabled:opacity-50";

export const ghostButton =
  "rounded-full border border-white/20 px-4 py-1.5 text-sm text-white/80 hover:border-[#e8c86a]/50 hover:text-[#e8c86a] transition";
