import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useState, useEffect } from "react";
import { usePageTitle } from "@/hooks/use-page-title";
import { useRoute, Link } from "wouter";
import { useTranslation } from "react-i18next";
import { Mail, Loader2, CheckCircle2, AlertTriangle } from "lucide-react";

/* ─── Hosted signup landing page: /join/:handle ─────────────────────────
   Public page (no auth) — fans land here from the creator's link-in-bio,
   QR codes, video descriptions. Posts to the public subscribe endpoint. */

const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";

interface JoinList {
  name: string;
  handle: string;
  description?: string | null;
}

export default function JoinList() {
  const isLight = useIsLightTheme();
  usePageTitle("Join", "Join Bow Down Visuals — the content creator's cheat code.");
  const { t } = useTranslation();
  const [, params] = useRoute("/join/:handle");
  const handle = params?.handle ?? "";

  const [list, setList] = useState<JoinList | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!handle) return;
    fetch(`/api/email-list/join/${encodeURIComponent(handle)}`)
      .then(async (res) => {
        if (res.status === 404) { setNotFound(true); return; }
        const data = await res.json();
        setList(data.list ?? null);
      })
      .catch(() => setNotFound(true))
      .finally(() => setLoading(false));
  }, [handle]);

  async function subscribe(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim()) { setError(t("auth.emailError")); return; }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/email-list/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle, email: email.trim(), name: name.trim(), source: "landing" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(data, t("auth.signupFailed")));
      setDone(true);
    } catch (err) {
      setError(plainErrorText(err, t("auth.signupFailed")));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-black text-white">
      <main className="mx-auto max-w-xl px-5 py-16">
        {loading ? (
          <div className="flex justify-center py-16"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
        ) : notFound || !list ? (
          <div className={`rounded-2xl border p-8 text-center ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <AlertTriangle className="mx-auto h-10 w-10 text-amber-400/70" />
            <h1 className="mt-3 font-display text-2xl font-black">{t("auth.listNotFound")}</h1>
            <p className="mt-2 text-sm text-white/50">{t("auth.listNotFoundDetail")}</p>
            {/* A bad handle must not strand a new visitor — door home. */}
            <Link href="/" data-testid="join-notfound-home-door" className="mt-6 inline-block rounded-xl bg-gradient-to-r from-primary to-amber-500 px-6 py-3 text-sm font-black uppercase tracking-widest text-black transition hover:brightness-110">
              {t("auth.goHome")}
            </Link>
          </div>
        ) : done ? (
          <div className={`rounded-2xl border p-8 text-center ${isLight ? "border-emerald-600/40 bg-emerald-500/10" : "border-emerald-500/30 bg-gradient-to-b from-emerald-500/15 to-[#0d0a04]"}`}>
            <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-400" />
            <h1 className="mt-3 font-display text-2xl font-black">{t("auth.joinedTitle")}</h1>
            <p className="mt-2 text-sm text-white/60">{t("auth.welcomeTo")}<span className="font-semibold text-white">{list.name}</span>{t("auth.watchInbox")}</p>
            {/* The fan just showed intent — give them the site, not a
                dead end: Explore first, home second. */}
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <Link href="/explore" data-testid="join-done-explore-door" className="inline-block rounded-xl bg-gradient-to-r from-primary to-amber-500 px-6 py-3 text-sm font-black uppercase tracking-widest text-black transition hover:brightness-110">
                {t("auth.seeWhatsOn")}
              </Link>
              <Link href="/" data-testid="join-done-home-door" className="inline-block rounded-xl border border-white/20 px-6 py-3 text-sm font-bold text-white/80 transition hover:border-primary/60 hover:text-white">
                {t("auth.goHome")}
              </Link>
            </div>
          </div>
        ) : (
          <div className={`rounded-2xl border p-8 text-center ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-primary/[0.08] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-primary/[0.08] to-[#0d0a04]"}`}>
            <p className="inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-4 py-1.5 text-xs font-semibold uppercase tracking-widest text-primary">
              <Mail className="h-3.5 w-3.5" /> {t("auth.joinTheList")}
            </p>
            <h1 className="mt-4 font-display text-3xl font-black">{list.name}</h1>
            {list.description && <p className="mx-auto mt-2 max-w-md whitespace-pre-wrap text-sm leading-relaxed text-white/55">{list.description}</p>}

            <form onSubmit={subscribe} className="mx-auto mt-6 max-w-md space-y-3 text-left">
              <input aria-label={t("auth.namePlaceholder")} className={inputClass} type="text" placeholder={t("auth.namePlaceholder")} value={name} onChange={(e) => setName(e.target.value)} />
              <input aria-label={t("auth.emailPlaceholder")} className={inputClass} type="email" placeholder={t("auth.emailPlaceholder")} value={email} onChange={(e) => setEmail(e.target.value)} required />
              {error && (
                <p className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
                </p>
              )}
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-xl bg-gradient-to-r from-primary to-amber-500 px-4 py-3.5 text-sm font-black uppercase tracking-widest text-black transition hover:brightness-110 disabled:opacity-60"
              >
                {submitting ? <Loader2 className="mx-auto h-5 w-5 animate-spin" /> : t("auth.countMeIn")}
              </button>
              <p className="text-center text-xs text-white/50">{t("auth.noSpam")}</p>
            </form>
          </div>
        )}
      </main>

    </div>
  );
}
