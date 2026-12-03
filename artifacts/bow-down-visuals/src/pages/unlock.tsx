import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useEffect, useState } from "react";
import { useRoute, Link } from "wouter";
import { AlertTriangle, CheckCircle2, Loader2, Lock, RotateCcw, Share2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { usePageTitle } from "@/hooks/use-page-title";
import { useTranslation } from "react-i18next";

/* Public unlock-gate page (/unlock/:slug). The gate's content link is
   never in this page's data — it arrives only after the server verifies
   the fan's follow (real follows graph) or recorded share. */

interface GateInfo { slug: string; title: string; action: "follow" | "share"; contentLabel: string; active: boolean }

export default function UnlockGatePage() {
  const { t } = useTranslation();
  usePageTitle(t("groupDetail.unlock"), t("unlock.unlock_exclusive_content_on_bow_down_visuals"));
  const { user, getAccessToken } = useAuth();
  const [, params] = useRoute("/unlock/:slug");
  const slug = params?.slug ?? "";
  const [gate, setGate] = useState<GateInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "working" | "unlocked" | "locked">("idle");
  const [contentUrl, setContentUrl] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    (async () => {
      setError(null);
      try {
        const res = await fetch(`/api/promote/unlock-gates/${encodeURIComponent(slug)}`);
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.gate) throw new Error(apiErrorMessage(json, t("unlock.this_unlock_link_doesn_t_exist")));
        setGate(json.gate);
      } catch (e) { setError(plainErrorText(e, t("unlock.couldn_t_load_this_gate"))); }
    })();
  }, [slug, retryNonce]);

  async function tryUnlock() {
    if (!user) { window.location.href = `/login?next=${encodeURIComponent(`/unlock/${slug}`)}`; return; }
    setState("working"); setMsg(null);
    try {
      const token = await getAccessToken();
      const res = await fetch(`/api/promote/unlock-gates/${encodeURIComponent(slug)}/unlock`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({}),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.unlocked) { setState("unlocked"); setContentUrl(json.contentUrl); return; }
      setState("locked");
      setMsg(apiErrorMessage(json, t("unlock.not_unlocked_yet_complete_the_step_first")));
    } catch { setState("locked"); setMsg(t("unlock.couldn_t_check_the_unlock_try_again")); }
  }

  async function doShare() {
    if (!user) { window.location.href = `/login?next=${encodeURIComponent(`/unlock/${slug}`)}`; return; }
    const url = window.location.href;
    const canShare = typeof navigator !== "undefined" && "share" in navigator;
    try {
      if (canShare) await navigator.share({ title: gate?.title ?? t("beats.tierExclusiveLabel"), url });
      else await navigator.clipboard.writeText(url);
    } catch { /* dismissed — the share still needs recording below */ }
    try {
      const token = await getAccessToken();
      await fetch(`/api/promote/unlock-gates/${encodeURIComponent(slug)}/record-share`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ channel: canShare ? "native" : "copy" }),
      });
      setMsg(t("unlock.share_recorded_on_your_account_now_unlock_it"));
    } catch { setMsg(t("unlock.couldn_t_record_your_share_try_again")); }
  }

  return (
    <div className="min-h-screen bg-black text-white">
      <main className="mx-auto max-w-xl px-5 pb-24 pt-16">
        <div className="rounded-3xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-8 text-center md:p-12">
          {error ? (
            /* House error-card shape (review/presave/plan-public): the
               bare red paragraph stranded fans on a failed gate load —
               now a retry that refetches plus a door home. */
            <div data-testid="unlock-load-error">
              <AlertTriangle className="mx-auto h-10 w-10 text-red-300" />
              <p role="alert" className="mt-4 text-sm text-red-300">{error}</p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button type="button" onClick={() => setRetryNonce((n) => n + 1)} data-testid="unlock-retry-door" className="inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3 text-sm font-black text-black transition hover:brightness-110">
                  <RotateCcw className="h-4 w-4" /> {t("shop.retryLoad")}
                </button>
                <Link href="/" data-testid="unlock-home-door" className="inline-flex items-center gap-2 rounded-xl border border-white/15 px-6 py-3 text-sm font-bold text-white/80 transition hover:border-primary/50 hover:text-primary">
                  {t("tipPage.backHome")}
                </Link>
              </div>
            </div>
          ) : !gate ? (
            <p className="text-sm text-white/50"><Loader2 className="mx-auto mb-3 h-8 w-8 animate-spin text-primary" />{t("shorts.loading")}</p>
          ) : (
            <>
              <Lock className="mx-auto h-10 w-10 text-primary" />
              <h1 className="mt-4 font-display text-2xl font-black">{gate.title}</h1>
              <p className="mt-2 text-sm text-white/55">
                {gate.action === "follow"
                  ? t("unlock.follow_the_artist_on_bow_down_visuals_to")
                  : t("unlock.share_this_page_to_unlock_your_share_is")}
              </p>
              {gate.action === "share" && state !== "unlocked" && (
                <button onClick={doShare} className="mt-5 inline-flex items-center gap-2 rounded-xl border border-white/15 px-5 py-2.5 text-sm font-bold text-white/80 transition hover:border-primary/50 hover:text-primary">
                  <Share2 className="h-4 w-4" /> {t("linkInBio.public.share")}
                </button>
              )}
              {state === "unlocked" && contentUrl ? (
                <a href={contentUrl} target="_blank" rel="noreferrer" className="mt-5 inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3 text-sm font-black text-black transition hover:brightness-110">
                  <CheckCircle2 className="h-4 w-4" /> {gate.contentLabel || "Open your unlock"}
                </a>
              ) : (
                <button onClick={tryUnlock} disabled={state === "working"} className="ml-2 mt-5 inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-60">
                  {state === "working" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}
                  {user ? t("unlock.unlock_it") : t("unlock.sign_in_to_unlock")}
                </button>
              )}
              {msg && <p className={`mt-3 text-xs ${state === "locked" ? "text-amber-300" : "text-emerald-300"}`}>{msg}</p>}
              <p className="mt-6 text-xs text-white/50">{t("hubSpine.madeWith")}</p>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
