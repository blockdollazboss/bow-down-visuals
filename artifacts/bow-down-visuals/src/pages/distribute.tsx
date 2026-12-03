import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { usePageTitle } from "@/hooks/use-page-title";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Disc3, Sparkles, Loader2, Plus, Trash2, Rocket, CheckCircle2,
  AlertTriangle, CalendarDays, Music2, Image as ImageIcon, Link2,
  ListMusic, ChevronRight, BadgeCheck, ArrowLeft, ArrowRight,
  Users, Copy, Check, FlaskConical, Clock, Hourglass, X, Tag, Hash, ShieldCheck,
  ExternalLink, Megaphone, Mail, Type, BarChart3, Vault, Share2,
  Eye, MousePointerClick,
  Circle, Layers, Album, ListChecks, Gift,
} from "lucide-react";
import { getCreditCost } from "@/lib/credit-costs";
import type { LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { useAuth } from "@/contexts/AuthContext";
import { OutOfCredits } from "@/components/OutOfCredits";
import { SampleClearanceShipCheck } from "@/components/sample-clearance/SampleClearancePanel";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { ProjectFlowBar } from "@/components/hub/ProjectFlowBar";
import { CatalogVaultPanel } from "@/components/distribute/CatalogVaultPanel";
import { DropDayKitPanel } from "@/components/distribute/DropDayKitPanel";
import { GlobalDropPanel } from "@/components/distribute/GlobalDropPanel";
import { LandingContentPanel, LyricsPackagePanel, ChangeRequestsPanel, ReleasePermanencePanel, SplitStatementsPanel, RosterPanel, DistributionConnectionPanel, DeliverySubmissionsPanel } from "@/components/distribute/DistributionLegacyPanels";
import { useHubProject } from "@/lib/hub-project";
import { buildSchedulerHref, releaseAnnounceCaption } from "@/lib/scheduler-handoff";
import { isValidPixelId, type SmartlinkPixels } from "@/lib/smartlink-pixels";
import {
  destinationMapFromRows,
  destinationRows,
  type DestinationMap,
  type DestinationRow,
} from "@/lib/smartlink-routing";
import {
  DISTRIBUTION_PLATFORMS,
  DISTRIBUTION_AI_CREDIT_COST,
  DISTRIBUTION_TIERS,
  tierCredits,
  tierLabel,
  platformLabel,
  platformStatusLabel,
  isTerminalPlatformStatus,
  splitsTotal,
  splitsValid,
  releaseChecklist,
  releaseChecklistPasses,
  roleLabel,
  vaultPrefill,
  SPLIT_ROLES,
  type DistributionPlatformKey,
  type DistributionTier,
  type RoyaltySplit,
} from "@/lib/distribution";
import i18n from "@/lib/i18n";

/* ─── Thy Cheat Code's Music Distribution hub ───────────────────────────────
   DistroKid-style release dashboard at /distribute.
   - Browsing + release setup + royalty splits + pre-save links: free.
   - AI metadata + AI pre-release strategy: 1 credit each (GPT-6).
   - Cover art via the existing image pipeline: its own model cost
     (Pro 2cr / Sunburst 1cr).
   - Release submission: tier price — Single 10cr / EP 20cr / Album 30cr.
     This pays the aggregator delivery fee and queues the background
     delivery job; per-platform statuses then move
     queued → pending → delivered → live.
   HONESTY CONTRACT (v2): the UI never invents a status. Every platform
   pill renders exactly what GET /api/distribution/releases/:id/platforms
   returned. While the aggregator is in mock mode the hub says so plainly:
   "Sandbox simulation". */

const AI_CREDIT_COST = DISTRIBUTION_AI_CREDIT_COST;

/* ── API shapes ──────────────────────────────────────────────────────────── */
interface PlatformStatusEntry {
  platform: string;
  status: string;
  detail?: string;
  updatedAt?: string;
}
interface ChecklistItem {
  key: string;
  label: string;
  ok: boolean;
  hint?: string;
}

/* The server's rejection reason, not just its headline: the rails answer
   a failed validation with a generic error ("Invalid release.") plus a
   details list carrying the actual rule ("Audio URL must be a valid
   URL."). Showing only the headline leaves the creator guessing which
   field to fix. This page speaks through the one translator
   (lib/api-error's apiErrorMessage), whose precedence — message, then
   the first detail, then the error's own words — carries exactly that
   rule since the stack900 join composed L2's helper into it; the
   page-local copy L2 carried here was retired there. */
interface ReleaseTrack {
  title: string;
  isrc?: string;
}

/* ─── Release Metadata Manager (DistroKid parity) ───────────────────────────
   Full metadata form: UPC/EAN (with a "generate barcode" helper that mints a
   valid-format placeholder clearly labeled INTERNAL until a real UPC is
   assigned via a distribution partner), label name/imprint, ℗ and © lines
   (auto-suggested from label + year), primary genre + subgenre, explicit
   flag, original release date + preorder date, territory selection
   (worldwide vs include/exclude), and per-track ISRCs. FREE — metadata entry
   costs no Visual Bucs. Actual UPC registration and store delivery need a
   distribution partnership; custom release dates are honored in our
   presave/scheduler flows. */
interface ReleaseMeta {
  titleOptions?: string[];
  description?: string;
  genreTags?: string[];
  /* The song's lyrics, carried on the release metadata (0142) — the
     detail card's lyrics box starts from these instead of blank. */
  lyrics?: string;
}
interface ReleaseStrategy {
  timing?: string;
  promoPlan?: string[];
  checklist?: string[];
}
interface Release {
  id: string;
  title: string;
  artistName: string;
  releaseType: "single" | "ep" | "album";
  releaseDate: string | null;
  platforms: string[];
  platformStatuses: PlatformStatusEntry[];
  genre: string | null;
  explicit: boolean;
  isrc: string | null;
  upc: string | null;
  upcKind: "internal" | "official";
  label: string | null;
  labelImprint: string | null;
  copyrightCLine: string | null;
  copyrightPLine: string | null;
  subgenre: string | null;
  originalReleaseDate: string | null;
  preorderDate: string | null;
  territoriesMode: "worldwide" | "include" | "exclude";
  territories: string[];
  tracks: ReleaseTrack[];
  songId: string | null;
  audioUrl: string | null;
  artworkUrl: string | null;
  status: "draft" | "packaged";
  aggregator: string | null;
  presaveSlug: string | null;
  splitShareSlug: string | null;
  royaltySplits: RoyaltySplit[] | null;
  checklist: ChecklistItem[];
  metadata: ReleaseMeta | null;
  strategy: ReleaseStrategy | null;
  creditsCharged: number;
  createdAt: string;
}
interface SongRow {
  id: string;
  title: string;
  audio_url: string;
  duration_sec?: string | null;
  source?: string | null;
  /* Release metadata saved on the song (0142) — selecting the song
     prefills the wizard instead of re-asking. */
  lyrics?: string | null;
  genre?: string | null;
  isrc?: string | null;
  cover_art_url?: string | null;
}
interface PricingTier {
  type: string;
  credits: number;
  label: string;
  blurb: string;
}
interface PricingInfo {
  tiers: PricingTier[];
  /* Distribute Unlimited — price RULED $399/yr USD (owner, by delegation,
     2026-10-27); served live by GET /api/distribution/pricing. */
  annualPlan: { label: string; priceUsdPerYear: number; currency: string; blurb: string; comingSoon: boolean } | null;
  aiMetadataCost: number;
  aiStrategyCost: number;
  aggregator: string;
}
interface MetadataResult {
  titleOptions?: string[];
  description?: string;
  genreTags?: string[];
  creditsUsed?: number;
  error?: string;
  message?: string;
}
interface StrategyResult {
  timing?: string;
  promoPlan?: string[];
  checklist?: string[];
  creditsUsed?: number;
  error?: string;
  message?: string;
}

const inputClass =
  "w-full rounded-xl border border-white/10 bg-black/60 px-4 py-3 text-sm text-white placeholder:text-white/50 outline-none transition focus:border-primary/60 focus:ring-1 focus:ring-primary/40";
const labelClass = "mb-2 block text-[11px] font-bold uppercase tracking-widest text-white/50";
const goldBtn =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-5 py-3 text-sm font-bold text-black transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50";
const goldBtnGated = (isLight: boolean) =>
  "inline-flex items-center justify-center gap-2 rounded-xl px-5 py-3 text-sm font-bold transition disabled:cursor-not-allowed " +
  (isLight ? "border border-[#C9A84C]/60 bg-[#EFE3C2] text-[#7A5A12]" : "border border-primary/30 bg-primary/20 text-primary/70");
const ghostBtn =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.03] px-5 py-3 text-sm font-semibold text-white/80 transition hover:border-primary/50 hover:text-white disabled:cursor-not-allowed disabled:opacity-50";

/* ── small building blocks ─────────────────────────────────────────────── */

function StatusPill({ status }: { status: string }) {
  const styles: Record<string, string> = {
    queued: "border-white/20 bg-white/[0.04] text-white/50",
    pending: "border-amber-500/40 bg-amber-500/10 text-amber-300",
    delivered: "border-sky-500/40 bg-sky-500/10 text-sky-300",
    live: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
    failed: "border-red-500/40 bg-red-500/10 text-red-300",
  };
  const Icon =
    status === "live" ? CheckCircle2
    : status === "failed" ? AlertTriangle
    : status === "pending" ? Hourglass
    : status === "delivered" ? BadgeCheck
    : Clock;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${(styles[status] ?? "border-white/20 text-white/50")}`}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {platformStatusLabel(status)}
    </span>
  );
}

function SandboxBadge({ aggregator }: { aggregator: string | null }) {
  const { t } = useTranslation();
  if (aggregator !== "mock") return null;
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-violet-500/40 bg-violet-500/10 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-violet-300">
      <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />{t("distribute.sandbox_simulation")}</span>
  );
}

function Section({ title, icon, children, action, minStars }: {
  title: string; icon: React.ReactNode; children: React.ReactNode; action?: React.ReactNode; minStars?: number;
}) {
  const isLight = useIsLightTheme();
  return (
    <section data-min-stars={minStars} className={`rounded-3xl border p-6 md:p-8 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 font-display text-xl font-black">{icon}{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/* ── New release wizard ────────────────────────────────────────────────────
   5 steps: Music → Metadata → Cover art → Platforms → Review & pay.
   Creates the (free) draft, then immediately submits it (tier-priced). */

const WIZARD_STEPS = [i18n.t("distribute.music"), i18n.t("distribute.metadata"), i18n.t("distribute.cover_art"), i18n.t("distribute.platforms"), i18n.t("distribute.review_pay")] as const;

/* DistroKid-style primary genres for the Release Metadata Manager. */
const PRIMARY_GENRES = [
  i18n.t("distribute.hipHopRap"), i18n.t("distribute.trap"), i18n.t("distribute.drill"), i18n.t("distribute.rBSoul"), i18n.t("distribute.pop"), i18n.t("distribute.afrobeats"), i18n.t("distribute.amapiano"),
  i18n.t("distribute.dancehallReggae"), i18n.t("distribute.latin"), i18n.t("distribute.kPop"), i18n.t("distribute.rock"), i18n.t("distribute.alternative"), i18n.t("distribute.indie"),
  i18n.t("distribute.electronicDance"), i18n.t("distribute.house"), i18n.t("distribute.techno"), i18n.t("distribute.drumBass"), i18n.t("distribute.phonk"), i18n.t("distribute.jerseyClub"),
  i18n.t("distribute.hyperpop"), i18n.t("distribute.loFi"), i18n.t("distribute.ambient"), i18n.t("distribute.country"), i18n.t("distribute.folkAcoustic"), i18n.t("distribute.jazz"), i18n.t("distribute.blues"),
  i18n.t("distribute.classical"), i18n.t("distribute.gospelChristian"), i18n.t("distribute.metal"), i18n.t("distribute.punk"),
];

/* Curated territory list (ISO 3166-1 alpha-2) for include/exclude selection. */
const TERRITORIES: { code: string; name: string }[] = [
  { code: i18n.t("distribute.us"), name: i18n.t("distribute.unitedStates") }, { code: i18n.t("distribute.ca"), name: i18n.t("distribute.canada") },
  { code: i18n.t("distribute.gb"), name: i18n.t("distribute.unitedKingdom") }, { code: i18n.t("distribute.ie"), name: i18n.t("distribute.ireland") },
  { code: i18n.t("distribute.au"), name: i18n.t("distribute.australia") }, { code: i18n.t("distribute.nz"), name: i18n.t("distribute.newZealand") },
  { code: i18n.t("distribute.de"), name: i18n.t("distribute.germany") }, { code: i18n.t("distribute.fr"), name: i18n.t("distribute.france") },
  { code: i18n.t("distribute.es"), name: i18n.t("distribute.spain") }, { code: i18n.t("distribute.it"), name: i18n.t("distribute.italy") },
  { code: i18n.t("distribute.nl"), name: i18n.t("distribute.netherlands") }, { code: i18n.t("distribute.be"), name: i18n.t("distribute.belgium") },
  { code: i18n.t("distribute.ch"), name: i18n.t("distribute.switzerland") }, { code: i18n.t("distribute.at"), name: i18n.t("distribute.austria") },
  { code: i18n.t("distribute.se"), name: i18n.t("distribute.sweden") }, { code: i18n.t("distribute.no"), name: i18n.t("distribute.norway") },
  { code: i18n.t("distribute.dk"), name: i18n.t("distribute.denmark") }, { code: i18n.t("distribute.fi"), name: i18n.t("distribute.finland") },
  { code: i18n.t("distribute.pt"), name: i18n.t("distribute.portugal") }, { code: i18n.t("distribute.gr"), name: i18n.t("distribute.greece") },
  { code: i18n.t("distribute.pl"), name: i18n.t("distribute.poland") }, { code: i18n.t("distribute.cz"), name: i18n.t("distribute.czechia") },
  { code: i18n.t("distribute.hu"), name: i18n.t("distribute.hungary") }, { code: i18n.t("distribute.ro"), name: i18n.t("distribute.romania") },
  { code: i18n.t("distribute.ua"), name: i18n.t("distribute.ukraine") }, { code: i18n.t("distribute.br"), name: i18n.t("distribute.brazil") },
  { code: i18n.t("distribute.mx"), name: i18n.t("distribute.mexico") }, { code: i18n.t("distribute.ar"), name: i18n.t("distribute.argentina") },
  { code: i18n.t("distribute.co"), name: i18n.t("distribute.colombia") }, { code: i18n.t("distribute.cl"), name: i18n.t("distribute.chile") },
  { code: i18n.t("distribute.pe"), name: i18n.t("distribute.peru") }, { code: i18n.t("distribute.ng"), name: i18n.t("distribute.nigeria") },
  { code: i18n.t("distribute.za"), name: i18n.t("distribute.southAfrica") }, { code: i18n.t("distribute.gh"), name: i18n.t("distribute.ghana") },
  { code: i18n.t("distribute.ke"), name: i18n.t("distribute.kenya") }, { code: i18n.t("distribute.eg"), name: i18n.t("distribute.egypt") },
  { code: i18n.t("distribute.ae"), name: i18n.t("distribute.unitedArabEmirates") }, { code: i18n.t("distribute.sa"), name: i18n.t("distribute.saudiArabia") },
  { code: i18n.t("distribute.tr"), name: i18n.t("distribute.tRkiye") }, { code: i18n.t("distribute.il"), name: i18n.t("distribute.israel") },
  { code: i18n.t("distribute.in"), name: i18n.t("distribute.india") }, { code: i18n.t("distribute.pk"), name: i18n.t("distribute.pakistan") },
  { code: i18n.t("distribute.bd"), name: i18n.t("distribute.bangladesh") }, { code: i18n.t("distribute.id"), name: i18n.t("distribute.indonesia") },
  { code: i18n.t("distribute.my"), name: i18n.t("distribute.malaysia") }, { code: i18n.t("distribute.sg"), name: i18n.t("distribute.singapore") },
  { code: i18n.t("distribute.ph"), name: i18n.t("distribute.philippines") }, { code: i18n.t("distribute.th"), name: i18n.t("distribute.thailand") },
  { code: i18n.t("distribute.vn"), name: i18n.t("distribute.vietnam") }, { code: i18n.t("distribute.jp"), name: i18n.t("distribute.japan") },
  { code: i18n.t("distribute.kr"), name: i18n.t("distribute.southKorea") }, { code: i18n.t("distribute.cn"), name: i18n.t("distribute.china") },
  { code: i18n.t("distribute.tw"), name: i18n.t("distribute.taiwan") }, { code: i18n.t("distribute.hk"), name: i18n.t("distribute.hongKong") },
];

const ART_MODELS = [
  { value: "gen4_image", label: i18n.t("distribute.pro"), credits: 2, note: i18n.t("distribute.bestDetailForCovers") },
  { value: i18n.t("distribute.gptImage25Sunburst"), label: i18n.t("distribute.sunburst"), credits: 1, note: i18n.t("distribute.sharpCheap") },
];

function NewReleaseWizard(props: {
  pricing: PricingInfo | null;
  authFetch: (path: string, init?: RequestInit) => Promise<Response>;
  onDone: (release: Release, notice: string | null, paid: boolean) => void;
  onError: (msg: string) => void;
  onOutOfCredits: () => void;
  refreshProfile: () => void;
}) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { pricing, authFetch, onDone, onError, onOutOfCredits, refreshProfile } = props;
  const { project } = useHubProject();

  const [step, setStep] = useState(0);

  /* step 1: music */
  const [songs, setSongs] = useState<SongRow[]>([]);
  const [songsLoading, setSongsLoading] = useState(true);
  const [songsError, setSongsError] = useState(false);
  const [songsRetryNonce, setSongsRetryNonce] = useState(0);
  const [songId, setSongId] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState("");

  /* step 2: metadata */
  const [title, setTitle] = useState("");
  const [artistName, setArtistName] = useState("");
  const [releaseType, setReleaseType] = useState<DistributionTier>("single");
  const [genre, setGenre] = useState("");
  const [releaseDate, setReleaseDate] = useState("");
  const [explicit, setExplicit] = useState<boolean | null>(null);
  const [explicitConfirmed, setExplicitConfirmed] = useState(false);
  const [isrc, setIsrc] = useState("");
  const [label, setLabel] = useState("");
  const [tracks, setTracks] = useState<ReleaseTrack[]>([{ title: "" }]);

  /* step 3: cover art */
  const [artworkUrl, setArtworkUrl] = useState("");
  const [artPrompt, setArtPrompt] = useState("");
  const [artModel, setArtModel] = useState("gen4_image");
  const [artWorking, setArtWorking] = useState(false);
  const [artStatus, setArtStatus] = useState<string | null>(null);

  /* step 4: platforms */
  const [platforms, setPlatforms] = useState<string[]>(["spotify", "apple_music"]);

  /* step 5: submit */
  const [creating, setCreating] = useState(false);
  const [done, setDone] = useState<{ release: Release; notice: string | null } | null>(null);

  /* Deep-link + hub prefill: /distribute?title=…&cover=<url> (from release plans
     and the cover-art studio) so nothing is retyped or re-uploaded. */
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const titleParam = params.get("title")?.trim().slice(0, 200);
      const coverParam = params.get("cover")?.trim();
      if (titleParam && !title) setTitle(titleParam);
      if (coverParam && !artworkUrl) setArtworkUrl(coverParam);
      if (!title && project.name && project.name !== "Untitled Project") setTitle(project.name);
      if (titleParam || coverParam) window.history.replaceState(null, "", window.location.pathname);
    } catch { /* non-browser — ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Hub prefill: artist name AND genre from the artist vault, cover art
     from the hub project's latest image asset (title already prefills
     from project name). EVERYTHING-SMART (stack900 K1): the vault fetch
     used to carry only the name across — the genre field on the same
     form started blank even though the vault row already states it. */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!artworkUrl) {
          const img = [...project.assets].reverse().find((a) => a.kind === "image" && !a.url.startsWith(t("distribute.blob")));
          if (!cancelled && img?.url) setArtworkUrl(img.url);
        }
        if (!artistName || !genre) {
          const res = await authFetch("/api/artist-vaults");
          const data = (await res.json().catch(() => ({}))) as {
            vaults?: { artist_name?: string; genre?: string }[];
          };
          if (!cancelled && res.ok) {
            const prefill = vaultPrefill(data.vaults);
            if (!artistName && prefill.artistName) setArtistName(prefill.artistName);
            if (!genre && prefill.genre) setGenre(prefill.genre);
          }
        }
      } catch {
        /* prefill is best-effort — the fields stay editable */
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setSongsLoading(true);
      try {
        const res = await authFetch("/api/songs");
        if (!res.ok) throw new Error();
        const data = (await res.json().catch(() => ({}))) as { songs?: SongRow[] };
        if (!Array.isArray(data.songs)) throw new Error();
        if (!cancelled) {
          setSongs(data.songs);
          setSongsError(false);
        }
      } catch {
        /* A failed load is NOT an empty library — the error row below
           renders instead of "No songs in your library yet." */
        if (!cancelled) setSongsError(true);
      } finally {
        if (!cancelled) setSongsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [authFetch, songsRetryNonce]);

  const tierPrice = pricing?.tiers.find((tr) => tr.type === releaseType)?.credits ?? tierCredits(releaseType);

  function selectSong(s: SongRow | null) {
    setSongId(s?.id ?? null);
    setAudioUrl(s?.audio_url ?? "");
    if (s && !title.trim()) setTitle(s.title);
    if (s && tracks.length === 1 && !tracks[0]!.title.trim()) setTracks([{ title: s.title }]);
    /* Prefill release metadata the song already knows (0142) — the
       wizard only asks for what's actually missing. */
    if (s?.genre && !genre.trim()) setGenre(s.genre);
    if (s?.isrc && !isrc.trim()) setIsrc(s.isrc);
    if (s?.cover_art_url && !artworkUrl.trim()) setArtworkUrl(s.cover_art_url);
  }

  function togglePlatform(key: string) {
    setPlatforms((prev) => (prev.includes(key) ? prev.filter((p) => p !== key) : [...prev, key]));
  }

  /* AI cover art via the existing image pipeline */
  async function generateArtwork() {
    if (artWorking || !artPrompt.trim()) return;
    const model = ART_MODELS.find((m) => m.value === artModel)!;
    if (!window.confirm(i18n.t("distribute.generateCoverArtCreditsVisual", { credits: model.credits }))) return;
    setArtWorking(true);
    setArtStatus(i18n.t("distribute.submittingImageJob"));
    onError("");
    try {
      const res = await authFetch("/generate-artist-image", {
        method: "POST",
        body: JSON.stringify({ promptText: artPrompt.trim(), model: artModel, ratio: "1080:1080" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        taskId?: string; error?: string; message?: string;
      };
      if (res.status === 402) { onOutOfCredits(); return; }
      if (!res.ok || !data.taskId) throw new Error(apiErrorMessage(data, i18n.t("distribute.couldnTStartImageGeneration")));
      /* poll until it lands */
      let attempts = 0;
      for (;;) {
        attempts += 1;
        await new Promise((r) => setTimeout(r, 3000));
        const poll = await authFetch(`/generate-artist-image/${data.taskId}`);
        const pd = (await poll.json().catch(() => ({}))) as {
          status?: string; url?: string | null; error?: string; progress?: number | null;
        };
        if (pd.status === "succeeded" && pd.url) {
          setArtworkUrl(pd.url);
          setArtStatus(null);
          refreshProfile();
          break;
        }
        if (pd.status === "failed" || pd.status === "cancelled") {
          throw new Error(apiErrorMessage(pd, i18n.t("distribute.imageGenerationFailedNoVisual")));
        }
        setArtStatus(pd.progress != null ? i18n.t("distribute.renderingProgress", { progress: Math.round(pd.progress) }) : i18n.t("distribute.renderingAttemptsS", { attempts: attempts * 3 }));
        if (attempts >= 60) throw new Error(i18n.t("distribute.imageJobIsTakingToo"));
      }
    } catch (err) {
      setArtStatus(null);
      onError(plainErrorText(err, i18n.t("distribute.coverArtGenerationFailed")));
    } finally {
      setArtWorking(false);
    }
  }

  /* Review-step validation — the SAME checklist the server's submit
     gate runs (lib/distribution's releaseChecklist mirrors
     buildChecklist). The wizard's old private list called a release
     ready with no cover art, no genre, a date tomorrow, a 2-track
     "album", or a 1-character title — and the server refused at the
     pay step, after the whole walk. One list, server's rules. */
  const checklist = releaseChecklist({
    title,
    artistName,
    releaseType,
    audioUrl,
    artworkUrl,
    releaseDate,
    platforms,
    explicitDeclared: explicit !== null && explicitConfirmed,
    genre,
    tracks,
    isrc,
  });
  const canSubmit = releaseChecklistPasses(checklist);

  async function createAndSubmit() {
    if (creating || !canSubmit) return;
    setCreating(true);
    onError("");
    try {
      /* 1 — free draft */
      const body: Record<string, unknown> = {
        title: title.trim(),
        artistName: artistName.trim(),
        releaseType,
        tracks: tracks.map((tr) => ({ title: tr.title.trim(), ...(tr.isrc?.trim() ? { isrc: tr.isrc.trim() } : {}) })),
        explicit: explicit === true,
        /* The declaration the review step confirmed must REACH the
           server: its checklist refuses to package a release whose
           explicit_declared flag is false, and this body used to omit
           the field entirely — every wizard submission failed the
           gate it had just shown green. */
        explicitDeclared: explicit !== null && explicitConfirmed,
        releaseDate: releaseDate.trim(),
        platforms,
      };
      if (songId) body.songId = songId;
      if (audioUrl.trim()) body.audioUrl = audioUrl.trim();
      if (artworkUrl.trim()) body.artworkUrl = artworkUrl.trim();
      if (isrc.trim()) body.isrc = isrc.trim();
      if (genre.trim()) body.genre = genre.trim();
      if (label.trim()) body.label = label.trim();

      const draftRes = await authFetch("/api/distribution/releases", {
        method: "POST",
        body: JSON.stringify(body),
      });
      const draftData = (await draftRes.json().catch(() => ({}))) as {
        release?: Release; error?: string; message?: string; details?: { message?: string }[];
      };
      if (!draftRes.ok || !draftData.release) {
        throw new Error(apiErrorMessage(draftData, i18n.t("distribute.couldnTCreateReleaseDraft")));
      }
      const release = draftData.release;

      /* 2 — paid submit */
      const subRes = await authFetch(`/api/distribution/releases/${release.id}/submit`, { method: "POST" });
      const subData = (await subRes.json().catch(() => ({}))) as {
        release?: Release; notice?: string; error?: string; message?: string; creditsRemaining?: number;
        checklist?: ChecklistItem[];
      };
      if (subRes.status === 402) {
        /* draft still exists — the user can pay from the Releases tab later */
        onDone(release, null, false);
        onOutOfCredits();
        refreshProfile();
        return;
      }
      if (!subRes.ok || !subData.release) {
        /* A checklist refusal names the first unmet item — the generic
           headline alone sent creators hunting through a saved draft.
           The headline itself comes through the translator (stack900
           join: L1's shape survives, L2's naming rides on top). */
        const firstUnmet = subData.checklist?.find((c) => !c.ok);
        throw new Error(
          firstUnmet
            ? i18n.t("distribute.yetFirstUpLabelHint", { yet: apiErrorMessage(subData, "The release isn't ready yet."), label: firstUnmet.label, hint: firstUnmet.hint ?? "" }).trim()
            : apiErrorMessage(subData, i18n.t("distribute.couldnTSubmitRelease")),
        );
      }
      refreshProfile();
      setDone({ release: subData.release, notice: subData.notice ?? null });
      onDone(subData.release, subData.notice ?? null, true);
    } catch (err) {
      onError(plainErrorText(err, i18n.t("distribute.couldnTCreateRelease")));
    } finally {
      setCreating(false);
    }
  }

  if (done) {
    return (
      <div className="mx-auto max-w-2xl rounded-3xl border border-emerald-500/30 bg-emerald-500/[0.05] p-10 text-center">
        <BadgeCheck className="mx-auto h-12 w-12 text-emerald-400" />
        <h3 className="mt-4 font-display text-2xl font-black text-emerald-300">{t("distribute.release_submitted")}</h3>
        <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-white/60">
          "{done.release.title}{t("distribute.isQueuedForDeliveryTrack")} </p>
        {done.notice && (
          <p className={`mx-auto mt-4 max-w-md rounded-2xl border p-4 text-sm ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 text-[#6B5B36]" : "border-white/10 bg-black/40 text-white/70"}`}>
            {done.notice}
          </p>
        )}
        {pricing?.aggregator === "mock" && (
          <p className="mx-auto mt-3 inline-flex items-center gap-2 text-xs text-violet-300">
            <FlaskConical className="h-4 w-4" />{t("distribute.sandbox_mode_statuses_will_simul")}</p>
        )}
      </div>
    );
  }

  const tierCards = (pricing?.tiers.length ? pricing.tiers : [...DISTRIBUTION_TIERS]).map((tr) => ({
    type: tr.type,
    credits: tr.credits,
    label: tr.label,
    blurb: tr.blurb,
  }));

  return (
    <div className="mx-auto max-w-4xl">
      {/* stepper */}
      <ol className="mb-8 flex items-center justify-between gap-1">
        {WIZARD_STEPS.map((s, i) => (
          <li key={s} className="flex flex-1 items-center gap-1 last:flex-none">
            <button
              onClick={() => i < step && setStep(i)}
              className={`flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-bold transition ${
                i === step ? "border-primary/60 bg-primary/10 text-primary"
                : i < step ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : "border-white/10 text-white/50"
              }`}
            >
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-white/10 text-[10px]">
                {i < step ? <Check className="h-3 w-3" /> : i + 1}
              </span>
              <span className="hidden sm:inline">{s}</span>
            </button>
            {i < WIZARD_STEPS.length - 1 && <span className="mx-1 hidden h-px flex-1 bg-white/10 md:block" />}
          </li>
        ))}
      </ol>

      {/* ── step 1: music ── */}
      {step === 0 && (
        <Section title={t("distribute.pick_your_music")} icon={<Music2 className="h-5 w-5 text-primary" />}>
          <ProjectFlowBar
            kinds={["song"]}
            actionLabel={t("distribute.distributeIt")}
            onPick={(asset) => {
              setSongId(null);
              setAudioUrl(asset.url);
              if (!title.trim()) setTitle(asset.label);
              if (tracks.length === 1 && !tracks[0]!.title.trim()) setTracks([{ title: asset.label }]);
            }}
          />
          <p className={labelClass}>{t("distribute.from_your_song_library")}<span className="font-normal normal-case text-white/50">{t("distribute.free_selecting_one_prefills_titl")}</span></p>
          {songsLoading ? (
            <p className="py-6 text-center text-sm text-white/50"><Loader2 className="mx-auto h-6 w-6 animate-spin text-primary" /></p>
          ) : songsError ? (
            <div className={`rounded-2xl border p-4 text-sm flex flex-wrap items-center gap-3 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 text-[#8A7A56]" : "border-white/10 bg-black/40 text-white/50"}`}>
              <span className="flex-1">{t("distribute.songs_load_error", { defaultValue: "We couldn't load your song library — your songs are safe, this just couldn't reach them." })}</span>
              <button
                type="button"
                onClick={() => setSongsRetryNonce((n) => n + 1)}
                className="font-semibold text-primary hover:underline shrink-0"
                data-testid="btn-retry-songs"
              >
                {t("distribute.retry_load", { defaultValue: "Try again" })}
              </button>
            </div>
          ) : songs.length === 0 ? (
            <div className={`rounded-2xl border p-4 text-sm flex flex-wrap items-center gap-3 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 text-[#8A7A56]" : "border-white/10 bg-black/40 text-white/50"}`}>
              <span className="flex-1">{t("distribute.no_songs_in_your_library_yet_gen")}</span>
              <Link
                href="/create?panel=song"
                data-testid="distribute-make-song-door"
                className="font-semibold text-primary hover:underline shrink-0"
              >
                {t("distribute.make_a_song")}
              </Link>
            </div>
          ) : (
            <ul className="max-h-64 space-y-2 overflow-y-auto pr-1">
              {songs.map((s) => (
                <li key={s.id}>
                  <button
                    onClick={() => selectSong(songId === s.id ? null : s)}
                    className={`flex w-full items-center gap-3 rounded-xl border p-3 text-left transition ${
                      songId === s.id ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]") : isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 hover:border-[#C9A84C]/50" : "border-white/10 bg-black/40 hover:border-white/25"
                    }`}
                  >
                    <Disc3 className={`h-7 w-7 shrink-0 ${songId === s.id ? "text-primary" : "text-white/50"}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-bold">{s.title}</span>
                      <span className="block text-xs text-white/50">
                        {s.source ?? "upload"}{s.duration_sec ? ` · ${s.duration_sec}` : ""}
                      </span>
                    </span>
                    {songId === s.id && <Check className="h-4 w-4 shrink-0 text-primary" />}
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-5">
            <p className={labelClass}>{t("distribute.or_paste_a_manual_audio_url")}</p>
            <input aria-label={t("distribute.or_paste_a_manual_audio_url")}
              value={audioUrl}
              onChange={(e) => { setAudioUrl(e.target.value); if (e.target.value !== "") setSongId(null); }}
              placeholder="https://…/track.mp3"
              className={inputClass}
            />
          </div>

          <div className="mt-6 flex justify-end">
            <button onClick={() => setStep(1)} className={goldBtn}>{t("distribute.continue")}<ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </Section>
      )}

      {/* ── step 2: metadata ── */}
      {step === 1 && (
        <Section title={t("distribute.release_metadata")} icon={<Tag className="h-5 w-5 text-primary" />}>
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className={labelClass}>{t("distribute.release_title")}</label>
              <input aria-label={t("distribute.release_title")} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("distribute.midnight_frequencies")} className={inputClass} maxLength={200} />
            </div>
            <div>
              <label className={labelClass}>{t("distribute.artist_name")}</label>
              <input aria-label={t("distribute.artist_name")} value={artistName} onChange={(e) => setArtistName(e.target.value)} placeholder={t("distribute.shark_king")} className={inputClass} maxLength={120} />
            </div>
          </div>

          <div className="mt-5">
            <label data-min-stars="2" className={labelClass}>{t("distribute.release_type")}</label>
            <div data-min-stars="2" className="grid gap-2 md:grid-cols-3">
              {tierCards.map((tc) => (
                <button
                  key={tc.type}
                  onClick={() => setReleaseType(tc.type as DistributionTier)}
                  className={`rounded-2xl border p-4 text-left transition ${
                    releaseType === tc.type ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]") : isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 hover:border-[#C9A84C]/50" : "border-white/10 bg-black/40 hover:border-white/25"
                  }`}
                >
                  <p className="flex items-center justify-between text-sm font-black">
                    {t(`distribute.tier.${tc.type}.label`, { defaultValue: tc.label })}
                    <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-bold text-primary">{tc.credits} {t("distribute.vb")}</span>
                  </p>
                  <p className="mt-1 text-xs text-white/50">{t(`distribute.tier.${tc.type}.blurb`, { defaultValue: tc.blurb })}</p>
                </button>
              ))}
            </div>
          </div>

          <div className="mt-5 grid gap-4 md:grid-cols-2">
            <div data-min-stars="3">
              <label className={labelClass}>{t("distribute.genre")}</label>
              <input aria-label={t("distribute.genre")} value={genre} onChange={(e) => setGenre(e.target.value)} placeholder={t("distribute.hip_hop_trap")} className={inputClass} maxLength={80} />
            </div>
            <div>
              <label className={labelClass}>{t("distribute.release_date")}</label>
              <input aria-label={t("distribute.release_date")} type="date" value={releaseDate} onChange={(e) => setReleaseDate(e.target.value)} className={inputClass} />
            </div>
            <div data-min-stars="3">
              <label className={labelClass}>{t("distribute.isrc")}<span className="font-normal normal-case text-white/50">{t("distribute.optional")}</span></label>
              <input aria-label={t("distribute.isrc")} value={isrc} onChange={(e) => setIsrc(e.target.value)} placeholder={t("distribute.us_xxx_26_00001")} className={inputClass} maxLength={20} />
            </div>
            <div data-min-stars="3">
              <label className={labelClass}>{t("distribute.record_label")}<span className="font-normal normal-case text-white/50">{t("distribute.optional")}</span></label>
              <input aria-label={t("distribute.record_label")} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t("distribute.bow_down_records")} className={inputClass} maxLength={120} />
            </div>
          </div>

          {/* explicit declaration — required */}
          <div className="mt-5 rounded-2xl border border-amber-500/30 bg-amber-500/[0.05] p-5">
            <p className={labelClass}>{t("distribute.explicit_content_required_declar")}</p>
            <div className="flex gap-2">
              {[{ v: false, label: t("distribute.clean") }, { v: true, label: t("distribute.explicit") }].map((o) => (
                <button
                  key={o.label}
                  onClick={() => setExplicit(o.v)}
                  className={`rounded-xl border px-5 py-2.5 text-sm font-bold transition ${
                    explicit === o.v
                      ? o.v ? "border-red-500/60 bg-red-500/15 text-red-300" : "border-emerald-500/60 bg-emerald-500/15 text-emerald-300"
                      : "border-white/15 text-white/50 hover:border-white/40"
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <label className="mt-3 flex cursor-pointer items-start gap-2 text-xs text-white/55">
              <input
                type="checkbox"
                checked={explicitConfirmed}
                onChange={(e) => setExplicitConfirmed(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-yellow-500"
              />{t("distribute.i_confirm_this_declaration_is_ac")}</label>
          </div>

          {/* tracks */}
          <div className="mt-5">
            <p className={labelClass}>{t("distribute.tracks")}<span className="font-normal normal-case text-white/50">{t("distribute.ep_2_5_tracks_album_6_tracks")}</span>
            </p>
            <div className="space-y-2">
              {tracks.map((tr, i) => (
                <div key={i} className="flex gap-2">
                  <span className={`flex h-[42px] w-8 shrink-0 items-center justify-center rounded-xl border text-xs font-bold ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 text-[#8A7A56]" : "border-white/10 bg-black/40 text-white/50"}`}>
                    {i + 1}
                  </span>
                  <input aria-label={t("distribute.trackTitle", { n: i + 1 })}
                    value={tr.title}
                    onChange={(e) => setTracks((prev) => prev.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))}
                    placeholder={t("distribute.trackTitle", { n: i + 1 })}
                    className={inputClass}
                    maxLength={200}
                  />
                  <input aria-label={t("distribute.isrc")}
                    value={tr.isrc ?? ""}
                    onChange={(e) => setTracks((prev) => prev.map((x, j) => (j === i ? { ...x, isrc: e.target.value } : x)))}
                    placeholder={t("distribute.isrc")}
                    data-min-stars="4"
                    className={`${inputClass} max-w-[140px]`}
                    maxLength={20}
                  />
                  {tracks.length > 1 && (
                    <button
                      onClick={() => setTracks((prev) => prev.filter((_, j) => j !== i))}
                      className="flex h-[42px] w-11 shrink-0 items-center justify-center rounded-xl border border-red-500/30 text-red-300/80 hover:bg-red-500/10"
                      aria-label={t("distribute.removeTrackI", { i: i + 1 })}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>
            {tracks.length < 30 && (
              <button
                onClick={() => setTracks((prev) => [...prev, { title: "" }])}
                className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-primary hover:brightness-110"
              >
                <Plus className="h-3.5 w-3.5" />{t("distribute.add_track")}</button>
            )}
          </div>

          <div className="mt-6 flex justify-between">
            <button onClick={() => setStep(0)} className={ghostBtn}><ArrowLeft className="h-4 w-4" />{t("distribute.back")}</button>
            <button onClick={() => setStep(2)} className={goldBtn}>{t("distribute.continue")}<ArrowRight className="h-4 w-4" /></button>
          </div>
        </Section>
      )}

      {/* ── step 3: cover art ── */}
      {step === 2 && (
        <Section title={t("distribute.cover_art")} icon={<ImageIcon className="h-5 w-5 text-primary" />}>
          <div className="flex flex-wrap items-start gap-6">
            <div className="flex h-44 w-44 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-white/10 bg-white/[0.03]">
              {artworkUrl
                ? <img src={artworkUrl} alt={t("distribute.cover_art_preview")} className="h-full w-full object-cover" />
                : <ImageIcon className="h-12 w-12 text-white/50" />}
            </div>
            <div className="min-w-0 flex-1">
              <p className={labelClass}>{t("distribute.paste_an_image_url")}</p>
              <input aria-label={t("distribute.paste_an_image_url")} value={artworkUrl} onChange={(e) => setArtworkUrl(e.target.value)} placeholder="https://…/cover.jpg" className={inputClass} />
            </div>
          </div>

          <div className={`mt-6 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-[#F7ECD2]/70" : "border-primary/25 bg-black/40"}`}>
            <p className={`${labelClass} flex items-center gap-2`}>
              <Sparkles className="h-3.5 w-3.5 text-primary" />{t("distribute.or_generate_with_ai")}</p>
            <textarea aria-label={t("distribute.luxury_gold_and_black_album_cove")}
              value={artPrompt}
              onChange={(e) => setArtPrompt(e.target.value)}
              placeholder={t("distribute.luxury_gold_and_black_album_cove")}
              rows={3}
              className={inputClass}
              maxLength={1000}
            />
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <div data-min-stars="5" className="flex gap-2">
                {ART_MODELS.map((m) => (
                  <button
                    key={m.value}
                    onClick={() => setArtModel(m.value)}
                    title={m.note}
                    className={`rounded-xl border px-4 py-2 text-xs font-bold transition ${
                      artModel === m.value ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]") : "border-white/15 text-white/50 hover:border-white/40"
                    }`}
                  >
                    {m.label} · {m.credits} {t("distribute.vb")} </button>
                ))}
              </div>
              <button onClick={generateArtwork} disabled={artWorking || !artPrompt.trim()} className={!artPrompt.trim() && !artWorking ? goldBtnGated(isLight) : goldBtn}>
                {artWorking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} {t("distribute.generateArt")} </button>
              {artStatus && <p className="text-xs text-white/50">{artStatus}</p>}
            </div>
          </div>

          <div className="mt-6 flex justify-between">
            <button onClick={() => setStep(1)} className={ghostBtn}><ArrowLeft className="h-4 w-4" />{t("distribute.back")}</button>
            <button onClick={() => setStep(3)} className={goldBtn}>{t("distribute.continue")}<ArrowRight className="h-4 w-4" /></button>
          </div>
        </Section>
      )}

      {/* ── step 4: platforms ── */}
      {step === 3 && (
        <Section title={t("distribute.platforms")} icon={<Rocket className="h-5 w-5 text-primary" />}>
          <p className="mb-4 text-sm text-white/50">{t("distribute.where_should_this_release_land_e")}</p>
          <div className="flex flex-wrap gap-2">
            {DISTRIBUTION_PLATFORMS.map((p: { key: string; label: string }) => {
              const on = platforms.includes(p.key);
              return (
                <button
                  key={p.key}
                  onClick={() => togglePlatform(p.key)}
                  className={`rounded-full border px-5 py-2.5 text-sm font-bold transition ${
                    on ? "border-primary/60 bg-primary/15 text-primary" : "border-white/15 text-white/50 hover:border-primary/50 hover:text-white"
                  }`}
                >
                  {on && <Check className="mr-1.5 inline h-3.5 w-3.5" />}
                  {p.label}
                </button>
              );
            })}
          </div>
          {platforms.includes("correctional") && (
            <p className="mt-3 text-xs text-white/50"> {t("distribute.jailsPrisonsDeliversToCorrectional")} </p>
          )}
          <div className="mt-6 flex justify-between">
            <button onClick={() => setStep(2)} className={ghostBtn}><ArrowLeft className="h-4 w-4" />{t("distribute.back")}</button>
            <button onClick={() => setStep(4)} className={goldBtn}>{t("distribute.review")}<ArrowRight className="h-4 w-4" /></button>
          </div>
        </Section>
      )}

      {/* ── step 5: review & pay ── */}
      {step === 4 && (
        <Section title={t("distribute.review_pay")} icon={<BadgeCheck className="h-5 w-5 text-primary" />}>
          <div className="grid gap-6 md:grid-cols-2">
            <div className="space-y-2 text-sm">
              <p><span className="text-white/50">{t("distribute.title")}</span> <strong>{title || "—"}</strong></p>
              <p><span className="text-white/50">{t("distribute.artist")}</span> <strong>{artistName || "—"}</strong></p>
              <p><span className="text-white/50">{t("distribute.type")}</span> <strong>{tierLabel(releaseType)}</strong> · {tracks.length} {t("distribute.track")}{tracks.length === 1 ? "" : "s"}</p>
              <p><span className="text-white/50">{t("distribute.release_date_2")}</span> <strong>{releaseDate || "—"}</strong></p>
              <p><span className="text-white/50">{t("distribute.genre_2")}</span> <strong>{genre || "—"}</strong></p>
              <p><span className="text-white/50">{t("distribute.content")}</span> <strong>{explicit === null ? "—" : explicit ? t("distribute.explicit") : t("distribute.clean")}</strong></p>
              <p><span className="text-white/50">{t("distribute.isrc_2")}</span> <strong>{isrc || "—"}</strong></p>
              <p><span className="text-white/50">{t("distribute.label")}</span> <strong>{label || "—"}</strong></p>
              <p><span className="text-white/50">{t("distribute.platforms_2")}</span> <strong>{platforms.map(platformLabel).join(", ") || "—"}</strong></p>
            </div>
            <div className="flex items-center gap-4">
              {artworkUrl
                ? <img src={artworkUrl} alt={t("distribute.cover_art")} className="h-32 w-32 rounded-2xl border border-white/10 object-cover" />
                : <div className="flex h-32 w-32 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.03]"><ImageIcon className="h-10 w-10 text-white/50" /></div>}
              <div className="text-sm text-white/50">
                <p className="flex items-center gap-1.5"><Hash className="h-3.5 w-3.5 text-primary/70" /> {tracks.length} {t("distribute.track")}{tracks.length === 1 ? "" : "s"}</p>
                <p className="mt-1 flex items-center gap-1.5"><Music2 className="h-3.5 w-3.5 text-primary/70" /> {audioUrl ? t("distribute.audioAttached") : t("distribute.noAudio")}</p>
              </div>
            </div>
          </div>

          <div className={`mt-6 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
            <p className={labelClass}>{t("distribute.release_checklist")}</p>
            <ul className="space-y-1.5">
              {checklist.map((c) => (
                <li key={c.key} className={`flex items-start gap-2 text-sm ${c.ok ? "text-white/75" : "text-red-300"}`}>
                  {c.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
                  <span>
                    {c.label}
                    {!c.ok && c.hint && <span className="block text-xs text-white/50">{c.hint}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-primary/30 bg-primary/[0.05] p-5">
            <div>
              <p className="text-sm text-white/50">{t("distribute.submissionFee")} {tierLabel(releaseType)}</p>
              <p className="font-display text-3xl font-black text-primary">{tierPrice} <span className="text-base">{t("distribute.visual_bucs")}</span></p>
              {pricing?.aggregator === "mock" && (
                <p className="mt-1 flex items-center gap-1.5 text-xs text-violet-300">
                  <FlaskConical className="h-3.5 w-3.5" />{t("distribute.sandbox_mode_statuses_will_simul")}</p>
              )}
            </div>
            <div className="flex gap-3">
              <button onClick={() => setStep(3)} className={ghostBtn} disabled={creating}><ArrowLeft className="h-4 w-4" />{t("distribute.back")}</button>
              <button onClick={createAndSubmit} disabled={creating || !canSubmit} className={!canSubmit && !creating ? goldBtnGated(isLight) : goldBtn}>
                {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />} {t("distribute.createPay")} {tierPrice} {t("distribute.visual_bucs")} </button>
            </div>
          </div>
          {!canSubmit && (
            <p className="mt-3 text-xs text-red-300/80">{t("distribute.finish_the_checklist_items_above")}</p>
          )}
        </Section>
      )}
    </div>
  );
}

/* ── Release Metadata Manager ──────────────────────────────────────────────
   Drafts: full editable form (free — no credit charge on save).
   Packaged: read-only summary (submitted releases are locked). */

function ReleaseMetadataManager(props: {
  release: Release;
  authFetch: (path: string, init?: RequestInit) => Promise<Response>;
  onUpdate: (release: Release) => void;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
  onSendToPresave: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { release, authFetch, onUpdate, onError, onNotice, onSendToPresave } = props;
  const isDraft = release.status === "draft";

  const [upc, setUpc] = useState(release.upc ?? "");
  const [upcKind, setUpcKind] = useState<"internal" | "official">(release.upcKind ?? "internal");
  const [officialConfirm, setOfficialConfirm] = useState(false);
  const [labelImprint, setLabelImprint] = useState(release.labelImprint ?? "");
  const [cLine, setCLine] = useState(release.copyrightCLine ?? "");
  const [pLine, setPLine] = useState(release.copyrightPLine ?? "");
  const [genre, setGenre] = useState(release.genre ?? "");
  const [subgenre, setSubgenre] = useState(release.subgenre ?? "");
  const [explicit, setExplicit] = useState<boolean | null>(
    release.explicit ? true : null,
  );
  const [origDate, setOrigDate] = useState(release.originalReleaseDate ?? "");
  const [preorderDate, setPreorderDate] = useState(release.preorderDate ?? "");
  const [releaseDate, setReleaseDate] = useState(release.releaseDate ?? "");
  const [terrMode, setTerrMode] = useState<"worldwide" | "include" | "exclude">(release.territoriesMode ?? "worldwide");
  const [terrSelected, setTerrSelected] = useState<string[]>(release.territories ?? []);
  const [terrSearch, setTerrSearch] = useState("");
  const [tracks, setTracks] = useState<ReleaseTrack[]>(release.tracks ?? []);
  const [saving, setSaving] = useState(false);
  const [barcodeWorking, setBarcodeWorking] = useState(false);
  const [presaveWorking, setPresaveWorking] = useState(false);
  const [copied, setCopied] = useState(false);

  const filteredTerritories = TERRITORIES.filter((c) =>
    c.name.toLowerCase().includes(terrSearch.trim().toLowerCase()) ||
    c.code.toLowerCase().includes(terrSearch.trim().toLowerCase()),
  );

  function toggleTerritory(code: string) {
    setTerrSelected((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]));
  }

  /* © and ℗ auto-suggest from label/imprint + release year. */
  function autoSuggestCopyright() {
    const imprint = labelImprint.trim() || release.label?.trim() || release.artistName;
    const yearSrc = origDate.trim() || releaseDate.trim() || release.releaseDate || "";
    const year = /^\d{4}/.test(yearSrc) ? yearSrc.slice(0, 4) : String(new Date().getFullYear());
    setCLine(`© ${year} ${imprint}`);
    setPLine(`℗ ${year} ${imprint}`);
    onNotice(i18n.t("distribute.copyrightLinesAutoSuggestedFrom"));
  }

  async function generateBarcode() {
    if (barcodeWorking) return;
    if (!window.confirm(
      i18n.t("distribute.mintValidFormatUPCPlaceholder") +
      i18n.t("distribute.itIsLabeledINTERNALNot"),
    )) return;
    setBarcodeWorking(true);
    onError("");
    try {
      const res = await authFetch(`/api/distribution/releases/${release.id}/generate-barcode`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        release?: Release; barcode?: string; notice?: string; error?: string; message?: string;
      };
      if (!res.ok || !data.release) {
        throw new Error(apiErrorMessage(data, i18n.t("distribute.couldnTGenerateBarcode")));
      }
      setUpc(data.barcode ?? "");
      setUpcKind("internal");
      onUpdate(data.release);
      onNotice(data.notice ?? i18n.t("distribute.internalCatalogIDMintedNot"));
    } catch (err) {
      onError(plainErrorText(err, i18n.t("distribute.couldnTGenerateBarcode")));
    } finally {
      setBarcodeWorking(false);
    }
  }

  async function saveMetadata() {
    if (saving) return false;
    setSaving(true);
    onError("");
    try {
      if ((terrMode === "include" || terrMode === "exclude") && terrSelected.length === 0) {
        throw new Error(i18n.t("distribute.pickAtLeastOneTerritory", { terrMode: terrMode }));
      }
      if (preorderDate && releaseDate && preorderDate > releaseDate) {
        throw new Error(i18n.t("distribute.preorderDateCanTBe"));
      }
      const payload: Record<string, unknown> = {
        upc: upc.trim(),
        upcKind,
        labelImprint: labelImprint.trim(),
        copyrightCLine: cLine.trim(),
        copyrightPLine: pLine.trim(),
        genre: genre.trim(),
        subgenre: subgenre.trim(),
        originalReleaseDate: origDate.trim(),
        preorderDate: preorderDate.trim(),
        releaseDate: releaseDate.trim(),
        territoriesMode: terrMode,
        territories: terrSelected,
        /* Track rows with no title are wizard placeholder rows — drop them so
           server-side title validation stays clean. */
        tracks: tracks
          .filter((t) => t.title.trim().length > 0)
          .map((t) => ({ title: t.title.trim(), ...(t.isrc?.trim() ? { isrc: t.isrc.trim() } : {}) })),
      };
      if (explicit !== null) {
        payload.explicit = explicit;
        payload.explicitDeclared = true;
      }
      const res = await authFetch(`/api/distribution/releases/${release.id}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as {
        release?: Release; error?: string; message?: string;
      };
      if (!res.ok || !data.release) {
        throw new Error(apiErrorMessage(data, i18n.t("distribute.couldnTSaveMetadata")));
      }
      setTracks(data.release.tracks ?? []);
      onUpdate(data.release);
      onNotice(i18n.t("distribute.releaseMetadataSavedFree"));
      return true;
    } catch (err) {
      onError(plainErrorText(err, i18n.t("distribute.couldnTSaveMetadata")));
      return false;
    } finally {
      setSaving(false);
    }
  }

  /* "Send to Presave": save metadata first, then mint/refresh the presave
     page — the public presave page shows a live countdown to the release
     date. Custom release dates are honored in our presave/scheduler flows. */
  async function sendToPresave() {
    if (presaveWorking) return;
    setPresaveWorking(true);
    try {
      const saved = await saveMetadata();
      if (!saved) return;
      await onSendToPresave();
    } finally {
      setPresaveWorking(false);
    }
  }

  async function copyChecklistLink() {
    const url = `${window.location.origin}/distribute?release=${release.id}#release-checklist`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      onNotice(i18n.t("distribute.checklistDeepLinkCopiedIt"));
    } catch {
      onError(i18n.t("distribute.couldnTCopyLinkIs") + release.id);
    }
  }

  /* ── packaged: read-only summary ── */
  if (!isDraft) {
    const terrLabel =
      release.territoriesMode === "worldwide"
        ? t("distribute.worldwide")
        : `${release.territoriesMode === "include" ? t("distribute.include") : t("distribute.exclude")}: ${(release.territories ?? []).join(", ") || "—"}`;
    return (
      <Section title={t("distribute.release_metadata")} icon={<Tag className="h-5 w-5 text-primary" />}>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div className="flex justify-between gap-3"><dt className="text-white/50">{t("distribute.upcEAN")}</dt>
            <dd className="font-semibold">{release.upc ?? "—"}
              {release.upc && (
                <span className={`ml-2 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                  release.upcKind === "official"
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-300"
                }`}>{release.upcKind === "official" ? t("distribute.official") : t("distribute.internalCatalogID")}</span>
              )}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-white/50">{t("distribute.labelImprint")}</dt><dd className="font-semibold">{release.labelImprint ?? release.label ?? "—"}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-white/50">{t("distribute.line")}</dt><dd className="font-semibold">{release.copyrightCLine ?? "—"}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-white/50">{t("distribute.line2")}</dt><dd className="font-semibold">{release.copyrightPLine ?? "—"}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-white/50">{t("distribute.genre")}</dt><dd className="font-semibold">{[release.genre, release.subgenre].filter(Boolean).join(" / ") || "—"}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-white/50">{t("distribute.content2")}</dt><dd className="font-semibold">{release.explicit ? t("distribute.explicit") : t("distribute.clean")}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-white/50">{t("distribute.originalRelease")}</dt><dd className="font-semibold">{release.originalReleaseDate ?? release.releaseDate ?? "—"}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-white/50">{t("distribute.preorderDate")}</dt><dd className="font-semibold">{release.preorderDate ?? "—"}</dd></div>
          <div className="flex justify-between gap-3"><dt className="text-white/50">{t("distribute.territories")}</dt><dd className="font-semibold">{terrLabel}</dd></div>
        </dl>
        {(release.tracks ?? []).length > 0 && (
          <ol className="mt-4 space-y-1">
            {(release.tracks ?? []).map((t, i) => (
              <li key={i} className="flex items-center gap-2 text-sm text-white/70">
                <span className="w-6 text-xs font-bold text-white/50">{i + 1}.</span>
                <span className="flex-1 truncate">{t.title}</span>
                {t.isrc && <span className="text-xs text-white/50">{t.isrc}</span>}
              </li>
            ))}
          </ol>
        )}
        <p className="mt-4 text-xs text-white/50">{t("distribute.submittedReleasesAreLockedCreate")}</p>
      </Section>
    );
  }

  /* ── draft: full editable form ── */
  return (
    <Section
      title={t("distribute.releaseMetadataManager")}
      icon={<Tag className="h-5 w-5 text-primary" />}
      action={<span className="rounded-full bg-white/[0.05] px-3 py-1 text-[11px] font-bold text-white/50">{t("distribute.free")}</span>}
    >
      {/* UPC / EAN */}
      <div className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
        <label className={labelClass}>{t("distribute.upcEAN2")}</label>
        <div className="flex flex-wrap gap-2">
          <input aria-label={t("distribute.upcEAN2")}
            value={upc}
            onChange={(e) => { setUpc(e.target.value); if (upcKind === "official" && !officialConfirm) setOfficialConfirm(true); }}
            placeholder={t("distribute.n12DigitUPCOr13")}
            className={`${inputClass} flex-1 min-w-[200px] font-mono`}
            maxLength={20}
            inputMode="numeric"
          />
          <button onClick={generateBarcode} disabled={barcodeWorking} className={ghostBtn}>
            {barcodeWorking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Hash className="h-4 w-4" />} {t("distribute.generateBarcodeFree")} </button>
        </div>
        {upc && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold uppercase tracking-wider ${
              upcKind === "official"
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : "border-amber-500/40 bg-amber-500/10 text-amber-300"
            }`}>
              {upcKind === "official" ? <BadgeCheck className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
              {upcKind === "official" ? t("distribute.officialUPC") : t("distribute.internalCatalogID")}
            </span>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-white/55">
              <input
                type="checkbox"
                checked={upcKind === "official"}
                onChange={(e) => { setUpcKind(e.target.checked ? "official" : "internal"); setOfficialConfirm(e.target.checked); }}
                className="h-4 w-4 accent-yellow-500"
              /> {t("distribute.thisIsOfficialUPCAssigned")} </label>
          </div>
        )}
        <p className="mt-2 text-xs text-white/50"> {t("distribute.generatedBarcodesAreValidFormat")} </p>
      </div>

      {/* Label imprint + copyright lines */}
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div>
          <label className={labelClass}>{t("distribute.labelNameImprint")}</label>
          <input aria-label={t("distribute.labelNameImprint")}
            value={labelImprint}
            onChange={(e) => setLabelImprint(e.target.value)}
            placeholder={release.label || t("distribute.eGBowDownRecords")}
            className={inputClass}
            maxLength={120}
          />
        </div>
        <div className="flex items-end">
          <button onClick={autoSuggestCopyright} className={ghostBtn}>
            <Sparkles className="h-4 w-4" /> {t("distribute.autoSuggestLines")} </button>
        </div>
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div>
          <label className={labelClass}>{t("distribute.copyrightLine")}</label>
          <input aria-label={t("distribute.copyrightLine")} value={cLine} onChange={(e) => setCLine(e.target.value)} placeholder={t("distribute.n2026BowDownRecords")} className={inputClass} maxLength={200} />
        </div>
        <div>
          <label className={labelClass}>{t("distribute.phonographicLine")}</label>
          <input aria-label={t("distribute.phonographicLine")} value={pLine} onChange={(e) => setPLine(e.target.value)} placeholder={t("distribute.n2026BowDownRecords2")} className={inputClass} maxLength={200} />
        </div>
      </div>

      {/* Genre / subgenre / explicit */}
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        <div>
          <label className={labelClass}>{t("distribute.primaryGenre")}</label>
          <select aria-label={t("distribute.primaryGenre")} value={genre} onChange={(e) => setGenre(e.target.value)} className={`${inputClass} appearance-none`}>
            <option value="">{t("distribute.selectGenre")}</option>
            {PRIMARY_GENRES.map((g) => (<option key={g} value={g}>{g}</option>))}
            {!PRIMARY_GENRES.includes(genre) && genre && <option value={genre}>{genre}</option>}
          </select>
        </div>
        <div>
          <label className={labelClass}>{t("distribute.subgenre")}</label>
          <input aria-label={t("distribute.subgenre")} value={subgenre} onChange={(e) => setSubgenre(e.target.value)} placeholder={t("distribute.eGDarkTrap")} className={inputClass} maxLength={80} />
        </div>
        <div>
          <label className={labelClass}>{t("distribute.explicitLyrics")}</label>
          <div className="flex gap-2">
            {[{ v: false, label: t("distribute.clean") }, { v: true, label: t("distribute.explicit") }].map((o) => (
              <button
                key={o.label}
                onClick={() => setExplicit(o.v)}
                className={`flex-1 rounded-xl border px-4 py-3 text-sm font-bold transition ${
                  explicit === o.v
                    ? o.v ? "border-red-500/60 bg-red-500/15 text-red-300" : "border-emerald-500/60 bg-emerald-500/15 text-emerald-300"
                    : "border-white/15 text-white/50 hover:border-white/40"
                }`}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Dates */}
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        <div>
          <label className={labelClass}>{t("distribute.releaseDate")}</label>
          <input aria-label={t("distribute.releaseDate")} type="date" value={releaseDate} onChange={(e) => setReleaseDate(e.target.value)} className={inputClass} />
          <p className="mt-1 text-[11px] text-white/50">{t("distribute.customReleaseDatesAreHonored")}</p>
        </div>
        <div>
          <label className={labelClass}>{t("distribute.originalReleaseDate")} <span className="font-normal normal-case text-white/50">{t("distribute.firstReleaseIfReissue")}</span></label>
          <input aria-label={t("distribute.originalReleaseDateFirstRelease")} type="date" value={origDate} onChange={(e) => setOrigDate(e.target.value)} className={inputClass} />
        </div>
        <div>
          <label className={labelClass}>{t("distribute.preorderDate")} <span className="font-normal normal-case text-white/50">{t("distribute.onSale")}</span></label>
          <input aria-label={t("distribute.preorderDateOnSale")} type="date" value={preorderDate} onChange={(e) => setPreorderDate(e.target.value)} className={inputClass} />
        </div>
      </div>

      {/* Territories */}
      <div className={`mt-4 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
        <label className={labelClass}>{t("distribute.territories")}</label>
        <div className="flex flex-wrap gap-2">
          {([["worldwide", t("distribute.worldwide")], ["include", t("distribute.includeList")], ["exclude", t("distribute.excludeList")]] as const).map(([v, label]) => (
            <button
              key={v}
              onClick={() => setTerrMode(v)}
              className={`rounded-xl border px-4 py-2 text-xs font-bold transition ${
                terrMode === v ? "border-primary/60 bg-primary/15 text-primary" : "border-white/15 text-white/50 hover:border-white/40"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {terrMode !== "worldwide" && (
          <div className="mt-4">
            <input aria-label={t("distribute.territories")}
              value={terrSearch}
              onChange={(e) => setTerrSearch(e.target.value)}
              placeholder={t("distribute.searchTerritories")}
              className={`${inputClass} mb-3`}
              maxLength={60}
            />
            <div className="grid max-h-56 grid-cols-2 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-3">
              {filteredTerritories.map((c) => {
                const on = terrSelected.includes(c.code);
                return (
                  <button
                    key={c.code}
                    onClick={() => toggleTerritory(c.code)}
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs font-semibold transition ${
                      on ? "border-primary/60 bg-primary/10 text-primary" : "border-white/10 text-white/55 hover:border-white/30"
                    }`}
                  >
                    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                      on ? "border-primary bg-primary text-black" : "border-white/25"
                    }`}>
                      {on && <Check className="h-3 w-3" />}
                    </span>
                    <span className="truncate">{c.name}</span>
                    <span className="ml-auto shrink-0 text-white/50">{c.code}</span>
                  </button>
                );
              })}
              {filteredTerritories.length === 0 && (
                <p className="col-span-full py-4 text-center text-xs text-white/50">{t("distribute.noTerritoriesMatch")}{terrSearch}”.</p>
              )}
            </div>
            <p className="mt-2 text-xs text-white/50">
              {terrSelected.length} {t("distribute.selected")}{terrMode === "include" ? t("distribute.releaseIsAvailableONLYIn") : t("distribute.releaseIsAvailableEverywhereEXCEPT")}
            </p>
          </div>
        )}
      </div>

      {/* Per-track ISRCs */}
      <div className="mt-4">
        <p className={labelClass}>{t("distribute.perTrackISRCs")}</p>
        <div className="space-y-2">
          {tracks.map((tr, i) => (
            <div key={i} className="flex gap-2">
              <span className={`flex h-[42px] w-8 shrink-0 items-center justify-center rounded-xl border text-xs font-bold ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 text-[#8A7A56]" : "border-white/10 bg-black/40 text-white/50"}`}>
                {i + 1}
              </span>
              <input aria-label={t("distribute.trackITitle", { i: i + 1 })}
                value={tr.title}
                onChange={(e) => setTracks((prev) => prev.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))}
                placeholder={t("distribute.trackITitle", { i: i + 1 })}
                className={inputClass}
                maxLength={200}
              />
              <input aria-label="ISRC"
                value={tr.isrc ?? ""}
                onChange={(e) => setTracks((prev) => prev.map((x, j) => (j === i ? { ...x, isrc: e.target.value.toUpperCase() } : x)))}
                placeholder="ISRC"
                className={`${inputClass} max-w-[160px] font-mono`}
                maxLength={20}
              />
              {tracks.length > 1 && (
                <button
                  onClick={() => setTracks((prev) => prev.filter((_, j) => j !== i))}
                  className="flex h-[42px] w-11 shrink-0 items-center justify-center rounded-xl border border-red-500/30 text-red-300/80 hover:bg-red-500/10"
                  aria-label={t("distribute.removeTrackI", { i: i + 1 })}
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
          ))}
        </div>
        <button
          onClick={() => setTracks((prev) => [...prev, { title: "" }])}
          className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-primary hover:brightness-110"
        >
          <Plus className="h-3.5 w-3.5" /> {t("distribute.add_track")} </button>
      </div>

      {/* Actions */}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button onClick={() => void saveMetadata()} disabled={saving} className={goldBtn}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} {t("distribute.saveMetadataFree")} </button>
        <button onClick={() => void sendToPresave()} disabled={presaveWorking || saving} className={ghostBtn}>
          {presaveWorking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />} {t("distribute.sendToPresave")} </button>
        <button onClick={() => void copyChecklistLink()} className={ghostBtn}>
          {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
          {copied ? t("distribute.linkCopied") : t("distribute.addToReleaseChecklist")}
        </button>
      </div>
      <p className="mt-3 text-xs text-white/50"> {t("distribute.sendToPresaveSavesYour")} </p>

      {/* Drop Day Kit (#169): one-tap assembly of teaser + banners +
          countdown + land-time heads-up for THIS release. */}
      <DropDayKitPanel releaseId={release.id} authFetch={authFetch} />

      {/* Global Drop (#165): the five-language package for THIS
          release — reviewed versions that publish into the smartlink's
          language routing. */}
      <GlobalDropPanel releaseId={release.id} authFetch={authFetch} />
    </Section>
  );
}

/* ── Release detail ──────────────────────────────────────────────────────── */

/* ─── Pre-save campaign manager (HyperFollow parity) ────────────────────────
   Artist-facing controls for the public /presave/:slug page:
   - live follower / share stats + recent fan signups
   - customize headline, per-platform URLs, share-to-unlock bonus URL (free)
   - handoff: "Announce on release day" → the scheduler (prefilled);
     "Fan email list" → the email-list dashboard (signups land there). */

const PRESAVE_PLATFORM_KEYS = [
  "spotify", "apple_music", "youtube_music", "tiktok",
  "amazon_music", "deezer", "tidal",
];

interface PresaveLinkAnalytics {
  views: number;
  clicks: number;
  clicksLast7d: number;
  perLink: Array<{ linkKey: string; linkTitle: string; clicks: number }>;
  perChannel: Array<{ channel: string; clicks: number }>;
  perCountry: Array<{ country: string; clicks: number }>;
}

interface PresaveStats {
  followers: number;
  shares: number;
  settings: {
    headline: string | null;
    platformLinks: Record<string, string>;
    bonusUrl: string | null;
    pixels: SmartlinkPixels;
    /* Territory / language routing (Stack-100 #3 W3). routingReady is
       false on a pre-migration install — the maps then read empty and
       a routing save answers an honest 503 from the server. */
    territoryDestinations?: DestinationMap;
    languageDestinations?: DestinationMap;
    routingReady?: boolean;
  };
  /* null on a pre-0187 install (analytics not collected yet) — the UI
     hides the panel rather than showing invented zeros. */
  linkAnalytics: PresaveLinkAnalytics | null;
  recentFollows: Array<{ email: string; name: string | null; platform: string | null; created_at: string }>;
}

function PresaveManager(props: {
  release: Release;
  presaveUrl: string;
  copied: boolean;
  authFetch: (path: string, init?: RequestInit) => Promise<Response>;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
  copyPresave: () => void;
}) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { release, presaveUrl, copied, authFetch, onError, onNotice, copyPresave } = props;

  const [stats, setStats] = useState<PresaveStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [headline, setHeadline] = useState("");
  const [links, setLinks] = useState<Record<string, string>>({});
  const [bonusUrl, setBonusUrl] = useState("");
  const [metaPixelId, setMetaPixelId] = useState("");
  const [tiktokPixelId, setTiktokPixelId] = useState("");
  const [googleTagId, setGoogleTagId] = useState("");
  const [territoryRows, setTerritoryRows] = useState<DestinationRow[]>([]);
  const [languageRows, setLanguageRows] = useState<DestinationRow[]>([]);
  const [routingReady, setRoutingReady] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadStats = useCallback(async () => {
    if (!presaveUrl) return;
    setStatsLoading(true);
    try {
      const res = await authFetch(`/api/distribution/releases/${release.id}/presave-stats`);
      const data = (await res.json().catch(() => ({}))) as Partial<PresaveStats> & { error?: string; message?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("distribute.couldnTLoadPreSave")));
      setStats(data as PresaveStats);
      setHeadline(data.settings?.headline ?? "");
      setLinks(data.settings?.platformLinks ?? {});
      setBonusUrl(data.settings?.bonusUrl ?? "");
      setMetaPixelId(data.settings?.pixels?.metaPixelId ?? "");
      setTiktokPixelId(data.settings?.pixels?.tiktokPixelId ?? "");
      setGoogleTagId(data.settings?.pixels?.googleTagId ?? "");
      setTerritoryRows(destinationRows(data.settings?.territoryDestinations));
      setLanguageRows(destinationRows(data.settings?.languageDestinations));
      setRoutingReady(data.settings?.routingReady !== false);
    } catch (err) {
      onError(plainErrorText(err, t("distribute.couldnTLoadPreSave")));
    } finally {
      setStatsLoading(false);
    }
  }, [release.id, presaveUrl, authFetch, onError]);

  useEffect(() => { void loadStats(); }, [loadStats]);

  async function saveSettings() {
    if (saving) return;
    /* Pixel IDs are shape-checked here so a typo is caught before the
       round-trip; the server validates again and refuses bad IDs. */
    if (!isValidPixelId("meta", metaPixelId)) { onError(i18n.t("distribute.thatMetaPixelIDDoesn")); return; }
    if (!isValidPixelId("tiktok", tiktokPixelId)) { onError(i18n.t("distribute.thatTikTokPixelIDDoesn")); return; }
    if (!isValidPixelId("google", googleTagId)) { onError(i18n.t("distribute.thatGoogleTagIDDoesn")); return; }
    /* Routing rows are shape-checked here too; the server validates
       again and refuses a bent map whole (nothing half-saved). */
    const territory = destinationMapFromRows(territoryRows, "territory");
    if (!territory.ok) { onError(territory.error); return; }
    const language = destinationMapFromRows(languageRows, "language");
    if (!language.ok) { onError(language.error); return; }
    setSaving(true);
    onError("");
    try {
      const res = await authFetch(`/api/distribution/releases/${release.id}/presave-settings`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          headline,
          platformLinks: links,
          bonusUrl,
          metaPixelId: metaPixelId.trim(),
          tiktokPixelId: tiktokPixelId.trim(),
          googleTagId: googleTagId.trim(),
          territoryDestinations: territory.value,
          languageDestinations: language.value,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as PresaveStats & { error?: string; message?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("distribute.couldnTSavePreSave")));
      setStats((prev) => (prev ? { ...prev, settings: data.settings } : prev));
      setTerritoryRows(destinationRows(data.settings?.territoryDestinations));
      setLanguageRows(destinationRows(data.settings?.languageDestinations));
      setRoutingReady(data.settings?.routingReady !== false);
      setEditing(false);
      onNotice(i18n.t("distribute.preSavePageUpdatedFree"));
    } catch (err) {
      onError(plainErrorText(err, i18n.t("distribute.couldnTSavePreSave")));
    } finally {
      setSaving(false);
    }
  }

  /* The announcement is scheduled from the release itself: the
     caption carries the pre-save link (this release's canonical page
     on our site), and the cover art rides along as the post's media
     so the composer opens ready to schedule — nothing re-typed. */
  const announceCaption = releaseAnnounceCaption({
    title: release.title,
    artistName: release.artistName,
    releaseDate: release.releaseDate,
    presaveUrl: presaveUrl ?? "",
  });
  const schedulerHref = buildSchedulerHref({
    caption: announceCaption,
    media: release.artworkUrl,
    mediaType: release.artworkUrl ? "image" : undefined,
    releaseId: release.id,
  });

  return (
    <div className="space-y-5">
      <div>
        <p className="text-sm text-white/55"> {t("distribute.shareThisLinkFansGet")} </p>
            <div className="mt-3 flex gap-2">
              <input aria-label={t("distribute.preSaveShareLink")} value={presaveUrl} readOnly className={`${inputClass} font-mono text-xs`} />
              <button onClick={copyPresave} className={`${ghostBtn} shrink-0`}>
                {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                {copied ? t("distribute.copied") : t("distribute.copy")}
              </button>
              <a href={presaveUrl} target="_blank" rel="noreferrer" className={`${ghostBtn} shrink-0`}>
                <ExternalLink className="h-4 w-4" /> {t("distribute.preview")} </a>
            </div>
          </div>

          {/* stats */}
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-4 py-1.5 text-sm font-bold text-primary">
              <BarChart3 className="h-4 w-4" />
              {statsLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : (stats?.followers ?? 0).toLocaleString()} {t("distribute.fansPreSaved")} </span>
            <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.04] px-4 py-1.5 text-sm font-bold text-white/70">
              <Share2 className="h-4 w-4" /> {statsLoading ? "…" : (stats?.shares ?? 0).toLocaleString()} {t("distribute.shares")} </span>
            <button onClick={() => void loadStats()} className="text-xs font-bold text-white/50 underline-offset-2 hover:text-primary hover:underline"> {t("distribute.refresh")} </button>
          </div>

          {/* smartlink analytics (migration 0187): landing views +
              outbound link clicks, split by link / channel / country */}
          {stats?.linkAnalytics && (
            <div className={`rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
              <p className="mb-3 text-[11px] font-bold uppercase tracking-widest text-white/50">{t("distribute.releaseLinkAnalytics")}</p>
              <div className="flex flex-wrap gap-2">
                <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.04] px-3 py-1 text-xs font-bold text-white/75">
                  <Eye className="h-3.5 w-3.5" /> {stats.linkAnalytics.views.toLocaleString()} {t("distribute.pageViews")} </span>
                <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.04] px-3 py-1 text-xs font-bold text-white/75">
                  <MousePointerClick className="h-3.5 w-3.5" /> {stats.linkAnalytics.clicks.toLocaleString()} {t("distribute.linkClicks")} </span>
                <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.04] px-3 py-1 text-xs font-bold text-white/75">
                  {stats.linkAnalytics.clicksLast7d.toLocaleString()} {t("distribute.clicksInLast7Days")} </span>
              </div>
              {stats.linkAnalytics.views === 0 && stats.linkAnalytics.clicks === 0 ? (
                <p className="mt-3 text-xs text-white/50"> {t("distribute.noSmartlinkTrafficYetShare")} </p>
              ) : (
                <div className="mt-4 grid gap-4 sm:grid-cols-3">
                  {stats.linkAnalytics.perLink.length > 0 && (
                    <div>
                      <p className="mb-1.5 text-[11px] font-bold uppercase tracking-widest text-white/50">{t("distribute.byLink")}</p>
                      <ul className="space-y-1">
                        {stats.linkAnalytics.perLink.map((r) => (
                          <li key={r.linkKey} className="flex items-center justify-between gap-2 text-xs text-white/60">
                            <span className="min-w-0 truncate">{r.linkTitle || r.linkKey}</span>
                            <span className="shrink-0 font-bold text-white/80">{r.clicks.toLocaleString()}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {stats.linkAnalytics.perChannel.length > 0 && (
                    <div>
                      <p className="mb-1.5 text-[11px] font-bold uppercase tracking-widest text-white/50">{t("distribute.byChannel")}</p>
                      <ul className="space-y-1">
                        {stats.linkAnalytics.perChannel.map((r) => (
                          <li key={r.channel} className="flex items-center justify-between gap-2 text-xs text-white/60">
                            <span className="min-w-0 truncate">{r.channel}</span>
                            <span className="shrink-0 font-bold text-white/80">{r.clicks.toLocaleString()}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {stats.linkAnalytics.perCountry.length > 0 && (
                    <div>
                      <p className="mb-1.5 text-[11px] font-bold uppercase tracking-widest text-white/50">{t("distribute.byCountry")}</p>
                      <ul className="space-y-1">
                        {stats.linkAnalytics.perCountry.map((r) => (
                          <li key={r.country} className="flex items-center justify-between gap-2 text-xs text-white/60">
                            <span className="min-w-0 truncate">{r.country}</span>
                            <span className="shrink-0 font-bold text-white/80">{r.clicks.toLocaleString()}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* recent fans */}
          {stats && stats.recentFollows.length > 0 && (
            <div className={`rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
              <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-white/50">{t("distribute.latestFans")}</p>
              <ul className="space-y-1.5">
                {stats.recentFollows.slice(0, 5).map((f) => (
                  <li key={f.email} className="flex items-center justify-between gap-2 text-xs text-white/60">
                    <span className="min-w-0 truncate">{f.name ? `${f.name} <${f.email}>` : f.email}</span>
                    <span className="shrink-0 text-white/50">
                      {new Date(f.created_at).toLocaleDateString()}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* handoffs */}
          <div className="flex flex-wrap gap-2">
            <a href={schedulerHref} className={goldBtn}>
              <Megaphone className="h-4 w-4" /> {t("distribute.announceOnReleaseDayScheduler")} </a>
            <a href="/email-list" className={ghostBtn}>
              <Mail className="h-4 w-4" /> {t("distribute.fanEmailList")} </a>
          </div>

          {/* settings editor */}
          {!editing ? (
            <button onClick={() => setEditing(true)} className="inline-flex items-center gap-1.5 text-xs font-bold text-primary hover:brightness-110">
              <Type className="h-3.5 w-3.5" /> {t("distribute.customizePreSavePageHeadline")} </button>
          ) : (
            <div className={`space-y-4 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-[#F7ECD2]/70" : "border-primary/25 bg-black/40"}`}>
              <div>
                <label className={labelClass}>{t("distribute.headline")}</label>
                <input aria-label={t("distribute.headline")}
                  value={headline}
                  onChange={(e) => setHeadline(e.target.value)}
                  placeholder={t("distribute.eGMyHardestSingle")}
                  maxLength={140}
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass}>{t("distribute.platformLinksPasteYourPre")}</label>
                <div className="space-y-2">
                  {PRESAVE_PLATFORM_KEYS.map((key) => (
                    <div key={key} className="flex items-center gap-2">
                      <span className="w-32 shrink-0 text-xs font-bold text-white/60">{platformLabel(key)}</span>
                      <input aria-label={t("distribute.platformLinksPasteYourPre")}
                        value={links[key] ?? ""}
                        onChange={(e) => setLinks((prev) => ({ ...prev, [key]: e.target.value }))}
                        placeholder="https://…"
                        inputMode="url"
                        className={`${inputClass} py-2 text-xs`}
                      />
                    </div>
                  ))}
                </div>
              </div>
              <div>
                <label className={labelClass}>{t("distribute.bonusContentURL")} <span className="font-normal normal-case text-white/50">{t("distribute.unlockedWhenFanShares")}</span></label>
                <input aria-label={t("distribute.bonusContentURLUnlockedWhen")}
                  value={bonusUrl}
                  onChange={(e) => setBonusUrl(e.target.value)}
                  placeholder="https://… (exclusive snippet, BTS video, download)"
                  inputMode="url"
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass}>{t("distribute.retargetingPixels")} <span className="font-normal normal-case text-white/50">{t("distribute.optionalYourOwnAdAccounts")}</span></label>
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="w-32 shrink-0 text-xs font-bold text-white/60">{t("distribute.metaPixelID")}</span>
                    <input aria-label={t("distribute.retargetingPixelsOptionalYourOwn")}
                      value={metaPixelId}
                      onChange={(e) => setMetaPixelId(e.target.value)}
                      placeholder={t("distribute.eG123456789012345")}
                      inputMode="numeric"
                      className={`${inputClass} py-2 text-xs`}
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="w-32 shrink-0 text-xs font-bold text-white/60">{t("distribute.tiktokPixelID")}</span>
                    <input aria-label={t("distribute.eGC9ABCDEFGHIJKLMN12")}
                      value={tiktokPixelId}
                      onChange={(e) => setTiktokPixelId(e.target.value)}
                      placeholder={t("distribute.eGC9ABCDEFGHIJKLMN12")}
                      className={`${inputClass} py-2 text-xs`}
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="w-32 shrink-0 text-xs font-bold text-white/60">{t("distribute.googleTagID")}</span>
                    <input aria-label={t("distribute.eGGABC123XYZ9")}
                      value={googleTagId}
                      onChange={(e) => setGoogleTagId(e.target.value)}
                      placeholder={t("distribute.eGGABC123XYZ9")}
                      className={`${inputClass} py-2 text-xs`}
                    />
                  </div>
                </div>
                <p className="mt-2 text-xs text-white/50"> {t("distribute.whenFanOpensYourRelease")} </p>
              </div>
              <div>
                <label className={labelClass}>{t("distribute.territoryLanguageRouting")} <span className="font-normal normal-case text-white/50">{t("distribute.optionalSendFansToDestination")}</span></label>
                {!routingReady && (
                  <p className="mb-2 text-xs text-amber-300/80"> {t("distribute.routingIsnTSwitchedOn")} </p>
                )}
                <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-white/50">{t("distribute.byCountry")}</p>
                <div className="space-y-2">
                  {territoryRows.map((row, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <input
                        value={row.code}
                        onChange={(e) => setTerritoryRows((prev) => prev.map((r, j) => (j === i ? { ...r, code: e.target.value } : r)))}
                        placeholder={t("distribute.de")}
                        maxLength={2}
                        aria-label={t("distribute.countryCode")}
                        className={`${inputClass} w-20 shrink-0 py-2 text-xs uppercase`}
                      />
                      <input
                        value={row.url}
                        onChange={(e) => setTerritoryRows((prev) => prev.map((r, j) => (j === i ? { ...r, url: e.target.value } : r)))}
                        placeholder="https://… (the store / stream link that works there)"
                        inputMode="url"
                        aria-label={t("distribute.territoryDestinationURL")}
                        className={`${inputClass} py-2 text-xs`}
                      />
                      <button
                        onClick={() => setTerritoryRows((prev) => prev.filter((_, j) => j !== i))}
                        className="shrink-0 text-white/50 hover:text-red-300"
                        aria-label={t("distribute.removeTerritoryDestination")}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                  <button
                    onClick={() => setTerritoryRows((prev) => [...prev, { code: "", url: "" }])}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-primary hover:brightness-110"
                  >
                    <Plus className="h-3.5 w-3.5" /> {t("distribute.addCountry")} </button>
                </div>
                <p className="mb-2 mt-4 text-[11px] font-bold uppercase tracking-widest text-white/50">{t("distribute.byLanguage")}</p>
                <div className="space-y-2">
                  {languageRows.map((row, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <input
                        value={row.code}
                        onChange={(e) => setLanguageRows((prev) => prev.map((r, j) => (j === i ? { ...r, code: e.target.value } : r)))}
                        placeholder="es"
                        maxLength={5}
                        aria-label={t("distribute.languageCode")}
                        className={`${inputClass} w-20 shrink-0 py-2 text-xs lowercase`}
                      />
                      <input
                        value={row.url}
                        onChange={(e) => setLanguageRows((prev) => prev.map((r, j) => (j === i ? { ...r, url: e.target.value } : r)))}
                        placeholder="https://… (the localized destination)"
                        inputMode="url"
                        aria-label={t("distribute.languageDestinationURL")}
                        className={`${inputClass} py-2 text-xs`}
                      />
                      <button
                        onClick={() => setLanguageRows((prev) => prev.filter((_, j) => j !== i))}
                        className="shrink-0 text-white/50 hover:text-red-300"
                        aria-label={t("distribute.removeLanguageDestination")}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                  <button
                    onClick={() => setLanguageRows((prev) => [...prev, { code: "", url: "" }])}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-primary hover:brightness-110"
                  >
                    <Plus className="h-3.5 w-3.5" /> {t("distribute.addLanguage")} </button>
                </div>
                <p className="mt-2 text-xs text-white/50"> {t("distribute.fanWhoseCountryHasDestination")} </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button onClick={saveSettings} disabled={saving} className={goldBtn}>
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} {t("distribute.savePageFree")} </button>
                <button onClick={() => setEditing(false)} className={ghostBtn}>{t("distribute.cancel")}</button>
              </div>
            </div>
          )}
        </div>
  );
}

function ReleaseDetail(props: {
  release: Release;
  pricing: PricingInfo | null;
  authFetch: (path: string, init?: RequestInit) => Promise<Response>;
  onUpdate: (release: Release) => void;
  onDelete: () => void;
  onError: (msg: string) => void;
  onNotice: (msg: string) => void;
  onOutOfCredits: () => void;
  refreshProfile: () => void;
  vaulted: boolean;
  onVaulted: (releaseId: string) => void;
}) {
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
  const { release, pricing, authFetch, onUpdate, onDelete, onError, onNotice, onOutOfCredits, refreshProfile, vaulted, onVaulted } = props;
  const { addAsset } = useHubProject();

  /* AI metadata */
  const [vibe, setVibe] = useState("");
  const [lyrics, setLyrics] = useState(() => release.metadata?.lyrics ?? "");
  const [metaLoading, setMetaLoading] = useState(false);
  const [metaResult, setMetaResult] = useState<MetadataResult | null>(null);

  /* AI strategy */
  const [strategyLoading, setStrategyLoading] = useState(false);
  const [strategyResult, setStrategyResult] = useState<StrategyResult | null>(null);

  /* submit */
  const [submitting, setSubmitting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  /* royalty splits */
  const [splits, setSplits] = useState<RoyaltySplit[]>(release.royaltySplits ?? []);
  const [splitsSaving, setSplitsSaving] = useState(false);
  useEffect(() => { setSplits(release.royaltySplits ?? []); }, [release.id, release.royaltySplits]);
  /* split invites + share link */
  const [invitingId, setInvitingId] = useState<string | null>(null);
  const [shareSlug, setShareSlug] = useState<string | null>(release.splitShareSlug ?? null);
  const [shareWorking, setShareWorking] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);
  const [refCode, setRefCode] = useState<string | null>(null);
  useEffect(() => { setShareSlug(release.splitShareSlug ?? null); }, [release.id, release.splitShareSlug]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await authFetch("/api/referrals/me");
        if (!res.ok) return;
        const data = (await res.json().catch(() => ({}))) as { code?: string };
        if (!cancelled && data.code) setRefCode(data.code);
      } catch { /* share links just won't carry ?ref */ }
    })();
    return () => { cancelled = true; };
  }, [authFetch]);
  const shareUrl = shareSlug
    ? `${window.location.origin}/splits/${shareSlug}${refCode ? `?ref=${encodeURIComponent(refCode)}` : ""}`
    : null;

  /* pre-save */
  const [presaveUrl, setPresaveUrl] = useState<string | null>(
    release.presaveSlug ? `${window.location.origin}/presave/${release.presaveSlug}` : null,
  );
  const [presaveWorking, setPresaveWorking] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setPresaveUrl(release.presaveSlug ? `${window.location.origin}/presave/${release.presaveSlug}` : null);
  }, [release.id, release.presaveSlug]);

  const total = splitsTotal(splits);
  const valid = splitsValid(splits);

  function handle402(data: { error?: string }) {
    if (data.error === "out_of_credits") {
      onOutOfCredits();
      refreshProfile();
      return true;
    }
    return false;
  }

  /* ── platform tracker auto-poll (every ~10s while non-terminal) ── */
  useEffect(() => {
    if (release.status !== "packaged") return;
    const statuses = release.platformStatuses ?? [];
    if (statuses.length === 0) return;
    if (statuses.every((s) => isTerminalPlatformStatus(s.status))) return;
    const timer = setInterval(async () => {
      try {
        const res = await authFetch(`/api/distribution/releases/${release.id}/platforms`);
        if (!res.ok) return;
        const data = (await res.json().catch(() => ({}))) as {
          platformStatuses?: PlatformStatusEntry[]; aggregator?: string;
        };
        if (Array.isArray(data.platformStatuses)) {
          onUpdate({ ...release, platformStatuses: data.platformStatuses, aggregator: data.aggregator ?? release.aggregator });
        }
      } catch {
        /* keep the last-known statuses on poll failure */
      }
    }, 10000);
    return () => clearInterval(timer);
  }, [release.id, release.status, release.platformStatuses, release.aggregator, authFetch, onUpdate]);

  /* ── AI metadata ── */
  async function generateMetadata() {
    if (metaLoading || !vibe.trim()) { if (!vibe.trim()) onError(i18n.t("distribute.describeSongSVibeFirst")); return; }
    setMetaLoading(true);
    onError("");
    try {
      const res = await authFetch("/api/distribution/metadata", {
        method: "POST",
        body: JSON.stringify({
          vibe: vibe.trim(),
          lyrics: lyrics.trim(),
          artistName: release.artistName,
          workingTitle: release.title,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as MetadataResult;
      if (handle402(data)) return;
      if (!res.ok || !data.titleOptions?.length) {
        throw new Error(apiErrorMessage(data, i18n.t("distribute.metadataGenerationFailedTryAgain")));
      }
      setMetaResult(data);
      refreshProfile();
    } catch (err) {
      onError(plainErrorText(err, i18n.t("distribute.metadataGenerationFailed")));
    } finally {
      setMetaLoading(false);
    }
  }

  /* ── AI strategy ── */
  async function generateStrategy() {
    if (strategyLoading) return;
    setStrategyLoading(true);
    onError("");
    try {
      const meta = (release.metadata ?? metaResult ?? {}) as ReleaseMeta;
      const res = await authFetch("/api/distribution/strategy", {
        method: "POST",
        body: JSON.stringify({
          title: release.title,
          artistName: release.artistName,
          genreTags: meta.genreTags ?? [],
          releaseDate: release.releaseDate ?? "",
          platforms: release.platforms.length ? release.platforms : ["spotify"],
        }),
      });
      const data = (await res.json().catch(() => ({}))) as StrategyResult;
      if (handle402(data)) return;
      if (!res.ok || !data.timing) {
        throw new Error(apiErrorMessage(data, i18n.t("distribute.strategyGenerationFailedTryAgain")));
      }
      setStrategyResult(data);
      refreshProfile();
    } catch (err) {
      onError(plainErrorText(err, i18n.t("distribute.strategyGenerationFailed")));
    } finally {
      setStrategyLoading(false);
    }
  }

  async function saveAiToRelease() {
    const payload: { metadata?: ReleaseMeta; strategy?: ReleaseStrategy } = {};
    if (metaResult?.titleOptions) {
      payload.metadata = {
        titleOptions: metaResult.titleOptions,
        description: metaResult.description,
        genreTags: metaResult.genreTags,
      };
    }
    if (strategyResult?.timing) {
      payload.strategy = {
        timing: strategyResult.timing,
        promoPlan: strategyResult.promoPlan,
        checklist: strategyResult.checklist,
      };
    }
    if (!payload.metadata && !payload.strategy) return;
    try {
      const res = await authFetch(`/api/distribution/releases/${release.id}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as { release?: Release };
      if (res.ok && data.release) {
        onUpdate(data.release);
        onNotice(i18n.t("distribute.aiPackageSavedToRelease"));
      }
    } catch {
      onError(i18n.t("distribute.couldnTSaveAIPackage"));
    }
  }

  /* ── royalty splits ── */
  async function saveSplits() {
    if (splitsSaving || !valid) return;
    setSplitsSaving(true);
    onError("");
    try {
      const res = await authFetch(`/api/distribution/releases/${release.id}/splits`, {
        method: "PUT",
        body: JSON.stringify({
          splits: splits.map((s) => ({
            name: s.name.trim(),
            role: (s.role ?? "").trim() || undefined,
            email: (s.email ?? "").trim() || undefined,
            share: Number(s.share),
          })),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        splits?: RoyaltySplit[]; agreementVersion?: number; error?: string; message?: string; details?: { message?: string }[];
      };
      if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("distribute.couldnTSaveSplits")));
      onUpdate({ ...release, royaltySplits: data.splits ?? splits });
      onNotice(
        data.agreementVersion && data.agreementVersion > 1
          ? i18n.t("distribute.royaltySplitsSavedAgreementV", { agreementVersion: data.agreementVersion })
          : i18n.t("distribute.royaltySplitsSavedFree"),
      );
    } catch (err) {
      onError(plainErrorText(err, i18n.t("distribute.couldnTSaveSplits")));
    } finally {
      setSplitsSaving(false);
    }
  }

  /* ── split invite (stub until an email provider is configured) ── */
  async function inviteCollaborator(split: RoyaltySplit) {
    if (!split.id || invitingId) return;
    setInvitingId(split.id);
    onError("");
    try {
      const res = await authFetch(`/api/distribution/releases/${release.id}/splits/invite`, {
        method: "POST",
        body: JSON.stringify({ splitId: split.id }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string; recorded?: boolean };
      if (res.status === 501) {
        /* Expected until an email provider is configured: invite recorded. */
        setSplits((prev) => prev.map((x) => (x.id === split.id ? { ...x, inviteStatus: "invited" } : x)));
        onNotice(data.error ?? i18n.t("distribute.inviteRecordedShareAgreementLink"));
        return;
      }
      if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("distribute.couldnTRecordInvite")));
      setSplits((prev) => prev.map((x) => (x.id === split.id ? { ...x, inviteStatus: "invited" } : x)));
      onNotice(i18n.t("distribute.inviteSentToCollaborator"));
    } catch (err) {
      onError(plainErrorText(err, i18n.t("distribute.couldnTRecordInvite")));
    } finally {
      setInvitingId(null);
    }
  }

  /* ── split agreement share link ── */
  async function generateShareLink() {
    if (shareWorking) return;
    setShareWorking(true);
    onError("");
    try {
      const res = await authFetch(`/api/distribution/releases/${release.id}/splits/share-link`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { slug?: string; error?: string; message?: string };
      if (!res.ok || !data.slug) throw new Error(apiErrorMessage(data, i18n.t("distribute.couldnTCreateShareLink")));
      setShareSlug(data.slug);
      onUpdate({ ...release, splitShareSlug: data.slug });
      onNotice(i18n.t("distribute.splitAgreementLinkCreatedFree"));
    } catch (err) {
      onError(plainErrorText(err, i18n.t("distribute.couldnTCreateShareLink")));
    } finally {
      setShareWorking(false);
    }
  }

  function copyShareLink() {
    if (!shareUrl) return;
    void navigator.clipboard?.writeText(shareUrl).then(
      () => { setShareCopied(true); setTimeout(() => setShareCopied(false), 2000); },
      () => onError(i18n.t("distribute.couldnTCopyLongPress")),
    );
  }

  /* ── pre-save link ── */
  async function generatePresave() {
    if (presaveWorking) return;
    setPresaveWorking(true);
    onError("");
    try {
      const res = await authFetch(`/api/distribution/releases/${release.id}/presave`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { slug?: string; url?: string; error?: string; message?: string };
      if (!res.ok || !data.url) throw new Error(apiErrorMessage(data, i18n.t("distribute.couldnTCreatePreSave")));
      setPresaveUrl(data.url);
      onUpdate({ ...release, presaveSlug: data.slug ?? release.presaveSlug });
      onNotice(i18n.t("distribute.preSaveLinkCreatedFree"));
      /* The pre-save page flows into the hub project — announce it from the scheduler. */
      try { addAsset({ kind: "other", url: data.url, label: i18n.t("distribute.preSaveRelease", { release: release.title || "release" }), detail: i18n.t("distribute.distribution") }); } catch { /* non-fatal */ }
    } catch (err) {
      onError(plainErrorText(err, i18n.t("distribute.couldnTCreatePreSave")));
    } finally {
      setPresaveWorking(false);
    }
  }

  async function copyPresave() {
    if (!presaveUrl) return;
    try {
      await navigator.clipboard.writeText(presaveUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onError(i18n.t("distribute.couldnTCopySelectLink"));
    }
  }

  /* ── submit / pay ── */
  const submitPrice = pricing?.tiers.find((tr) => tr.type === release.releaseType)?.credits ?? tierCredits(release.releaseType);

  async function submitRelease() {
    if (submitting || release.status !== "draft") return;
    const sandboxNote = (release.aggregator ?? pricing?.aggregator) === "mock"
      ? i18n.t("distribute.sandboxSimulationAggregatorIsIn")
      : "";
    if (!window.confirm(
      i18n.t("distribute.submitTitleForDistributionFor", { title: release.title, submitPrice: submitPrice }) +
      i18n.t("distribute.thisPaysAggregatorDeliveryFee", { platforms: release.platforms.map(platformLabel).join(", ") || "your platforms" }) +
      sandboxNote,
    )) return;
    setSubmitting(true);
    onError("");
    try {
      const res = await authFetch(`/api/distribution/releases/${release.id}/submit`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        release?: Release; notice?: string; error?: string; message?: string;
      };
      if (handle402(data)) return;
      if (!res.ok || !data.release) {
        throw new Error(apiErrorMessage(data, i18n.t("distribute.couldnTSubmitRelease")));
      }
      onUpdate(data.release);
      onNotice(data.notice ?? i18n.t("distribute.releaseSubmittedDeliveryQueued"));
      refreshProfile();
    } catch (err) {
      onError(plainErrorText(err, i18n.t("distribute.couldnTSubmitRelease")));
    } finally {
      setSubmitting(false);
    }
  }

  async function deleteDraft() {
    if (deleting || release.status !== "draft") return;
    if (!window.confirm(i18n.t("distribute.deleteThisReleaseDraftThis"))) return;
    setDeleting(true);
    try {
      const res = await authFetch(`/api/distribution/releases/${release.id}`, { method: "DELETE" });
      if (res.ok) {
        onNotice(i18n.t("distribute.releaseDraftDeleted"));
        onDelete();
      } else {
        throw new Error(i18n.t("distribute.couldnTDeleteRelease"));
      }
    } catch (err) {
      onError(plainErrorText(err, i18n.t("distribute.couldnTDeleteRelease")));
    } finally {
      setDeleting(false);
    }
  }

  const meta = metaResult?.titleOptions ? metaResult : release.metadata;
  const strat = strategyResult?.timing ? strategyResult : release.strategy;

  return (
    <div className="space-y-6">
      {/* ── header card ── */}
      <div className={`${isLight ? "overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6 md:p-8" : "overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-6 md:p-8"}`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-4">
            {release.artworkUrl ? (
              <img src={release.artworkUrl} alt={`${release.title} artwork`} className="h-20 w-20 rounded-2xl border border-white/10 object-cover" />
            ) : (
              <div className="flex h-20 w-20 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.03]">
                <ImageIcon className="h-8 w-8 text-white/50" />
              </div>
            )}
            <div>
              <h2 className="font-display text-2xl font-black">{release.title}</h2>
              <p className="text-sm text-white/50">{release.artistName}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-full border border-white/15 bg-white/[0.04] px-2.5 py-1 font-semibold text-white/60">
                  {tierLabel(release.releaseType)}
                </span>
                <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-semibold ${
                  release.status === "packaged"
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    : "border-white/15 bg-white/[0.04] text-white/50"
                }`}>
                  {release.status === "packaged" ? <><BadgeCheck className="h-3 w-3" />{t("distribute.submitted")}</> : t("distribute.draft")}
                </span>
                {release.explicit && (
                  <span className="rounded-full border border-red-500/40 bg-red-500/10 px-2.5 py-1 font-bold text-red-300">{t("distribute.explicit")}</span>
                )}
                {release.releaseDate && (
                  <span className="inline-flex items-center gap-1 text-white/50">
                    <CalendarDays className="h-3 w-3" /> {release.releaseDate}
                  </span>
                )}
              </div>
            </div>
          </div>
          {release.status === "draft" && (
            <button onClick={deleteDraft} disabled={deleting} className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 px-3 py-1.5 text-xs font-semibold text-red-300/80 hover:bg-red-500/10 disabled:opacity-50">
              {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />} {t("distribute.deleteDraft")} </button>
          )}
        </div>

        <div className="mt-4 grid gap-1.5 text-xs text-white/50 sm:grid-cols-2">
          {release.genre && <p><span className="text-white/50">{t("distribute.genre_2")}</span> {release.genre}{release.subgenre ? ` / ${release.subgenre}` : ""}</p>}
          {release.isrc && <p><span className="text-white/50">{t("distribute.isrc_2")}</span> {release.isrc}</p>}
          {release.upc && (
            <p><span className="text-white/50">{t("distribute.upc")}</span> {release.upc}{" "}
              <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                release.upcKind === "official"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : "border-amber-500/40 bg-amber-500/10 text-amber-300"
              }`}>{release.upcKind === "official" ? t("distribute.official") : t("distribute.internal")}</span>
            </p>
          )}
          {release.label && <p><span className="text-white/50">{t("distribute.label")}</span> {release.labelImprint ?? release.label}</p>}
          {release.creditsCharged > 0 && <p><span className="text-white/50">{t("distribute.submission_fee_paid")}</span> {release.creditsCharged} {t("distribute.visual_bucs")}</p>}
        </div>

        <div className="mt-4 flex flex-wrap gap-1.5">
          {release.platforms.map((p) => (
            <span key={p} className="rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-xs text-white/60">
              {platformLabel(p)}
            </span>
          ))}
        </div>

        {(release.audioUrl || release.artworkUrl) && (
          <div className="mt-4 space-y-1.5 text-xs text-white/50">
            {release.audioUrl && (
              <p className="flex items-center gap-1.5"><Music2 className="h-3.5 w-3.5 text-primary/70" />
                <a href={release.audioUrl} target="_blank" rel="noreferrer" className="truncate text-primary/90 hover:underline">{t("distribute.audio_file")}</a>
              </p>
            )}
            {release.artworkUrl && (
              <p className="flex items-center gap-1.5"><Link2 className="h-3.5 w-3.5 text-primary/70" />
                <a href={release.artworkUrl} target="_blank" rel="noreferrer" className="truncate text-primary/90 hover:underline">{t("distribute.artwork_file")}</a>
              </p>
            )}
          </div>
        )}

        {release.tracks?.length > 0 && (
          <div className="mt-4">
            <p className={labelClass}>{t("distribute.tracks_2")}</p>
            <ol className="space-y-1">
              {release.tracks.map((tr, i) => (
                <li key={i} className="flex items-center gap-2 text-sm text-white/70">
                  <span className="w-6 text-xs font-bold text-white/50">{i + 1}.</span>
                  <span className="flex-1 truncate">{tr.title}</span>
                  {tr.isrc && <span className="text-xs text-white/50">{tr.isrc}</span>}
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>

      {/* ── release metadata manager (DistroKid parity) ── */}
      <ReleaseMetadataManager
        release={release}
        authFetch={authFetch}
        onUpdate={onUpdate}
        onError={onError}
        onNotice={onNotice}
        onSendToPresave={generatePresave}
      />

      {/* ── checklist ── */}
      {release.checklist?.length > 0 && (
        <Section title={t("distribute.release_checklist")} icon={<ListMusic className="h-5 w-5 text-primary" />}>
          <div id="release-checklist" className="scroll-mt-24">
          <ul className="space-y-2">
            {release.checklist.map((c) => (
              <li key={c.key} className={`flex items-start gap-3 rounded-2xl border p-3.5 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/[0.07] bg-black/40"}`}>
                {c.ok
                  ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                  : <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />}
                <div>
                  <p className="text-sm font-semibold text-white/85">{c.label}</p>
                  {c.hint && <p className="mt-0.5 text-xs text-white/50">{c.hint}</p>}
                </div>
              </li>
            ))}
          </ul>
          </div>
        </Section>
      )}

      {/* Sample Clearance Lane (Stack-200 N2): plain-words sample risk
          flags for the release's track, with the acknowledgement the
          submit gate asks for — docked beside the checklist. */}
      <SampleClearanceShipCheck releaseId={release.id} songId={release.songId ?? null} authFetch={authFetch} isLight={isLight} />

      {/* ── platform tracker ── */}
      <Section
        title={t("distribute.platform_tracker")}
        icon={<Rocket className="h-5 w-5 text-primary" />}
        action={<SandboxBadge aggregator={release.aggregator ?? pricing?.aggregator ?? null} />}
      >
        {release.status !== "packaged" ? (
          <p className="text-sm text-white/50">{t("distribute.submit_this_release_below_and_ev")}</p>
        ) : (release.platformStatuses?.length ?? 0) === 0 ? (
          <p className="text-sm text-white/50">{t("distribute.delivery_job_queued_statuses_wil")}</p>
        ) : (
          <>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {release.platformStatuses.map((ps) => (
                <div key={ps.platform} className={`flex items-center justify-between gap-3 rounded-2xl border p-3.5 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/[0.07] bg-black/40"}`}>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold">{platformLabel(ps.platform)}</p>
                    {ps.detail && <p className="mt-0.5 truncate text-xs text-white/50">{ps.detail}</p>}
                    {ps.updatedAt && <p className="mt-0.5 text-[11px] text-white/50">{ps.updatedAt}</p>}
                  </div>
                  <StatusPill status={ps.status} />
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs text-white/50"> {t("distribute.statusesRefreshAutomaticallyWhileDelivery")} {release.aggregator === "mock" && t("distribute.sandboxModeTheseStatusesSimulate")}
            </p>
          </>
        )}
      </Section>

      {/* ── royalty splits ── */}
      <Section
        title={t("distribute.royalty_splits")}
        icon={<Users className="h-5 w-5 text-primary" />}
        action={<span className="rounded-full bg-white/[0.05] px-3 py-1 text-[11px] font-bold text-white/50">{t("distribute.free")}</span>}
        minStars={5}
      >
        <p className="mb-4 text-sm text-white/50">{t("distribute.add_collaborators_and_their_shar")}</p>
        <div className="space-y-3">
          {splits.map((s, i) => (
            <div key={s.id ?? `new-${i}`} className="rounded-2xl border border-white/10 bg-black/30 p-3">
              <div className="flex flex-wrap gap-2">
                <input aria-label={t("distribute.name")}
                  value={s.name}
                  onChange={(e) => setSplits((prev) => prev.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                  placeholder={t("distribute.name")}
                  className={`${inputClass} min-w-[140px] flex-1`}
                  maxLength={120}
                />
                <input aria-label={t("distribute.emailForInvites")}
                  value={s.email ?? ""}
                  onChange={(e) => setSplits((prev) => prev.map((x, j) => (j === i ? { ...x, email: e.target.value } : x)))}
                  placeholder={t("distribute.emailForInvites")}
                  type="email"
                  className={`${inputClass} min-w-[160px] flex-1`}
                  maxLength={254}
                />
                <select
                  value={(s.role ?? "artist").toLowerCase()}
                  onChange={(e) => setSplits((prev) => prev.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))}
                  className={`${inputClass} max-w-[150px] bg-black`}
                  aria-label={t("distribute.roleForCollaboratorI", { i: i + 1 })}
                >
                  {SPLIT_ROLES.map((r) => (
                    <option key={r} value={r}>{roleLabel(r, roleStrings)}</option>
                  ))}
                </select>
                <div className="relative w-[110px] shrink-0">
                  <input aria-label="%"
                    type="number"
                    min={0}
                    max={100}
                    step="any"
                    value={s.share}
                    onChange={(e) => setSplits((prev) => prev.map((x, j) => (j === i ? { ...x, share: Number(e.target.value) } : x)))}
                    placeholder="%"
                    className={`${inputClass} pr-8`}
                  />
                  <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-white/50">%</span>
                </div>
                <button
                  onClick={() => setSplits((prev) => prev.filter((_, j) => j !== i))}
                  className="flex h-[42px] w-11 shrink-0 items-center justify-center rounded-xl border border-red-500/30 text-red-300/80 hover:bg-red-500/10"
                  aria-label={t("distribute.removeCollaboratorI", { i: i + 1 })}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              {s.id && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {s.inviteStatus === "accepted" ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-[11px] font-bold text-emerald-300">
                      <Check className="h-3 w-3" />{t("distribute.inviteAccepted")} </span>
                  ) : s.inviteStatus === "invited" ? (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-[11px] font-bold text-amber-300">
                      <Mail className="h-3 w-3" />{t("distribute.inviteRecorded")} </span>
                  ) : (
                    <button
                      onClick={() => inviteCollaborator(s)}
                      disabled={invitingId === s.id || !(s.email ?? "").trim()}
                      className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-3 py-1 text-[11px] font-bold text-primary transition hover:bg-primary/20 disabled:cursor-not-allowed disabled:opacity-40"
                      title={!(s.email ?? "").trim() ? t("distribute.addEmailFirst") : t("distribute.recordInviteForThisCollaborator")}
                    >
                      {invitingId === s.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Mail className="h-3 w-3" />} {t("distribute.invite")} </button>
                  )}
                  <span className="text-[11px] text-white/50">
                    {s.agreementVersion ? t("distribute.agreementVAgreementVersion", { agreementVersion: s.agreementVersion }) : ""}
                    {s.effectiveFrom ? t("distribute.effectiveSlice", { slice: s.effectiveFrom.slice(0, 10) }) : ""}
                  </span>
                </div>
              )}
            </div>
          ))}
        </div>
        <button
          onClick={() => setSplits((prev) => [...prev, { name: "", role: "artist", email: "", share: 0 }])}
          className="mt-2 inline-flex items-center gap-1.5 text-xs font-bold text-primary hover:brightness-110"
        >
          <Plus className="h-3.5 w-3.5" />{t("distribute.add_collaborator")}</button>
        <div className={`mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
          <div>
            <p className={`text-sm font-bold ${valid ? "text-emerald-300" : "text-amber-300"}`}> {t("distribute.total")} {Number.isFinite(total) ? total : 0}% {valid ? t("distribute.splitsAreBalanced") : t("distribute.mustEqual100")}
            </p>
            <p className="mt-1 text-xs text-white/50"> {t("distribute.editingSplitsCreatesNewAgreement")} </p>
          </div>
          <button onClick={saveSplits} disabled={splitsSaving || !valid || splits.length === 0} className={(!valid || splits.length === 0) && !splitsSaving ? goldBtnGated(isLight) : goldBtn}>
            {splitsSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} {t("distribute.saveSplitsFree")} </button>
        </div>
        <p className="mt-3 text-xs text-white/50"> {t("distribute.splitAccountingForYourLogged")} </p>

        {/* ── shareable split agreement ── */}
        <div className="mt-4 rounded-2xl border border-primary/25 bg-primary/[0.05] p-4">
          <p className="flex items-center gap-2 text-sm font-bold text-white">
            <Share2 className="h-4 w-4 text-primary" /> {t("distribute.splitAgreementLink")} </p>
          {shareUrl ? (
            <div>
              <p className="mt-1 text-xs text-white/50"> {t("distribute.shareThisWithYourCollaborators")}{refCode ? t("distribute.itCarriesYourReferralLink") : ""}{t("distribute.theySeeAgreedSharesNothing")} </p>
              <div className="mt-3 flex gap-2">
                <input aria-label={t("distribute.collaboratorInviteLink")} value={shareUrl} readOnly className={`${inputClass} font-mono text-xs`} />
                <button onClick={copyShareLink} className={`${ghostBtn} shrink-0`}>
                  {shareCopied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                  {shareCopied ? t("distribute.copied") : t("distribute.copy")}
                </button>
              </div>
            </div>
          ) : (
            <div>
              <p className="mt-1 text-xs text-white/50"> {t("distribute.generatePublicSummaryOfThis")} </p>
              <button onClick={generateShareLink} disabled={shareWorking || !splits.some((s) => s.id)} className={`${goldBtn} mt-3`}
                title={splits.some((s) => s.id) ? undefined : t("distribute.saveYourSplitsFirst")}
              >
                {shareWorking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />} {t("distribute.generateAgreementLinkFree")} </button>
            </div>
          )}
        </div>
      </Section>

      {/* ── Stack 11: lyrics step, landing content, requests, permanence ── */}
      <div className="grid gap-6">
        <LyricsPackagePanel releaseId={release.id} />
        <LandingContentPanel releaseId={release.id} />
        <ChangeRequestsPanel releaseId={release.id} />
        <ReleasePermanencePanel releaseId={release.id} />
      </div>

      {/* ── pre-save ── */}
      <Section
        title={t("distribute.pre_save_campaign")}
        icon={<Link2 className="h-5 w-5 text-primary" />}
        action={<span className="rounded-full bg-white/[0.05] px-3 py-1 text-[11px] font-bold text-white/50">{t("distribute.free")}</span>}
      >
        {presaveUrl ? (
          <PresaveManager
            release={release}
            presaveUrl={presaveUrl}
            copied={copied}
            authFetch={authFetch}
            onError={onError}
            onNotice={onNotice}
            copyPresave={copyPresave}
          />
        ) : (
          <div>
            <p className="text-sm text-white/55">{t("distribute.generate_a_public_pre_save_page")}</p>
            <button onClick={generatePresave} disabled={presaveWorking} className={`${goldBtn} mt-4`}>
              {presaveWorking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />} {t("distribute.generatePreSaveLinkFree")} </button>
          </div>
        )}

        {/* ── promo cards handoff (Worker 7) ── */}
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl border border-primary/25 bg-primary/[0.06] px-4 py-3">
          <p className="text-sm text-white/60"> {t("distribute.turnThisReleaseIntoRelease")} </p>
          <a
            href={t("distribute.promotePromoTitleTitlePromoArtistArtistName", { title: encodeURIComponent(release.title), artistName: encodeURIComponent(release.artistName), artworkUrl: release.artworkUrl ? `&promoArt=${encodeURIComponent(release.artworkUrl)}` : "" })}
            className="inline-flex items-center gap-2 rounded-xl border border-primary/50 px-4 py-2 text-sm font-black text-primary transition hover:bg-primary/10"
          >
            <Megaphone className="h-4 w-4" /> {t("distribute.makePromoCards100Visual")} </a>
        </div>
      </Section>

      {/* ── content id protection ── */}
      <Section
        title={t("distribute.contentIDProtection")}
        icon={<ShieldCheck className="h-5 w-5 text-primary" />}
        action={<span className="rounded-full bg-white/[0.05] px-3 py-1 text-[11px] font-bold text-white/50">{t("distribute.free")}</span>}
      >
        <p className="text-sm text-white/55"> {t("distribute.optThisReleaseIntoYouTube")} </p>
        <a
          href={t("distribute.analyticsHubTabContentId", { releaseId: release.id, title: encodeURIComponent(release.title), artistName: encodeURIComponent(release.artistName ?? "") })}
          className={`${goldBtn} mt-4`}
        >
          <ShieldCheck className="h-4 w-4" /> {t("distribute.protectWithContentIDFree")} </a>
      </Section>

      {/* ── Catalog Vault: permanent hosting (Leave a Legacy parity) ── */}
      <CatalogVaultPanel
        releaseId={release.id}
        releaseTitle={release.title}
        vaulted={vaulted}
        onVaulted={onVaulted}
        onOutOfCredits={onOutOfCredits}
        onError={onError}
        refreshProfile={refreshProfile}
      />

      {release.status === "draft" ? (
        <>
          {/* ── AI metadata ── */}
          <Section
            title={t("distribute.ai_release_metadata")}
            icon={<Sparkles className="h-5 w-5 text-primary" />}
            action={<span className="rounded-full bg-primary/15 px-2.5 py-0.5 text-[11px] font-bold text-primary">{t("distribute.100_visual_bucs")}</span>}
          >
            <p className="mb-4 text-sm text-white/50">{t("distribute.describe_the_song_ai_writes_stre")}</p>
            <div className="space-y-3">
              <div>
                <label className={labelClass}>{t("distribute.song_vibe")}</label>
                <input aria-label={t("distribute.song_vibe")} value={vibe} onChange={(e) => setVibe(e.target.value)} placeholder={t("distribute.dark_luxury_trap_anthem_heavy_80")} className={inputClass} maxLength={500} />
              </div>
              <div>
                <label className={labelClass}>{t("distribute.lyrics")}<span className="font-normal normal-case text-white/50">{t("distribute.optional_sharpens_the_titles")}</span></label>
                <textarea aria-label={t("distribute.lyrics")} value={lyrics} onChange={(e) => setLyrics(e.target.value)} placeholder={t("distribute.paste_a_verse_or_hook")} rows={3} className={inputClass} maxLength={4000} />
              </div>
              <button onClick={generateMetadata} disabled={metaLoading} className={goldBtn}>
                {metaLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} {t("distribute.generateMetadata")} {pricing?.aiMetadataCost ?? AI_CREDIT_COST} {t("distribute.visualBuc")}{(pricing?.aiMetadataCost ?? AI_CREDIT_COST) === 1 ? "" : "s"}
              </button>
            </div>

            {meta?.titleOptions && (
              <div className={`mt-6 space-y-4 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-[#F7ECD2]/70" : "border-primary/25 bg-black/40"}`}>
                <div>
                  <p className={labelClass}>{t("distribute.title_options")}</p>
                  <ul className="space-y-1.5">
                    {meta.titleOptions.map((t) => (
                      <li key={t} className="flex items-center gap-2 text-sm text-white/85">
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" /> {t}
                      </li>
                    ))}
                  </ul>
                </div>
                {meta.description && (
                  <div>
                    <p className={labelClass}>{t("distribute.release_description")}</p>
                    <p className="text-sm leading-relaxed text-white/70">{meta.description}</p>
                  </div>
                )}
                {meta.genreTags && meta.genreTags.length > 0 && (
                  <div>
                    <p className={labelClass}>{t("distribute.genre_tags")}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {meta.genreTags.map((g) => (
                        <span key={g} className="rounded-full bg-primary/15 px-3 py-1 text-xs font-semibold text-primary">{g}</span>
                      ))}
                    </div>
                  </div>
                )}
                {(metaResult || strategyResult) && (
                  <button onClick={saveAiToRelease} className={ghostBtn}>{t("distribute.save_ai_package_to_release")}</button>
                )}
              </div>
            )}
          </Section>

          {/* ── AI strategy ── */}
          <Section
            title={t("distribute.ai_pre_release_strategy")}
            icon={<Rocket className="h-5 w-5 text-primary" />}
            action={<span className="rounded-full bg-primary/15 px-2.5 py-0.5 text-[11px] font-bold text-primary">{t("distribute.100_visual_bucs")}</span>}
          >
            <p className="mb-4 text-sm text-white/50">{t("distribute.release_timing_a_2_week_promo_pl")}</p>
            <button onClick={generateStrategy} disabled={strategyLoading} className={goldBtn}>
              {strategyLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />} {t("distribute.generateStrategy")} {pricing?.aiStrategyCost ?? AI_CREDIT_COST} {t("distribute.visualBuc")}{(pricing?.aiStrategyCost ?? AI_CREDIT_COST) === 1 ? "" : "s"}
            </button>

            {strat?.timing && (
              <div className={`mt-6 space-y-4 rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-[#F7ECD2]/70" : "border-primary/25 bg-black/40"}`}>
                <div>
                  <p className={labelClass}>{t("distribute.timing")}</p>
                  <p className="text-sm leading-relaxed text-white/70">{strat.timing}</p>
                </div>
                {strat.promoPlan && strat.promoPlan.length > 0 && (
                  <div>
                    <p className={labelClass}>{t("distribute.2_week_promo_plan")}</p>
                    <ol className="list-decimal space-y-1.5 pl-5 text-sm text-white/70">
                      {strat.promoPlan.map((s, i) => (<li key={i}>{s}</li>))}
                    </ol>
                  </div>
                )}
                {strat.checklist && strat.checklist.length > 0 && (
                  <div>
                    <p className={labelClass}>{t("distribute.pre_release_checklist")}</p>
                    <ul className="space-y-1.5">
                      {strat.checklist.map((c, i) => (
                        <li key={i} className="flex items-start gap-2 text-sm text-white/70">
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-primary" /> {c}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {(metaResult || strategyResult) && (
                  <button onClick={saveAiToRelease} className={ghostBtn}>{t("distribute.save_ai_package_to_release")}</button>
                )}
              </div>
            )}
          </Section>

          {/* ── submit / pay ── */}
          <section className={`${isLight ? "rounded-3xl border border-primary/30 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6 md:p-8" : "rounded-3xl border border-primary/30 bg-gradient-to-b from-[#171208] to-[#0d0a04] p-6 md:p-8"}`}>
            <h3 className="flex items-center gap-2 font-display text-xl font-black">
              <Rocket className="h-5 w-5 text-primary" />{t("distribute.submit_this_release")}</h3>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-white/55">{t("distribute.pay_the")}<strong className="text-white/85">{tierLabel(release.releaseType)}</strong> {t("distribute.submissionFeeOf")}{" "}
              <strong className="text-primary">{submitPrice} {t("distribute.visual_bucs")}</strong> {t("distribute.toQueueDeliveryTo")}{" "}
              {release.platforms.map(platformLabel).join(", ") || t("distribute.yourPlatforms")}.
              {pricing?.aggregator === "mock" && (
                <>{t("distribute.the_aggregator_is_currently_in")}<strong className="text-violet-300">{t("distribute.sandbox_mode")}</strong>{t("distribute.statuses_will_simulate_delivery")}</>
              )}
            </p>
            <button onClick={submitRelease} disabled={submitting} className={`${goldBtn} mt-5`}>
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Rocket className="h-4 w-4" />} {t("distribute.submit")} {submitPrice} {t("distribute.visual_bucs")} </button>
          </section>
        </>
      ) : (
        <section className="rounded-3xl border border-emerald-500/30 bg-emerald-500/[0.05] p-6 md:p-8">
          <h3 className="flex items-center gap-2 font-display text-xl font-black text-emerald-300">
            <BadgeCheck className="h-5 w-5" />{t("distribute.release_submitted")}<span className="ml-2"><SandboxBadge aggregator={release.aggregator ?? pricing?.aggregator ?? null} /></span>
          </h3>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-white/60">
            "{release.title}{t("distribute.isWithAggregatorWatchPlatform")} </p>
        </section>
      )}
    </div>
  );
}

/* ── Plan tab (merged from the Release Checklist page) ─────────────────
   AI-powered song/album release planner. POSTs to /api/release-checklist
   at 2 credits per plan on GPT-6 Sol (registry key "/api/release-checklist";
   overrideCost used because the registry is stale at 1 — backend + UI
   agree on 2). The returned week-by-week task list is stored in
   localStorage so the artist can check items off over the coming weeks —
   task tracking itself is pure UI, so it's free. Tool hints from the
   model link out to real on-site tools; keeps its → /playlist-pitch,
   → /scheduler and → /distribute handoffs. */

type ReleasePlanType = "single" | "ep" | "album";

interface ReleasePlanTypeOpt {
  key: ReleasePlanType;
  icon: LucideIcon;
}

const RELEASE_PLAN_TYPE_OPTS: ReleasePlanTypeOpt[] = [
  { key: "single", icon: Disc3 },
  { key: "ep", icon: Layers },
  { key: "album", icon: Album },
];

/* Price single-sourced from the FE credit registry (src/lib/credit-costs.ts):
   the literal is only the fallback for a missing registry row, and the
   x100-off-registry bug family dies here — pinned by
   price-registry-single-source.test.ts (Stack 400 A-07). */
const RELEASE_PLAN_CREDIT_COST = getCreditCost("/api/release-checklist")?.cost ?? 200;

interface PlanTask {
  title: string;
  detail: string;
  category: string;
  tool: string | null;
}

interface PlanWeek {
  label: string;
  tasks: PlanTask[];
}

interface ReleasePlan {
  weeks: PlanWeek[];
  summary: string;
  preSaveTip: string;
}

interface ReleasePlanResponse {
  plan?: ReleasePlan;
  creditsUsed?: number;
  creditsRemaining?: number;
  error?: string;
  message?: string;
}

/* Tool hint → on-site destination. Only known tools get links; anything
   else renders as plain text so a model hallucination never 404s. */
const PLAN_TOOL_LINKS: Record<string, string> = {
  "playlist-pitcher": "/label-pitch?mode=playlists",
  "content-scheduler": "/scheduler",
  "press-kit": "/press-kit",
  "cover-art": "/cover-art",
  "email-list": "/email-list",
};

const PLAN_CATEGORY_STYLES: Record<string, string> = {
  distribution: "border-sky-500/40 bg-sky-500/10 text-sky-300",
  playlist: "border-violet-500/40 bg-violet-500/10 text-violet-300",
  social: "border-pink-500/40 bg-pink-500/10 text-pink-300",
  press: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  "pre-save": "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  email: "border-orange-500/40 bg-orange-500/10 text-orange-300",
  creative: "border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-300",
  "release-day": "border-primary/50 bg-primary/15 text-primary",
  "follow-up": "border-teal-500/40 bg-teal-500/10 text-teal-300",
};

function planCategoryBadge(category: string): string {
  return PLAN_CATEGORY_STYLES[category] ?? "border-white/15 bg-white/[0.05] text-white/60";
}

/* localStorage: plans persist per release so check-offs survive reloads.
   Keyed by release type + title + date so different releases don't collide. */
function planStorageKey(releaseType: string, title: string, date: string): string {
  return `release-checklist:${releaseType}:${title.trim().toLowerCase().slice(0, 40)}:${date}`;
}

function planDefaultDate(): string {
  const d = new Date();
  d.setDate(d.getDate() + 28);
  return d.toISOString().slice(0, 10);
}

function ReleasePlanTab() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { user, getAccessToken, refreshProfile } = useAuth();
  const { confirmedFetch } = useConfirmedApi();

  const [releaseType, setReleaseType] = useState<ReleasePlanType>("single");
  const [title, setTitle] = useState("");
  const { project } = useHubProject();
  useEffect(() => {
    if (!title && project.name) setTitle(project.name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.name]);
  const [genre, setGenre] = useState("");
  const [releaseDate, setReleaseDate] = useState(planDefaultDate);

  const [plan, setPlan] = useState<ReleasePlan | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);

  const planKey = useMemo(
    () => (plan ? planStorageKey(releaseType, title, releaseDate) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plan]
  );

  /* Restore a previously generated plan + check-offs on mount (same inputs). */
  useEffect(() => {
    if (!plan) return;
    try {
      const saved = localStorage.getItem(`${planKey}:plan`);
      if (saved) setPlan(JSON.parse(saved) as ReleasePlan);
      const done = localStorage.getItem(`${planKey}:done`);
      if (done) setChecked(JSON.parse(done) as Record<string, boolean>);
    } catch {
      /* corrupted storage — start fresh */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function persistPlan(nextPlan: ReleasePlan) {
    const key = planStorageKey(releaseType, title, releaseDate);
    try {
      localStorage.setItem(`${key}:plan`, JSON.stringify(nextPlan));
      localStorage.setItem(`${key}:done`, JSON.stringify({}));
    } catch {
      /* storage full/blocked — plan still works for this session */
    }
  }

  function toggleTask(weekIdx: number, taskIdx: number) {
    const id = `${weekIdx}:${taskIdx}`;
    setChecked((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      if (planKey) {
        try {
          localStorage.setItem(`${planKey}:done`, JSON.stringify(next));
        } catch {
          /* ignore */
        }
      }
      return next;
    });
  }

  const totalTasks = plan?.weeks.reduce((n, w) => n + w.tasks.length, 0) ?? 0;
  const doneCount = Object.values(checked).filter(Boolean).length;
  const progress = totalTasks > 0 ? Math.round((doneCount / totalTasks) * 100) : 0;

  async function buildPlan() {
    if (loading || !user) return;
    const finalTitle = title.trim().slice(0, 200);
    if (!finalTitle) {
      setError(t("release.error.noTitle"));
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(releaseDate)) {
      setError(t("release.error.noDate"));
      return;
    }
    const ts = new Date(`${releaseDate}T00:00:00Z`).getTime();
    if (!Number.isFinite(ts) || ts <= Date.now()) {
      setError(t("release.error.pastDate"));
      return;
    }

    setLoading(true);
    setError(null);
    setOutOfCredits(false);
    try {
      const token = await getAccessToken();
      const res = await confirmedFetch("/api/release-checklist", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        overrideCost: RELEASE_PLAN_CREDIT_COST, // matches backend RELEASE_PLAN_CREDITS (200)
        overrideFeature: i18n.t("distribute.releaseChecklist"),
        body: JSON.stringify({
          releaseType,
          title: finalTitle,
          genre: genre.trim().slice(0, 120),
          releaseDate,
        }),
      });
      if (!res) return; // user cancelled the credit confirmation (finally resets state)
      const data = (await res.json().catch(() => ({}))) as ReleasePlanResponse;
      if (res.status === 402 || data.error === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      if (!res.ok || !data.plan || !Array.isArray(data.plan.weeks) || data.plan.weeks.length === 0) {
        throw new Error(apiErrorMessage(data, t("release.error.planFailed")));
      }
      setPlan(data.plan);
      setChecked({});
      persistPlan(data.plan);
      refreshProfile();
      setTimeout(() => {
        document.getElementById("release-results")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }, 100);
    } catch (err) {
      setError(plainErrorText(err, t("release.error.planFailed")));
    } finally {
      setLoading(false);
    }
  }

  function toolLink(tool: string | null): { path: string; label: string } | null {
    if (!tool) return null;
    const key = tool.trim().toLowerCase().replace(/^\/+/, "");
    const path = PLAN_TOOL_LINKS[key];
    if (!path) return null;
    return { path, label: t(`release.tools.${key}`) };
  }

  return (
    <div className="relative mx-auto max-w-4xl">
      {/* ── INPUTS ─────────────────────────────────────────────────── */}
      <div className={`${isLight ? "relative overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-6 md:p-10" : "relative overflow-hidden rounded-3xl border border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] p-6 md:p-10"}`}>
        {/* release type */}
        <p className="mb-3 text-[11px] font-bold uppercase tracking-widest text-white/50">
          {t("release.whatDropping")}
        </p>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {RELEASE_PLAN_TYPE_OPTS.map((opt) => {
            const Icon = opt.icon;
            const selected = releaseType === opt.key;
            return (
              <button
                key={opt.key}
                onClick={() => setReleaseType(opt.key)}
                className={`rounded-2xl border p-4 text-left transition ${
                  selected
                    ? "border-primary bg-primary/10 shadow-[0_0_16px_rgba(212,175,55,0.2)]"
                    : "border-white/10 bg-white/[0.03] hover:border-primary/40"
                }`}
              >
                <Icon className={`h-6 w-6 ${selected ? "text-primary" : "text-white/50"}`} aria-hidden="true" />
                <span className={`mt-2 block text-sm font-bold ${selected ? "text-white" : "text-white/70"}`}>
                  {t(`release.types.${opt.key}.label`)}
                </span>
                <span className="block text-[11px] text-white/50">{t(`release.types.${opt.key}.blurb`)}</span>
              </button>
            );
          })}
        </div>

        {/* title + genre + date */}
        <div className="mt-8 grid gap-4 md:grid-cols-2">
          <div>
            <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-white/50">
              {t("release.releaseTitle")}
            </p>
            <input aria-label={t("release.titlePlaceholder")}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={200}
              placeholder={t("release.titlePlaceholder")}
              className={inputClass}
            />
          </div>
          <div>
            <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-white/50">
              {t("release.genreVibe")} <span className="font-normal normal-case text-white/50">{t("release.optional")}</span>
            </p>
            <input aria-label={t("release.genrePlaceholder")}
              value={genre}
              onChange={(e) => setGenre(e.target.value)}
              maxLength={120}
              placeholder={t("release.genrePlaceholder")}
              className={inputClass}
            />
          </div>
        </div>
        <div className="mt-4">
          <p className="mb-2 text-[11px] font-bold uppercase tracking-widest text-white/50">
            {t("release.releaseDate")}
          </p>
          <input aria-label={t("release.releaseDate")}
            type="date"
            value={releaseDate}
            min={new Date().toISOString().slice(0, 10)}
            onChange={(e) => setReleaseDate(e.target.value)}
            className={`${inputClass} max-w-[220px] [color-scheme:dark]`}
          />
        </div>

        {/* CTA */}
        <div className="mt-8 text-center">
          {user ? (
            <button
              onClick={buildPlan}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-2xl bg-gradient-to-br from-[#f5d67b] via-primary to-[#8a6d1f] px-8 py-4 text-lg font-black text-black shadow-[0_4px_28px_rgba(212,175,55,0.4)] transition hover:scale-[1.03] active:scale-95 disabled:opacity-50"
            >
              {loading ? (
                <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
              ) : (
                <ListChecks className="h-6 w-6" aria-hidden="true" />
              )}
              {loading ? t("release.building") : t("release.buildPlan")}
            </button>
          ) : (
            <a
              href="/login"
              className="inline-flex items-center gap-2 rounded-2xl border border-primary/50 bg-primary/10 px-8 py-4 text-lg font-bold text-primary transition hover:bg-primary hover:text-black"
            >
              <ListChecks className="h-6 w-6" aria-hidden="true" />
              {t("release.signInToBuild")}
              <ArrowRight className="h-5 w-5" aria-hidden="true" />
            </a>
          )}
          <p className="mt-2.5 text-xs text-white/50">
            {t("release.costNote", { cost: RELEASE_PLAN_CREDIT_COST })}
          </p>
          {outOfCredits && <div className="mx-auto mt-4 max-w-md"><OutOfCredits /></div>}
          {error && !outOfCredits && (
            <p role="alert" className="mx-auto mt-4 max-w-md rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
              {error}
            </p>
          )}
        </div>
      </div>

      {/* ── RESULTS ────────────────────────────────────────────────── */}
      {plan && plan.weeks.length > 0 && (
        <div id="release-results" className="relative mt-8">
          {plan.summary && (
            <p className="mx-auto max-w-2xl text-center text-[15px] leading-relaxed text-white/70">
              {plan.summary}
            </p>
          )}

          {/* progress */}
          <div className="mt-6 rounded-2xl border border-primary/25 bg-primary/[0.06] p-5">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-bold text-white">
                {t("release.tasksDone", { done: doneCount, total: totalTasks })}
              </p>
              <p className="font-display text-2xl font-black text-primary">{progress}%</p>
            </div>
            <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#8a6d1f] via-primary to-[#f5d67b] transition-all duration-500"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>

          {/* weeks */}
          {plan.weeks.map((week, wi) => {
            const weekDone = week.tasks.filter((_, ti) => checked[`${wi}:${ti}`]).length;
            return (
              <div key={`week-${wi}`} className="mt-8">
                <p className="mb-3 flex items-center justify-between text-[11px] font-bold uppercase tracking-widest text-primary/80">
                  <span className="flex items-center gap-1.5">
                    <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                    {week.label}
                  </span>
                  <span className="text-white/50">
                    {weekDone}/{week.tasks.length}
                  </span>
                </p>
                <div className="grid gap-2.5">
                  {week.tasks.map((task, ti) => {
                    const id = `${wi}:${ti}`;
                    const done = !!checked[id];
                    const link = toolLink(task.tool);
                    return (
                      <div
                        key={id}
                        className={`rounded-2xl border p-4 transition ${
                          done
                            ? "border-emerald-500/25 bg-emerald-500/[0.05]"
                            : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"
                        }`}
                      >
                        <button
                          onClick={() => toggleTask(wi, ti)}
                          className="flex w-full items-start gap-3 text-left"
                        >
                          {done ? (
                            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" aria-hidden="true" />
                          ) : (
                            <Circle className="mt-0.5 h-5 w-5 shrink-0 text-white/50" aria-hidden="true" />
                          )}
                          <span className="flex-1">
                            <span className="flex flex-wrap items-center gap-2">
                              <span className={`text-[15px] font-bold ${done ? "text-white/50 line-through" : "text-white"}`}>
                                {task.title}
                              </span>
                              <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${planCategoryBadge(task.category)}`}>
                                {task.category}
                              </span>
                            </span>
                            <span className={`mt-1 block text-sm leading-relaxed ${done ? "text-white/50" : "text-white/60"}`}>
                              {task.detail}
                            </span>
                          </span>
                        </button>
                        {link && !done && (
                          <a
                            href={link.path}
                            className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-3.5 py-1.5 text-xs font-bold text-primary transition hover:bg-primary hover:text-black"
                          >
                            {link.label}
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {/* pre-save tip */}
          {plan.preSaveTip && (
            <div className="mt-8 rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.06] p-5">
              <p className="text-[11px] font-bold uppercase tracking-widest text-emerald-300">
                {t("release.preSaveTitle")}
              </p>
              <p className="mt-1.5 text-[15px] leading-relaxed text-white/85">{plan.preSaveTip}</p>
            </div>
          )}

          {user && (
            <div className="mt-6 text-center">
              <button
                onClick={buildPlan}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 px-5 py-2.5 text-sm font-bold text-primary transition hover:bg-primary hover:text-black disabled:opacity-50"
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                )}
                {t("release.rebuild", { cost: RELEASE_PLAN_CREDIT_COST })}
              </button>
            </div>
          )}
        </div>
      )}

      {/* cross-links — keeps the playlist-pitch / scheduler / distribute handoffs */}
      <p className="relative mt-8 text-center text-sm text-white/50">
        {t("release.crossLinks.p1")}{" "}
        <a href={`/label-pitch?mode=playlists&song=${encodeURIComponent(title.trim())}`} className="font-semibold text-primary hover:underline">
          {t("release.crossLinks.playlistPitcher")}
        </a>
        {" "}{t("release.crossLinks.p2")}{" "}
        <a href="/scheduler" className="font-semibold text-primary hover:underline">
          {t("release.crossLinks.scheduler")}
        </a>
        {t("release.crossLinks.p3")}{" "}
        <a href={`/distribute?title=${encodeURIComponent(title.trim())}`} className="font-semibold text-primary hover:underline">
          {t("release.crossLinks.distribute", { defaultValue: "distribute it" })}
        </a>
      </p>
    </div>
  );
}

/* ── page ────────────────────────────────────────────────────────────────── */

export default function Distribute({ initialTab }: { initialTab?: "releases" | "new" | "plan" }) {
  const { t } = useTranslation();
  usePageTitle(t("distribute.distribute"), t("distribute.distributeYourMusicToStreaming"));
  const isLight = useIsLightTheme();
  const { user, getAccessToken, refreshProfile } = useAuth();

  const [tab, setTab] = useState<"releases" | "new" | "plan">(() => {
    if (initialTab) return initialTab;
    try { return new URLSearchParams(window.location.search).get("tab") === "plan" ? "plan" : "releases"; } catch { return "releases"; }
  });
  const [releases, setReleases] = useState<Release[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [releasesError, setReleasesError] = useState(false);
  const [pricing, setPricing] = useState<PricingInfo | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  /* Catalog Vault: release ids with the permanent-hosting purchase (gold badge). */
  const [vaultedIds, setVaultedIds] = useState<Set<string>>(new Set());

  const selected = releases.find((r) => r.id === selectedId) ?? null;

  const authFetch = useCallback(
    async (path: string, init?: RequestInit) => {
      const token = await getAccessToken();
      return fetch(path, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(init?.headers ?? {}),
        },
      });
    },
    [getAccessToken],
  );

  const loadReleases = useCallback(async () => {
    if (!user) { setListLoading(false); return; }
    setListLoading(true);
    try {
      const res = await authFetch("/api/distribution/releases");
      const data = (await res.json().catch(() => ({}))) as { releases?: Release[] };
      if (!res.ok || !Array.isArray(data.releases)) throw new Error();
      /* A failed load is NOT an empty release list — the error state
         below keeps the "no releases yet" copy honest. */
      setReleases(data.releases);
      setReleasesError(false);
      if (!selectedId && data.releases.length > 0) setSelectedId(data.releases[0]!.id);
    } catch {
      setReleasesError(true);
    } finally {
      setListLoading(false);
    }
  }, [user, authFetch, selectedId]);

  useEffect(() => { void loadReleases(); }, [loadReleases]);

  /* Deep-link: /distribute?release=<id>#release-checklist (from the Release
     Metadata Manager's "Add to Release Checklist") selects the release and
     scrolls to its checklist. */
  const [deepReleaseId] = useState<string | null>(() => {
    try { return new URLSearchParams(window.location.search).get("release"); } catch { return null; }
  });
  const [deepScrolled, setDeepScrolled] = useState(false);
  useEffect(() => {
    if (!deepReleaseId || deepScrolled || releases.length === 0) return;
    if (releases.some((r) => r.id === deepReleaseId)) {
      setSelectedId(deepReleaseId);
      setTab("releases");
      const hash = window.location.hash;
      try { window.history.replaceState(null, "", window.location.pathname + hash); } catch { /* ignore */ }
      if (hash === "#release-checklist") {
        setTimeout(() => {
          document.getElementById("release-checklist")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 400);
      }
      setDeepScrolled(true);
    }
  }, [deepReleaseId, deepScrolled, releases]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await authFetch("/api/distribution/pricing");
        const data = (await res.json().catch(() => ({}))) as Partial<PricingInfo>;
        if (!cancelled && res.ok && Array.isArray(data.tiers)) {
          setPricing({
            tiers: data.tiers,
            annualPlan: data.annualPlan ?? null,
            aiMetadataCost: data.aiMetadataCost ?? 100,
            aiStrategyCost: data.aiStrategyCost ?? 100,
            aggregator: data.aggregator ?? "mock",
          });
        }
      } catch {
        /* pricing falls back to the lib constants */
      }
    })();
    return () => { cancelled = true; };
  }, [authFetch]);

  /* Catalog Vault status: which of this user's releases are vaulted. */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!user) return;
      try {
        const res = await authFetch("/api/catalog-vault/status");
        const data = (await res.json().catch(() => ({}))) as { vaults?: { releaseId: string }[] };
        if (!cancelled && res.ok && Array.isArray(data.vaults)) {
          setVaultedIds(new Set(data.vaults.map((v) => v.releaseId)));
        }
      } catch {
        /* non-fatal — the vault panel still renders per-release */
      }
    })();
    return () => { cancelled = true; };
  }, [user, authFetch]);

  const clearBanners = () => { setError(null); setNotice(null); setOutOfCredits(false); };

  function handleWizardDone(release: Release, wizardNotice: string | null, paid: boolean) {
    setReleases((prev) => {
      const exists = prev.some((r) => r.id === release.id);
      return exists ? prev.map((r) => (r.id === release.id ? release : r)) : [release, ...prev];
    });
    setSelectedId(release.id);
    if (wizardNotice) setNotice(wizardNotice);
    else if (paid) setNotice(i18n.t("distribute.releaseSubmittedDeliveryQueuedTrack"));
    else setNotice(i18n.t("distribute.releaseDraftCreatedFreeIt"));
    setTab("releases");
  }

  return (
    <div className="min-h-screen bg-black text-white">

      <main className="relative mx-auto max-w-6xl px-5 pb-24 pt-14 md:pt-20">
        <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center" aria-hidden="true">
          <div className="h-[280px] w-[560px] rounded-full bg-yellow-600/10 blur-[110px]" />
        </div>

        {/* hero */}
        <div className="relative text-center">
          <p className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-primary">
            <Disc3 className="h-3 w-3" aria-hidden="true" />{t("distribute.thy_cheat_code_s_distribution_hu")}</p>
          <h1 className="font-display text-4xl font-black tracking-tight md:text-5xl">{t("distribute.music")}{" "}<span className="text-primary">{t("distribute.distribution")}</span>
          </h1>
          <p className="mx-auto mt-4 max-w-xl text-[15px] leading-relaxed text-white/55">{t("distribute.get_your_music_on_spotify_apple")}</p>
          {pricing?.aggregator === "mock" && (
            <p className="mx-auto mt-3 inline-flex items-center gap-2 text-xs text-violet-300">
              <FlaskConical className="h-4 w-4" />{t("distribute.sandbox_mode_statuses_will_simul")}
            </p>
          )}
          {pricing?.annualPlan && (
            <p className="mx-auto mt-3 inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[11px] font-semibold text-white/50">
              <Clock className="h-3 w-3" /> {pricing.annualPlan.label} — ${pricing.annualPlan.priceUsdPerYear}{t("distribute.yr")}{pricing.annualPlan.comingSoon ? t("distribute.comingSoon") : ""}
            </p>
          )}
        </div>

        {error && (
          <div className="relative mx-auto mt-6 flex max-w-4xl items-start gap-3 rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{error}</p>
          </div>
        )}
        {notice && (
          <div className="relative mx-auto mt-6 flex max-w-4xl items-start gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-200">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <p>{notice}</p>
          </div>
        )}
        {outOfCredits && (
          <div className="relative mx-auto mt-6 max-w-4xl">
            <OutOfCredits />
          </div>
        )}

        {/* The Plan tab (merged Release Checklist) renders for signed-out
            visitors too — it has its own sign-in CTA like the old page did. */}
        {tab === "plan" ? (
          <div className="relative mt-10">
            {/* tabs */}
            <div className="mb-8 flex justify-center">
              <div className="inline-flex rounded-2xl border border-white/10 bg-white/[0.03] p-1.5">
                {(["releases", "new", "plan"] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() => { setTab(t); clearBanners(); }}
                    className={`rounded-xl px-6 py-2.5 text-sm font-bold transition ${
                      tab === t ? "bg-primary text-black" : "text-white/55 hover:text-white"
                    }`}
                  >
                    {t === "releases" ? i18n.t("distribute.myReleases") : t === "new" ? i18n.t("distribute.new_release") : i18n.t("distribute.plan")}
                  </button>
                ))}
              </div>
            </div>
            <ReleasePlanTab />
          </div>
        ) : !user ? (
          <div className={`relative mx-auto mt-10 max-w-xl rounded-3xl border p-10 text-center ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <p className="text-white/60">{t("distribute.sign_in_to_distribute_your_music")}</p>
            <a href="/login" className={`${goldBtn} mt-6`}>{t("distribute.sign_in")}</a>
          </div>
        ) : (
          <div className="relative mt-10">
            {/* tabs — the Plan tab lives in the outer branch (signed-out friendly) */}
            <div className="mb-8 flex justify-center">
              <div className="inline-flex rounded-2xl border border-white/10 bg-white/[0.03] p-1.5">
                {(["releases", "new", "plan"] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() => { setTab(t); clearBanners(); }}
                    className={`rounded-xl px-6 py-2.5 text-sm font-bold transition ${
                      tab === t ? "bg-primary text-black" : "text-white/55 hover:text-white"
                    }`}
                  >
                    {t === "releases" ? i18n.t("distribute.myReleases") : t === "new" ? i18n.t("distribute.new_release") : i18n.t("distribute.plan")}
                  </button>
                ))}
              </div>
            </div>

            {tab === "new" ? (
              <NewReleaseWizard
                pricing={pricing}
                authFetch={authFetch}
                onDone={handleWizardDone}
                onError={(m) => { setError(m || null); if (m) setNotice(null); }}
                onOutOfCredits={() => { setOutOfCredits(true); }}
                refreshProfile={refreshProfile}
              />
            ) : (
              <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
                {/* ── release list ── */}
                <div>
                  <div className={`rounded-3xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                    <div className="mb-4 flex items-center justify-between">
                      <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-widest text-white/60">
                        <ListMusic className="h-4 w-4 text-primary" />{t("distribute.releases")}</h2>
                      <button onClick={() => { setTab("new"); clearBanners(); }} className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-black hover:brightness-110">
                        <Plus className="h-3.5 w-3.5" />{t("distribute.new")}</button>
                    </div>

                    {listLoading ? (
                      <p className="py-6 text-center text-sm text-white/50">{t("distribute.loading_releases")}</p>
                    ) : releasesError ? (
                      <div className={`rounded-2xl border p-4 text-sm flex flex-wrap items-center gap-3 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 text-[#8A7A56]" : "border-white/10 bg-black/40 text-white/50"}`}>
                        <span className="flex-1">{t("distribute.releases_load_error", { defaultValue: "We couldn't load your releases — your releases are safe, this just couldn't reach them." })}</span>
                        <button
                          type="button"
                          onClick={() => void loadReleases()}
                          className="font-semibold text-primary hover:underline shrink-0"
                          data-testid="btn-retry-releases"
                        >
                          {t("distribute.retry_load", { defaultValue: "Try again" })}
                        </button>
                      </div>
                    ) : releases.length === 0 ? (
                      <p className="py-6 text-center text-sm text-white/50">{t("distribute.no_releases_yet_hit")}<strong className="text-white/70">{t("distribute.new_release")}</strong>{t("distribute.setup_is_free")}</p>
                    ) : (
                      <ul className="space-y-2">
                        {releases.map((r) => {
                          const liveCount = (r.platformStatuses ?? []).filter((s) => s.status === "live").length;
                          return (
                            <li key={r.id}>
                              <button
                                onClick={() => { setSelectedId(r.id); clearBanners(); }}
                                className={`flex w-full items-center gap-3 rounded-xl border p-3 text-left transition ${
                                  selectedId === r.id ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]") : isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 hover:border-[#C9A84C]/50" : "border-white/10 bg-black/40 hover:border-white/25"
                                }`}
                              >
                                <Disc3 className={`h-8 w-8 shrink-0 ${selectedId === r.id ? "text-primary" : "text-white/50"}`} />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-sm font-bold">{r.title}</span>
                                  <span className="block truncate text-xs text-white/50">
                                    {r.artistName} · {tierLabel(r.releaseType)}
                                    {r.status === "packaged" && liveCount > 0 ? t("distribute.livecountLive", { liveCount: liveCount }) : ""}
                                  </span>
                                </span>
                                {vaultedIds.has(r.id) && (
                                  <Vault className="h-4 w-4 shrink-0 text-primary" aria-label={t("catalogVault.vaulted")} />
                                )}
                                {r.status === "packaged"
                                  ? <BadgeCheck className="h-4 w-4 shrink-0 text-emerald-400" aria-label={t("distribute.submitted")} />
                                  : <ChevronRight className="h-4 w-4 shrink-0 text-white/50" />}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </div>

                {/* ── release detail ── */}
                <div>
                  {!selected ? (
                    <div className={`flex h-full min-h-[320px] items-center justify-center rounded-3xl border p-10 text-center text-sm ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3] text-[#6B5B36]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] text-white/50"}`}>{t("distribute.pick_a_release_on_the_left_or_cr")}</div>
                  ) : (
                    <ReleaseDetail
                      key={selected.id}
                      release={selected}
                      pricing={pricing}
                      authFetch={authFetch}
                      onUpdate={(r) => setReleases((prev) => prev.map((x) => (x.id === r.id ? r : x)))}
                      onDelete={() => { setReleases((prev) => prev.filter((x) => x.id !== selected.id)); setSelectedId(null); }}
                      onError={(m) => { setError(m || null); if (m) setNotice(null); }}
                      onNotice={(m) => { setNotice(m); setError(null); }}
                      onOutOfCredits={() => setOutOfCredits(true)}
                      refreshProfile={refreshProfile}
                      vaulted={vaultedIds.has(selected.id)}
                      onVaulted={(id) => setVaultedIds((prev) => new Set(prev).add(id))}
                    />
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── Stack 11: split statements + label roster + delivery connection (distribution surface) ── */}
        {user && tab !== "plan" && (
          <div className="mt-6 grid gap-6">
            <DistributionConnectionPanel />
            <DeliverySubmissionsPanel />
            <SplitStatementsPanel />
            <RosterPanel />
          </div>
        )}

        {/* ── Referrals handoff — relocated from Coach's Distribute tab
            in Phase 2: released music needs listeners; turn them into
            earners via referrals. ──────────────────────────────── */}
        <div className="mt-6 flex flex-wrap items-center gap-4 rounded-2xl border border-primary/25 bg-primary/[0.05] p-5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-primary/25 bg-primary/[0.10]">
            <Gift className="h-5 w-5 text-primary" aria-hidden="true" />
          </div>
          <div className="min-w-[200px] flex-1">
            <p className="text-sm font-black text-white">{t("coach.distributeReferralTitle", { defaultValue: "Music out? Get paid twice." })}</p>
            <p className="mt-0.5 text-xs text-white/50">{t("coach.distributeReferralSub", { defaultValue: "Every listener you bring earns you 25% of their credit purchases for 90 days." })}</p>
          </div>
          <Link
            href="/referrals"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-primary px-5 py-2.5 text-sm font-black text-black transition hover:brightness-110"
          >
            {t("coach.distributeReferralCta", { defaultValue: "Open Referrals" })}<ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      </main>


    </div>
  );
}
