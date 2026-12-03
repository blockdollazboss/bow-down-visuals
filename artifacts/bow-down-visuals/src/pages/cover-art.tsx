import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useState, useEffect } from "react";
import { Link } from "wouter";
import {
  Disc3, Loader2, Download, AlertTriangle, ArrowLeft, RefreshCw,
  Sparkles, Type, Palette,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { OutOfCredits } from "@/components/OutOfCredits";
import ShareMenu from "@/components/ShareMenu";
import { PublishToShowcase } from "@/components/PublishToShowcase";
import { useHubProject } from "@/lib/hub-project";
import { coverArtSeedFromAsset, COVER_ART_PROMPT_MAX } from "@/lib/hub-song";
import { ProjectFlowBar } from "@/components/hub/ProjectFlowBar";
import { useActiveArtist } from "@/contexts/ActiveArtistContext";
import {
  COVER_ART_PRESETS,
  COVER_ART_STYLES,
  COVER_ART_RATIOS,
  COVER_ART_LAYOUTS,
  COVER_ART_TIERS,
  coverArtLayoutDiagram,
  getCoverArtTier,
  type CoverArtResult,
} from "@/lib/cover-art";
import { AttributionToggle } from "@/components/AttributionToggle";
import { CreationFinale } from "@/components/player/CreationFinale";
import { CreatorFontPicker } from "@/components/CreatorFontPicker";
import { creatorFontFamily } from "@/lib/creator-fonts";

/* ─── AI Cover Art Generator ────────────────────────────────────────────────
   Professional album/single/EP cover art. GPT-6 art-directs the concept +
   typography layout, then GPT Image renders the artwork (2cr standard,
   3cr premium — refunded automatically if generation fails). */

interface GenerateResponse extends CoverArtResult {
  error?: string;
}

export default function CoverArt() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { user, getAccessToken } = useAuth();
  const { addAsset, project } = useHubProject();
  const { activeArtist } = useActiveArtist();
  const { confirmedFetch } = useConfirmedApi();
  const [mode, setMode] = useState<"simple" | "custom">("simple");
  const [songTitle, setSongTitle] = useState("");
  const [artistName, setArtistName] = useState("");
  const [mood, setMood] = useState("");
  const [style, setStyle] = useState("luxury-gold");
  const [aspectRatio, setAspectRatio] = useState("1:1");
  /* Layout template — "" is Freeform: no layout is sent and the rail
     behaves exactly as it did before layouts existed. */
  const [layout, setLayout] = useState("");
  const [tier, setTier] = useState<"standard" | "premium">("standard");
  const [generating, setGenerating] = useState(false);
  /* Creator font library (Stack-200 fonts lane): the cover TITLE font,
     previewed live over the finished cover (download stays clean art). */
  const [titleFont, setTitleFont] = useState<string>("Cinzel");
  /* Virality: opt-in "Made with Bow Down Visuals" corner credit (paid export → opt-in). */
  const [attribution, setAttribution] = useState(false);
  const [result, setResult] = useState<CoverArtResult | null>(null);
  const [history, setHistory] = useState<CoverArtResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);

  /* The vault + hub project know the artist and song — prefill so nothing is retyped. */
  useEffect(() => {
    if (!artistName && activeArtist?.artist_name) setArtistName(activeArtist.artist_name);
    if (!songTitle && project.name && project.name !== "Untitled Project") setSongTitle(project.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeArtist?.artist_name]);

  /* A saved location can seed the backdrop — comes from the locations library. */
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const scene = q.get("scene");
    if (scene) {
      setMood((m) => (m ? `${m} — set against this saved location backdrop: ${scene}` : `Set against this saved location backdrop: ${scene}`));
      q.delete("scene");
      const next = q.toString();
      window.history.replaceState({}, "", `${window.location.pathname}${next ? `?${next}` : ""}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* One-click cover art presets — the shared COVER_ART_PRESETS list in lib/cover-art. */
  const tierInfo = getCoverArtTier(tier);
  const canGenerate = songTitle.trim().length > 0 && artistName.trim().length > 0 && !generating;

  async function generate() {
    if (!canGenerate) return;
    setGenerating(true);
    setError(null);
    setOutOfCredits(false);
    try {
      const res = await confirmedFetch("/api/cover-art", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        /* Confirm the selected tier's charge (registry is the standard tier's flat 200). */
        overrideCost: tierInfo.credits,
        overrideFeature: t("cover-art.confirmFeature", { defaultValue: "Cover Art" }),
        body: JSON.stringify({
          songTitle: songTitle.trim(),
          artistName: artistName.trim(),
          mood: mood.trim(),
          style,
          aspectRatio,
          /* Layout rides only when one is picked — Freeform omits the
             field entirely, keeping the request byte-identical to before. */
          ...(layout ? { layout } : {}),
          tier,
          /* Virality: opt-in attribution credit (paid export → opt-in). */
          attribution,
        }),
      });
      if (!res) return;
      const data = (await res.json()) as GenerateResponse;
      if (res.status === 402) {
        setOutOfCredits(true);
        return;
      }
      if (!res.ok) {
        throw new Error(apiErrorMessage(data, "Cover art generation failed."));
      }
      const cover: CoverArtResult = {
        url: data.url,
        path: data.path,
        artDirection: data.artDirection,
        typography: data.typography,
        creditsUsed: data.creditsUsed,
        creditsRemaining: data.creditsRemaining,
      };
      setResult(cover);
      setHistory((h) => [cover, ...h].slice(0, 12));
      if (cover.url) {
        addAsset({
          kind: "image",
          url: cover.url,
          label: songTitle ? `Cover art — ${songTitle}` : "Cover art",
          detail: artistName || undefined,
        });
      }
    } catch (err) {
      setError(plainErrorText(err, "Cover art generation failed."));
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="min-h-screen bg-black text-white">
      <main className="mx-auto max-w-4xl px-4 py-10">
        <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-white/50 hover:text-white/70 mb-6">
          <ArrowLeft className="h-4 w-4" />{t("cover-art.back")}</Link>

        <div className="flex items-center gap-3 mb-2">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/15 text-primary">
            <Disc3 className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-2xl font-black">{t("cover-art.ai_cover_art_generator")}</h1>
            <p className="text-sm text-white/50">
              Release-ready artwork with pro typography direction — {tierInfo.credits} Visual Bucs
            </p>
          </div>
        </div>

        {outOfCredits && (
          <div className="mt-4"><OutOfCredits /></div>
        )}

        {error && (
          <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-red-500/25 bg-red-500/5 px-4 py-3">
            <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
            <p role="alert" className="text-sm text-red-300/80">{error}</p>
          </div>
        )}

        {/* Spine: the song package already art-directed its cover — pull
            the song in and its coverArtPrompt seeds this desk, instead of
            the prompt dying unread in the asset meta (DE-8). */}
        <div className="mt-6">
          <ProjectFlowBar
            kinds={["song", "script"]}
            actionLabel={t("cover-art.useSong", { defaultValue: "Use song" })}
            onPick={(asset) => {
              const seed = coverArtSeedFromAsset(asset);
              if (seed.title) setSongTitle(seed.title);
              if (seed.artist) setArtistName(seed.artist);
              if (seed.coverArtPrompt) setMood(seed.coverArtPrompt);
              else if (seed.mood) setMood(seed.mood);
              else if (seed.genre) setMood(seed.genre);
              setMode("custom");
            }}
          />
        </div>

        <div className="mt-6 grid gap-6 md:grid-cols-2">
          {/* ── Controls ── */}
          <div className={`space-y-5 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            {/* Simple / Custom toggle */}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setMode("simple")}
                className={`px-4 py-2 rounded-xl text-sm font-medium transition-all ${
                  mode === "simple" ? "bg-primary text-black" : "bg-white/5 text-white/60 hover:bg-white/10"
                }`}
              >
                {t("cover-art.simple", { defaultValue: "Turbo" })}
              </button>
              <button
                type="button"
                onClick={() => setMode("custom")}
                className={`px-4 py-2 rounded-xl text-sm font-medium transition-all ${
                  mode === "custom" ? "bg-primary text-black" : "bg-white/5 text-white/60 hover:bg-white/10"
                }`}
              >
                {t("cover-art.custom", { defaultValue: "Advanced" })}
              </button>
            </div>

            {mode === "simple" && (
              <div className="space-y-4">
                <p className="text-sm text-white/60">{t("cover-art.pickVibe", { defaultValue: "Pick a vibe — one tap, done." })}</p>
                <div className="grid grid-cols-2 gap-2">
                  {COVER_ART_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setStyle(preset.style);
                        setMood(preset.mood);
                      }}
                      className="p-3 rounded-xl border border-primary/30 bg-primary/5 hover:bg-primary/10 transition-all text-center"
                    >
                      <span className="text-sm font-semibold">{preset.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {mode === "custom" && (
            <>
            <div>
              <label className="text-xs font-semibold uppercase tracking-wider text-white/50">{t("cover-art.song_title")}</label>
              <input aria-label={t("cover-art.song_title")}
                value={songTitle}
                onChange={(e) => setSongTitle(e.target.value)}
                placeholder={t("cover-art.midnight_crown")}
                maxLength={120}
                className="mt-1.5 w-full rounded-xl border border-white/[0.1] bg-black/60 px-4 py-2.5 text-sm text-white placeholder:text-white/50 focus:border-primary/60 focus:outline-none"
              />
            </div>
            <div>
              <label className="text-xs font-semibold uppercase tracking-wider text-white/50">{t("cover-art.artist_name")}</label>
              <input aria-label={t("cover-art.artist_name")}
                value={artistName}
                onChange={(e) => setArtistName(e.target.value)}
                placeholder={t("cover-art.thy_cheat_code")}
                maxLength={120}
                className="mt-1.5 w-full rounded-xl border border-white/[0.1] bg-black/60 px-4 py-2.5 text-sm text-white placeholder:text-white/50 focus:border-primary/60 focus:outline-none"
              />
            </div>
            <CreatorFontPicker
              label={t("cover-art.titleFont", { defaultValue: "Cover title font" })}
              value={titleFont}
              previewText={songTitle || artistName || undefined}
              onChange={(font) => setTitleFont(font.family)}
            />
            <div>
              <label className="text-xs font-semibold uppercase tracking-wider text-white/50">{t("cover-art.mood_genre")}<span className="normal-case text-white/50">{t("cover-art.optional")}</span>
              </label>
              <input aria-label={t("cover-art.mood_genre")}
                value={mood}
                onChange={(e) => setMood(e.target.value)}
                placeholder={t("cover-art.dark_hip_hop_triumphant_late_nig")}
                maxLength={COVER_ART_PROMPT_MAX}
                className="mt-1.5 w-full rounded-xl border border-white/[0.1] bg-black/60 px-4 py-2.5 text-sm text-white placeholder:text-white/50 focus:border-primary/60 focus:outline-none"
              />
            </div>

            <div>
              <label className="text-xs font-semibold uppercase tracking-wider text-white/50">{t("cover-art.style")}</label>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {COVER_ART_STYLES.map((s) => (
                  <button
                    key={s.key}
                    onClick={() => setStyle(s.key)}
                    className={`rounded-xl border p-2.5 text-left transition ${
                      style === s.key
                        ? "border-primary/70 bg-primary/10"
                        : "border-white/[0.08] bg-white/[0.02] hover:border-white/20"
                    }`}
                  >
                    <span className={`block h-8 rounded-lg bg-gradient-to-br ${s.swatch} mb-1.5`} />
                    <span className="block text-xs font-bold">{s.label}</span>
                    <span className="block text-[10px] text-white/50">{s.blurb}</span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold uppercase tracking-wider text-white/50">{t("cover-art.format")}</label>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {COVER_ART_RATIOS.map((r) => (
                  <button
                    key={r.key}
                    onClick={() => setAspectRatio(r.key)}
                    className={`rounded-xl border px-3 py-2.5 text-center transition ${
                      aspectRatio === r.key
                        ? "border-primary/70 bg-primary/10"
                        : "border-white/[0.08] bg-white/[0.02] hover:border-white/20"
                    }`}
                  >
                    <span className="block text-xs font-bold">{r.label}</span>
                    <span className="block text-[10px] text-white/50">{r.blurb}</span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold uppercase tracking-wider text-white/50">{t("cover-art.layout", { defaultValue: "Layout" })}<span className="normal-case text-white/50">{t("cover-art.optional")}</span>
              </label>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {/* Freeform — nothing is sent; the art director free-styles
                    the typography (the pre-layout behavior). */}
                <button
                  type="button"
                  onClick={() => setLayout("")}
                  className={`rounded-xl border p-2.5 text-left transition ${
                    layout === ""
                      ? "border-primary/70 bg-primary/10"
                      : "border-white/[0.08] bg-white/[0.02] hover:border-white/20"
                  }`}
                >
                  <span className={`relative block aspect-square overflow-hidden rounded-lg border border-dashed mb-1.5 ${isLight ? "border-[#C9A84C]/50 bg-[#EFE3C2]" : "border-white/20 bg-white/[0.03]"}`}>
                    <span className={`absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-[10px] font-black ${isLight ? "text-[#7A5E1E]" : "text-white/50"}`}>Aa</span>
                  </span>
                  <span className="block text-xs font-bold">{t("cover-art.layoutFreeform", { defaultValue: "Freeform" })}</span>
                  <span className="block text-[10px] text-white/50">{t("cover-art.layoutFreeformBlurb", { defaultValue: "Art director's choice" })}</span>
                </button>
                {COVER_ART_LAYOUTS.map((l) => {
                  const d = coverArtLayoutDiagram(l);
                  return (
                    <button
                      key={l.key}
                      type="button"
                      onClick={() => setLayout(l.key)}
                      className={`rounded-xl border p-2.5 text-left transition ${
                        layout === l.key
                          ? "border-primary/70 bg-primary/10"
                          : "border-white/[0.08] bg-white/[0.02] hover:border-white/20"
                      }`}
                    >
                      {/* Schematic derived from the layout's own placement
                          spec — the picture is the composition you get. */}
                      <span className={`relative block aspect-square overflow-hidden rounded-lg border mb-1.5 ${isLight ? "border-[#C9A84C]/40 bg-[#EFE3C2]" : "border-white/10 bg-black/40"}`}>
                        <span
                          className="absolute bg-primary/25"
                          style={{ top: d.subject.top, left: d.subject.left, width: d.subject.width, height: d.subject.height }}
                        />
                        {d.title && (
                          <span
                            className={`absolute h-[9%] rounded-sm ${isLight ? "bg-[#7A5E1E]" : "bg-white/80"}`}
                            style={{ top: d.title.top, left: d.title.left, width: d.title.width }}
                          />
                        )}
                        {d.artist && (
                          <span
                            className={`absolute h-[6%] rounded-sm ${isLight ? "bg-[#7A5E1E]/50" : "bg-white/45"}`}
                            style={{ top: d.artist.top, left: d.artist.left, width: d.artist.width }}
                          />
                        )}
                        {d.badge && (
                          <span
                            className="absolute h-[13%] w-[13%] rounded-sm bg-primary"
                            style={{ bottom: d.badge.bottom, right: d.badge.right }}
                          />
                        )}
                      </span>
                      <span className="block text-xs font-bold">{l.label}</span>
                      <span className="block text-[10px] text-white/50">{l.blurb}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="text-xs font-semibold uppercase tracking-wider text-white/50">{t("cover-art.detail_level")}</label>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {COVER_ART_TIERS.map((tr) => (
                  <button
                    key={tr.key}
                    onClick={() => setTier(tr.key)}
                    className={`rounded-xl border px-3 py-2.5 text-left transition ${
                      tier === tr.key
                        ? "border-primary/70 bg-primary/10"
                        : "border-white/[0.08] bg-white/[0.02] hover:border-white/20"
                    }`}
                  >
                    <span className="block text-xs font-bold">
                      {t(`cover-art.tier.${tr.key}.label`, { defaultValue: tr.label })} <span className="text-primary">· {tr.credits} VB</span>
                    </span>
                    <span className="block text-[10px] text-white/50">{t(`cover-art.tier.${tr.key}.blurb`, { defaultValue: tr.blurb })}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Attribution — the virality playbook, opt-in for paid exports */}
            <AttributionToggle checked={attribution} onChange={setAttribution} disabled={generating} />

            <button
              onClick={generate}
              disabled={!canGenerate}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-5 py-3 text-sm font-black text-black transition hover:brightness-110 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {generating ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />{t("cover-art.art_directing_your_cover")}</>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" /> {t("cover-art.generateBtn", { defaultValue: "Generate cover · {{credits}} Visual Bucs", credits: tierInfo.credits })}
                </>
              )}
            </button>
            {!user && (
              <p className="text-xs text-white/50 text-center">{t("cover-art.sign_in_to_generate_your_covers")}</p>
            )}
            </>
            )}
          </div>

          {/* ── Result ── */}
          <div className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            {!result && !generating && (
              <div className="flex h-full min-h-[320px] flex-col items-center justify-center text-center">
                <Disc3 className="h-10 w-10 text-white/50 mb-3" />
                <p className="text-sm text-white/50 max-w-[220px]">{t("cover-art.your_cover_art_appears_here_ente")}</p>
              </div>
            )}
            {generating && !result && (
              <div className="flex h-full min-h-[320px] flex-col items-center justify-center text-center">
                <Loader2 className="h-8 w-8 text-primary animate-spin mb-3" />
                <p className="text-sm text-white/50">{t("cover-art.ai_is_art_directing_your_cover")}</p>
                <p className="text-xs text-white/50 mt-1">{t("cover-art.concept_typography_then_the_artw")}</p>
              </div>
            )}
            {result && (
              <div>
                <div className="relative overflow-hidden rounded-xl border border-white/[0.1]">
                  <img src={result.url} alt={`${songTitle} cover art`} className="w-full" />
                  {/* Title preview in the picked creator font — preview only;
                      the downloaded file is the clean artwork. */}
                  {songTitle && (
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-4 pb-3 pt-10 text-center">
                      <p className="text-2xl leading-tight text-white" style={{ fontFamily: creatorFontFamily(titleFont) }}>{songTitle}</p>
                      {artistName && <p className="text-xs text-white/70" style={{ fontFamily: creatorFontFamily(titleFont) }}>{artistName}</p>}
                    </div>
                  )}
                </div>
                {songTitle && (
                  <p className="mt-1.5 text-[11px] text-white/50">{t("cover-art.titleFontPreviewNote", { defaultValue: "Title preview in {{font}} — the download is the clean artwork.", font: titleFont })}</p>
                )}
                <div className="mt-3 flex gap-2">
                  <a
                    href={result.url}
                    download={`${songTitle || "cover-art"}.png`}
                    target="_blank"
                    rel="noreferrer"
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl border border-primary/50 bg-primary/10 px-4 py-2.5 text-sm font-bold text-primary hover:bg-primary/20 transition"
                  >
                    <Download className="h-4 w-4" />{t("cover-art.download")}</a>
                  <Link
                    href={`/distribute?cover=${encodeURIComponent(result.url)}&title=${encodeURIComponent(songTitle)}`}
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-black hover:brightness-110 transition"
                  >
                    <Disc3 className="h-4 w-4" />{t("cover-art.sendToDistribute", { defaultValue: "Distribute" })}</Link>
                  <Link
                    href={`/video-editor?tab=export&canvas=1&canvasCover=${encodeURIComponent(result.url)}&canvasTitle=${encodeURIComponent(songTitle)}&canvasArtist=${encodeURIComponent(artistName)}`}
                    className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl border border-primary/50 bg-primary/10 px-4 py-2.5 text-sm font-bold text-primary hover:bg-primary/20 transition"
                    title="Turn this cover art into an 8-second Spotify Canvas loop"
                  >
                    <Sparkles className="h-4 w-4" />{t("cover-art.animateAsCanvas", { defaultValue: "Animate as Canvas" })}</Link>
                  <button
                    onClick={generate}
                    disabled={generating}
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/[0.12] px-4 py-2.5 text-sm font-bold text-white/70 hover:border-white/25 hover:text-white transition disabled:opacity-40"
                  >
                    {generating ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <RefreshCw className="h-4 w-4" />
                    )}
                    {t("cover-art.variation", { defaultValue: "Variation" })}
                  </button>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <div className="flex-1 min-w-[140px]" data-testid="btn-cover-share">
                    <ShareMenu
                      getToken={getAccessToken}
                      shareUrl={result.url}
                      text={songTitle ? `Cover art for "${songTitle}" — made with Bow Down Visuals` : "My new cover art — made with Bow Down Visuals"}
                      contentType="image"
                    />
                  </div>
                  <div className="flex-1 min-w-[140px] flex" data-testid="btn-cover-showcase">
                    <PublishToShowcase
                      mediaType="image"
                      mediaUrl={result.url}
                      thumbnailUrl={result.url}
                      defaultTitle={songTitle}
                    />
                  </div>
                </div>
                {result.typography && (
                  <div className={`mt-3 rounded-xl border p-3 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/[0.08] bg-black/40"}`}>
                    <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-primary/90 mb-1">
                      <Type className="h-3 w-3" />{t("cover-art.typography_direction")}</p>
                    <p className="text-xs text-white/55 leading-relaxed">{result.typography}</p>
                  </div>
                )}
                {result.artDirection?.palette && result.artDirection.palette.length > 0 && (
                  <div className="mt-2 flex items-center gap-2">
                    <Palette className="h-3.5 w-3.5 text-white/50" />
                    {result.artDirection.palette.map((c) => (
                      <span
                        key={c}
                        title={c}
                        className="h-6 w-6 rounded-full border border-white/20"
                        style={{ backgroundColor: c }}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* ── Recent generations ── */}
        {history.length > 1 && (
          <div className="mt-8">
            <h2 className="text-sm font-black uppercase tracking-wider text-white/50 mb-3">{t("cover-art.this_session")}</h2>
            <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-6">
              {history.map((h, i) => (
                <button
                  key={`${h.path ?? h.url}-${i}`}
                  onClick={() => setResult(h)}
                  className={`overflow-hidden rounded-xl border transition ${
                    result?.url === h.url
                      ? "border-primary/70"
                      : "border-white/[0.08] hover:border-white/25"
                  }`}
                >
                  <img loading="lazy" src={h.url} alt={`Cover variation ${i + 1}`} className="w-full aspect-square object-cover" />
                </button>
              ))}
            </div>
          </div>
        )}
      </main>

      {/* Rank 6a / stack200 C1: Cover Art has its own registered finale —
          finishing a cover hands off to PUBLISH → PRICE → PROMOTE → EARN
          under the Cover Art name. While this panel is active the Create
          shell suppresses its generic "create" finale (see create.tsx),
          so exactly one finale shows. */}
      <CreationFinale surfaceId="cover-art" />
    </div>
  );
}
