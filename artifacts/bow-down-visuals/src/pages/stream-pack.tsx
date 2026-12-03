import { apiErrorMessage } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import {
  Clapperboard, Loader2, Download, AlertTriangle, CheckCircle2,
  ArrowLeft, Sparkles, RefreshCw, Image as ImageIcon, Layers,
  MonitorPlay, Bell, LayoutPanelTop, Tv, Radio, Plus,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import {
  fetchMyStreamPackAssets,
  setStreamPackAssetApplied,
  streamPackThemeBlurb,
  streamPackThemeName,
  type StreamPackAssetRecord,
} from "@/lib/stream-pack";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { OutOfCredits } from "@/components/OutOfCredits";
import { usePageTitle } from "@/hooks/use-page-title";
import { useTranslation } from "react-i18next";

/* ─── Stream Pack Generator ───────────────────────────────────────────────
   One-click branded asset bundles for streamers: overlay frames, alert
   graphics, info panels, and stream screens — all AI-generated in your
   channel's theme. 1 credit per asset (it burns GPU, so it charges).
   Honest framing: these are static graphics — alerts pop, they don't
   animate — and AI can't render true transparency, so layer the frames
   over your scene in OBS. */

interface ThemeInfo {
  id: string;
  name: string;
  blurb: string;
  swatches: [string, string, string];
}

interface AssetInfo {
  key: string;
  label: string;
  group: "Overlays" | "Alerts" | "Panels" | "Screens";
  blurb: string;
  size: string;
}

interface GeneratedAsset {
  key: string;
  label: string;
  url: string;
  path: string | null;
}

type AssetState = "pending" | "working" | "done" | "failed";

const GROUP_ICONS: Record<AssetInfo["group"], typeof Layers> = {
  Overlays: Layers,
  Alerts: Bell,
  Panels: LayoutPanelTop,
  Screens: Tv,
};

const GROUP_ORDER: Array<AssetInfo["group"]> = ["Overlays", "Alerts", "Panels", "Screens"];

/* Fallback catalog if the API is unreachable — mirrors the server list. */
const FALLBACK_CREDIT_COST = 100;

export function StreamPackTool() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { user, getAccessToken } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  /* ── Your library: every graphic you've ever generated here, read
     from the server records (not this sitting's state) — and the
     apply toggles that mark graphics for the Go Live studio tray. */
  const [library, setLibrary] = useState<StreamPackAssetRecord[] | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [channelName, setChannelName] = useState("");
  const [themes, setThemes] = useState<ThemeInfo[]>([]);
  const [assets, setAssets] = useState<AssetInfo[]>([]);
  const [creditCost, setCreditCost] = useState(FALLBACK_CREDIT_COST);
  const [themeId, setThemeId] = useState("gold-luxury");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [generating, setGenerating] = useState(false);
  const [states, setStates] = useState<Record<string, AssetState>>({});
  const [results, setResults] = useState<Record<string, GeneratedAsset>>({});
  const [failedMsg, setFailedMsg] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  const [doneCount, setDoneCount] = useState(0);

  /* Load the catalog (free endpoint) — themes + assets + price. A
     failed load is an honest error with a retry, never silently
     empty pickers (the library load below has always done this). */
  const loadCatalog = useCallback(async () => {
    try {
      const res = await fetch("/api/stream-pack/catalog");
      if (!res.ok) throw new Error(`stream-pack/catalog ${res.status}`);
      const data = await res.json() as {
        themes?: ThemeInfo[]; assets?: AssetInfo[]; creditCostPerImage?: number;
      };
      if (data.themes?.length) setThemes(data.themes);
      if (data.assets?.length) {
        setAssets(data.assets);
        setSelected(new Set(data.assets.map((a) => a.key)));
      }
      if (typeof data.creditCostPerImage === "number") setCreditCost(data.creditCostPerImage);
      setCatalogError(null);
    } catch {
      setCatalogError(t("streamPack.catalogError"));
    }
  }, [t]);

  useEffect(() => {
    void loadCatalog();
  }, [loadCatalog]);

  /* Load the durable library (members only — generation needs an
     account too). A failed load is an honest error with a retry,
     never a fake empty shelf. */
  async function loadLibrary() {
    if (!user) return;
    try {
      const assets = await fetchMyStreamPackAssets(getAccessToken);
      setLibrary(assets);
      setLibraryError(null);
    } catch {
      setLibraryError(t("streamPack.libraryError"));
    }
  }

  useEffect(() => {
    void loadLibrary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  /* Apply / unapply one library graphic for the Go Live studio tray.
     The server re-checks ownership and answers with the record as it
     now stands; the card renders from that answer. */
  async function toggleApplied(asset: StreamPackAssetRecord) {
    if (applyingId) return;
    setApplyingId(asset.id);
    try {
      const updated = await setStreamPackAssetApplied(
        getAccessToken,
        asset.id,
        !asset.appliedToStudio,
      );
      setLibrary((list) =>
        (list ?? []).map((a) => (a.id === updated.id ? updated : a)),
      );
      setLibraryError(null);
    } catch {
      setLibraryError(t("streamPack.libraryActionFailed"));
    } finally {
      setApplyingId(null);
    }
  }

  const selectedAssets = assets.filter((a) => selected.has(a.key));
  const totalCost = selectedAssets.length * creditCost;
  const activeTheme = themes.find((theme) => theme.id === themeId);

  function toggleAsset(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleGroup(group: AssetInfo["group"]) {
    const groupKeys = assets.filter((a) => a.group === group).map((a) => a.key);
    setSelected((prev) => {
      const next = new Set(prev);
      const allOn = groupKeys.every((k) => next.has(k));
      for (const k of groupKeys) {
        if (allOn) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  }

  async function generateOne(assetKey: string): Promise<boolean> {
    setStates((s) => ({ ...s, [assetKey]: "working" }));
    setFailedMsg((f) => {
      const next = { ...f };
      delete next[assetKey];
      return next;
    });
    try {
      const res = await confirmedFetch("/api/stream-pack/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelName: channelName.trim(), theme: themeId, asset: assetKey }),
      });
      if (!res) {
        setStates((s) => ({ ...s, [assetKey]: "pending" }));
        return false;
      }
      const data = await res.json() as {
        url?: string; path?: string | null; label?: string; error?: string; message?: string;
      };
      if (res.status === 402) {
        setOutOfCredits(true);
        setStates((s) => ({ ...s, [assetKey]: "failed" }));
        setFailedMsg((f) => ({ ...f, [assetKey]: t("streamPack.errorOutOfCredits") }));
        return false;
      }
      if (!res.ok || !data.url) {
        setStates((s) => ({ ...s, [assetKey]: "failed" }));
        setFailedMsg((f) => ({ ...f, [assetKey]: apiErrorMessage(data, t("streamPack.errorGenerationFailed")) }));
        return false;
      }
      const label = assets.find((a) => a.key === assetKey)?.label ?? assetKey;
      setResults((r) => ({ ...r, [assetKey]: { key: assetKey, label, url: data.url!, path: data.path ?? null } }));
      setStates((s) => ({ ...s, [assetKey]: "done" }));
      setDoneCount((c) => c + 1);
      /* The server recorded this graphic — refresh the library so it
         shows up below as a durable, applicable asset. */
      void loadLibrary();
      return true;
    } catch {
      setStates((s) => ({ ...s, [assetKey]: "failed" }));
      setFailedMsg((f) => ({ ...f, [assetKey]: t("streamPack.errorNetwork") }));
      return false;
    }
  }

  /* One click → generate every selected asset, sequentially, with progress. */
  async function generatePack() {
    if (!channelName.trim() || !user || generating || selectedAssets.length === 0) return;
    setGenerating(true);
    setError(null);
    setOutOfCredits(false);
    setDoneCount(0);
    for (const asset of selectedAssets) {
      // eslint-disable-next-line no-await-in-loop
      const ok = await generateOne(asset.key);
      if (!ok && outOfCredits) break;
    }
    setGenerating(false);
  }

  function downloadUrl(url: string, filename: string) {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.target = "_blank";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  /* Download All: sequential individual downloads (no zip dep needed). */
  function downloadAll() {
    const done = selectedAssets.filter((a) => results[a.key]);
    done.forEach((a, i) => {
      window.setTimeout(() => {
        const r = results[a.key]!;
        downloadUrl(r.url, `stream-pack-${a.key}.png`);
      }, i * 600);
    });
  }

  const generatedList = selectedAssets.filter((a) => results[a.key]);
  const busy = generating;

  return (
    <main className="mx-auto max-w-5xl px-4 py-10">
        <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-white/50 hover:text-white/70 mb-6">
          <ArrowLeft className="h-4 w-4" /> {t("streamPack.back")}
        </Link>

        <div className="flex items-center gap-3 mb-2">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/15 text-primary">
            <Clapperboard className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-2xl font-black">{t("streamPack.pageTitle")}</h1>
            <p className="text-sm text-white/50">
              {t("streamPack.pageSubtitle", { cost: creditCost })}
            </p>
          </div>
        </div>

        <div className={`mt-4 flex items-start gap-2.5 rounded-xl border px-4 py-3 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
          <Sparkles className="h-4 w-4 text-primary/70 shrink-0 mt-0.5" />
          <p className="text-xs text-white/55 leading-relaxed">
            {t("streamPack.infoBoxA")} <span className="text-white/80 font-semibold">{t("streamPack.infoBoxStatic")}</span> {t("streamPack.infoBoxB")}
          </p>
        </div>

        {catalogError && (
          <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-red-500/25 bg-red-500/5 px-4 py-3">
            <AlertTriangle className="h-4 w-4 text-red-400 shrink-0" />
            <p className="text-sm text-red-200/80">{catalogError}</p>
            <button
              onClick={() => void loadCatalog()}
              className="ml-auto shrink-0 rounded-lg border border-white/[0.12] px-3 py-1.5 text-xs font-semibold text-white/70 hover:border-white/25 transition"
            >
              {t("streamPack.retry")}
            </button>
          </div>
        )}

        {outOfCredits && (
          <div className="mt-4"><OutOfCredits /></div>
        )}

        {error && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-500/25 bg-red-500/5 px-4 py-3">
            <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
            <p role="alert" className="text-sm text-red-200/80">{error}</p>
          </div>
        )}

        {/* ── Setup ── */}
        <div className="mt-6 space-y-6">
          <div>
            <label htmlFor="sp-channel" className="text-xs font-bold text-white/50 uppercase tracking-wider">
              {t("streamPack.channelNameLabel")}
            </label>
            <input
              id="sp-channel"
              value={channelName}
              onChange={(e) => setChannelName(e.target.value.slice(0, 40))}
              placeholder={t("streamPack.channelNamePlaceholder")}
              maxLength={40}
              className="mt-2 w-full rounded-xl border border-white/[0.12] bg-white/[0.03] px-4 py-3 text-white placeholder:text-white/50 outline-none focus:border-primary/60"
            />
          </div>

          <div data-min-stars="2">
            <p className="text-xs font-bold text-white/50 uppercase tracking-wider mb-2">{t("streamPack.themeLabel")}</p>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {themes.map((theme) => (
                <button
                  key={theme.id}
                  type="button"
                  onClick={() => setThemeId(theme.id)}
                  className={`rounded-xl border px-4 py-3.5 text-left transition ${
                    themeId === theme.id
                      ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]")
                      : "border-white/[0.08] bg-white/[0.02] hover:border-white/20"
                  }`}
                >
                  <span className="flex gap-1.5 mb-2">
                    {theme.swatches.map((c) => (
                      <span
                        key={c}
                        className="h-5 w-5 rounded-full border border-white/20"
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </span>
                  <p className="font-bold text-white text-sm">{streamPackThemeName(theme, t)}</p>
                  <p className="text-xs text-white/50 mt-0.5">{streamPackThemeBlurb(theme, t)}</p>
                </button>
              ))}
            </div>
          </div>

          <div data-min-stars="5">
            <p className="text-xs font-bold text-white/50 uppercase tracking-wider mb-2">
              {t("streamPack.assetsTitle", { count: selectedAssets.length, cost: totalCost })}
            </p>
            <div className="space-y-4">
              {GROUP_ORDER.map((group) => {
                const groupAssets = assets.filter((a) => a.group === group);
                if (!groupAssets.length) return null;
                const Icon = GROUP_ICONS[group];
                const allOn = groupAssets.every((a) => selected.has(a.key));
                return (
                  <div key={group} className={`rounded-xl border px-4 py-3 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                    <button
                      type="button"
                      onClick={() => toggleGroup(group)}
                      className="flex w-full items-center gap-2 text-left"
                    >
                      <Icon className="h-4 w-4 text-primary/70" />
                      <span className="font-bold text-white text-sm">{group}</span>
                      <span className="ml-auto text-xs text-white/50">
                        {allOn ? t("streamPack.allOn") : `${groupAssets.filter((a) => selected.has(a.key)).length}/${groupAssets.length}`}
                      </span>
                    </button>
                    <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                      {groupAssets.map((a) => {
                        const st = states[a.key] ?? "pending";
                        return (
                          <label
                            key={a.key}
                            className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 transition ${
                              selected.has(a.key)
                                ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]")
                                : "border-white/[0.06] opacity-50"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={selected.has(a.key)}
                              onChange={() => toggleAsset(a.key)}
                              className="h-4 w-4 accent-yellow-500"
                            />
                            <span className="min-w-0">
                              <span className="block truncate text-sm font-semibold text-white">{a.label}</span>
                              <span className="block truncate text-xs text-white/50">{a.blurb}</span>
                            </span>
                            {st === "working" && <Loader2 className="ml-auto h-4 w-4 animate-spin text-primary shrink-0" />}
                            {st === "done" && <CheckCircle2 className="ml-auto h-4 w-4 text-green-400 shrink-0" />}
                            {st === "failed" && <AlertTriangle className="ml-auto h-4 w-4 text-red-400 shrink-0" />}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <button
            onClick={generatePack}
            disabled={!channelName.trim() || !user || busy || selectedAssets.length === 0}
            className={`w-full rounded-2xl px-6 py-4 font-bold transition disabled:cursor-not-allowed ${(!channelName.trim() || !user || selectedAssets.length === 0) && !busy ? (isLight ? "border border-[#C9A84C]/60 bg-[#EFE3C2] text-[#7A5A12] shadow-none" : "border border-primary/30 bg-primary/20 text-primary/70 shadow-none") : "bg-primary text-black hover:brightness-110"}`}
          >
            {busy ? (
              <span className="inline-flex items-center gap-2">
                <Loader2 className="h-5 w-5 animate-spin" />
                {t("streamPack.generating", { done: doneCount, total: selectedAssets.length })}
              </span>
            ) : (
              <>{t("streamPack.generatePack", { cost: totalCost })}</>
            )}
          </button>

          {busy && (
            <div className="h-2 overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full bg-primary transition-all duration-500"
                style={{ width: `${selectedAssets.length ? (doneCount / selectedAssets.length) * 100 : 0}%` }}
              />
            </div>
          )}
        </div>

        {/* ── Gallery ── */}
        {generatedList.length > 0 && (
          <div className="mt-10">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-black text-white">
                {t("streamPack.yourPack")} {activeTheme ? <span className="text-white/50 font-semibold">· {streamPackThemeName(activeTheme, t)}</span> : null}
              </h2>
              <button
                onClick={downloadAll}
                className="inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-black transition hover:brightness-110"
              >
                <Download className="h-4 w-4" /> {t("streamPack.downloadAll")}
              </button>
            </div>
            <Link
              href="/go-live"
              className="mb-4 flex items-center justify-center gap-2 rounded-xl border border-primary/40 bg-primary/10 px-5 py-3 text-sm font-bold text-primary transition hover:bg-primary/20"
            >
              <Radio className="h-4 w-4" /> {t("streamPack.goLive", { defaultValue: "Pack ready — set up your stream in Go Live" })}
            </Link>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {generatedList.map((a) => {
                const r = results[a.key]!;
                return (
                  <div key={a.key} className={`overflow-hidden rounded-2xl border ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                    <img src={r.url} alt={r.label} className="aspect-video w-full object-cover bg-black" loading="lazy" />
                    <div className="flex items-center gap-2 px-4 py-3">
                      <ImageIcon className="h-4 w-4 text-primary/70 shrink-0" />
                      <p className="truncate text-sm font-semibold text-white">{r.label}</p>
                      <span className="ml-auto flex gap-1.5 shrink-0">
                        <button aria-label={t("streamPack.regenerate", { cost: creditCost })}
                          onClick={() => generateOne(a.key)}
                          title={t("streamPack.regenerate", { cost: creditCost })}
                          data-min-stars="3"
                          className="rounded-lg border border-white/[0.12] p-2 text-white/60 hover:border-white/25 hover:text-white transition"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                        <button aria-label={t("streamPack.download")}
                          onClick={() => downloadUrl(r.url, `stream-pack-${a.key}.png`)}
                          title={t("streamPack.download")}
                          className="rounded-lg bg-primary p-2 text-black hover:brightness-110 transition"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className={`mt-4 flex items-start gap-2.5 rounded-xl border px-4 py-3 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
              <MonitorPlay className="h-4 w-4 text-primary/70 shrink-0 mt-0.5" />
              <p className="text-xs text-white/55 leading-relaxed">
                {t("streamPack.obsNote")}
              </p>
            </div>
          </div>
        )}

        {/* ── Your library ── */}
        {user && (
          <section className="mt-10" data-testid="stream-pack-library">
            <h2 className="text-lg font-black text-white">{t("streamPack.libraryTitle")}</h2>
            <p className="mt-1 text-xs leading-relaxed text-white/50">
              {t("streamPack.libraryNote")}
            </p>
            {libraryError && (
              <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-red-500/25 bg-red-500/5 px-4 py-3">
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0" />
                <p className="text-sm text-red-200/80">{libraryError}</p>
                <button
                  onClick={() => void loadLibrary()}
                  className="ml-auto shrink-0 rounded-lg border border-white/[0.12] px-3 py-1.5 text-xs font-semibold text-white/70 hover:border-white/25 transition"
                >
                  {t("streamPack.retry")}
                </button>
              </div>
            )}
            {library === null && !libraryError && (
              <p className="mt-4 inline-flex items-center gap-2 text-sm text-white/50">
                <Loader2 className="h-4 w-4 animate-spin" /> {t("streamPack.libraryLoading")}
              </p>
            )}
            {library !== null && library.length === 0 && !libraryError && (
              <p className="mt-4 text-sm text-white/50">{t("streamPack.libraryEmpty")}</p>
            )}
            {library !== null && library.length > 0 && (
              <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {library.map((asset) => {
                  const themeFound = themes.find((th) => th.id === asset.themeId);
                  const themeName = themeFound ? streamPackThemeName(themeFound, t) : undefined;
                  return (
                    <div key={asset.id} className={`overflow-hidden rounded-2xl border ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                      <img src={asset.url} alt={asset.label} className="aspect-video w-full object-cover bg-black" loading="lazy" />
                      <div className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <ImageIcon className="h-4 w-4 text-primary/70 shrink-0" />
                          <p className="truncate text-sm font-semibold text-white">{asset.label}</p>
                          <button aria-label={t("streamPack.download")}
                            onClick={() => downloadUrl(asset.url, `stream-pack-${asset.assetKey}.png`)}
                            title={t("streamPack.download")}
                            className="ml-auto shrink-0 rounded-lg border border-white/[0.12] p-2 text-white/60 hover:border-white/25 hover:text-white transition"
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        {(themeName || asset.channelName) && (
                          <p className="mt-1 truncate text-xs text-white/50">
                            {[themeName, asset.channelName].filter(Boolean).join(" · ")}
                          </p>
                        )}
                        {asset.appliedToStudio ? (
                          <div className="mt-3 flex items-center gap-2">
                            <span className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-primary/50 bg-primary/15 px-4 py-2.5 text-sm font-bold text-primary">
                              <CheckCircle2 className="h-4 w-4" />
                              {t("streamPack.inStudio")}
                            </span>
                            <button
                              onClick={() => void toggleApplied(asset)}
                              disabled={applyingId === asset.id}
                              data-testid={`library-apply-${asset.id}`}
                              className="shrink-0 rounded-xl border border-white/[0.12] px-3 py-2.5 text-xs font-semibold text-white/60 hover:border-white/25 hover:text-white transition disabled:opacity-60"
                            >
                              {applyingId === asset.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                t("streamPack.removeFromStudio")
                              )}
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => void toggleApplied(asset)}
                            disabled={applyingId === asset.id}
                            data-testid={`library-apply-${asset.id}`}
                            className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-60"
                          >
                            {applyingId === asset.id ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              <Plus className="h-4 w-4" />
                            )}
                            {t("streamPack.addToStudio")}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Failed assets with retry */}
        {Object.keys(failedMsg).length > 0 && !busy && (
          <div className="mt-6 space-y-2">
            {Object.entries(failedMsg).map(([key, msg]) => (
              <div key={key} className="flex items-center gap-2.5 rounded-xl border border-red-500/25 bg-red-500/5 px-4 py-3">
                <AlertTriangle className="h-4 w-4 text-red-400 shrink-0" />
                <p className="text-sm text-red-200/80">
                  {assets.find((a) => a.key === key)?.label ?? key}: {msg}
                </p>
                <button
                  onClick={() => generateOne(key)}
                  className="ml-auto shrink-0 rounded-lg border border-white/[0.12] px-3 py-1.5 text-xs font-semibold text-white/70 hover:border-white/25 transition"
                >
                  {t("streamPack.retry")}
                </button>
              </div>
            ))}
          </div>
        )}
    </main>
  );
}

export default function StreamPack() {
  const { t } = useTranslation();
  usePageTitle(t("streamPack.pageTitle"), t("streamPack.pageDescription"));
  return (
    <div className="min-h-screen bg-black text-white">
      <StreamPackTool />

    </div>
  );
}
