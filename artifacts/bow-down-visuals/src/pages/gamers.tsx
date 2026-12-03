import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { GAMERS_IDEAS_COST } from "@/lib/gamers-prices";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useState } from "react";
import { Link } from "wouter";
import {
  Gamepad2, Trophy, Zap, Sparkles, Layers, Image as ImageIcon, Scissors,
  Film, Copy, Check, Loader2, ChevronRight, Cpu, Monitor, Mic, Camera,
  Lightbulb, Flame, Tag, Radio, Clapperboard, Wand2,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { OutOfCredits } from "@/components/OutOfCredits";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useTranslation } from "react-i18next";

/* ─── Home of Gamers ──────────────────────────────────────────────────────
   The gaming wing of Bow Down Visuals: dark arena background, neon/RGB
   accents, esports energy — its own world, not the gold/black luxury theme.
   Everything on this page ships fully populated: the AI generator comes
   pre-filled with a game and shows a labeled sample output on first load,
   the ticker/setup/playbook are curated editorial — zero empty states. */

type ContentTypeKey = "stream" | "video" | "shorts";

const CONTENT_TYPES: { key: ContentTypeKey; label: string; blurb: string }[] = [
  { key: "stream", label: "goLive.streamFallback", blurb: "worldDeskRemainder.gamTypeStreamBlurb" },
  { key: "video", label: "tutorials.video", blurb: "worldDeskRemainder.gamTypeVideoBlurb" },
  { key: "shorts", label: "nav.shorts", blurb: "worldDeskRemainder.gamTypeShortsBlurb" },
];

interface IdeasResponse {
  titles?: string[];
  videoIdeas?: string[];
  tags?: string[];
  creditsUsed?: number;
  creditsRemaining?: number;
  error?: string;
  message?: string;
}

/* Curated sample output so the generator looks alive on first load —
   clearly labeled as a sample; real AI output replaces it on generate. */
const SAMPLE_TITLES = [
  "gamers.radiant_grind_day_12_no_breaks_no_mercy",
  "gamers.i_1v5_clutched_with_1hp_and_my_chat_lost_it",
  "gamers.iron_to_immortal_the_comeback_arc_starts_now",
  "gamers.pro_coach_reviews_my_vod_live_roast_incoming",
  "gamers.ranked_but_every_death_10_pushups",
];
const SAMPLE_IDEAS = [
  "gamers.i_hired_a_radiant_coach_for_7_days_here_s",
  "gamers.testing_the_worst_ranked_agent_combos_so",
  "gamers.1v1ing_viewers_until_i_lose_winner_gets_a",
  "gamers.breaking_down_a_pro_aim_routine_frame_by",
  "gamers.ranked_with_randoms_zero_comms_full_chaos",
];
const SAMPLE_TAGS = [
  "valorant", "valorantclips", "rankedgrind", "fps", "pcgaming",
  "clutch", "gaming", "twitch", "radiant", "aimtraining",
];

const TRENDING_GAMES = [
  { name: "Valorant", tag: "gamers.tactical_fps" },
  { name: "Fortnite", tag: "gamers.battle_royale" },
  { name: "Call of Duty", tag: "gamers.fps" },
  { name: "Minecraft", tag: "gamers.sandbox" },
  { name: "GTA VI", tag: "gamers.open_world" },
  { name: "League of Legends", tag: "gamers.moba" },
  { name: "Apex Legends", tag: "gamers.battle_royale" },
  { name: "Roblox", tag: "gamers.ugc_platform" },
  { name: "Elden Ring", tag: "gamers.soulslike" },
  { name: "Rocket League", tag: "gamers.sports" },
];

interface ToolCard {
  href: string;
  label: string;
  icon: LucideIcon;
  blurb: string;
  accent: string;
  glow: string;
}

const TOOL_CARDS: ToolCard[] = [
  {
    href: "/stream-pack",
    label: "worldDeskRemainder.gamToolOverlaysLabel",
    icon: Layers,
    blurb: "worldDeskRemainder.gamToolOverlaysBlurb",
    accent: "text-cyan-300",
    glow: "hover:border-cyan-400/60 hover:shadow-[0_0_36px_-8px_rgba(0,240,255,0.5)]",
  },
  {
    href: "/thumbnail-maker",
    label: "worldDeskRemainder.gamToolThumbnailsLabel",
    icon: ImageIcon,
    blurb: "worldDeskRemainder.gamToolThumbnailsBlurb",
    accent: "text-fuchsia-400",
    glow: "hover:border-fuchsia-400/60 hover:shadow-[0_0_36px_-8px_rgba(255,43,214,0.5)]",
  },
  {
    href: "/promo-clip",
    label: "worldDeskRemainder.gamToolClipsLabel",
    icon: Scissors,
    blurb: "worldDeskRemainder.gamToolClipsBlurb",
    accent: "text-lime-300",
    glow: "hover:border-lime-300/60 hover:shadow-[0_0_36px_-8px_rgba(182,255,46,0.45)]",
  },
  {
    href: "/intros-outros",
    label: "worldDeskRemainder.gamToolIntrosLabel",
    icon: Film,
    blurb: "worldDeskRemainder.gamToolIntrosBlurb",
    accent: "text-violet-400",
    glow: "hover:border-violet-400/60 hover:shadow-[0_0_36px_-8px_rgba(124,58,237,0.55)]",
  },
  {
    href: "/hooks",
    label: "worldDeskRemainder.gamToolHooksLabel",
    icon: Zap,
    blurb: "worldDeskRemainder.gamToolHooksBlurb",
    accent: "text-amber-300",
    glow: "hover:border-amber-300/60 hover:shadow-[0_0_36px_-8px_rgba(252,211,77,0.45)]",
  },
  {
    href: "/go-live",
    label: "worldDeskRemainder.gamToolMultistreamLabel",
    icon: Radio,
    blurb: "worldDeskRemainder.gamToolMultistreamBlurb",
    accent: "text-rose-400",
    glow: "hover:border-rose-400/60 hover:shadow-[0_0_36px_-8px_rgba(251,113,133,0.5)]",
  },
];

const SETUP_OF_THE_DAY = {
  name: "gamers.the_neon_citadel",
  tagline: "gamers.a_4k_ready_battle_station_tuned_for",
  parts: [
    { icon: Cpu, item: "RTX 5080 GPU", note: "gamers.4k_high_refresh_gaming_while_encoding_the" },
    { icon: Monitor, item: '27" 360Hz OLED', note: "gamers.see_them_before_they_see_you_motion_clarity" },
    { icon: Mic, item: "Shure SM7dB", note: "gamers.broadcast_voice_with_the_preamp_built_in" },
    { icon: Camera, item: "Sony ZV-E10", note: "gamers.that_crisp_facecam_look_the_big_streamers" },
    { icon: Lightbulb, item: "2× RGB light panels", note: "gamers.match_your_overlay_palette_lighting_is" },
  ],
};

const PLAYBOOK_TIPS = [
  {
    title: "gamers.open_with_the_play_not_the_lobby",
    body: "gamers.the_first_30_seconds_decide_everything",
  },
  {
    title: "gamers.clip_it_while_it_s_hot",
    body: "gamers.mark_timestamps_mid_stream_your_future_self",
  },
  {
    title: "gamers.title_like_a_thumbnail",
    body: "gamers.curiosity_stakes_in_under_70_characters_if",
  },
  {
    title: "gamers.raid_up_not_down",
    body: "gamers.end_every_stream_by_sending_your_community",
  },
];

const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-cyan-400/60 focus:ring-1 focus:ring-cyan-400/40";

function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  }
  return (
    <button
      type="button"
      onClick={copy}
      title={t("gamers.copy")}
      className="shrink-0 rounded-lg border border-white/10 p-1.5 text-white/50 transition hover:border-cyan-400/50 hover:text-cyan-300"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-lime-300" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

export default function GamersHub() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { user, getAccessToken, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();

  /* ── AI generator state (pre-filled so nothing waits on the user) ── */
  const [game, setGame] = useState("Valorant");
  const [niche, setNiche] = useState("");
  const [contentType, setContentType] = useState<ContentTypeKey>("stream");
  const [titles, setTitles] = useState<string[]>(SAMPLE_TITLES);
  const [videoIdeas, setVideoIdeas] = useState<string[]>(SAMPLE_IDEAS);
  const [tags, setTags] = useState<string[]>(SAMPLE_TAGS);
  const [isSample, setIsSample] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);

  async function authedPost(body: Record<string, unknown>) {
    const token = await getAccessToken().catch(() => null);
    return confirmedFetch("/api/gamers/ideas", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  async function generate() {
    if (loading || !user) return;
    if (!game.trim()) {
      setError(t("gamers.tell_us_which_game_first_the_ai"));
      return;
    }
    setLoading(true);
    setError(null);
    setOutOfCredits(false);
    try {
      const res = await authedPost({ game: game.trim(), niche: niche.trim(), contentType });
      if (!res) return; // user cancelled the credit confirmation (finally resets state)
      const data = (await res.json().catch(() => ({}))) as IdeasResponse;
      if (res.status === 402 || data.error === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      if (!res.ok || !data.titles?.length || !data.videoIdeas?.length) {
        throw new Error(apiErrorMessage(data, t("repurpose.thumbs.genFailed")));
      }
      setTitles(data.titles.slice(0, 5));
      setVideoIdeas(data.videoIdeas.slice(0, 5));
      setTags((data.tags ?? []).slice(0, 10));
      setIsSample(false);
      refreshProfile();
    } catch (e) {
      setError(plainErrorText(e, t("worldDeskRemainder.gamGeneratorHiccup")));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="gamers-scanlines relative min-h-screen bg-[#050510] text-white">

      {/* ── HERO ── */}
      <header className="relative overflow-hidden">
        <div className="gamers-grid-floor pointer-events-none absolute inset-0" aria-hidden="true" />
        <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center" aria-hidden="true">
          <div className="gamers-glow-pulse h-[260px] w-[620px] rounded-full bg-fuchsia-600/20 blur-[120px]" />
        </div>
        <div className="relative mx-auto max-w-5xl px-5 pb-16 pt-16 text-center md:pt-24">
          <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-cyan-400/40 bg-cyan-400/10 px-4 py-1.5 text-[11px] font-bold uppercase tracking-[0.25em] text-cyan-300">
            <Gamepad2 className="h-3.5 w-3.5" aria-hidden="true" />{t("gamers.player_one_ready")}</p>
          <h1 className="gamers-rgb-text text-5xl font-black uppercase leading-none tracking-tight md:text-8xl">{t("gamers.home_of_gamers")}</h1>
          <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-white/60 md:text-lg">{t("gamers.the_content_creator_cheat_code_f")}</p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <a
              href="#idea-generator"
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-cyan-500 to-fuchsia-600 px-6 py-3 text-sm font-bold text-white shadow-[0_0_28px_-6px_rgba(0,240,255,0.6)] transition hover:brightness-110"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />{t("gamers.generate_stream_ideas")}</a>
            <a
              href="#toolkit"
              className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-6 py-3 text-sm font-bold text-white/80 transition hover:border-cyan-400/50 hover:text-white"
            >{t("gamers.browse_gamer_tools")}<ChevronRight className="h-4 w-4" aria-hidden="true" />
            </a>
          </div>
          <div className="mx-auto mt-10 grid max-w-2xl grid-cols-3 gap-3">
            {[
              { n: String(TOOL_CARDS.length), l: t("gamers.gamer_tools_wired_in") },
              { n: String(CONTENT_TYPES.length), l: t("gamers.content_types") },
              { n: String(GAMERS_IDEAS_COST), l: t("gamers.visual_bucs_per_idea_pack") },
            ].map((s) => (
              <div key={s.l} className={`rounded-2xl border px-3 py-4 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                <p className="gamers-rgb-text text-3xl font-black">{s.n}</p>
                <p className="mt-1 text-[11px] uppercase tracking-widest text-white/50">{s.l}</p>
              </div>
            ))}
          </div>
        </div>
      </header>

      {/* ── TRENDING TICKER ── */}
      <div className="relative border-y border-white/10 bg-black/60 py-3">
        <div className="flex items-center gap-3 overflow-hidden">
          <span className="z-10 flex shrink-0 items-center gap-1.5 bg-black px-4 py-1 text-[11px] font-bold uppercase tracking-widest text-lime-300">
            <Flame className="h-3.5 w-3.5" aria-hidden="true" />{t("gamers.trending_in_the_arena")}</span>
          <div className="gamers-ticker-track flex shrink-0 items-center gap-8 whitespace-nowrap">
            {[...TRENDING_GAMES, ...TRENDING_GAMES].map((g, i) => (
              <span key={i} className="flex items-center gap-2 text-sm text-white/70">
                <Gamepad2 className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                <span className="font-bold text-white">{g.name}</span>
                <span className="text-white/50">· {t(g.tag)}</span>
              </span>
            ))}
          </div>
        </div>
      </div>

      <main className="relative mx-auto max-w-5xl px-5 pb-24">
        {/* ── AI IDEA GENERATOR ── */}
        <section id="idea-generator" className="scroll-mt-24 pt-14">
          <div className={`overflow-hidden rounded-3xl border p-6 md:p-10 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-fuchsia-400/40 bg-fuchsia-400/10 px-3 py-1 text-[11px] font-bold uppercase tracking-widest text-fuchsia-300">
                  <Wand2 className="h-3 w-3" aria-hidden="true" /> {t("gamers.ai_powered")} {GAMERS_IDEAS_COST} {t("common.visualBucs")}
                </p>
                <h2 className="text-2xl font-black uppercase tracking-tight md:text-3xl">{t("gamers.stream_title")}<span className="gamers-rgb-text">&amp; Idea Generator</span>
                </h2>
                <p className="mt-2 max-w-xl text-sm leading-relaxed text-white/55">{t("gamers.drop_in_your_game_the_ai_writes")}</p>
              </div>
            </div>

            <div className="mt-6 grid gap-4 md:grid-cols-2">
              <div>
                <label htmlFor="gamers-game" className="mb-2 block text-[11px] font-bold uppercase tracking-widest text-white/50">{t("gamers.your_game")}</label>
                <input
                  id="gamers-game"
                  value={game}
                  onChange={(e) => setGame(e.target.value)}
                  placeholder={t("gamers.e_g_valorant")}
                  maxLength={120}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="gamers-niche" className="mb-2 block text-[11px] font-bold uppercase tracking-widest text-white/50">{t("gamers.niche_angle")}<span className="text-white/50">{t("gamers.optional")}</span>
                </label>
                <input
                  id="gamers-niche"
                  value={niche}
                  onChange={(e) => setNiche(e.target.value)}
                  placeholder={t("gamers.e_g_clutch_plays_ranked_grind_fu")}
                  maxLength={120}
                  className={inputClass}
                />
              </div>
            </div>

            <p className="mb-2 mt-5 text-[11px] font-bold uppercase tracking-widest text-white/50">{t("gamers.content_type")}</p>
            <div className="flex flex-wrap gap-2">
              {CONTENT_TYPES.map((ct) => (
                <button
                  key={ct.key}
                  type="button"
                  onClick={() => setContentType(ct.key)}
                  title={t(ct.blurb)}
                  className={`rounded-xl border px-4 py-2.5 text-sm font-bold transition ${
                    contentType === ct.key
                      ? "border-cyan-400/70 bg-cyan-400/15 text-cyan-200 shadow-[0_0_20px_-6px_rgba(0,240,255,0.6)]"
                      : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] hover:border-primary/40"
                  }`}
                >
                  {t(ct.label)}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={generate}
              disabled={loading || !user}
              className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-500 via-violet-600 to-fuchsia-600 px-6 py-3.5 text-sm font-black uppercase tracking-widest text-white shadow-[0_0_32px_-8px_rgba(124,58,237,0.8)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 md:w-auto"
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />{t("gamers.generating")}</>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" aria-hidden="true" /> {t("gamers.generate_ideas")} {GAMERS_IDEAS_COST} {t("common.visualBucs")}
                </>
              )}
            </button>
            {!user && (
              <p className="mt-3 text-xs text-white/50">
                <Link href="/login" className="text-cyan-300 underline">{t("gamers.sign_in")}</Link>{t("gamers.to_generate_browsing_is_free")}</p>
            )}
            {outOfCredits && (
              <div className="mx-auto mt-4 max-w-md"><OutOfCredits /></div>
            )}
            {error && !outOfCredits && (
              <p role="alert" className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-300">{error}</p>
            )}

            {/* results */}
            <div className="mt-8 grid gap-5 md:grid-cols-2">
              <div className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="flex items-center gap-2 text-sm font-black uppercase tracking-widest text-cyan-300">
                    <Radio className="h-4 w-4" aria-hidden="true" />{t("gamers.stream_titles")}</h3>
                  {isSample && (
                    <span className="rounded-full border border-white/15 px-2 py-0.5 text-[10px] uppercase tracking-widest text-white/50">{t("gamers.sample")}</span>
                  )}
                </div>
                <ul className="space-y-2.5">
                  {titles.map((item, i) => (
                    <li key={i} className={`flex items-start justify-between gap-2 rounded-xl border px-3 py-2.5 text-sm ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                      <span>{t(item)}</span>
                      <CopyButton text={t(item)} />
                    </li>
                  ))}
                </ul>
              </div>
              <div className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="flex items-center gap-2 text-sm font-black uppercase tracking-widest text-fuchsia-300">
                    <Clapperboard className="h-4 w-4" aria-hidden="true" />{t("gamers.video_ideas")}</h3>
                  {isSample && (
                    <span className="rounded-full border border-white/15 px-2 py-0.5 text-[10px] uppercase tracking-widest text-white/50">{t("gamers.sample")}</span>
                  )}
                </div>
                <ul className="space-y-2.5">
                  {videoIdeas.map((item, i) => (
                    <li key={i} className={`flex items-start justify-between gap-2 rounded-xl border px-3 py-2.5 text-sm ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                      <span>{t(item)}</span>
                      <CopyButton text={t(item)} />
                    </li>
                  ))}
                </ul>
              </div>
            </div>
            <div className={`mt-5 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="flex items-center gap-2 text-sm font-black uppercase tracking-widest text-lime-300">
                  <Tag className="h-4 w-4" aria-hidden="true" />{t("gamers.tags")}</h3>
                {isSample && (
                  <span className="rounded-full border border-white/15 px-2 py-0.5 text-[10px] uppercase tracking-widest text-white/50">{t("gamers.sample")}</span>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {tags.map((tag, i) => (
                  <span key={i} className="rounded-full border border-lime-300/30 bg-lime-300/10 px-3 py-1 text-xs font-semibold text-lime-200">
                    #{t(tag)}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ── TOOLKIT HUB ── */}
        <section id="toolkit" className="scroll-mt-24 pt-14">
          <div className="mb-6 text-center">
            <p className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-cyan-400/40 bg-cyan-400/10 px-3 py-1 text-[11px] font-bold uppercase tracking-widest text-cyan-300">
              <Trophy className="h-3 w-3" aria-hidden="true" />{t("gamers.loadout")}</p>
            <h2 className="text-2xl font-black uppercase tracking-tight md:text-3xl">{t("gamers.the_gamer")}<span className="gamers-rgb-text">{t("gamers.toolkit")}</span>
            </h2>
            <p className="mx-auto mt-2 max-w-xl text-sm text-white/55">{t("gamers.every_tool_reframed_for_the_grin")}</p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {TOOL_CARDS.map((card) => (
              <Link key={card.href} href={card.href} className={`group rounded-2xl border p-6 transition ${card.glow} ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                <card.icon className={`h-8 w-8 ${card.accent}`} aria-hidden="true" />
                <h3 className="mt-4 text-base font-black uppercase tracking-wide">{t(card.label)}</h3>
                <p className="mt-2 text-sm leading-relaxed text-white/55">{t(card.blurb)}</p>
                <span className={`mt-4 inline-flex items-center gap-1 text-xs font-bold uppercase tracking-widest ${card.accent}`}>{t("gamers.open_tool")}<ChevronRight className="h-3.5 w-3.5 transition group-hover:translate-x-1" aria-hidden="true" />
                </span>
              </Link>
            ))}
          </div>
        </section>

        {/* ── SETUP OF THE DAY ── */}
        <section className="pt-14">
          <div className={`overflow-hidden rounded-3xl border p-6 md:p-10 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <div className="mb-6 text-center">
              <p className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-lime-300/40 bg-lime-300/10 px-3 py-1 text-[11px] font-bold uppercase tracking-widest text-lime-300">
                <Zap className="h-3 w-3" aria-hidden="true" />{t("gamers.free_setup_of_the_day")}</p>
              <h2 className="text-2xl font-black uppercase tracking-tight md:text-3xl">
                {t(SETUP_OF_THE_DAY.name)}
              </h2>
              <p className="mx-auto mt-2 max-w-xl text-sm text-white/55">{t(SETUP_OF_THE_DAY.tagline)}</p>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              {SETUP_OF_THE_DAY.parts.map((p) => (
                <div key={p.item} className={`flex items-start gap-4 rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
                  <span className="rounded-xl border border-cyan-400/30 bg-cyan-400/10 p-2.5">
                    <p.icon className="h-5 w-5 text-cyan-300" aria-hidden="true" />
                  </span>
                  <div>
                    <p className="text-sm font-black uppercase tracking-wide">{p.item}</p>
                    <p className="mt-1 text-sm leading-relaxed text-white/55">{t(p.note)}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* ── PLAYBOOK ── */}
        <section className="pt-14">
          <div className="mb-6 text-center">
            <p className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-fuchsia-400/40 bg-fuchsia-400/10 px-3 py-1 text-[11px] font-bold uppercase tracking-widest text-fuchsia-300">
              <Flame className="h-3 w-3" aria-hidden="true" />{t("gamers.free_streamer_playbook")}</p>
            <h2 className="text-2xl font-black uppercase tracking-tight md:text-3xl">{t("gamers.plays_that")}<span className="gamers-rgb-text">{t("gamers.win_viewers")}</span>
            </h2>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {PLAYBOOK_TIPS.map((tip, i) => (
              <div key={tip.title} className={`rounded-2xl border p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                <p className="gamers-rgb-text text-3xl font-black">0{i + 1}</p>
                <h3 className="mt-2 text-base font-black">{t(tip.title)}</h3>
                <p className="mt-2 text-sm leading-relaxed text-white/55">{t(tip.body)}</p>
              </div>
            ))}
          </div>
        </section>
      </main>


    </div>
  );
}
