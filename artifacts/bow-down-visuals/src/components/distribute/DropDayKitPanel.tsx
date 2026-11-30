import { apiErrorMessage } from "../../lib/api-error";
import { plainErrorText } from "../../lib/api-error";
import { useEffect, useState } from "react";
import { Package, Loader2, Check, AlertTriangle, Clapperboard, LayoutTemplate, Timer, MailCheck, ExternalLink } from "lucide-react";
import { useTranslation } from "react-i18next";

/* ── Drop Day Kit panel (UPGRADE #169) ─────────────────────────────────
   Docked in the release editor on /distribute, under the presave
   actions. ONE TAP assembles the release's Drop Day Kit server-side
   from the release's own art + track: a teaser-short spec, a banner
   set, the countdown bound to the presave page, and the land-time
   fan heads-up riding the presave rail. The kit lands as a DRAFT —
   the creator reviews it here and activates it; activation is
   refused (by the server, named blockers shown) while the release
   has no date or no presave page. Nothing here posts, sends, or
   publishes: the banners arrive RENDERED from the release's own art
   (downloadable here; Restyle reopens one in Create), the teaser
   opens in Create pre-loaded, and the heads-up email is the
   presave sweeper's, exactly once. */

interface KitTeaser {
  createLink: string;
  durationSec: number;
}
interface KitBanner {
  size: string;
  width: number;
  height: number;
  createLink: string;
  /** The assembly render's fresh URL, minted server-side from the
   *  stored ref on every read; null = still a spec (render failed
   *  or an older kit) — the Create link is its door. */
  imageUrl?: string | null;
}
interface KitView {
  id: string;
  status: string;
  captures: number;
  kit: {
    teaser: KitTeaser | null;
    banners: KitBanner[];
    countdown: { presaveUrl: string | null; releaseDate: string | null };
    missing: string[];
  };
}

type AuthFetch = (path: string, init?: RequestInit) => Promise<Response>;

const MISSING_LABEL_KEYS: Record<string, string> = {
  audio: "wave9.dropDayKitPanel.missingAudio",
  artwork: "wave9.dropDayKitPanel.missingArtwork",
  release_date: "wave9.dropDayKitPanel.missingReleaseDate",
  presave_page: "wave9.dropDayKitPanel.missingPresavePage",
};

const STATUS_LABEL_KEYS: Record<string, string> = {
  draft: "wave9.dropDayPanel.statusDraft",
  active: "wave9.dropDayPanel.statusLive",
  landed: "wave9.dropDayPanel.statusLanded",
};

export function DropDayKitPanel(props: { releaseId: string; authFetch: AuthFetch }) {
  const { t } = useTranslation();
  const { releaseId, authFetch } = props;
  const [view, setView] = useState<KitView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [working, setWorking] = useState<"assemble" | "activate" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await authFetch(`/api/drop-day-kits/${releaseId}`);
        if (cancelled) return;
        if (res.status === 404) {
          setView(null);
        } else if (res.ok) {
          setView((await res.json()) as KitView);
        }
      } catch {
        /* A failed read just leaves the assemble state — the POST is
           idempotent (one kit per release), so retrying is safe. */
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [releaseId, authFetch]);

  async function assemble() {
    setWorking("assemble");
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch("/api/drop-day-kits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ releaseId }),
      });
      const d = (await res.json().catch(() => null)) as KitView | { error?: string } | null;
      if (!res.ok) throw new Error(apiErrorMessage(d, t("wave9.dropDayKitPanel.assemblyFailed")));
      setView(d as KitView);
      setNotice(t("wave9.dropDayKitPanel.assembleNotice"));
    } catch (e) {
      setError(plainErrorText(e, t("wave9.dropDayKitPanel.assemblyFailed")));
    } finally {
      setWorking(null);
    }
  }

  async function activate() {
    setWorking("activate");
    setError(null);
    setNotice(null);
    try {
      const res = await authFetch(`/api/drop-day-kits/${releaseId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "active" }),
      });
      const d = (await res.json().catch(() => null)) as KitView | { error?: string } | null;
      if (!res.ok) throw new Error(apiErrorMessage(d, t("wave9.dropDayKitPanel.activationFailed")));
      setView(d as KitView);
      setNotice(t("wave9.dropDayPanel.kitLive"));
    } catch (e) {
      setError(plainErrorText(e, t("wave9.dropDayKitPanel.activationFailed")));
    } finally {
      setWorking(null);
    }
  }

  const banners = view?.kit.banners ?? [];
  const renderedBanners = banners.filter((b) => b.imageUrl);
  const unrenderedBanners = banners.filter((b) => !b.imageUrl);

  const goldBtn =
    "inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-bold text-black transition hover:brightness-110 disabled:opacity-50";
  const ghostBtn =
    "inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3.5 py-2 text-xs font-bold text-white/80 transition hover:bg-white/5 disabled:opacity-50";

  return (
    <div className="mt-6 rounded-2xl border border-primary/25 bg-primary/[0.04] p-4 md:p-5" data-testid="drop-day-kit-panel">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-primary/25 bg-primary/[0.12]">
          <Package className="h-4.5 w-4.5 text-primary" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-black text-white">{t("wave9.dropDayPanel.title")}</p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-white/40">
            {t("wave9.dropDayKitPanel.blurb")}
          </p>
        </div>
        {view && (
          <span className="shrink-0 rounded-full border border-primary/40 bg-primary/10 px-2.5 py-1 text-[10px] font-bold uppercase tracking-widest text-primary">
            {STATUS_LABEL_KEYS[view.status] ? t(STATUS_LABEL_KEYS[view.status]) : view.status}
          </span>
        )}
      </div>

      {error && (
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-red-500/30 bg-red-500/[0.06] p-3 text-xs text-red-200/85">
          <AlertTriangle className="h-4 w-4 shrink-0" /> {error}
        </div>
      )}
      {notice && (
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] p-3 text-xs text-emerald-200/85">
          <Check className="h-4 w-4 shrink-0" /> {notice}
        </div>
      )}

      {!loaded ? (
        <p className="mt-3 text-xs text-white/35">{t("wave9.dropDayKitPanel.checking")}</p>
      ) : !view ? (
        <div className="mt-4">
          <button type="button" onClick={() => void assemble()} disabled={working !== null} className={goldBtn}>
            {working === "assemble" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Package className="h-4 w-4" />}
            {t("wave9.dropDayPanel.assembleButton")}
          </button>
          <p className="mt-2 text-[11px] text-white/35">
            {t("wave9.dropDayPanel.draftNote")}
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {/* Teaser */}
          <div className="flex items-center gap-3">
            <Clapperboard className="h-4 w-4 shrink-0 text-primary" />
            {view.kit.teaser ? (
              <p className="flex-1 text-xs text-white/70">
                <span className="font-bold text-white">{t("wave9.dropDayKitPanel.teaserShort")}</span> — {t("wave9.dropDayKitPanel.teaserSpec", { seconds: view.kit.teaser.durationSec })}{" "}
                <a href={view.kit.teaser.createLink} className="font-bold text-primary hover:brightness-110">
                  {t("wave9.dropDayPanel.openInCreate")} <ExternalLink className="inline h-3 w-3" />
                </a>
              </p>
            ) : (
              <p className="flex-1 text-xs text-white/40">{t("wave9.dropDayKitPanel.teaserNotAssembled")}</p>
            )}
          </div>
          {/* Banners — rendered at assembly from the release's own
              art; any banner without a render keeps its Create
              link as the door, exactly as before. */}
          <div className="flex items-start gap-3">
            <LayoutTemplate className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            {banners.length > 0 ? (
              <div className="flex-1">
                {renderedBanners.length > 0 && (
                  <p className="text-xs text-white/70">
                    <span className="font-bold text-white">{t("wave9.dropDayKitPanel.bannerSet")}</span> —{" "}
                    {renderedBanners.length === banners.length
                      ? t("wave9.dropDayKitPanel.bannersRendered")
                      : t("wave9.dropDayKitPanel.bannersPartial", { rendered: renderedBanners.length, total: banners.length })}
                  </p>
                )}
                {renderedBanners.length > 0 && (
                  <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {renderedBanners.map((b) => (
                      <figure key={b.size}>
                        <img
                          src={b.imageUrl!}
                          alt={t("wave9.dropDayKitPanel.bannerAlt", { size: b.size, width: b.width, height: b.height })}
                          loading="lazy"
                          className="w-full rounded-lg border border-white/10 object-cover"
                          style={{ aspectRatio: `${b.width} / ${b.height}` }}
                        />
                        <figcaption className="mt-1 flex items-center justify-between gap-1 text-[10px] text-white/45">
                          <span>
                            {b.size} {b.width}×{b.height}
                          </span>
                          <span className="flex shrink-0 gap-2">
                            <a href={b.imageUrl!} download className="font-bold text-primary hover:brightness-110">
                              {t("wave9.dropDayKitPanel.download")}
                            </a>
                            <a href={b.createLink} className="font-bold text-primary hover:brightness-110">
                              {t("wave9.dropDayKitPanel.restyle")}
                            </a>
                          </span>
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                )}
                {unrenderedBanners.length > 0 && (
                  <p className="mt-1.5 text-xs text-white/70">
                    {renderedBanners.length === 0 && (
                      <>
                        <span className="font-bold text-white">{t("wave9.dropDayKitPanel.bannerSet")}</span> —{" "}
                      </>
                    )}
                    {unrenderedBanners.map((b, i) => (
                      <span key={b.size}>
                        {i > 0 && " · "}
                        <a href={b.createLink} className="font-bold text-primary hover:brightness-110">
                          {b.size} {b.width}×{b.height}
                        </a>
                      </span>
                    ))}
                    {renderedBanners.length === 0 && t("wave9.dropDayKitPanel.unrenderedSuffix")}
                  </p>
                )}
              </div>
            ) : (
              <p className="flex-1 text-xs text-white/40">{t("wave9.dropDayKitPanel.bannerNotAssembled")}</p>
            )}
          </div>
          {/* Countdown + heads-up */}
          <div className="flex items-center gap-3">
            <Timer className="h-4 w-4 shrink-0 text-primary" />
            {view.kit.countdown.presaveUrl ? (
              <p className="flex-1 text-xs text-white/70">
                <span className="font-bold text-white">{t("wave9.dropDayKitPanel.countdownTitle")}</span> {t("wave9.dropDayKitPanel.countdownLivePrefix")}{" "}
                <a href={view.kit.countdown.presaveUrl} className="font-bold text-primary hover:brightness-110">
                  {t("wave9.dropDayKitPanel.presavePage")}
                </a>
                {view.kit.countdown.releaseDate ? t("wave9.dropDayKitPanel.countdownTo", { date: view.kit.countdown.releaseDate }) : "."}
              </p>
            ) : (
              <p className="flex-1 text-xs text-white/40">{t("wave9.dropDayKitPanel.countdownWaiting")}</p>
            )}
          </div>
          <div className="flex items-center gap-3">
            <MailCheck className="h-4 w-4 shrink-0 text-primary" />
            <p className="flex-1 text-xs text-white/70">
              <span className="font-bold text-white">{t("wave9.dropDayKitPanel.fanHeadsUp")}</span> {view.captures === 1 ? t("wave9.dropDayKitPanel.headsUpOne") : t("wave9.dropDayKitPanel.headsUpMany", { count: view.captures })}
            </p>
          </div>

          {view.kit.missing.length > 0 && (
            <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <p className="text-[11px] font-bold uppercase tracking-widest text-white/40">{t("wave9.dropDayKitPanel.stillMissing")}</p>
              <ul className="mt-1.5 space-y-1">
                {view.kit.missing.map((m) => (
                  <li key={m} className="text-xs text-white/55">
                    {MISSING_LABEL_KEYS[m] ? t(MISSING_LABEL_KEYS[m]) : m}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            {view.status === "draft" && (
              <button type="button" onClick={() => void activate()} disabled={working !== null} className={goldBtn}>
                {working === "activate" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                {t("wave9.dropDayPanel.activateButton")}
              </button>
            )}
            <button type="button" onClick={() => void assemble()} disabled={working !== null} className={ghostBtn}>
              {working === "assemble" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Package className="h-4 w-4" />}
              {t("wave9.dropDayPanel.reassemble")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
