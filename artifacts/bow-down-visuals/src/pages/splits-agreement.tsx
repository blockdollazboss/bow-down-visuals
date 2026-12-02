import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useRoute, Link } from "wouter";
import { Users, Loader2, AlertTriangle, FileText, CalendarDays, RotateCcw } from "lucide-react";
import { roleLabel } from "@/lib/distribution";
import { usePageTitle } from "@/hooks/use-page-title";

/* ─── Public split agreement page (/splits/:slug) ────────────────────────────
   No auth required — this page is shared with collaborators so everyone can
   see the agreed royalty split for a release. It reads
   GET /api/distribution/splits/:slug (public) which only exposes names,
   roles, and shares — never emails or account info.
   ?ref=CODE is captured globally by App.tsx for the referral flow. */

interface AgreementSplit {
  name: string;
  role: string | null;
  share: number;
}

interface AgreementData {
  title: string;
  artistName: string;
  splits: AgreementSplit[];
  agreementVersion: number;
  effectiveFrom: string | null;
  disclaimer: string;
}

export default function SplitsAgreement() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  /* Split-role words from the catalogs (Stack 200 E-2 — the
     lib/distribution roleLabel strings table). */
  const roleStrings = {
    artist: t("distribution.roleArtist"),
    producer: t("distribution.roleProducer"),
    writer: t("distribution.roleWriter"),
    featured: t("distribution.roleFeatured"),
    collaborator: t("distribution.roleCollaborator"),
  };
  const [, params] = useRoute("/splits/:slug");
  const slug = params?.slug ?? "";

  const [data, setData] = useState<AgreementData | null>(null);
  usePageTitle(data?.title ?? t("splitsAgreement.pageTitle"), t("splitsAgreement.pageDescription"));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const res = await fetch(`/api/distribution/splits/${encodeURIComponent(slug)}`);
        const json = (await res.json().catch(() => ({}))) as {
          error?: string; message?: string;
        } & Partial<AgreementData>;
        if (!res.ok || !json.title) {
          throw new Error(apiErrorMessage(json, t("splitsAgreement.notFound")));
        }
        if (!cancelled) setData(json as AgreementData);
      } catch (err) {
        if (!cancelled) setError(plainErrorText(err, t("splitsAgreement.loadFailed")));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [slug, retryNonce, t]);

  return (
    <div className="min-h-screen bg-black text-white">
      <main className="relative mx-auto max-w-xl px-5 pb-24 pt-14 md:pt-20">
        <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center" aria-hidden="true">
          <div className="h-[240px] w-[480px] rounded-full bg-yellow-600/10 blur-[110px]" />
        </div>

        {loading ? (
          <p className="relative py-20 text-center text-sm text-white/40">
            <Loader2 className="mx-auto mb-3 h-8 w-8 animate-spin text-primary" />
            {t("splitsAgreement.loading")}
          </p>
        ) : error || !data ? (
          /* House error-card shape (unlock/review): the bare paragraph
             stranded collaborators on a mistyped or revoked splits link —
             now a retry that refetches plus a door home. */
          <div className="relative py-20 text-center" data-testid="splits-load-error">
            <AlertTriangle className="mx-auto mb-3 h-8 w-8 text-amber-400" />
            <p className="text-sm text-white/60">{error ?? t("splitsAgreement.notFound")}</p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button type="button" onClick={() => setRetryNonce((n) => n + 1)} data-testid="splits-retry-door" className="inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3 text-sm font-black text-black transition hover:brightness-110">
                <RotateCcw className="h-4 w-4" /> {t("splitsAgreement.retry")}
              </button>
              <Link href="/" data-testid="splits-home-door" className="inline-flex items-center gap-2 rounded-xl border border-white/15 px-6 py-3 text-sm font-bold text-white/80 transition hover:border-primary/50 hover:text-primary">
                {t("notFound.backToHome")}
              </Link>
            </div>
          </div>
        ) : (
          <div className="relative">
            <div className="mb-8 text-center">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-4 py-1.5 text-[11px] font-bold uppercase tracking-widest text-primary">
                <FileText className="h-3.5 w-3.5" /> {t("splitsAgreement.badge")}
              </span>
              <h1 className="mt-4 font-display text-3xl font-black md:text-4xl">{data.title}</h1>
              <p className="mt-1 text-sm text-white/55">{data.artistName}</p>
              {data.agreementVersion > 0 && (
                <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-white/40">
                  <CalendarDays className="h-3.5 w-3.5" />
                  {t("splitsAgreement.agreementVersion", { version: data.agreementVersion })}
                  {data.effectiveFrom ? ` · ${t("splitsAgreement.effective", { date: data.effectiveFrom.slice(0, 10) })}` : ""}
                </p>
              )}
            </div>

            <div className={`overflow-hidden rounded-3xl border ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
              <div className="flex items-center gap-2 border-b border-white/10 px-5 py-4">
                <Users className="h-4 w-4 text-primary" />
                <p className="text-sm font-bold">{t("splitsAgreement.agreedShares")}</p>
              </div>
              <ul className="divide-y divide-white/5">
                {data.splits.map((s, i) => (
                  <li key={`${s.name}-${i}`} className="flex items-center justify-between gap-3 px-5 py-4">
                    <div>
                      <p className="font-bold">{s.name}</p>
                      <p className="text-xs text-white/45">{roleLabel(s.role, roleStrings)}</p>
                    </div>
                    <p className="font-display text-xl font-black text-primary">{s.share}%</p>
                  </li>
                ))}
              </ul>
            </div>

            <p className="mt-6 text-center text-xs leading-relaxed text-white/40">{data.disclaimer}</p>
            <p className="mt-4 text-center text-xs text-white/50">
              {t("splitsAgreement.madeWith")} <span className="font-bold text-primary/70">Bow Down Visuals</span> {t("splitsAgreement.madeWithTagline")}
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
