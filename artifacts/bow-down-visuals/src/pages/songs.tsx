import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { Loader2, Upload, Music2, Sparkles, RefreshCw, Disc3, Check, Plus, DiscAlbum, ChevronDown, Blend, Shuffle, Clapperboard, Megaphone, Gauge, ListMusic } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { getCreditCost } from "@/lib/credit-costs";
import { Button } from "@/components/ui/button";
import { usePageTitle } from "@/hooks/use-page-title";
import { useTranslation } from "react-i18next";
import { useModalA11y } from "@/hooks/use-modal-a11y";
import { CoverSongModal, type CoverSource } from "@/components/song/CoverSongModal";
import { CoverComparePlayer } from "@/components/song/CoverComparePlayer";
import { RemixChain } from "@/components/songs/RemixChain";
import OpenVerseDesk from "@/components/songs/OpenVerseDesk";
import AlbumsSection from "./songs/albums-section";
import DjSetPrep, { DjChips, type DjAnalysis } from "./songs/dj-set-prep";
import { SongReworkPanel } from "@/components/SongReworkPanel";
import { SampleClearancePanel } from "@/components/sample-clearance/SampleClearancePanel";
import { KaraokePanel } from "@/components/player-upgrades/KaraokePanel";
import { buildSchedulerHref, songAnnounceCaption, trackPageUrl } from "@/lib/scheduler-handoff";
import { SongCredits } from "@/components/SongCredits";
import type { PublicSongCredits } from "@/lib/song-credits";
import { SectionBoundary } from "@/components/SectionBoundary";

interface SongRecord {
  id: string;
  title: string;
  audio_url: string;
  source: string;
  parent_song_id: string | null;
  artist_vault_id: string | null;
  created_at: string;
  /* Stack-200 N1: canonical credits attached by GET /api/songs — the
     same list every other surface renders (lib/song-credits). */
  credits?: PublicSongCredits | null;
}

interface VaultLite {
  id: string;
  artist_name: string;
  voice_id: string | null;
}

interface AlbumLite {
  id: string;
  title: string;
  status: string;
  track_count: number;
}

type LibraryTab = "songs" | "albums" | "dj";

const SOURCE_LABEL_KEYS: Record<string, string> = {
  upload: "songs.sourceUpload",
  generated: "songs.sourceGenerated",
  remix: "songs.sourceRemix",
  "song-remix": "songs.sourceSongRemix",
  "section-replace": "songs.sourceSectionReplace",
  cover: "songs.sourceCover",
  mashup: "songs.sourceMashup",
};

export default function SongsPage() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  usePageTitle(t("songs.pageTitle"), t("songs.pageDescription"));
  const { getAccessToken } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const [songs, setSongs] = useState<SongRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [title, setTitle] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [vaults, setVaults] = useState<VaultLite[]>([]);
  const [remixTarget, setRemixTarget] = useState<string | null>(null);
  const [remixVault, setRemixVault] = useState("");
  const [remixing, setRemixing] = useState(false);
  const [midiBusyId, setMidiBusyId] = useState<string | null>(null);

  /* Cover Song (Suno Cover parity) — "Make a cover" per card, covers listed
     under their original via parent_song_id, A/B compare overlay. */
  const [coverSource, setCoverSource] = useState<CoverSource | null>(null);
  const [coversById, setCoversById] = useState<Record<string, SongRecord[]>>({});
  const [coversOpen, setCoversOpen] = useState<string | null>(null);
  const [coversLoading, setCoversLoading] = useState<string | null>(null);
  const [coversError, setCoversError] = useState<string | null>(null);
  const [comparePair, setComparePair] = useState<{ original: SongRecord; cover: SongRecord } | null>(null);
  const compareRef = useModalA11y<HTMLDivElement>(!!comparePair, () => setComparePair(null));

  async function loadCovers(songId: string) {
    setCoversLoading(songId);
    try {
      const res = await fetch(`/api/song-cover/covers/${songId}`, { headers: await authHeaders() });
      if (!res.ok) throw new Error();
      const data = (await res.json()) as { covers?: SongRecord[] };
      setCoversById((m) => ({ ...m, [songId]: data.covers ?? [] }));
      setCoversError((e) => (e === songId ? null : e));
    } catch {
      /* A failed load is NOT "no covers yet" — the error row below renders
         instead of inviting a duplicate first cover. */
      setCoversError(songId);
    } finally {
      setCoversLoading(null);
    }
  }

  function toggleCovers(song: SongRecord) {
    if (coversOpen === song.id) { setCoversOpen(null); return; }
    setCoversOpen(song.id);
    if (!coversById[song.id]) void loadCovers(song.id);
  }

  /* Song Mashup (Suno parity) — "Mashups using this" reverse lookup. */
  const [mashupsById, setMashupsById] = useState<Record<string, SongRecord[]>>({});
  const [mashupsOpen, setMashupsOpen] = useState<string | null>(null);
  const [mashupsLoading, setMashupsLoading] = useState<string | null>(null);
  const [mashupsError, setMashupsError] = useState<string | null>(null);

  async function loadMashupsUsing(songId: string) {
    setMashupsLoading(songId);
    try {
      const res = await fetch(`/api/mashup/using/${songId}`, { headers: await authHeaders() });
      if (!res.ok) throw new Error();
      const data = (await res.json()) as { mashups?: SongRecord[] };
      setMashupsById((m) => ({ ...m, [songId]: data.mashups ?? [] }));
      setMashupsError((e) => (e === songId ? null : e));
    } catch {
      /* A failed load is NOT "no mashups yet" — the error row below
         renders instead of the empty copy. */
      setMashupsError(songId);
    } finally {
      setMashupsLoading(null);
    }
  }

  function toggleMashups(song: SongRecord) {
    if (mashupsOpen === song.id) { setMashupsOpen(null); return; }
    setMashupsOpen(song.id);
    if (!mashupsById[song.id]) void loadMashupsUsing(song.id);
  }

  function handleCoverCreated(cover: { parent_song_id: string | null }) {
    void loadSongs();
    const pid = cover.parent_song_id;
    if (pid) {
      setCoversById((m) => { const n = { ...m }; delete n[pid]; return n; });
      setCoversOpen(pid);
      void loadCovers(pid);
    }
  }
  /* Suno-parity rework (Remix / Replace Section) — expands inline per card. */
  const [reworkTarget, setReworkTarget] = useState<string | null>(null);
  /* Deep-link highlight: /songs?song=<id>[&addToAlbum=1] from rework results. */
  const [highlightSong, setHighlightSong] = useState<string | null>(null);
  const [tab, setTab] = useState<LibraryTab>("songs");
  // "Add to album" picker
  const [addToAlbumSong, setAddToAlbumSong] = useState<SongRecord | null>(null);
  const addToAlbumRef = useModalA11y<HTMLDivElement>(!!addToAlbumSong, () => setAddToAlbumSong(null));
  const [albumsLite, setAlbumsLite] = useState<AlbumLite[]>([]);
  const [albumsLoading, setAlbumsLoading] = useState(false);
  const [addingToAlbum, setAddingToAlbum] = useState<string | null>(null);
  const [albumActionError, setAlbumActionError] = useState<string | null>(null);

  const authHeaders = useCallback(async (): Promise<HeadersInit> => {
    const token = await getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }, [getAccessToken]);

  const loadSongs = useCallback(async () => {
    try {
      const res = await fetch("/api/songs", { headers: await authHeaders() });
      const data = (await res.json()) as { songs?: SongRecord[]; error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("songs.errorLoadSongs")));
      setSongs(data.songs ?? []);
    } catch (e) {
      setError(plainErrorText(e, t("songs.errorLoadSongs")));
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  /* DJ Set-Prep: per-song BPM/key/Camelot chips on the cards. The full
     crate builder lives in the DJ Sets tab; here a card shows the read
     if it exists and offers the (free) analysis if it doesn't. */
  const [djAnalysisById, setDjAnalysisById] = useState<Record<string, DjAnalysis | null>>({});
  const [djAnalyzing, setDjAnalyzing] = useState<string | null>(null);

  const loadDjAnalysis = useCallback(async () => {
    try {
      const res = await fetch("/api/dj/library", { headers: await authHeaders() });
      if (!res.ok) return;
      const data = (await res.json()) as { tracks?: Array<{ id: string; analysis: DjAnalysis | null }> };
      const map: Record<string, DjAnalysis | null> = {};
      for (const tr of data.tracks ?? []) map[tr.id] = tr.analysis;
      setDjAnalysisById(map);
    } catch {
      /* chips are a shortcut — the DJ Sets tab is the full surface */
    }
  }, [authHeaders]);

  useEffect(() => {
    void loadDjAnalysis();
  }, [loadDjAnalysis]);

  async function analyzeSongForDj(songId: string) {
    setDjAnalyzing(songId);
    try {
      const res = await fetch("/api/dj/analyze", {
        method: "POST",
        headers: { ...(await authHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({ songIds: [songId] }),
      });
      const data = (await res.json()) as {
        results?: Array<{ status: string; analysis?: DjAnalysis; error?: string }>;
      };
      const r = (data.results ?? [])[0];
      if (res.ok && r?.analysis) {
        setDjAnalysisById((m) => ({ ...m, [songId]: r.analysis! }));
      } else if (res.ok && r?.status === "failed") {
        setError(apiErrorMessage(r, t("djSets.errorAnalyze")));
      }
    } catch {
      setError(t("djSets.errorAnalyze"));
    } finally {
      setDjAnalyzing(null);
    }
  }

  const loadVaults = useCallback(async () => {
    try {
      const res = await fetch("/api/artist-vaults", { headers: await authHeaders() });
      const data = (await res.json()) as { vaults?: VaultLite[] };
      if (res.ok) setVaults((data.vaults ?? []).filter((v) => v.voice_id));
    } catch {
      /* vaults are optional here */
    }
  }, [authHeaders]);

  useEffect(() => {
    void loadSongs();
    void loadVaults();
  }, [loadSongs, loadVaults]);

  /* Deep-link: highlight a song card and optionally open the album picker
     (used by the Remix/Replace result handoff: /songs?song=<id>&addToAlbum=1). */
  useEffect(() => {
    if (loading || songs.length === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const q = new URLSearchParams(window.location.search);
      const songId = q.get("song");
      if (!songId || !songs.some((s) => s.id === songId)) return;
      setHighlightSong(songId);
      if (q.get("addToAlbum") === "1") {
        const target = songs.find((s) => s.id === songId);
        if (target) void openAddToAlbum(target);
      }
      timer = setTimeout(() => {
        document.getElementById(`song-card-${songId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 150);
      q.delete("song");
      q.delete("addToAlbum");
      const next = q.toString();
      window.history.replaceState(null, "", `${window.location.pathname}${next ? `?${next}` : ""}`);
    } catch { /* malformed URL — ignore */ }
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, songs]);

  async function handleUpload(file: File) {
    if (file.size > 25 * 1024 * 1024) {
      setError(t("songs.errorTooLarge", { defaultValue: "That song is over 25 MB — pick a smaller file." }));
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("song", file);
      if (title.trim()) form.append("title", title.trim());
      const res = await fetch("/api/songs/upload", {
        method: "POST",
        headers: await authHeaders(),
        body: form,
      });
      const data = (await res.json()) as { song?: SongRecord; error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("songs.errorUploadFailed")));
      setTitle("");
      await loadSongs();
    } catch (e) {
      setError(plainErrorText(e, t("songs.errorUploadFailed")));
    } finally {
      setUploading(false);
    }
  }

  async function handleRemix() {
    if (!remixTarget || !remixVault) return;
    setRemixing(true);
    setError(null);
    try {
      /* A4-13: paid call (300 VB) — rides the CreditConfirm dialog.
         The registry key is the :id route, which getCreditCost cannot
         match against a real URL, so the registry price rides as
         overrideCost (the :id-route pattern, cf. artist-vault). */
      const remixPrice = getCreditCost("/api/songs/:id/remix");
      const res = await confirmedFetch(`/api/songs/${remixTarget}/remix`, {
        method: "POST",
        headers: { ...(await authHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({ artistVaultId: remixVault }),
        overrideCost: remixPrice?.cost,
        overrideFeature: remixPrice?.feature,
      });
      if (!res) return; // user cancelled the credit confirmation
      const data = (await res.json()) as { song?: SongRecord; error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("songs.errorRemixFailed")));
      setRemixTarget(null);
      setRemixVault("");
      await loadSongs();
    } catch (e) {
      setError(plainErrorText(e, t("songs.errorRemixFailed")));
    } finally {
      setRemixing(false);
    }
  }

  /* Melody MIDI export — the server analyzes the song's own audio and
     returns a real .mid. Free (the song is the creator's own data);
     a song with no hearable melody answers honestly via `error`. */
  async function exportMidi(song: SongRecord) {
    if (midiBusyId) return;
    setMidiBusyId(song.id);
    setError(null);
    try {
      const res = await fetch(`/api/songs/${song.id}/midi`, { headers: await authHeaders() });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(apiErrorMessage(data, t("songs.couldn_t_export_that_song_s_melody_as_midi")));
      }
      const blob = await res.blob();
      const disposition = res.headers.get("content-disposition") ?? "";
      const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? "melody.mid";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(plainErrorText(e, t("songs.couldn_t_export_that_song_s_melody_as_midi")));
    } finally {
      setMidiBusyId(null);
    }
  }

  async function openAddToAlbum(song: SongRecord) {
    setAddToAlbumSong(song);
    setAlbumActionError(null);
    setAlbumsLoading(true);
    try {
      const res = await fetch("/api/albums", { headers: await authHeaders() });
      const data = (await res.json()) as { albums?: AlbumLite[]; error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("songs.errorLoadSongs")));
      setAlbumsLite((data.albums ?? []).filter((a) => a.status === "draft"));
    } catch (e) {
      setAlbumActionError(plainErrorText(e, t("mashup.albumLoadFailed")));
    } finally {
      setAlbumsLoading(false);
    }
  }

  async function handleAddToAlbum(albumId: string) {
    if (!addToAlbumSong) return;
    setAddingToAlbum(albumId);
    setAlbumActionError(null);
    try {
      // Load current tracklist, append the song, save the new order.
      const detailRes = await fetch(`/api/albums/${albumId}`, { headers: await authHeaders() });
      const detail = (await detailRes.json()) as {
        album?: { tracks?: { song_id: string }[] };
        error?: string;
      };
      if (!detailRes.ok || !detail.album) throw new Error(apiErrorMessage(detail, t("albumsSection.loadAlbumFailed")));
      const current = (detail.album.tracks ?? []).map((tr) => tr.song_id);
      if (current.includes(addToAlbumSong.id)) {
        setAddToAlbumSong(null);
        return; // already in the album
      }
      const res = await fetch(`/api/albums/${albumId}`, {
        method: "PATCH",
        headers: { ...(await authHeaders()), "Content-Type": "application/json" },
        body: JSON.stringify({ song_ids: [...current, addToAlbumSong.id] }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("songs.could_not_add_song_to_album")));
      setAddToAlbumSong(null);
    } catch (e) {
      setAlbumActionError(plainErrorText(e, t("songs.could_not_add_song_to_album")));
    } finally {
      setAddingToAlbum(null);
    }
  }

  return (
    <div className="min-h-screen bg-black text-white px-4 py-8 max-w-3xl mx-auto">
      <SectionBoundary name="songs-header">
        <div className="flex items-center gap-3 mb-1">
          <Music2 className="h-6 w-6 text-primary" />
          <h1 className="text-2xl font-bold">{t("songs.title")}</h1>
        </div>
        <p className="text-sm text-white/50 mb-6">
          {t("songs.intro")}
        </p>
      </SectionBoundary>

      {/* Open Verse (#176) docks on the song's own surface — a song here
          can open a verse slot, and verses for other creators' songs are
          submitted from the same desk. No standalone page. */}
      <SectionBoundary name="songs-open-verse">
        <div className="mb-6">
          <OpenVerseDesk />
        </div>
      </SectionBoundary>

      {/* Library tabs: songs | albums | DJ sets (Album/EP Builder and the
          DJ Set-Prep Pack dock here — no new sidebar items) */}
      <div className="flex gap-2 mb-6">
        {(["songs", "albums", "dj"] as const).map((v) => (
          <button
            key={v}
            onClick={() => setTab(v)}
            className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-bold transition ${
              tab === v
                ? "bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black"
                : "border border-white/15 text-white/60 hover:text-white hover:border-white/30"
            }`}
          >
            {v === "albums" && <Disc3 className="h-4 w-4" />}
            {v === "dj" && <ListMusic className="h-4 w-4" />}
            {v === "songs" ? t("songs.title") : v === "albums" ? t("songs.albums") : t("djSets.tab")}
          </button>
        ))}
      </div>

      {tab === "albums" ? (
        <SectionBoundary key="albums" name="songs-tab-albums">
          <AlbumsSection songs={songs} authHeaders={authHeaders} />
        </SectionBoundary>
      ) : tab === "dj" ? (
        <SectionBoundary key="dj" name="songs-tab-dj">
          <DjSetPrep authHeaders={authHeaders} />
        </SectionBoundary>
      ) : (
      <SectionBoundary key="songs" name="songs-tab-songs">
      <>
      {/* Upload */}
      <SectionBoundary name="songs-upload">
      <div className={`rounded-xl border p-4 mb-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
        <p className="text-xs text-white/50 uppercase tracking-wider font-semibold mb-3">
          {t("songs.uploadTitle")}
        </p>
        <div className="flex flex-wrap gap-2">
          <input aria-label={t("songs.titlePlaceholder")}
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t("songs.titlePlaceholder")}
            disabled={uploading}
            className="flex-1 min-w-[160px] rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-sm text-white placeholder:text-white/50 outline-none focus:border-white/25"
          />
          <label
            className={`inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2 text-sm font-semibold text-white/80 hover:text-white hover:bg-white/[0.08] transition-colors cursor-pointer ${uploading ? "opacity-50 pointer-events-none" : ""}`}
          >
            {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {uploading ? t("songs.uploadingLabel") : t("songs.chooseFileButton")}
            <input
              type="file"
              accept="audio/*"
              className="hidden"
              disabled={uploading}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleUpload(f);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      </div>
      </SectionBoundary>

      {error && <p role="alert" className="text-sm text-red-400 mb-4">{error}</p>}

      {/* Library */}
      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-white/50" />
        </div>
      ) : songs.length === 0 ? (
        <p className="text-sm text-white/50 py-12 text-center">
          {t("songs.emptyLibrary")}
        </p>
      ) : (
        <div className="space-y-3">
          {songs.map((s) => (
            <SectionBoundary key={s.id} name="songs-song-card" variant="compact">
            <div
              id={`song-card-${s.id}`}
              className={`rounded-xl border p-4 transition-shadow ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"} ${
                highlightSong === s.id
                  ? "border-primary/60 shadow-[0_0_28px_-8px_hsl(45_95%_50%/0.7)]"
                  : ""
              }`}
            >
              <div className="flex items-center justify-between gap-3 mb-2">
                <p className="text-sm font-bold truncate min-w-0 flex-1">{s.title}</p>
                <span className="text-[11px] uppercase tracking-wider text-white/50 border border-white/10 rounded-full px-2 py-0.5 shrink-0">
                  {t(SOURCE_LABEL_KEYS[s.source] ?? s.source)}
                </span>
              </div>
              <audio controls src={s.audio_url} className="w-full h-8" />
              {/* Credits that follow the song (Stack-200 N1): rendered
                  FROM the canonical credits the API attaches — never
                  re-entered here. Tap a credit → that creator. */}
              <SongCredits credits={s.credits} ownerHint compact />
              {/* Karaoke Mode (N9): in-player sing-along on this song. */}
              <KaraokePanel songId={s.id} audioUrl={s.audio_url} title={s.title} isLight={isLight} />
              {/* DJ read: BPM · key · Camelot chips, or the free analysis. */}
              <div className="mt-2">
                {djAnalysisById[s.id] ? (
                  <DjChips analysis={djAnalysisById[s.id]!} />
                ) : (
                  <button
                    type="button"
                    onClick={() => void analyzeSongForDj(s.id)}
                    disabled={djAnalyzing === s.id}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-white/50 hover:text-primary transition-colors disabled:opacity-50"
                  >
                    {djAnalyzing === s.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Gauge className="h-3.5 w-3.5" />
                    )}
                    {djAnalyzing === s.id ? t("djSets.analyzing") : t("djSets.analyze")}
                  </button>
                )}
              </div>
              {/* Sample Clearance Lane (Stack-200 N2): declare samples on
                  this track, plain-words risk flags, cleared-loop offers. */}
              <SampleClearancePanel songId={s.id} getAccessToken={getAccessToken} isLight={isLight} />
              <div className="mt-2 flex items-center gap-2">
                {remixTarget === s.id ? (
                  <>
                    <select aria-label={t("songs.remix_source_vault")}
                      value={remixVault}
                      onChange={(e) => setRemixVault(e.target.value)}
                      disabled={remixing}
                      className="flex-1 rounded-xl bg-black/40 border border-white/10 px-3 py-2 text-sm text-white outline-none focus:border-white/25"
                    >
                      <option value="">{t("songs.singItAs")}</option>
                      {vaults.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.artist_name}
                        </option>
                      ))}
                    </select>
                    <Button
                      size="sm"
                      onClick={() => { void handleRemix(); }}
                      disabled={remixing || !remixVault}
                      className="rounded-xl"
                    >
                      {remixing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                      {t("songs.remixButton")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => { setRemixTarget(null); setRemixVault(""); }}
                      disabled={remixing}
                    >
                      {t("songs.cancelButton")}
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setRemixTarget(s.id)}
                      className="rounded-xl border-white/15 text-white/80"
                    >
                      <RefreshCw className="h-4 w-4 mr-1" />
                      {t("songs.remixWithVoice")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setCoverSource({ songId: s.id, title: s.title, audioUrl: s.audio_url })}
                      className="rounded-xl border-primary/40 text-primary"
                      title={t("songs.make_a_cover_of_this_song_in_a_new_style")}
                    >
                      <DiscAlbum className="h-4 w-4 mr-1" />
                      {t("coverSongModal.make_a_cover")}
                    </Button>
                    <Link
                      href={`/video-editor?tab=export&canvas=1&canvasAudio=${encodeURIComponent(s.audio_url)}&canvasTitle=${encodeURIComponent(s.title)}`}
                      title={t("songs.turn_this_song_s_cover_art_into_an_8_second")}
                      className="inline-flex items-center justify-center gap-1 rounded-xl border border-primary/40 px-3 py-2 text-sm font-medium text-primary hover:bg-primary/10 transition"
                    >
                      <Clapperboard className="h-4 w-4 mr-1" />
                      {t("songs.make_a_canvas")}
                    </Link>
                    <Link
                      href={buildSchedulerHref({
                        caption: songAnnounceCaption({
                          title: s.title,
                          trackUrl: trackPageUrl(window.location.origin, s.id),
                        }),
                      })}
                      title={t("songs.schedule_an_announcement_post_its_link_to")}
                      className="inline-flex items-center justify-center gap-1 rounded-xl border border-white/15 px-3 py-2 text-sm font-medium text-white/80 hover:bg-white/5 transition"
                    >
                      <Megaphone className="h-4 w-4 mr-1" />
                      {t("songs.announce")}
                    </Link>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void openAddToAlbum(s)}
                      className="rounded-xl border-white/15 text-white/80"
                      title={t("songs.add_to_an_album_or_ep")}
                    >
                      <Disc3 className="h-4 w-4 mr-1" />
                      {t("mashup.albumAdd")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => { void exportMidi(s); }}
                      disabled={midiBusyId === s.id}
                      className="rounded-xl border-white/15 text-white/80"
                      title={t("songs.export_this_song_s_melody_as_a_midi_file")}
                    >
                      {midiBusyId === s.id ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Music2 className="h-4 w-4 mr-1" />}
                      {t("humToSong.exportMidiBtn")}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setReworkTarget(reworkTarget === s.id ? null : s.id)}
                      aria-expanded={reworkTarget === s.id}
                      className="rounded-xl border-primary/40 text-primary"
                      title={t("songs.remix_the_arrangement_or_replace_one_section")}
                    >
                      <Shuffle className="h-4 w-4 mr-1" />
                      {t("songs.rework")}
                    </Button>
                    <Link href={`/make-song?tab=mashup&songA=${s.id}`}>
                      <Button
                        size="sm"
                        variant="outline"
                        className="rounded-xl border-primary/40 text-primary"
                        title={t("songs.mashupWith")}
                      >
                        <Blend className="h-4 w-4 mr-1" />
                        {t("songs.mashupWith")}
                      </Button>
                    </Link>
                    <Link href={`/label-pitch?mode=playlists&song=${encodeURIComponent(s.title)}`}>
                      <Button
                        size="sm"
                        variant="outline"
                        className="rounded-xl border-primary/40 text-primary"
                        title={t("songs.pitchForSync")}
                      >
                        <Clapperboard className="h-4 w-4 mr-1" />
                        {t("songs.pitchForSync")}
                      </Button>
                    </Link>
                  </>
                )}
              </div>
              {/* Suno-parity rework: remix + replace-section, inline per card. */}
              {reworkTarget === s.id && (
                <SongReworkPanel
                  compact
                  source={{ songId: s.id, audioUrl: s.audio_url, title: s.title }}
                />
              )}
              {remixTarget === s.id && remixing && (
                <p className="mt-2 text-xs text-white/50 flex items-center gap-2">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  {t("songs.remixingStatus")}
                </p>
              )}
              {remixTarget === s.id && vaults.length === 0 && (
                <p className="mt-2 text-xs text-white/50">
                  {t("songs.noLockedVoice")}
                </p>
              )}
              {/* Covers of this song — reverse lookup via parent_song_id. */}
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => toggleCovers(s)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-white/50 hover:text-primary transition-colors"
                >
                  <ChevronDown className={`h-3.5 w-3.5 transition-transform ${coversOpen === s.id ? "rotate-180" : ""}`} />
                  {coversOpen === s.id ? t("songs.hide_covers") : t("songs.covers")}
                  {(coversById[s.id] ?? []).length > 0 && (
                    <span className="text-primary">({(coversById[s.id] ?? []).length})</span>
                  )}
                </button>
                {coversOpen === s.id && (
                  <div className="mt-2 space-y-2">
                    {coversLoading === s.id ? (
                      <p className="text-xs text-white/50 flex items-center gap-2">
                        <Loader2 className="h-3 w-3 animate-spin" /> {t("songs.loading_covers")}
                      </p>
                    ) : coversError === s.id ? (
                      <p className="text-xs text-white/50 flex flex-wrap items-center gap-2">
                        <span>{t("songs.coversLoadError", { defaultValue: "Couldn't load covers for this song — your covers are safe, this just couldn't reach them." })}</span>
                        <button
                          type="button"
                          onClick={() => void loadCovers(s.id)}
                          className="font-semibold text-primary hover:underline"
                          data-testid={`btn-retry-covers-${s.id}`}
                        >
                          {t("songs.retryLoad", { defaultValue: "Try again" })}
                        </button>
                      </p>
                    ) : (coversById[s.id] ?? []).length === 0 ? (
                      <p className="text-xs text-white/50">
                        {t("songs.no_covers_yet_hit_make_a_cover_to_create")}
                      </p>
                    ) : (
                      (coversById[s.id] ?? []).map((c) => (
                        <div key={c.id} className="rounded-lg bg-black/40 border border-white/10 p-2.5">
                          <div className="flex items-center justify-between gap-2 mb-1.5">
                            <p className="min-w-0 text-xs font-semibold text-white truncate">{c.title}</p>
                            <button
                              type="button"
                              onClick={() => setComparePair({ original: s, cover: c })}
                              className="text-[11px] font-bold text-primary hover:underline shrink-0"
                            >
                              {t("coverSongModal.compare_a_b")}
                            </button>
                          </div>
                          <audio controls src={c.audio_url} className="w-full h-7" />
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
              {/* Wave 9A — Remix Chain: version bookkeeping + A/B compare + promote to master.
                  Free organizational layer on top of remix/rework/covers (docked per song card). */}
              <RemixChain songId={s.id} songTitle={s.title} songAudioUrl={s.audio_url} />
              {/* Mashups using this song — reverse lookup via mashup_sources. */}
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => toggleMashups(s)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-white/50 hover:text-primary transition-colors"
                >
                  <ChevronDown className={`h-3.5 w-3.5 transition-transform ${mashupsOpen === s.id ? "rotate-180" : ""}`} />
                  {t("songs.mashupsUsingThis")}
                  {(mashupsById[s.id] ?? []).length > 0 && (
                    <span className="text-primary">({(mashupsById[s.id] ?? []).length})</span>
                  )}
                </button>
                {mashupsOpen === s.id && (
                  <div className="mt-2 space-y-2">
                    {mashupsLoading === s.id ? (
                      <p className="text-xs text-white/50 flex items-center gap-2">
                        <Loader2 className="h-3 w-3 animate-spin" /> {t("songs.loading_mashups")}
                      </p>
                    ) : mashupsError === s.id ? (
                      <p className="text-xs text-white/50 flex flex-wrap items-center gap-2">
                        <span>{t("songs.mashupsLoadError", { defaultValue: "Couldn't load mashups for this song — this just couldn't reach them." })}</span>
                        <button
                          type="button"
                          onClick={() => void loadMashupsUsing(s.id)}
                          className="font-semibold text-primary hover:underline"
                          data-testid={`btn-retry-mashups-${s.id}`}
                        >
                          {t("songs.retryLoad", { defaultValue: "Try again" })}
                        </button>
                      </p>
                    ) : (mashupsById[s.id] ?? []).length === 0 ? (
                      <p className="text-xs text-white/50">
                        {t("songs.mashupsUsingThisEmpty")}
                      </p>
                    ) : (
                      (mashupsById[s.id] ?? []).map((mu) => (
                        <div key={mu.id} className="rounded-lg bg-black/40 border border-primary/20 p-2.5">
                          <div className="flex items-center justify-between gap-2 mb-1.5">
                            <p className="min-w-0 text-xs font-semibold text-white truncate">{mu.title}</p>
                            <Link href={`/make-song?tab=mashup&songA=${mu.id}`}>
                              <span className="text-[11px] font-bold text-primary hover:underline shrink-0 cursor-pointer">
                                {t("songs.mashupWith")}
                              </span>
                            </Link>
                          </div>
                          <audio controls src={mu.audio_url} className="w-full h-7" />
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
            </SectionBoundary>
          ))}
        </div>
      )}
      </>
      </SectionBoundary>
      )}

      {/* "Add to album" picker modal */}
      {addToAlbumSong && (
        <div ref={addToAlbumRef} tabIndex={-1} role="dialog" aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setAddToAlbumSong(null)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-[#c9a84c]/30 bg-[#0a0a0a] p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-sm font-bold mb-1">{t("mashup.albumAdd")}</p>
            <p className="text-xs text-white/50 mb-4 truncate">“{addToAlbumSong.title}”</p>
            {albumsLoading ? (
              <div className="flex justify-center py-6">
                <Loader2 className="h-5 w-5 animate-spin text-white/50" />
              </div>
            ) : albumsLite.length === 0 ? (
              <p className="text-xs text-white/50 py-4 text-center">
                {t("songs.no_draft_albums_yet_create_one_on_the")}
              </p>
            ) : (
              <div className="space-y-1.5 max-h-64 overflow-y-auto">
                {albumsLite.map((a) => (
                  <button
                    key={a.id}
                    onClick={() => void handleAddToAlbum(a.id)}
                    disabled={addingToAlbum === a.id}
                    className="w-full flex items-center gap-2 rounded-xl border border-white/10 px-3 py-2.5 text-sm text-left text-white/80 hover:border-[#c9a84c]/40 hover:text-white transition disabled:opacity-50"
                  >
                    {addingToAlbum === a.id ? (
                      <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                    ) : (
                      <Plus className="h-4 w-4 shrink-0 text-[#e8c86a]" />
                    )}
                    <span className="truncate flex-1 min-w-0">{a.title}</span>
                    <span className="text-[10px] text-white/50 shrink-0">{a.track_count} {t("command.content_tracks")}</span>
                  </button>
                ))}
              </div>
            )}
            {albumActionError && <p className="text-xs text-red-400 mt-3">{albumActionError}</p>}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setAddToAlbumSong(null)}
              className="mt-4 w-full rounded-xl text-white/60"
            >
              <Check className="h-4 w-4 mr-1" /> {t("harmony.done")}
            </Button>
          </div>
        </div>
      )}
      {/* Cover Song modal (Suno Cover parity) */}
      <CoverSongModal
        open={!!coverSource}
        onClose={() => setCoverSource(null)}
        source={coverSource}
        onCoverCreated={(cover) => handleCoverCreated(cover)}
      />

      {/* A/B compare overlay */}
      {comparePair && (
        <div ref={compareRef} tabIndex={-1} role="dialog" aria-modal="true"
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={() => setComparePair(null)}
        >
          <div className="w-full sm:max-w-xl" onClick={(e) => e.stopPropagation()}>
            <CoverComparePlayer
              original={{ title: comparePair.original.title, audioUrl: comparePair.original.audio_url }}
              cover={{ title: comparePair.cover.title, audioUrl: comparePair.cover.audio_url }}
            />
            <button
              type="button"
              onClick={() => setComparePair(null)}
              className="mt-3 w-full rounded-xl border border-white/15 py-2.5 text-sm font-semibold text-white/70 hover:text-white hover:bg-white/5 transition-colors"
            >
              {t("common.close")}
            </button>
          </div>
        </div>
      )}
    </div>

  );
}