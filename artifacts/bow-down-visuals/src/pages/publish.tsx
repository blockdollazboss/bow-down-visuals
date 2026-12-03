import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "wouter";
import {
  Music2, Clapperboard, Gamepad2, Mic2, Film, Tv, Sparkles, GraduationCap,
  MoreHorizontal, AudioLines, Video, UploadCloud, X, Loader2, Rocket,
  BadgeCheck, Pencil, Trash2, ExternalLink, ImagePlus, Wand2, DollarSign,
  ChevronRight, AlertTriangle, CheckCircle2, User, Share2, Trophy, Zap,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useTranslation } from "react-i18next";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useToast } from "@/hooks/use-toast";
import {
  PUBLISH_VERTICALS,
  type PublishVertical,
} from "@/components/publish/PublishToProfileButton";
import { cn } from "@/lib/utils";
import { usePageTitle } from "@/hooks/use-page-title";
import { AltTextField } from "@/components/accessibility/AltTextField";
import { GetPaidFinale } from "@/components/player/GetPaidFinale";
import { SectionBoundary } from "@/components/SectionBoundary";
import {
  buildShortPostBody,
  SHORT_MAX_DURATION_SEC,
  SHORTS_API_PATH,
} from "@/lib/short-publish";

/* ─── Vertical config (all nine creator verticals) ───────────────────────── */
const VERTICAL_META: Record<PublishVertical, { labelKey: string; hintKey: string; icon: typeof Music2 }> = {
  music:      { labelKey: "publish.verticalMusicLabel",      icon: Music2,        hintKey: "publish.verticalMusicHint" },
  video:      { labelKey: "publish.verticalVideoLabel",      icon: Clapperboard,  hintKey: "publish.verticalVideoHint" },
  gaming:     { labelKey: "publish.verticalGamingLabel",     icon: Gamepad2,      hintKey: "publish.verticalGamingHint" },
  podcast:    { labelKey: "publish.verticalPodcastLabel",    icon: Mic2,          hintKey: "publish.verticalPodcastHint" },
  film:       { labelKey: "publish.verticalFilmLabel",       icon: Film,          hintKey: "publish.verticalFilmHint" },
  tv:         { labelKey: "publish.verticalTvLabel",         icon: Tv,            hintKey: "publish.verticalTvHint" },
  influencer: { labelKey: "publish.verticalInfluencerLabel", icon: Sparkles,      hintKey: "publish.verticalInfluencerHint" },
  education:  { labelKey: "publish.verticalEducationLabel",  icon: GraduationCap, hintKey: "publish.verticalEducationHint" },
  other:      { labelKey: "publish.verticalOtherLabel",      icon: MoreHorizontal,hintKey: "publish.verticalOtherHint" },
};

const AUDIO_VERTICALS: PublishVertical[] = ["music", "podcast", "education"];
const VIDEO_VERTICALS: PublishVertical[] = ["video", "gaming", "film", "tv", "influencer"];

const GENRES = ["Hip-Hop", "R&B", "Pop", "Afrobeats", "Trap", "Drill", "EDM", "House",
  "Rock", "Country", "Jazz", "Gospel", "Lo-Fi", "Ambient", "Latin", "K-Pop", "Other"];

/* Display-only keying for the genre picker: stored values stay English. */
const GENRE_LABEL_KEYS: Record<string, string> = {
  "Hip-Hop": "publish.genreHipHop", "R&B": "publish.genreRnB", "Pop": "publish.genrePop",
  "Afrobeats": "publish.genreAfrobeats", "Trap": "publish.genreTrap", "Drill": "publish.genreDrill",
  "EDM": "publish.genreEdm", "House": "publish.genreHouse", "Rock": "publish.genreRock",
  "Country": "publish.genreCountry", "Jazz": "publish.genreJazz", "Gospel": "publish.genreGospel",
  "Lo-Fi": "publish.genreLoFi", "Ambient": "publish.genreAmbient", "Latin": "publish.genreLatin",
  "K-Pop": "publish.genreKPop", "Other": "publish.genreOther",
};

const ACCEPT_AUDIO = "audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/aac,audio/ogg,audio/flac,audio/*";
const ACCEPT_VIDEO = "video/mp4,video/quicktime,video/webm,video/*";
const MAX_MEDIA_BYTES = 80 * 1024 * 1024;
const MAX_ART_BYTES = 10 * 1024 * 1024;

type ContentType = "audio" | "video";

interface ProfileRef { id: string; slug: string; display_name?: string }
interface DraftItem {
  id: string; kind: ContentType; title: string; is_published: boolean;
  media_url: string; artwork_url?: string | null; thumbnail_alt_text?: string | null; genre?: string | null;
  description?: string | null; tags?: string[] | null; isrc?: string | null;
  duration_sec?: number | null; download_price_cents?: number | null;
  season?: number | null; episode?: number | null; profile_id: string;
}

function slugify(s: string): string {
  return s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "").slice(0, 40);
}

export default function Publish() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  usePageTitle(t("publish.pageTitle"), t("publish.pageDesc"));
  const [, navigate] = useLocation();
  const { getAccessToken, user } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const { toast } = useToast();

  /* Form state */
  const [vertical, setVertical] = useState<PublishVertical>("music");
  const [contentType, setContentType] = useState<ContentType>("audio");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [genre, setGenre] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [isrc, setIsrc] = useState("");
  const [season, setSeason] = useState("");
  const [episode, setEpisode] = useState("");
  const [priceMode, setPriceMode] = useState<"free" | "paid">("free");
  const [priceDollars, setPriceDollars] = useState("");

  /* Media */
  const [file, setFile] = useState<File | null>(null);
  const [prefillUrl, setPrefillUrl] = useState<string | null>(null);
  const [prefillLabel, setPrefillLabel] = useState<string | null>(null);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState<number | null>(null);

  /* Artwork / thumbnail */
  const [artworkUrl, setArtworkUrl] = useState<string | null>(null);
  /* Permanent storage ref for the artwork when we have one (uploads
     return it alongside the playable URL) — the ref is what gets saved;
     artworkUrl stays the display/preview URL. */
  const [artworkRef, setArtworkRef] = useState<string | null>(null);
  /* #29: accessibility description of the thumbnail/cover (video only —
     track artwork alt is a parked door). Editable, AI-suggestible. */
  const [thumbnailAltText, setThumbnailAltText] = useState("");
  const [artUploading, setArtUploading] = useState(false);
  const [artGenerating, setArtGenerating] = useState(false);

  /* Profile */
  const [profile, setProfile] = useState<ProfileRef | null>(null);
  const [profileLoading, setProfileLoading] = useState(true);
  const [profilesUnavailable, setProfilesUnavailable] = useState(false);
  const [showCreateProfile, setShowCreateProfile] = useState(false);
  const [newSlug, setNewSlug] = useState("");
  const [creatingProfile, setCreatingProfile] = useState(false);

  /* Drafts + editing */
  const [drafts, setDrafts] = useState<DraftItem[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(true);
  const [draftsError, setDraftsError] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fromTool, setFromTool] = useState<{ path: string; label: string } | null>(null);
  const [publishedItem, setPublishedItem] = useState<{ slug: string; itemId: string; kind: ContentType; title: string; short?: boolean } | null>(null);
  const [shareState, setShareState] = useState<"idle" | "shared" | "copied">("idle");
  /* Challenge engine 2.0: ?challenge=slug auto-enters a fresh video publish. */
  const [challengeSlug, setChallengeSlug] = useState<string | null>(null);
  /* Shorts linkage: ?short=1 (every "post a short" surface) routes a
     fresh video save through POST /api/shorts so it lands as a short. */
  const [shortIntent, setShortIntent] = useState(false);
  /* The sound a "use this sound" surface handed over (?soundId/…): a
     fresh short created here is stamped with it (sound_id, 0091). */
  const [shortSound, setShortSound] = useState<{ id?: string | null; title?: string | null; url?: string | null } | null>(null);
  const [challengeTitle, setChallengeTitle] = useState<string>("");
  const [liveChallenges, setLiveChallenges] = useState<Array<{ slug: string; title: string; prize_pool_credits: number }>>([]);
  const [enterSlug, setEnterSlug] = useState<string>("");
  const [entering, setEntering] = useState(false);
  const [enteredState, setEnteredState] = useState<"idle" | "done" | "failed">("idle");

  const fileInputRef = useRef<HTMLInputElement>(null);
  const artInputRef = useRef<HTMLInputElement>(null);
  const topRef = useRef<HTMLDivElement>(null);

  const meta = VERTICAL_META[vertical];
  const isFilmTv = contentType === "video" && (vertical === "film" || vertical === "tv");
  const showGenre = contentType === "audio";
  const showIsrc = contentType === "audio" && vertical === "music";
  const showPricing = contentType === "audio";

  /* ── Deep-link prefill: ?type=&category=&audioUrl=/videoUrl=&title=&…
     (mirrors the ?template=slug protocol). Consumed once, then cleared. ── */
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const typeParam = params.get("type");
      const cat = params.get("category") as PublishVertical | null;
      if (cat && (PUBLISH_VERTICALS as readonly string[]).includes(cat)) {
        setVertical(cat);
        setContentType(typeParam === "video" ? "video" : AUDIO_VERTICALS.includes(cat) ? "audio" : VIDEO_VERTICALS.includes(cat) ? "video" : "audio");
      } else if (typeParam === "video" || typeParam === "audio") {
        setContentType(typeParam);
      }
      const aUrl = params.get("audioUrl");
      const vUrl = params.get("videoUrl");
      if (aUrl || vUrl) {
        setPrefillUrl(aUrl ?? vUrl);
        setContentType(vUrl ? "video" : "audio");
        setPrefillLabel(t("publish.prefillLinked"));
      }
      const pTitle = params.get("title");
      if (pTitle) setTitle(pTitle);
      const pArt = params.get("artwork") ?? params.get("thumbnail");
      if (pArt) { setArtworkUrl(pArt); setArtworkRef(null); }
      const pGenre = params.get("genre");
      if (pGenre) setGenre(pGenre);
      const pDesc = params.get("description");
      if (pDesc) setDescription(pDesc);
      const pIsrc = params.get("isrc");
      if (pIsrc) setIsrc(pIsrc);
      const pDur = params.get("durationSec");
      if (pDur && Number(pDur) > 0) setDurationSec(Math.round(Number(pDur)));
      const pSeason = params.get("season");
      if (pSeason) setSeason(pSeason);
      const pEpisode = params.get("episode");
      if (pEpisode) setEpisode(pEpisode);
      const pFrom = params.get("from");
      if (pFrom && pFrom.startsWith("/") && !pFrom.startsWith("//")) {
        setFromTool({ path: pFrom, label: params.get("fromLabel") || t("publish.fromToolFallback") });
      }
      const pChallenge = params.get("challenge");
      if (pChallenge) {
        setChallengeSlug(pChallenge);
        setEnterSlug(pChallenge);
        fetch(`/api/challenges/${encodeURIComponent(pChallenge)}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => { if (j?.challenge?.title) setChallengeTitle(j.challenge.title); })
          .catch(() => { /* challenge name is decorative */ });
      }
      if (params.get("short") === "1") {
        setShortIntent(true);
        setContentType("video");
      }
      /* A sound reference handed over by a "use this sound" surface:
         the fresh short is stamped with the sound it was made from. */
      const pSoundId = params.get("soundId");
      const pSoundTitle = params.get("soundTitle");
      const pSoundUrl = params.get("soundUrl");
      if (pSoundId || pSoundTitle || pSoundUrl) {
        setShortSound({ id: pSoundId, title: pSoundTitle, url: pSoundUrl });
      }
      if ([...params.keys()].length) {
        window.history.replaceState(null, "", window.location.pathname);
      }
    } catch {
      /* malformed query — ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── Profile + drafts ── */
  async function authHeaders(): Promise<Record<string, string>> {
    const token = await getAccessToken();
    return { Authorization: `Bearer ${token ?? ""}` };
  }

  /* Mirror-on-save (client half): swap an http(s) media URL for its
     permanent storage ref via POST /api/mirror-media before it is
     stored, so a saved track/video can never rot on an expiring
     signed URL or a provider URL. Refs, site-relative paths, and
     empty values pass straight through; any failure falls back to
     the original value so a save never breaks because mirroring
     did — and the publish API mirrors again server-side regardless. */
  async function mirrorForSave(
    value: string | null | undefined,
    kind: "audio" | "video" | "image",
  ): Promise<string | null> {
    if (!value || !/^https?:\/\//i.test(value)) return value ?? null;
    try {
      const res = await fetch("/api/mirror-media", {
        method: "POST",
        headers: { ...(await authHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({ url: value, kind }),
      });
      if (!res.ok) return value;
      const j = (await res.json()) as { ref?: string };
      return j.ref ?? value;
    } catch {
      return value;
    }
  }

  async function loadProfile() {
    setProfileLoading(true);
    setProfilesUnavailable(false);
    try {
      const res = await fetch("/api/creator-profiles", { headers: await authHeaders() });
      if (!res.ok) throw new Error(`profiles ${res.status}`);
      const json = await res.json() as unknown;
      const list = Array.isArray(json) ? json
        : Array.isArray((json as { profiles?: unknown }).profiles) ? (json as { profiles: ProfileRef[] }).profiles
        : (json as ProfileRef)?.id ? [json as ProfileRef] : [];
      setProfile(list[0] ?? null);
      if (!list.length) {
        // Suggest a slug from the vault artist name — one-click, no dead ends.
        try {
          const vr = await fetch("/api/artist-vaults", { headers: await authHeaders() });
          if (vr.ok) {
            const vj = await vr.json() as { vaults?: { artist_name?: string }[] } | { artist_name?: string }[];
            const arr = Array.isArray(vj) ? vj : vj.vaults ?? [];
            const name = arr[0]?.artist_name;
            if (name) setNewSlug(slugify(name));
          }
        } catch { /* optional */ }
        if (!newSlug) setNewSlug(slugify(user?.email?.split("@")[0] ?? "creator"));
      }
    } catch {
      setProfilesUnavailable(true);
    } finally {
      setProfileLoading(false);
    }
  }

  async function loadDrafts() {
    const untitled = t("publish.untitled");
    setDraftsLoading(true);
    try {
      const headers = await authHeaders();
      /* Per-source settle (S27-44): tracks and videos are independent
         draft sources — a rejected fetch for one must not discard the
         other's drafts (the old Promise.all lost both on one reject). */
      const loadTracks = async (): Promise<DraftItem[]> => {
        const tr = await fetch("/api/publish/tracks", { headers });
        if (!tr.ok) throw new Error();
        const j = await tr.json() as { tracks?: Record<string, unknown>[] };
        return (j.tracks ?? []).map((t) => ({
          id: String(t.id), kind: "audio" as const, title: String(t.title ?? untitled),
          is_published: t.is_published === true, media_url: String(t.audio_url ?? ""),
          artwork_url: (t.artwork_url as string) ?? null, genre: (t.genre as string) ?? null,
          tags: (t.tags as string[]) ?? null, isrc: (t.isrc as string) ?? null,
          duration_sec: (t.duration_sec as number) ?? null,
          download_price_cents: (t.download_price_cents as number) ?? null,
          profile_id: String(t.profile_id ?? ""),
        }));
      };
      const loadVideos = async (): Promise<DraftItem[]> => {
        const vr = await fetch("/api/publish/videos", { headers });
        if (!vr.ok) throw new Error();
        const j = await vr.json() as { videos?: Record<string, unknown>[] };
        return (j.videos ?? []).map((v) => ({
          id: String(v.id), kind: "video" as const, title: String(v.title ?? untitled),
          is_published: v.is_published === true, media_url: String(v.video_url ?? ""),
          artwork_url: (v.thumbnail_url as string) ?? null,
          thumbnail_alt_text: (v.thumbnail_alt_text as string) ?? null,
          description: (v.description as string) ?? null,
          duration_sec: (v.duration_sec as number) ?? null,
          season: (v.season as number) ?? null, episode: (v.episode as number) ?? null,
          profile_id: String(v.profile_id ?? ""),
        }));
      };
      const [tracksSettled, videosSettled] = await Promise.allSettled([loadTracks(), loadVideos()]);
      setDrafts([
        ...(tracksSettled.status === "fulfilled" ? tracksSettled.value : []),
        ...(videosSettled.status === "fulfilled" ? videosSettled.value : []),
      ]);
      /* A failed load is NOT an empty content list — any rejected leg
         raises the error state so the "nothing here yet" copy only ever
         renders after a load that actually succeeded. */
      setDraftsError(tracksSettled.status === "rejected" || videosSettled.status === "rejected");
    } catch {
      setDraftsError(true);
    } finally {
      setDraftsLoading(false);
    }
  }

  useEffect(() => {
    loadProfile();
    loadDrafts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── Media selection + validation ── */
  function validateMedia(f: File): string | null {
    const isAudio = f.type.startsWith("audio/");
    const isVideo = f.type.startsWith("video/");
    if (contentType === "audio" && !isAudio) return t("publish.validateAudioFile");
    if (contentType === "video" && !isVideo) return t("publish.validateVideoFile");
    if (!isAudio && !isVideo) return t("publish.validateUnsupported");
    if (f.size > MAX_MEDIA_BYTES) return t("publish.validateTooBig");
    return null;
  }

  function probeDuration(f: File) {
    try {
      const url = URL.createObjectURL(f);
      const el = document.createElement(contentType === "audio" ? "audio" : "video");
      el.preload = "metadata";
      el.onloadedmetadata = () => {
        if (Number.isFinite(el.duration)) setDurationSec(Math.round(el.duration));
        URL.revokeObjectURL(url);
      };
      el.onerror = () => URL.revokeObjectURL(url);
      el.src = url;
    } catch { /* optional */ }
  }

  function handleFile(f: File | undefined | null) {
    if (!f) return;
    const err = validateMedia(f);
    if (err) {
      setUploadError(err);
      return;
    }
    setUploadError(null);
    setFile(f);
    setPrefillUrl(null);
    setPrefillLabel(null);
    probeDuration(f);
  }

  /* ── XHR upload with progress bar ──
     Resolves { url, ref }: url is the playable (signed) URL for
     previews; ref is the permanent storage ref — the value to SAVE. */
  function uploadWithProgress(f: File): Promise<{ url: string; ref: string | null }> {
    return new Promise(async (resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const fd = new FormData();
      fd.append("file", f);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) setUploadPct(Math.round((e.loaded / e.total) * 100));
      };
      xhr.onload = () => {
        setUploadPct(null);
        try {
          const j = JSON.parse(xhr.responseText) as { url?: string; ref?: string; error?: string; message?: string };
          if (xhr.status >= 200 && xhr.status < 300 && j.url) resolve({ url: j.url, ref: j.ref ?? null });
          else reject(new Error(j.message ?? j.error ?? t("publish.uploadFailedStatus", { status: xhr.status })));
        } catch {
          reject(new Error(t("publish.uploadFailedStatus", { status: xhr.status })));
        }
      };
      xhr.onerror = () => { setUploadPct(null); reject(new Error(t("publish.uploadFailedConnection"))); };
      const token = await getAccessToken();
      xhr.open("POST", "/api/publish/upload");
      xhr.setRequestHeader("Authorization", `Bearer ${token ?? ""}`);
      xhr.send(fd);
    });
  }

  async function uploadArtwork(f: File): Promise<void> {
    if (!["image/jpeg", "image/png", "image/webp"].includes(f.type)) {
      toast({ title: t("publish.artworkTypeError"), variant: "destructive" });
      return;
    }
    if (f.size > MAX_ART_BYTES) {
      toast({ title: t("publish.artworkSizeError"), variant: "destructive" });
      return;
    }
    setArtUploading(true);
    try {
      const up = await uploadWithProgress(f);
      setArtworkUrl(up.url);
      setArtworkRef(up.ref);
    } catch (e) {
      toast({ title: t("publish.artworkUploadFailed"), description: e instanceof Error ? e.message : undefined, variant: "destructive" });
    } finally {
      setArtUploading(false);
    }
  }

  /* ── AI artwork (paid per credit registry — publishing itself is free) ── */
  async function generateArtwork() {
    if (!title.trim()) {
      toast({ title: t("publish.addTitleFirst"), description: t("publish.addTitleFirstDesc"), variant: "destructive" });
      return;
    }
    setArtGenerating(true);
    try {
      /* A4-13: paid call (200 VB, flat registry rail) — rides the
         CreditConfirm dialog via confirmedFetch. */
      const res = await confirmedFetch("/api/cover-art", {
        method: "POST",
        headers: { ...(await authHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({
          songTitle: title.trim(),
          artistName: profile?.display_name ?? user?.email?.split("@")[0] ?? t("splits.creatorFallback"),
          mood: `${vertical} ${contentType}`,
          style: "luxury-gold",
          aspectRatio: "1:1",
        }),
      });
      if (!res) return; // user cancelled the credit confirmation
      const j = await res.json() as { url?: string; error?: string; message?: string };
      if (!res.ok || !j.url) throw new Error(apiErrorMessage(j, t("publish.generationFailedStatus", { status: res.status })));
      setArtworkUrl(j.url);
      setArtworkRef(null);
      toast({ title: t("publish.artworkGenerated"), description: t("publish.artworkGeneratedDesc") });
    } catch (e) {
      toast({ title: t("publish.artworkGenerationFailed"), description: e instanceof Error ? e.message : undefined, variant: "destructive" });
    } finally {
      setArtGenerating(false);
    }
  }

  /* ── Profile creation (one-click, no dead ends) ── */
  async function createProfile() {
    const slug = slugify(newSlug);
    if (!slug) {
      toast({ title: t("publish.pickProfileUrl"), description: t("publish.pickProfileUrlDesc"), variant: "destructive" });
      return;
    }
    setCreatingProfile(true);
    try {
      const res = await fetch("/api/creator-profiles", {
        method: "POST",
        headers: { ...(await authHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({ slug, display_name: newSlug.replace(/-/g, " ") }),
      });
      const j = await res.json() as { profile?: { id?: string; slug?: string; display_name?: string }; error?: string; message?: string };
      const p = j.profile;
      if (!res.ok || !p?.id) throw new Error(apiErrorMessage(j, t("publish.createProfileFailedStatus", { status: res.status })));
      setProfile({ id: p.id, slug: p.slug ?? slug, display_name: p.display_name });
      setShowCreateProfile(false);
      toast({ title: t("publish.profileCreated"), description: t("publish.profileCreatedDesc", { slug: p.slug ?? slug }) });
    } catch (e) {
      toast({ title: t("publish.couldntCreateProfile"), description: e instanceof Error ? e.message : undefined, variant: "destructive" });
    } finally {
      setCreatingProfile(false);
    }
  }

  /* ── Save draft / publish ── */
  async function handleSave(publish: boolean) {
    setFormError(null);
    if (profilesUnavailable) {
      setFormError(t("publish.profilesSetupError"));
      return;
    }
    if (!profile) {
      setShowCreateProfile(true);
      setFormError(t("publish.createProfileFirstError"));
      topRef.current?.scrollIntoView({ behavior: "smooth" });
      return;
    }
    if (!title.trim()) { setFormError(t("publish.titleError")); return; }
    const mediaUrl = prefillUrl;
    if (!mediaUrl && !file && !editingId) { setFormError(t("publish.mediaError")); return; }

    setSaving(true);
    try {
      const headers = await authHeaders();
      let finalMediaUrl = mediaUrl ?? null;
      if (file && !editingId) {
        setUploadPct(0);
        const up = await uploadWithProgress(file);
        /* Save the permanent ref, not the 24h signed URL. */
        finalMediaUrl = up.ref ?? up.url;
      }
      // Editing a draft keeps its existing media unless a new file was dropped.
      const tags = tagsInput.split(",").map((t) => t.trim()).filter(Boolean);
      const priceCents = priceMode === "paid" ? Math.round(Math.max(0, Number(priceDollars) || 0) * 100) : 0;

      const isEdit = editingId !== null;
      const existing = isEdit ? drafts.find((d) => d.id === editingId) : undefined;
      /* Shorts linkage: a fresh video save that arrived with short
         intent goes through POST /api/shorts — the only writer that
         sets is_short=true — so it lands in the Shorts feed. Edits
         keep the publish path (the row already carries is_short, and
         the PUT preserves it). Regular posts are untouched. */
      const isShortCreate = shortIntent && !isEdit && contentType === "video";
      if (isShortCreate && durationSec != null && durationSec > SHORT_MAX_DURATION_SEC) {
        throw new Error(
          t("publish.shortsTooLong", { minutes: SHORT_MAX_DURATION_SEC / 60 }),
        );
      }
      const rawMediaUrl = finalMediaUrl ?? (existing ? existing.media_url : null);
      /* Mirror-on-save: whatever lands in the row is the permanent
         storage ref — deep-link prefills and AI artwork arrive as raw
         URLs, and an edit echoes back a signed URL; all of them are
         swapped for the ref here (best-effort, original on failure). */
      const saveMediaUrl = await mirrorForSave(rawMediaUrl, contentType);
      const saveArtworkUrl = await mirrorForSave(artworkRef ?? artworkUrl, "image");

      const body: Record<string, unknown> = isShortCreate
        ? buildShortPostBody({
            profileId: profile.id, title, videoUrl: saveMediaUrl ?? "",
            thumbnailUrl: saveArtworkUrl, description, tags,
            durationSec, publish,
            soundId: shortSound?.id, soundTitle: shortSound?.title, soundUrl: shortSound?.url,
            thumbnailAltText,
          })
        : contentType === "audio"
          ? {
              profile_id: profile.id, title: title.trim(), audio_url: saveMediaUrl,
              artwork_url: saveArtworkUrl, genre: genre || undefined, category: vertical,
              tags, isrc: isrc || undefined, duration_sec: durationSec,
              download_price_cents: priceCents, is_published: publish,
            }
          : {
              profile_id: profile.id, title: title.trim(), video_url: saveMediaUrl,
              thumbnail_url: saveArtworkUrl, category: vertical, duration_sec: durationSec,
              description: description || undefined, is_published: publish,
              /* Edits send the field verbatim ("" clears — the server's
                 CASE distinguishes absent from empty); creates omit it
                 when blank. */
              thumbnail_alt_text: isEdit ? thumbnailAltText : (thumbnailAltText.trim() || undefined),
              season: season ? Number(season) : undefined,
              episode: episode ? Number(episode) : undefined,
            };

      const endpoint = contentType === "audio" ? "track" : "video";
      const url = isShortCreate
        ? SHORTS_API_PATH
        : isEdit ? `/api/publish/${endpoint}/${editingId}` : `/api/publish/${endpoint}`;
      const res = await fetch(url, {
        method: isEdit ? "PUT" : "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await res.json() as {
        error?: string; message?: string;
        track?: { id?: string | number }; video?: { id?: string | number };
        short?: { id?: string | number };
      };
      if (!res.ok) throw new Error(apiErrorMessage(j, t("publish.saveFailedStatus", { status: res.status })));

      if (publish) {
        const itemId = String(j.track?.id ?? j.video?.id ?? j.short?.id ?? "");
        setPublishedItem({ slug: profile.slug, itemId, kind: contentType, title: title.trim(), short: isShortCreate });
        setShareState("idle");
        setEnteredState("idle");
        /* Challenge engine 2.0: auto-enter a fresh video into ?challenge=slug. */
        const enterTarget = !isEdit && contentType === "video" ? challengeSlug : null;
        if (enterTarget && itemId) {
          setEntering(true);
          (async () => {
            try {
              const headers = await authHeaders();
              const er = await fetch(`/api/challenges/${encodeURIComponent(enterTarget)}/enter`, {
                method: "POST",
                headers: { ...headers, "Content-Type": "application/json" },
                body: JSON.stringify({ video_id: itemId }),
              });
              const ej = await er.json().catch(() => ({}));
              if (!er.ok) throw new Error(apiErrorMessage(ej, t("publish.enterFailedStatus", { status: er.status })));
              setEnteredState("done");
              toast({
                title: t("publish.enteredChallengeTitle"),
                description: challengeTitle ? t("publish.enteredDescNamed", { title: title.trim(), challenge: challengeTitle }) : t("publish.enteredDesc", { title: title.trim() }),
              });
            } catch (e) {
              setEnteredState("failed");
              toast({
                title: t("publish.challengeEntryMissedTitle"),
                description: plainErrorText(e, t("publish.challengeEntryMissedDesc")),
              });
            } finally {
              setEntering(false);
            }
          })();
        }
        toast({
          title: t("publish.youreLiveTitle"),
          description: isShortCreate ? (
            <span>
              {t("publish.shortLiveDesc")}{" "}
              <button
                className="underline font-bold text-amber-300"
                onClick={() => navigate(`/shorts?start=${itemId}`)}
              >
                {t("publish.watchItNow")}
              </button>
            </span>
          ) : (
            <span>
              {t("publish.itemLiveDesc", { kind: contentType === "audio" ? t("publish.audioWord") : t("publish.videoWord") })}{" "}
              <button
                className="underline font-bold text-amber-300"
                onClick={() => navigate(`/artist/${profile.slug}`)}
              >
                {t("publish.viewItNow")}
              </button>
            </span>
          ),
        });
      } else {
        toast({ title: t("publish.draftSavedTitle"), description: t("publish.draftSavedDesc") });
      }
      resetForm();
      loadDrafts();
    } catch (e) {
      setFormError(plainErrorText(e, t("publish.saveFailedFallback")));
    } finally {
      setSaving(false);
      setUploadPct(null);
    }
  }

  function resetForm() {
    setPublishedItem(null); setShareState("idle");
    setShortIntent(false);
    setTitle(""); setDescription(""); setGenre(""); setTagsInput(""); setIsrc("");
    setSeason(""); setEpisode(""); setPriceMode("free"); setPriceDollars("");
    setFile(null); setPrefillUrl(null); setPrefillLabel(null);
    setArtworkUrl(null); setArtworkRef(null); setThumbnailAltText(""); setDurationSec(null); setEditingId(null); setUploadError(null);
  }

  function startEdit(d: DraftItem) {
    setEditingId(d.id);
    setContentType(d.kind);
    setTitle(d.title);
    setDescription(d.description ?? "");
    setGenre(d.genre ?? "");
    setTagsInput((d.tags ?? []).join(", "));
    setIsrc(d.isrc ?? "");
    setSeason(d.season ? String(d.season) : "");
    setEpisode(d.episode ? String(d.episode) : "");
    setPriceMode((d.download_price_cents ?? 0) > 0 ? "paid" : "free");
    setPriceDollars((d.download_price_cents ?? 0) > 0 ? String((d.download_price_cents ?? 0) / 100) : "");
    setArtworkUrl(d.artwork_url ?? null);
    setArtworkRef(null);
    setThumbnailAltText(d.thumbnail_alt_text ?? "");
    setDurationSec(d.duration_sec ?? null);
    setFile(null);
    setPrefillUrl(d.media_url);
    setPrefillLabel(d.is_published ? t("publish.prefillLiveLabel") : t("publish.prefillDraftLabel"));
    const tag0 = (d.tags ?? [])[0];
    if (tag0 && (PUBLISH_VERTICALS as readonly string[]).includes(tag0)) setVertical(tag0 as PublishVertical);
    setFormError(null);
    topRef.current?.scrollIntoView({ behavior: "smooth" });
  }

  async function handleDelete(d: DraftItem) {
    if (!window.confirm(d.is_published ? t("publish.deleteConfirmLive", { title: d.title }) : t("publish.deleteConfirm", { title: d.title }))) return;
    try {
      const res = await fetch(`/api/publish/${d.kind === "audio" ? "track" : "video"}/${d.id}`, {
        method: "DELETE", headers: await authHeaders(),
      });
      if (!res.ok) throw new Error(t("publish.deleteFailedStatus", { status: res.status }));
      toast({ title: t("publish.deletedTitle") });
      loadDrafts();
    } catch (e) {
      toast({ title: t("publish.deleteFailedTitle"), description: e instanceof Error ? e.message : undefined, variant: "destructive" });
    }
  }

  const canSave = useMemo(
    () => title.trim().length > 0 && (file !== null || prefillUrl !== null || editingId !== null),
    [title, file, prefillUrl, editingId],
  );

  /* Effective short mode for THIS form: fresh video + short intent. */
  const shortMode = shortIntent && !editingId && contentType === "video";

  const mediaPreviewUrl = file ? undefined : prefillUrl ?? undefined;

  /* ── Share sheet: native share, clipboard fallback — never a dead "done" ── */
  async function sharePublished() {
    if (!publishedItem) return;
    const url = publishedItem.short
      ? `${window.location.origin}/shorts?start=${publishedItem.itemId}`
      : `${window.location.origin}/artist/${publishedItem.slug}#${publishedItem.kind === "audio" ? "track" : "video"}-${publishedItem.itemId}`;
    const shareData = {
      title: `${publishedItem.title} — Bow Down Visuals`,
      text: `Check out "${publishedItem.title}" on my Bow Down Visuals profile`,
      url,
    };
    try {
      if (navigator.share) {
        await navigator.share(shareData);
        setShareState("shared");
      } else {
        await navigator.clipboard.writeText(url);
        setShareState("copied");
        toast({ title: t("publish.linkCopiedTitle"), description: t("publish.linkCopiedDesc") });
      }
    } catch {
      /* user dismissed the share sheet — fine */
    }
  }

  function liveItemUrl(): string | null {
    if (!publishedItem || !publishedItem.itemId) return null;
    if (publishedItem.short) return `/shorts?start=${publishedItem.itemId}`;
    const anchor = `#${publishedItem.kind === "audio" ? "track" : "video"}-${publishedItem.itemId}`;
    return `/artist/${publishedItem.slug}${anchor}`;
  }

  /* ── Challenge engine 2.0: enter the just-published video into a challenge.
     Loads live challenges lazily — only when the success panel shows a video. */
  useEffect(() => {
    if (!publishedItem || publishedItem.kind !== "video") return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/challenges/live-now?limit=8");
        if (!res.ok) return;
        const j = await res.json();
        if (!cancelled) setLiveChallenges(j.challenges ?? []);
      } catch { /* challenge entry is optional */ }
    })();
    return () => { cancelled = true; };
  }, [publishedItem]);

  async function enterPublishedVideo(targetSlug: string) {
    if (!publishedItem || !targetSlug || entering) return;
    setEntering(true);
    try {
      const headers = await authHeaders();
      const er = await fetch(`/api/challenges/${encodeURIComponent(targetSlug)}/enter`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ video_id: publishedItem.itemId }),
      });
      const ej = await er.json().catch(() => ({}));
      if (!er.ok) throw new Error(apiErrorMessage(ej, t("publish.enterFailedStatus", { status: er.status })));
      setEnteredState("done");
      setChallengeSlug(targetSlug);
      const picked = liveChallenges.find((c) => c.slug === targetSlug);
      if (picked) setChallengeTitle(picked.title);
      toast({
        title: t("publish.enteredChallengeTitle"),
        description: ej.already_entered ? t("publish.alreadyInDesc") : t("publish.rallyDesc"),
      });
    } catch (e) {
      setEnteredState("failed");
      toast({ title: t("publish.entryDidntLandTitle"), description: plainErrorText(e, t("publish.tryAgain")) });
    } finally {
      setEntering(false);
    }
  }

  /* ─── Render ─── */
  return (
    <div ref={topRef} className="min-h-screen bg-[#0a0a0c] text-white">
      <div className="mx-auto max-w-3xl px-4 py-8 sm:py-12">
        {/* Header + the cheat-code chain */}
        <SectionBoundary name="publish-header">
        <div className="text-center">
          <div className="inline-flex items-center gap-2 rounded-full border border-amber-400/30 bg-amber-400/[0.07] px-4 py-1.5 text-[11px] font-bold uppercase tracking-widest text-amber-300">
            <Rocket className="h-3.5 w-3.5" /> {t("publish.eyebrow")}
          </div>
          <h1 className="mt-4 text-3xl sm:text-4xl font-black bg-gradient-to-b from-amber-100 via-amber-300 to-amber-600 bg-clip-text text-transparent">
            {t("publish.heading")}
          </h1>
          <p className="mt-2 text-sm text-white/55 max-w-md mx-auto">
            {t("publish.subheading")}
          </p>
          <div className="mt-5 flex items-center justify-center gap-1 sm:gap-2 text-[10px] sm:text-[11px] font-bold">
            {[t("publish.chainCreate"), t("publish.chainPublish"), t("publish.chainLive"), t("publish.chainSelling")].map((s, i) => (
              <span key={s} className="flex items-center gap-1 sm:gap-2">
                <span className={cn(
                  "rounded-lg border px-2.5 py-1.5",
                  i < 2 ? "border-amber-400/40 bg-amber-400/10 text-amber-200" : "border-white/10 bg-white/[0.03] text-white/40",
                )}>{s}</span>
                {i < 3 && <ChevronRight className="h-3 w-3 text-amber-400/60" />}
              </span>
            ))}
          </div>
        </div>
        </SectionBoundary>

        {/* Deep-link back to the creation tool we came from */}
        {fromTool && (
          <div className="mt-4 text-center">
            <button
              onClick={() => navigate(fromTool.path)}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-white/45 hover:text-amber-300"
            >
              {t("publish.backTo", { label: fromTool.label })}
            </button>
          </div>
        )}

        {/* Shorts intent — arrived from a "post a short" surface: the
            save routes through POST /api/shorts and lands in the feed. */}
        {shortMode && (
          <SectionBoundary name="publish-short-intent">
          <div className={`mt-6 flex items-start justify-between gap-3 rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <div className="flex items-start gap-2.5">
              <Zap className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
              <div>
                <p className="text-sm font-bold text-amber-200">{t("publish.postingAsShort")}</p>
                <p className="mt-0.5 text-xs text-white/50">
                  {t("publish.shortBannerBody", { minutes: SHORT_MAX_DURATION_SEC / 60 })}
                </p>
              </div>
            </div>
            <button
              onClick={() => setShortIntent(false)}
              className="shrink-0 rounded-lg border border-white/10 px-2.5 py-1.5 text-[11px] font-bold text-white/60 hover:text-white"
              title={t("publish.regularVideoTitle")}
            >
              {t("publish.regularVideo")}
            </button>
          </div>
          </SectionBoundary>
        )}

        {/* Profile status — one-click creation, no dead ends */}
        <SectionBoundary name="publish-profile-status">
        <div className={`mt-8 rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
          {profileLoading ? (
            <div className="flex items-center gap-2 text-sm text-white/50">
              <Loader2 className="h-4 w-4 animate-spin" /> {t("publish.checkingProfile")}
            </div>
          ) : profilesUnavailable ? (
            <div className="flex items-start gap-2 text-sm text-amber-200/80">
              <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
              {t("publish.profilesUnavailableBanner")}
            </div>
          ) : profile ? (
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-amber-300 to-amber-600 text-black">
                  <User className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-sm font-bold truncate">
                    {profile.display_name ?? profile.slug}
                    <BadgeCheck className="h-4 w-4 text-amber-400 shrink-0" />
                  </div>
                  <div className="text-xs text-white/40 truncate">bowdownvisuals.com/artist/{profile.slug}</div>
                </div>
              </div>
              <button
                onClick={() => navigate(`/artist/${profile.slug}`)}
                className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-white/10 px-3 py-2 text-xs font-bold text-white/70 hover:text-white hover:border-amber-400/40"
              >
                <ExternalLink className="h-3.5 w-3.5" /> {t("publish.viewButton")}
              </button>
            </div>
          ) : (
            <div>
              <p className="text-sm font-bold">{t("publish.noProfileTitle")}</p>
              <p className="mt-1 text-xs text-white/50">{t("publish.noProfileBody")}</p>
              {showCreateProfile || true ? (
                <div className="mt-3 flex flex-col sm:flex-row gap-2">
                  <div className={`flex flex-1 items-center rounded-xl border px-3 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/80" : "border-white/10 bg-black/40"}`}>
                    <span className="text-xs text-white/50">bowdownvisuals.com/artist/</span>
                    <input aria-label={t("publish.slugPlaceholder")}
                      value={newSlug}
                      onChange={(e) => setNewSlug(slugify(e.target.value))}
                      placeholder={t("publish.slugPlaceholder")}
                      className="w-full bg-transparent px-1 py-2.5 text-sm font-bold text-amber-200 outline-none placeholder:text-white/50"
                    />
                  </div>
                  <button
                    onClick={createProfile}
                    disabled={creatingProfile}
                    className="rounded-xl bg-gradient-to-b from-amber-300 to-amber-600 px-5 py-2.5 text-sm font-black text-black hover:brightness-110 disabled:opacity-50"
                  >
                    {creatingProfile ? <Loader2 className="h-4 w-4 animate-spin" /> : t("publish.createMyProfile")}
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </div>
        </SectionBoundary>

        {/* Vertical picker — all nine */}
        <SectionBoundary name="publish-vertical-picker">
        <div className="mt-8">
          <h2 className="text-xs font-bold uppercase tracking-widest text-white/40">{t("publish.verticalPickerHeading")}</h2>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {PUBLISH_VERTICALS.map((v) => {
              const m = VERTICAL_META[v];
              const active = vertical === v;
              return (
                <button
                  key={v}
                  type="button"
                  onClick={() => setVertical(v)}
                  className={cn(
                    "flex flex-col items-center gap-1 rounded-2xl border px-2 py-3 transition-all",
                    active
                      ? "border-amber-400/60 bg-amber-400/[0.1] text-amber-200 shadow-[0_0_24px_rgba(251,191,36,0.15)]"
                      : "border-white/10 bg-white/[0.02] text-white/55 hover:border-white/25 hover:text-white",
                  )}
                >
                  <m.icon className="h-5 w-5" />
                  <span className="text-xs font-bold">{t(m.labelKey)}</span>
                  <span className="hidden sm:block text-[10px] opacity-60">{t(m.hintKey)}</span>
                </button>
              );
            })}
          </div>
        </div>
        </SectionBoundary>

        {/* Audio / video toggle */}
        <SectionBoundary name="publish-media-toggle">
        <div className="mt-6 grid grid-cols-2 gap-2 rounded-2xl border border-white/10 bg-white/[0.02] p-1.5">
          {([
            { v: "audio" as ContentType, label: t("publish.audioContentLabel"), icon: AudioLines, hint: t("publish.audioContentHint") },
            { v: "video" as ContentType, label: t("publish.videoContentLabel"), icon: Video, hint: t("publish.videoContentHint") },
          ]).map((o) => (
            <button
              key={o.v}
              type="button"
              onClick={() => { setContentType(o.v); setFile(null); setPrefillUrl(null); setUploadError(null); }}
              className={cn(
                "flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-bold transition-all",
                contentType === o.v
                  ? "bg-gradient-to-b from-amber-300 to-amber-500 text-black"
                  : "text-white/55 hover:text-white",
              )}
            >
              <o.icon className="h-4 w-4" />
              <span>{o.label}</span>
              <span className={cn("hidden sm:inline text-[10px] font-medium", contentType === o.v ? "text-black/60" : "text-white/50")}>{o.hint}</span>
            </button>
          ))}
        </div>
        </SectionBoundary>

        {/* Drop zone / prefill */}
        <SectionBoundary name="publish-dropzone">
        <div className="mt-6">
          {prefillUrl ? (
            <div className="rounded-2xl border border-emerald-400/25 bg-emerald-400/[0.05] p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-emerald-200">{prefillLabel ?? t("publish.contentLinkedFallback")}</p>
                    <p className="mt-0.5 truncate text-xs text-white/40">{prefillUrl}</p>
                    {durationSec ? <p className="mt-1 text-xs text-white/50">{t("publish.durationLong", { duration: `${Math.floor(durationSec / 60)}:${String(durationSec % 60).padStart(2, "0")}` })}</p> : null}
                  </div>
                </div>
                {!editingId && (
                  <button aria-label={t("publish.useDifferentFile")}
                    onClick={() => { setPrefillUrl(null); setPrefillLabel(null); }}
                    className="rounded-lg border border-white/10 p-1.5 text-white/40 hover:text-white"
                    title={t("publish.useDifferentFile")}
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              {contentType === "audio"
                ? <audio controls src={mediaPreviewUrl} className="mt-3 w-full" />
                : <video controls src={mediaPreviewUrl} className="mt-3 max-h-64 w-full rounded-xl bg-black" />}
            </div>
          ) : (
            <div
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              aria-label={t("publish.dropYourLatest", { kind: contentType === "audio" ? t("publish.audioWord") : t("publish.videoWord") })}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInputRef.current?.click(); } }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => { e.preventDefault(); handleFile(e.dataTransfer.files?.[0]); }}
              className={cn(
                "cursor-pointer rounded-2xl border-2 border-dashed p-8 text-center transition-all",
                uploadError ? "border-red-500/50 bg-red-500/[0.03]" : "border-white/15 bg-white/[0.02] hover:border-amber-400/50 hover:bg-amber-400/[0.03]",
              )}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept={contentType === "audio" ? ACCEPT_AUDIO : ACCEPT_VIDEO}
                className="hidden"
                onChange={(e) => handleFile(e.target.files?.[0])}
              />
              {uploadPct !== null ? (
                <div className="mx-auto max-w-xs">
                  <Loader2 className="mx-auto h-8 w-8 animate-spin text-amber-400" />
                  <p className="mt-3 text-sm font-bold text-amber-200">{t("publish.uploadingPct", { pct: uploadPct })}</p>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/10">
                    <div className="h-full rounded-full bg-gradient-to-r from-amber-300 to-amber-600 transition-all" style={{ width: `${uploadPct}%` }} />
                  </div>
                </div>
              ) : file ? (
                <div>
                  <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-400" />
                  <p className="mt-3 text-sm font-bold truncate">{file.name}</p>
                  <p className="mt-1 text-xs text-white/40">
                    {durationSec ? t("publish.fileLine", { size: (file.size / 1024 / 1024).toFixed(1), duration: `${Math.floor(durationSec / 60)}:${String(durationSec % 60).padStart(2, "0")}` }) : t("publish.fileLineNoDuration", { size: (file.size / 1024 / 1024).toFixed(1) })}
                  </p>
                </div>
              ) : (
                <div>
                  <UploadCloud className="mx-auto h-10 w-10 text-amber-400/70" />
                  <p className="mt-3 text-base font-black">
                    {t("publish.dropYourLatest", { kind: contentType === "audio" ? t("publish.audioWord") : t("publish.videoWord") })}
                  </p>
                  <p className="mt-1 text-xs text-white/45">
                    {contentType === "audio" ? t("publish.formatsAudio") : t("publish.formatsVideo")}
                  </p>
                </div>
              )}
              {uploadError && (
                <p className="mt-3 flex items-center justify-center gap-1.5 text-xs font-bold text-red-300">
                  <AlertTriangle className="h-3.5 w-3.5" /> {uploadError}
                </p>
              )}
            </div>
          )}
        </div>
        </SectionBoundary>

        {/* Metadata */}
        <SectionBoundary name="publish-metadata">
        <div className={`mt-6 space-y-4 rounded-2xl border p-4 sm:p-5 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
          <div>
            <label className="text-xs font-bold uppercase tracking-widest text-white/40">{t("publish.titleLabel")}</label>
            <input aria-label={t("publish.titleLabel")}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={vertical === "podcast" ? t("publish.titlePlaceholderPodcast") : vertical === "film" ? t("publish.titlePlaceholderFilm") : t("publish.untitled")}
              maxLength={160}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/40 px-4 py-3 text-sm font-bold outline-none placeholder:text-white/50 focus:border-amber-400/60"
            />
          </div>
          <div>
            <label className="text-xs font-bold uppercase tracking-widest text-white/40">{t("publish.descriptionLabel")}</label>
            <textarea aria-label={t("publish.descriptionLabel")}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("publish.descriptionPlaceholder")}
              rows={3}
              maxLength={2000}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/40 px-4 py-3 text-sm outline-none placeholder:text-white/50 focus:border-amber-400/60"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {showGenre && (
              <div>
                <label className="text-xs font-bold uppercase tracking-widest text-white/40">{t("publish.genreLabel")}</label>
                <select aria-label={t("publish.genreLabel")}
                  value={genre}
                  onChange={(e) => setGenre(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/40 px-4 py-3 text-sm font-bold outline-none focus:border-amber-400/60 [&>option]:bg-black"
                >
                  <option value="">{t("publish.pickGenre")}</option>
                  {GENRES.map((g) => <option key={g} value={g}>{t(GENRE_LABEL_KEYS[g] ?? g)}</option>)}
                </select>
              </div>
            )}
            <div className={showGenre ? "" : "sm:col-span-2"}>
              <label className="text-xs font-bold uppercase tracking-widest text-white/40">{t("publish.tagsLabel")} <span className="text-white/50 normal-case">{t("publish.commaSeparated")}</span></label>
              <input aria-label={t("publish.tagsAria")}
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder={t("publish.tagsPlaceholder")}
                className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/40 px-4 py-3 text-sm outline-none placeholder:text-white/50 focus:border-amber-400/60"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {showIsrc && (
              <div>
                <label className="text-xs font-bold uppercase tracking-widest text-white/40">{t("publish.isrcLabel")} <span className="text-white/50 normal-case">{t("publish.optionalSuffix")}</span></label>
                <input aria-label={t("publish.isrcAria")}
                  value={isrc}
                  onChange={(e) => setIsrc(e.target.value)}
                  placeholder={t("distribute.us_xxx_26_00001")}
                  maxLength={32}
                  className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/40 px-4 py-3 text-sm outline-none placeholder:text-white/50 focus:border-amber-400/60"
                />
              </div>
            )}
            {isFilmTv && (
              <>
                <div>
                  <label className="text-xs font-bold uppercase tracking-widest text-white/40">{t("publish.seasonLabel")} <span className="text-white/50 normal-case">{t("publish.optionalSuffix")}</span></label>
                  <input aria-label={t("publish.seasonAria")}
                    value={season}
                    onChange={(e) => setSeason(e.target.value.replace(/[^0-9]/g, ""))}
                    placeholder="1" inputMode="numeric" maxLength={4}
                    className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/40 px-4 py-3 text-sm outline-none placeholder:text-white/50 focus:border-amber-400/60"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold uppercase tracking-widest text-white/40">{t("publish.episodeLabel")} <span className="text-white/50 normal-case">{t("publish.optionalSuffix")}</span></label>
                  <input aria-label={t("publish.episodeAria")}
                    value={episode}
                    onChange={(e) => setEpisode(e.target.value.replace(/[^0-9]/g, ""))}
                    placeholder="3" inputMode="numeric" maxLength={4}
                    className="mt-1.5 w-full rounded-xl border border-white/10 bg-black/40 px-4 py-3 text-sm outline-none placeholder:text-white/50 focus:border-amber-400/60"
                  />
                </div>
              </>
            )}
          </div>

          {/* Artwork / thumbnail */}
          <div>
            <label className="text-xs font-bold uppercase tracking-widest text-white/40">
              {contentType === "audio" ? t("publish.coverArtLabel") : t("publish.thumbnailLabel")}
            </label>
            <div className="mt-1.5 flex items-start gap-3">
              {artworkUrl ? (
                <div className="relative shrink-0">
                  <img src={artworkUrl} alt={t("publish.artworkAlt")} className="h-24 w-24 rounded-xl object-cover border border-white/10" />
                  <button aria-label={t("publish.removeLabel")}
                    onClick={() => { setArtworkUrl(null); setArtworkRef(null); }}
                    className="absolute -top-2 -right-2 rounded-full bg-black/80 border border-white/15 p-1 text-white/60 hover:text-white"
                    title={t("publish.removeLabel")}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => artInputRef.current?.click()}
                  className="flex h-24 w-24 shrink-0 flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-white/15 text-white/40 hover:border-amber-400/50 hover:text-amber-300"
                >
                  {artUploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <ImagePlus className="h-5 w-5" />}
                  <span className="text-[10px] font-bold">{t("publish.uploadLabel")}</span>
                </button>
              )}
              <input
                ref={artInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadArtwork(f); e.target.value = ""; }}
              />
              <div className="flex-1">
                <button
                  onClick={generateArtwork}
                  disabled={artGenerating || artUploading}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/30 bg-amber-400/[0.07] px-3.5 py-2.5 text-xs font-bold text-amber-300 hover:bg-amber-400/[0.14] disabled:opacity-50"
                >
                  {artGenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                  {artGenerating ? t("publish.designingLabel") : t("publish.generateArtworkButton")}
                </button>
                <p className="mt-1.5 text-[11px] text-white/40">{t("publish.artworkCostNote")}</p>
              </div>
            </div>
          </div>

          {/* #29 cover accessibility description (video/shorts only) */}
          {contentType === "video" && (
            <AltTextField
              imageUrl={artworkUrl}
              value={thumbnailAltText}
              onChange={setThumbnailAltText}
              label={t("publish.altTextLabel")}
              context={title || undefined}
            />
          )}

          {/* Pricing — streams are always free; downloads can sell */}
          {showPricing && (
            <div>
              <label className="text-xs font-bold uppercase tracking-widest text-white/40">{t("publish.downloadsLabel")}</label>
              <p className="mt-1 text-[11px] text-white/40">{t("publish.pricingNote")}</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {([
                  { v: "free" as const, label: t("publish.freeDownload") },
                  { v: "paid" as const, label: t("publish.paidDownload") },
                ]).map((o) => (
                  <button
                    key={o.v}
                    type="button"
                    onClick={() => setPriceMode(o.v)}
                    className={cn(
                      "rounded-xl border px-4 py-2.5 text-sm font-bold",
                      priceMode === o.v
                        ? "border-amber-400/60 bg-amber-400/10 text-amber-200"
                        : "border-white/10 text-white/50 hover:text-white",
                    )}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              {priceMode === "paid" && (
                <div className={`mt-2 flex items-center rounded-xl border px-3 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/80 focus-within:border-[#C9A84C]" : "border-white/10 bg-black/40 focus-within:border-amber-400/60"}`}>
                  <DollarSign className="h-4 w-4 text-white/50" />
                  <input aria-label={t("publish.downloadsLabel")}
                    value={priceDollars}
                    onChange={(e) => setPriceDollars(e.target.value.replace(/[^0-9.]/g, ""))}
                    placeholder="1.99" inputMode="decimal"
                    className="w-full bg-transparent px-1 py-3 text-sm font-bold outline-none placeholder:text-white/50"
                  />
                </div>
              )}
            </div>
          )}
        </div>
        </SectionBoundary>

        {/* Errors */}
        {formError && (
          <div className="mt-4 flex items-start gap-2 rounded-2xl border border-red-500/30 bg-red-500/[0.06] p-4 text-sm text-red-200">
            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" /> {formError}
          </div>
        )}

        {/* Save / publish */}
        <SectionBoundary name="publish-actions">
        <div className="mt-6 grid grid-cols-2 gap-3">
          <button
            onClick={() => handleSave(false)}
            disabled={saving || !canSave}
            className="rounded-2xl border border-white/15 bg-white/[0.03] px-4 py-4 text-sm font-black hover:border-white/30 disabled:opacity-40"
          >
            {saving ? <Loader2 className="mx-auto h-5 w-5 animate-spin" /> : editingId ? t("publish.saveChanges") : t("publish.saveDraft")}
          </button>
          <button
            onClick={() => handleSave(true)}
            disabled={saving || !canSave}
            className="rounded-2xl bg-gradient-to-b from-amber-300 to-amber-600 px-4 py-4 text-sm font-black text-black hover:brightness-110 disabled:opacity-40 shadow-[0_0_32px_rgba(251,191,36,0.25)]"
          >
            {saving ? <Loader2 className="mx-auto h-5 w-5 animate-spin" /> : (
              <span className="inline-flex items-center gap-1.5"><Rocket className="h-4 w-4" /> {editingId ? t("publish.publishNow") : shortMode ? t("publish.publishShortGoLive") : t("publish.publishGoLive")}</span>
            )}
          </button>
        </div>
        </SectionBoundary>
        {editingId && (
          <button onClick={resetForm} className="mt-2 w-full text-xs font-bold text-white/40 hover:text-white">
            {t("publish.cancelEditing")}
          </button>
        )}
        {/* Success state: profile + live item + share — never a dead "done" */}
        {publishedItem && (
          <SectionBoundary name="publish-success">
          <div className="mt-4 rounded-2xl border border-emerald-400/30 bg-emerald-400/[0.06] p-4">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-emerald-300" />
              <p className="text-sm font-black text-emerald-200">
                {t("publish.successLine", { title: publishedItem.title })}
              </p>
            </div>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
              {liveItemUrl() && (
                <button
                  onClick={() => navigate(liveItemUrl()!)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-b from-amber-300 to-amber-600 px-3 py-2.5 text-xs font-black text-black hover:brightness-110"
                >
                  {publishedItem.kind === "audio" ? <AudioLines className="h-3.5 w-3.5" /> : <Video className="h-3.5 w-3.5" />}
                  {publishedItem.kind === "audio" ? t("publish.hearItLive") : t("publish.watchItLive")}
                </button>
              )}
              <button
                onClick={() => navigate(`/artist/${publishedItem.slug}`)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 px-3 py-2.5 text-xs font-bold text-white/80 hover:border-amber-400/50 hover:text-white"
              >
                <ExternalLink className="h-3.5 w-3.5" /> {t("publish.fullProfile")}
              </button>
              <button
                onClick={sharePublished}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 px-3 py-2.5 text-xs font-bold text-white/80 hover:border-amber-400/50 hover:text-white"
              >
                <Share2 className="h-3.5 w-3.5" />
                {shareState === "copied" ? t("publish.linkCopiedState") : shareState === "shared" ? t("publish.sharedState") : t("publish.shareIt")}
              </button>
            </div>
            {/* Challenge engine 2.0: enter this video into a live challenge */}
            {publishedItem.kind === "video" && (
              <div className="mt-3 rounded-xl border border-amber-400/25 bg-amber-400/[0.05] p-3">
                {enteredState === "done" ? (
                  <p className="flex items-center gap-2 text-xs font-bold text-amber-200">
                    <Trophy className="h-4 w-4 text-amber-300" />
                    {challengeTitle ? t("publish.enteredLineNamed", { challenge: challengeTitle }) : t("publish.enteredLine")}
                    <button
                      onClick={() => challengeSlug && navigate(`/challenge/${challengeSlug}`)}
                      className="underline hover:text-amber-100"
                    >{t("publish.viewChallenge")}</button>
                  </p>
                ) : (
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <p className="flex items-center gap-2 text-xs font-bold text-amber-200">
                      <Trophy className="h-4 w-4 shrink-0 text-amber-300" />
                      {t("publish.enterChallengePitch")}
                    </p>
                    <div className="flex flex-1 gap-2">
                      <select aria-label={t("publish.challengeAria")}
                        value={enterSlug}
                        onChange={(e) => { setEnterSlug(e.target.value); setEnteredState("idle"); }}
                        className="min-w-0 flex-1 rounded-lg border border-white/15 bg-black/60 px-2 py-2 text-xs text-white"
                      >
                        <option value="">{t("publish.pickChallenge")}</option>
                        {liveChallenges.map((c) => (
                          <option key={c.slug} value={c.slug}>
                            {c.title}{c.prize_pool_credits > 0 ? t("publish.challengePoolSuffix", { amount: c.prize_pool_credits.toLocaleString("en-US") }) : ""}
                          </option>
                        ))}
                      </select>
                      <button
                        onClick={() => enterPublishedVideo(enterSlug)}
                        disabled={!enterSlug || entering}
                        className="shrink-0 rounded-lg bg-gradient-to-b from-amber-300 to-amber-600 px-4 py-2 text-xs font-black text-black hover:brightness-110 disabled:opacity-40"
                      >
                        {entering ? t("publish.enteringLabel") : t("publish.enterButton")}
                      </button>
                    </div>
                  </div>
                )}
                {enteredState === "failed" && (
                  <p className="mt-1 text-[11px] text-red-300">{t("publish.entryFailedNote")}</p>
                )}
              </div>
            )}
          </div>
          </SectionBoundary>
        )}

        {/* Rank 6a: a publish is a creation too — it ends in the Get
            Paid finale (price → promote → tips), not a dead panel. */}
        {publishedItem && (
          <SectionBoundary name="publish-finale">
            <GetPaidFinale
              title={publishedItem.title}
              isOwner
              sharePath={liveItemUrl() ?? `/artist/${publishedItem.slug}`}
              manageHref="/publish"
            />
          </SectionBoundary>
        )}

        {/* My content — drafts + published */}
        <SectionBoundary name="publish-my-content">
        <div className="mt-10">
          <h2 className="text-xs font-bold uppercase tracking-widest text-white/40">{t("publish.myContentHeading")}</h2>
          {draftsLoading ? (
            <div className="mt-3 flex items-center gap-2 text-sm text-white/40"><Loader2 className="h-4 w-4 animate-spin" /> {t("publish.loadingLabel")}</div>
          ) : draftsError && drafts.length === 0 ? (
            <div className={`mt-3 rounded-2xl border p-4 text-sm flex flex-wrap items-center gap-3 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 text-[#8A7A56]" : "border-white/10 bg-black/40 text-white/50"}`}>
              <span className="flex-1">{t("publish.draftsErrorText")}</span>
              <button
                type="button"
                onClick={() => void loadDrafts()}
                className="font-semibold text-primary hover:underline shrink-0"
                data-testid="btn-retry-drafts"
              >
                {t("publish.tryAgainButton")}
              </button>
            </div>
          ) : drafts.length === 0 ? (
            <p className="mt-3 rounded-2xl border border-white/10 bg-white/[0.02] p-5 text-center text-sm text-white/40">
              {t("publish.emptyContentText")}
            </p>
          ) : (
            <>
              {draftsError && (
                <div className={`mt-3 rounded-2xl border p-4 text-sm flex flex-wrap items-center gap-3 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70 text-[#8A7A56]" : "border-white/10 bg-black/40 text-white/50"}`}>
                  <span className="flex-1">{t("publish.draftsPartialErrorText")}</span>
                  <button
                    type="button"
                    onClick={() => void loadDrafts()}
                    className="font-semibold text-primary hover:underline shrink-0"
                    data-testid="btn-retry-drafts"
                  >
                    {t("publish.tryAgainButton")}
                  </button>
                </div>
              )}
              <div className="mt-3 space-y-2">
              {drafts.map((d) => (
                <SectionBoundary key={`${d.kind}-${d.id}`} name="publish-content-row" variant="compact">
                <div className={`flex items-center gap-3 rounded-2xl border p-3 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                  {d.artwork_url
                    ? <img loading="lazy" src={d.artwork_url} alt="" className="h-12 w-12 rounded-xl object-cover border border-white/10 shrink-0" />
                    : <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white/[0.04] text-white/50">
                        {d.kind === "audio" ? <AudioLines className="h-5 w-5" /> : <Video className="h-5 w-5" />}
                      </div>}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-bold">{d.title}</p>
                    <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-white/40">
                      <span className={cn(
                        "rounded-full px-2 py-0.5 font-bold",
                        d.is_published ? "bg-emerald-400/15 text-emerald-300" : "bg-white/10 text-white/50",
                      )}>
                        {d.is_published ? t("publish.liveBadge") : t("publish.draftBadge")}
                      </span>
                      {d.kind === "audio" ? t("publish.kindAudio") : t("publish.kindVideo")}
                      {(d.season || d.episode) ? t("publish.seasonEpisode", { season: d.season ?? "?", episode: d.episode ?? "?" }) : ""}
                      {(d.download_price_cents ?? 0) > 0 ? t("publish.downloadPriceSuffix", { price: ((d.download_price_cents ?? 0) / 100).toFixed(2) }) : ""}
                    </p>
                  </div>
                  <button aria-label={t("publish.editLabel")}
                    onClick={() => startEdit(d)}
                    className="rounded-xl border border-white/10 p-2 text-white/50 hover:text-white hover:border-amber-400/40"
                    title={t("publish.editLabel")}
                  >
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button aria-label={t("publish.deleteLabel")}
                    onClick={() => handleDelete(d)}
                    className="rounded-xl border border-white/10 p-2 text-white/50 hover:text-red-400 hover:border-red-500/30"
                    title={t("publish.deleteLabel")}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
                </SectionBoundary>
              ))}
              </div>
            </>
          )}
        </div>
        </SectionBoundary>

        <p className="mt-8 text-center text-[11px] text-white/50">
          {t("publish.footerNote")}
        </p>
      </div>
    </div>
  );
}
