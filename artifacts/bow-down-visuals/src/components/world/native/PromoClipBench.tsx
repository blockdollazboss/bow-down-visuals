/**
 * PromoClipBench — the Promo Clip generator's native bench
 * in the Promote Room (Stack-50 world-tools, census item 4),
 * stacked under the Promote Desk with the room's other desks.
 *
 * The /promo-clip page's own flow on its own rails
 * (lib/world/promo-clip-bench.ts): both of the page's modes —
 * from a project (its lyrics, clips and artist info pulled
 * automatically, a promo type and platform picked, clips
 * chosen for the timeline) and from scratch (the campaign
 * form with the artist vault) — generating through
 * callGenerateApi over confirmedFetch, so the registry's
 * 100-Buc charge shows the page's own CreditConfirm before
 * anything is sent. The finished promo pack renders here,
 * section by section, and the plan lands in the hub project
 * as a script asset — the page's own next step, kept
 * in-World. The core never leaves the room. (The page's 2D
 * furniture — the caption-styler dock and editor handoffs —
 * has its own benches elsewhere in the palace; the bench is
 * the generator itself.)
 *
 * Copy rides the page's promo-clip.* strings throughout;
 * the desk's own title lines live under worldPromoClipBench.*.
 */
import { useEffect, useState } from "react";
import {
  ArrowLeft, Check, ChevronDown, ChevronRight, ChevronUp, Film,
  FolderOpen, Loader2, Megaphone, Search, Wand2,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useActiveArtist } from "@/contexts/ActiveArtistContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { OutOfCredits } from "@/components/OutOfCredits";
import { ArtistVaultSelector, type ArtistVault } from "@/components/ArtistVaultSelector";
import { CreatorFontPicker } from "@/components/CreatorFontPicker";
import { plainErrorText } from "@/lib/api-error";
import { callGenerateApi, type GenerateResult } from "@/lib/generate-api";
import { useHubProject } from "@/lib/hub-project";
import {
  PROMO_DEFAULT_FONT,
  PROMO_GENRES,
  PROMO_GOALS,
  PROMO_MOODS,
  PROMO_PLATFORM_IDS,
  PROMO_PLATFORMS,
  PROMO_TYPES,
  WORLD_PROMO_PATH,
  WORLD_PROMO_PROJECTS_PATH,
  WORLD_PROMO_REGISTRY_COST,
  buildProjectPromoBody,
  buildScratchPromoBody,
  extractPromoLyrics,
  filterPromoProjects,
  getPromoClips,
  parsePromoProjects,
  type PromoProject,
  type PromoScratchValues,
} from "@/lib/world/promo-clip-bench";
import { deskInputCls, useDeskAuthHeaders } from "./CreateDeskLeaf";

type Mode = "select" | "from-project" | "from-scratch";

const EMPTY_SCRATCH: PromoScratchValues = {
  artistName: "", songTitle: "", genre: "", mood: "",
  platform: "", promoGoal: "", songHook: "", specialInstructions: "",
};

export function PromoClipBench({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const { user, getAccessToken, refreshProfile } = useAuth();
  const { activeArtist } = useActiveArtist();
  const { confirmedFetch } = useConfirmedApi();
  const { addAsset } = useHubProject();
  const authHeaders = useDeskAuthHeaders();

  const [mode, setMode] = useState<Mode>("select");

  /* from-project state */
  const [projects, setProjects] = useState<PromoProject[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [projectsError, setProjectsError] = useState(false);
  const [selectedProject, setSelectedProject] = useState<PromoProject | null>(null);
  const [projectSearch, setProjectSearch] = useState("");
  const [promoType, setPromoType] = useState("");
  const [platform, setPlatform] = useState("");
  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [hookOverride, setHookOverride] = useState("");
  const [projInstructions, setProjInstructions] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [clipsOpen, setClipsOpen] = useState(true);

  /* from-scratch state */
  const [scratch, setScratch] = useState<PromoScratchValues>(EMPTY_SCRATCH);
  const [loadedVault, setLoadedVault] = useState<ArtistVault | null>(activeArtist);
  const [scratchAdvancedOpen, setScratchAdvancedOpen] = useState(false);
  const [hookError, setHookError] = useState(false);

  /* shared */
  const [promoFont, setPromoFont] = useState<string>(PROMO_DEFAULT_FONT);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const labelCls = `text-[11px] font-bold uppercase tracking-widest ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`;
  const blockCls = `rounded-2xl border p-4 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"}`;
  const chipCls = (active: boolean) =>
    `rounded-xl border px-3.5 py-2.5 text-left text-sm font-semibold transition bdv-touch-target ${
      active
        ? (isLight ? "border-[#C9A84C] bg-[#F7ECD2] shadow-[0_0_0_1px_#C9A84C,0_10px_28px_rgba(201,168,76,0.22)]" : "border-primary bg-primary/[0.16] shadow-[0_0_0_1px_rgba(212,175,55,0.55)]")
        : isLight ? "border-[#C9A84C]/30 bg-white/60 text-[#6B5B36] hover:border-[#C9A84C]/60" : "border-white/[0.08] bg-white/[0.02] text-white/50 hover:border-white/20 hover:text-white"
    }`;

  /* Load projects when entering from-project mode — the
     page's trigger and its honest error state. */
  useEffect(() => {
    if (mode === "from-project" && user && projects.length === 0 && !projectsLoading && !projectsError) {
      void loadProjects();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, user]);

  async function loadProjects() {
    setProjectsLoading(true);
    try {
      const headers = await authHeaders();
      const res = await fetch(WORLD_PROMO_PROJECTS_PATH, { headers });
      if (!res.ok) throw new Error("projects load failed");
      const parsed = parsePromoProjects(await res.json().catch(() => null));
      if (!parsed) throw new Error("projects load failed");
      setProjects(parsed);
      setProjectsError(false);
    } catch {
      /* A failed load is NOT an empty project list. */
      setProjectsError(true);
    } finally {
      setProjectsLoading(false);
    }
  }

  function resetOutput() {
    setResult(null);
    setError(null);
    setOutOfCredits(false);
  }

  function switchMode(m: Mode) {
    setMode(m);
    resetOutput();
    setSelectedProject(null);
    setPromoType("");
    setPlatform("");
    setSelectedClipIds([]);
    setHookOverride("");
    setProjInstructions("");
    setAdvancedOpen(false);
    setProjectSearch("");
    setHookError(false);
  }

  /* The finished promo plan lands in the project as a script
     asset — the page's own spine step. */
  function pushPromoPlanToProject(rawResult: string, songTitle: string) {
    try {
      addAsset({
        kind: "script",
        url: `data:text/plain;charset=utf-8,${encodeURIComponent(rawResult)}`,
        label: `Promo plan · ${songTitle || "untitled"}`,
        detail: "Promo Clip Maker",
        meta: { kind: "promo-plan", title: songTitle },
      });
    } catch {
      /* best-effort */
    }
  }

  async function runGenerate(body: Record<string, unknown>, songTitle: string) {
    setLoading(true);
    resetOutput();
    try {
      const token = await getAccessToken();
      const res = await callGenerateApi(WORLD_PROMO_PATH, body, token, confirmedFetch);
      if (!res) {
        /* Declined the confirmation — nothing sent. */
        setLoading(false);
        return;
      }
      setResult(res);
      pushPromoPlanToProject(res.rawResult, songTitle);
      if (res.creditsRemaining !== undefined) refreshProfile().catch(() => {});
    } catch (err) {
      const msg = plainErrorText(err, t("promo-clip.errorGenerationFailed"));
      if (msg === "out_of_credits") { setOutOfCredits(true); refreshProfile().catch(() => {}); }
      else setError(msg);
    } finally {
      setLoading(false);
    }
  }

  async function generateFromProject() {
    if (!selectedProject || !promoType || !platform) return;
    await runGenerate(
      buildProjectPromoBody({
        project: selectedProject,
        platform,
        promoType,
        hookOverride,
        specialInstructions: projInstructions,
        font: promoFont,
        selectedClipIds,
      }),
      selectedProject.song_title ?? "",
    );
  }

  async function generateFromScratch() {
    if (!scratch.songHook.trim()) {
      setHookError(true);
      return;
    }
    setHookError(false);
    await runGenerate(
      buildScratchPromoBody({ values: scratch, font: promoFont, artistVault: loadedVault }),
      scratch.songTitle,
    );
  }

  const filteredProjects = filterPromoProjects(projects, projectSearch);
  const projectClips = selectedProject ? getPromoClips(selectedProject) : [];
  const canGenerate = !!selectedProject && !!promoType && !!platform;
  const platformStrings = PROMO_PLATFORMS.map((p) => {
    const label = t(`promo-clip.platforms.${p.i18nKey}`);
    return p.aspect ? `${label} ${p.aspect}` : label;
  });
  const resultSections = result ? Object.entries(result.sections) : [];

  const stepHead = (n: number, label: string, done?: boolean) => (
    <p className={`mb-3 flex items-center gap-2 ${labelCls}`}>
      <span className={`flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-black ${done ? "bg-primary text-black" : isLight ? "bg-[#C9A84C]/25 text-[#7A5A12]" : "bg-white/[0.08] text-white/60"}`}>
        {done ? <Check className="h-3.5 w-3.5" /> : n}
      </span>
      {label}
    </p>
  );

  const fontPicker = (
    <CreatorFontPicker
      label={t("worldPromoClipBench.fontLabel")}
      value={promoFont}
      previewText={scratch.songTitle || scratch.songHook || selectedProject?.song_title || undefined}
      onChange={(font) => setPromoFont(font.family)}
    />
  );

  return (
    <section data-testid="world-promo-clip-bench" className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Megaphone className="h-4 w-4 text-[#d4af37]" />
        <h3 className={`text-sm font-black uppercase tracking-wider ${strong}`}>
          {t("worldPromoClipBench.title")}
        </h3>
        <span className="ml-auto text-[10px] font-black uppercase tracking-widest text-[#d4af37]">
          {t("worldPromoClipBench.costBadge", { cost: WORLD_PROMO_REGISTRY_COST })}
        </span>
      </div>
      <p className={`text-xs ${muted}`}>{t("worldPromoClipBench.subtitle")}</p>

      {mode === "select" && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button type="button" onClick={() => switchMode("from-project")}
            className={`flex flex-col items-start rounded-2xl border p-5 text-left transition bdv-touch-target ${isLight ? "border-[#C9A84C]/40 bg-white/50 hover:border-[#C9A84C]/70" : "border-white/10 bg-white/5 hover:border-primary/40"}`}>
            <FolderOpen className="mb-3 h-6 w-6 text-primary" />
            <span className={`mb-1 text-base font-black ${strong}`}>{t("promo-clip.modes.fromProject.title")}</span>
            <span className={`mb-4 text-sm leading-relaxed ${muted}`}>{t("promo-clip.modes.fromProject.desc")}</span>
            <span className="flex items-center gap-1.5 text-sm font-bold text-primary">
              {t("promo-clip.modes.fromProject.cta")} <ChevronRight className="h-4 w-4" />
            </span>
          </button>
          <button type="button" onClick={() => switchMode("from-scratch")}
            className={`flex flex-col items-start rounded-2xl border p-5 text-left transition bdv-touch-target ${isLight ? "border-[#C9A84C]/40 bg-white/50 hover:border-[#C9A84C]/70" : "border-white/10 bg-white/5 hover:border-primary/40"}`}>
            <Wand2 className="mb-3 h-6 w-6 text-primary" />
            <span className={`mb-1 text-base font-black ${strong}`}>{t("promo-clip.modes.fromScratch.title")}</span>
            <span className={`mb-4 text-sm leading-relaxed ${muted}`}>{t("promo-clip.modes.fromScratch.desc")}</span>
            <span className="flex items-center gap-1.5 text-sm font-bold text-primary">
              {t("promo-clip.modes.fromScratch.cta")} <ChevronRight className="h-4 w-4" />
            </span>
          </button>
        </div>
      )}

      {mode !== "select" && (
        <button type="button" onClick={() => switchMode("select")}
          className={`inline-flex items-center gap-1.5 self-start text-sm transition bdv-touch-target ${muted} hover:text-primary`}>
          <ArrowLeft className="h-3.5 w-3.5" /> {t("promo-clip.changeMode")}
        </button>
      )}

      {/* ═══ FROM PROJECT ═══ */}
      {mode === "from-project" && (
        <div className="flex flex-col gap-3">
          <div className={blockCls}>
            {stepHead(1, t("promo-clip.steps.selectProject"), !!selectedProject)}
            {selectedProject ? (
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary text-black">
                  <Check className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className={`truncate text-sm font-bold ${strong}`}>
                    {selectedProject.artist_name || selectedProject.title}
                    {selectedProject.song_title ? ` — ${selectedProject.song_title}` : ""}
                  </p>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                    <span className={`rounded-full px-2 py-0.5 text-[10px] ${isLight ? "bg-[#C9A84C]/15 text-[#7A5A12]" : "bg-white/[0.04] text-white/50"}`}>{selectedProject.project_type}</span>
                    {getPromoClips(selectedProject).length > 0 && (
                      <span className="rounded-full border border-blue-500/20 bg-blue-500/10 px-2 py-0.5 text-[10px] text-blue-400">
                        {t("promo-clip.clips.count", { count: getPromoClips(selectedProject).length })}
                      </span>
                    )}
                    {extractPromoLyrics(selectedProject) && (
                      <span className="rounded-full border border-green-500/20 bg-green-500/10 px-2 py-0.5 text-[10px] text-green-400">{t("promo-clip.clips.lyrics")}</span>
                    )}
                  </div>
                </div>
                <button type="button"
                  onClick={() => { setSelectedProject(null); setPromoType(""); setPlatform(""); setSelectedClipIds([]); }}
                  className={`shrink-0 rounded-lg px-2 py-1 text-xs transition bdv-touch-target ${muted} hover:text-primary`}>
                  {t("promo-clip.change")}
                </button>
              </div>
            ) : projectsLoading ? (
              <div className={`flex items-center gap-2 py-4 text-sm ${muted}`}>
                <Loader2 className="h-4 w-4 animate-spin" /> {t("promo-clip.loadingProjects")}
              </div>
            ) : projectsError ? (
              <div className="py-4 text-center" data-testid="world-promo-projects-error">
                <FolderOpen className={`mx-auto mb-3 h-8 w-8 ${muted}`} />
                <p className={`mb-1 text-sm ${strong}`}>{t("promo-clip.projectsLoadError")}</p>
                <p className={`mb-4 text-sm ${muted}`}>{t("promo-clip.projectsLoadErrorBody")}</p>
                <button type="button" onClick={() => void loadProjects()} data-testid="world-promo-retry-projects"
                  className={`rounded-full border px-4 py-2 text-sm font-semibold transition bdv-touch-target ${isLight ? "border-[#C9A84C]/50 text-[#7A5A12]" : "border-white/15 text-white/70 hover:border-white/30"}`}>
                  {t("promo-clip.retryLoad")}
                </button>
              </div>
            ) : projects.length === 0 ? (
              <p className={`py-4 text-center text-sm ${muted}`}>{t("promo-clip.noProjects")}</p>
            ) : (
              <>
                <div className="relative mb-3">
                  <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-white/50" />
                  <input aria-label={t("promo-clip.searchPlaceholder")}
                    type="text"
                    placeholder={t("promo-clip.searchPlaceholder")}
                    value={projectSearch}
                    onChange={(e) => setProjectSearch(e.target.value)}
                    className={`${deskInputCls(isLight)} pl-10`}
                  />
                </div>
                <div className="grid max-h-72 grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                  {filteredProjects.length === 0 ? (
                    <p className={`col-span-2 py-4 text-sm ${muted}`}>{t("promo-clip.noProjectsMatch")}</p>
                  ) : filteredProjects.map((p) => {
                    const clipCount = getPromoClips(p).length;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => { setSelectedProject(p); setPromoType(""); setPlatform(""); setSelectedClipIds([]); }}
                        className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition bdv-touch-target ${isLight ? "border-[#C9A84C]/30 bg-white/60 hover:border-[#C9A84C]/60" : "border-white/[0.06] hover:border-primary/40 hover:bg-primary/[0.03]"}`}
                      >
                        <div className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${isLight ? "bg-[#C9A84C]/15 text-[#7A5A12]" : "bg-white/[0.06] text-white/50"}`}>
                          <Film className="h-3.5 w-3.5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className={`truncate text-sm font-semibold ${strong}`}>{p.artist_name || p.title}</p>
                          <p className={`truncate text-xs ${muted}`}>{p.song_title || p.project_type}</p>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                            <span className={`rounded-full px-2 py-0.5 text-[10px] ${isLight ? "bg-[#C9A84C]/15 text-[#7A5A12]" : "bg-white/[0.04] text-white/50"}`}>{p.project_type}</span>
                            {clipCount > 0 && (
                              <span className="rounded-full border border-blue-500/20 bg-blue-500/10 px-2 py-0.5 text-[10px] text-blue-400">
                                {t("promo-clip.clips.count", { count: clipCount })}
                              </span>
                            )}
                            {extractPromoLyrics(p) && (
                              <span className="rounded-full border border-green-500/20 bg-green-500/10 px-2 py-0.5 text-[10px] text-green-400">{t("promo-clip.clips.lyrics")}</span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {selectedProject && (
            <div className={blockCls}>
              {stepHead(2, t("promo-clip.steps.choosePromoType"), !!promoType)}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {PROMO_TYPES.map((pt) => (
                  <button key={pt.id} type="button" onClick={() => { setPromoType(pt.id); setPlatform(""); }} className={chipCls(promoType === pt.id)}>
                    <span className="block">{t(`promo-clip.promoTypes.${pt.i18nKey}.label`)}</span>
                    <span className={`mt-0.5 block text-[10px] font-normal ${muted}`}>{t(`promo-clip.promoTypes.${pt.i18nKey}.desc`)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {selectedProject && promoType && (
            <div className={blockCls}>
              {stepHead(3, t("promo-clip.steps.choosePlatform"), !!platform)}
              <div className="flex flex-wrap gap-2">
                {PROMO_PLATFORMS.map((p) => (
                  <button key={p.id} type="button" onClick={() => setPlatform(p.id)}
                    className={`${chipCls(platform === p.id)} flex items-center gap-1.5 px-4 py-2`}>
                    {t(`promo-clip.platforms.${p.i18nKey}`)}
                    {p.aspect && <span className="text-[10px] font-normal opacity-50">{p.aspect}</span>}
                  </button>
                ))}
              </div>
            </div>
          )}

          {selectedProject && promoType && platform && projectClips.length > 0 && (
            <div className={blockCls}>
              <button type="button" aria-expanded={clipsOpen} onClick={() => setClipsOpen((v) => !v)}
                className="flex w-full items-center justify-between bdv-touch-target">
                <span className={labelCls}>{t("promo-clip.clipsSelector.title")}</span>
                {clipsOpen ? <ChevronUp className="h-4 w-4 text-white/50" /> : <ChevronDown className="h-4 w-4 text-white/50" />}
              </button>
              <p className={`mb-1 mt-1 text-xs ${muted}`}>
                {t("promo-clip.clipsSelector.available", { count: projectClips.length })} — {t("promo-clip.clipsSelector.hint")}
              </p>
              {clipsOpen && (
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {projectClips.map((clip, idx) => {
                    const clipId = clip.demoClipUrl ?? `clip-${idx}`;
                    const picked = selectedClipIds.includes(clipId);
                    return (
                      <button
                        key={clipId}
                        type="button"
                        onClick={() => setSelectedClipIds((prev) => picked ? prev.filter((id) => id !== clipId) : [...prev, clipId])}
                        className={`relative overflow-hidden rounded-xl border text-left transition bdv-touch-target ${
                          picked ? "border-primary/50 ring-1 ring-primary/20" : "border-white/[0.07] hover:border-white/20"
                        }`}
                      >
                        <div className="flex aspect-video items-center justify-center overflow-hidden bg-white/[0.03]">
                          {clip.demoClipUrl ? (
                            <video src={clip.demoClipUrl} preload="metadata" className="h-full w-full object-cover" muted playsInline />
                          ) : (
                            <Film className="h-5 w-5 text-white/50" />
                          )}
                        </div>
                        <div className="px-2.5 py-2">
                          <p className={`truncate text-[11px] ${muted}`}>
                            {clip.location || clip.action || t("promo-clip.clipsSelector.clipFallback", { n: idx + 1 })}
                          </p>
                        </div>
                        {picked && (
                          <div className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-primary">
                            <Check className="h-3 w-3 text-black" />
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {selectedProject && promoType && platform && (
            <div className={blockCls}>
              <button type="button" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((v) => !v)}
                className="flex w-full items-center justify-between bdv-touch-target">
                <span className={labelCls}>{t("promo-clip.advanced.title")}</span>
                {advancedOpen ? <ChevronUp className="h-4 w-4 text-white/50" /> : <ChevronDown className="h-4 w-4 text-white/50" />}
              </button>
              {advancedOpen && (
                <div className="mt-4 flex flex-col gap-4">
                  <label className="block">
                    <span className={`mb-1 block ${labelCls}`}>{t("promo-clip.advanced.hookOverride")}</span>
                    <span className={`mb-2 block text-xs ${muted}`}>{t("promo-clip.advanced.hookOverrideHint")}</span>
                    <textarea value={hookOverride} onChange={(e) => setHookOverride(e.target.value)}
                      placeholder={t("promo-clip.advanced.hookPlaceholder")} aria-label={t("promo-clip.advanced.hookPlaceholder")}
                      className={`${deskInputCls(isLight)} min-h-[70px] resize-none`} />
                  </label>
                  <label className="block">
                    <span className={`mb-1 block ${labelCls}`}>{t("promo-clip.advanced.specialInstructions")}</span>
                    <textarea value={projInstructions} onChange={(e) => setProjInstructions(e.target.value)}
                      placeholder={t("promo-clip.advanced.instructionsPlaceholder")} aria-label={t("promo-clip.advanced.instructionsPlaceholder")}
                      className={`${deskInputCls(isLight)} min-h-[70px] resize-none`} />
                  </label>
                </div>
              )}
              <div className="mt-4">{fontPicker}</div>
              <div className="mt-4 flex flex-col items-start gap-3 sm:flex-row sm:items-center">
                <button type="button" onClick={() => void generateFromProject()} disabled={loading || !canGenerate}
                  className="inline-flex items-center justify-center gap-2 rounded-full bg-[#d4af37] px-6 py-3 text-sm font-black text-black transition hover:scale-[1.01] disabled:cursor-not-allowed disabled:opacity-50 bdv-touch-target">
                  {loading ? <><Loader2 className="h-5 w-5 animate-spin" /> {t("promo-clip.generating")}</> : <><Megaphone className="h-5 w-5" /> {t("promo-clip.generate")}</>}
                </button>
                <p className={`text-xs ${muted}`}>{t("promo-clip.costNote")}</p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ═══ FROM SCRATCH ═══ */}
      {mode === "from-scratch" && (
        <div className="flex flex-col gap-3">
          <ArtistVaultSelector
            onLoad={(vault) => {
              if (!scratch.artistName) setScratch((s) => ({ ...s, artistName: vault.artist_name }));
              if (!scratch.genre && vault.genre) setScratch((s) => ({ ...s, genre: vault.genre ?? "" }));
              setLoadedVault(vault);
            }}
            loadedVaultId={loadedVault?.id}
          />
          <div className={blockCls}>
            {stepHead(1, t("promo-clip.steps.artistTrack"), !!scratch.artistName && !!scratch.songTitle)}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block">
                <span className={`mb-1 block ${labelCls}`}>{t("promo-clip.form.artistName")}</span>
                <input value={scratch.artistName} onChange={(e) => setScratch((s) => ({ ...s, artistName: e.target.value }))}
                  placeholder={t("promo-clip.form.artistNamePlaceholder")} aria-label={t("promo-clip.form.artistNamePlaceholder")} className={deskInputCls(isLight)} />
              </label>
              <label className="block">
                <span className={`mb-1 block ${labelCls}`}>{t("promo-clip.form.songTitle")}</span>
                <input value={scratch.songTitle} onChange={(e) => setScratch((s) => ({ ...s, songTitle: e.target.value }))}
                  placeholder={t("promo-clip.form.songTitlePlaceholder")} aria-label={t("promo-clip.form.songTitlePlaceholder")} className={deskInputCls(isLight)} />
              </label>
            </div>
          </div>
          <div className={blockCls}>
            {stepHead(2, t("promo-clip.steps.soundStyle"), !!scratch.genre && !!scratch.mood)}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block">
                <span className={`mb-1 block ${labelCls}`}>{t("promo-clip.form.genre")}</span>
                <select aria-label={t("promo-clip.form.genre")} value={scratch.genre}
                  onChange={(e) => setScratch((s) => ({ ...s, genre: e.target.value }))} className={deskInputCls(isLight)}>
                  <option value="" disabled>{t("promo-clip.form.selectGenre")}</option>
                  {PROMO_GENRES.map((g) => (
                    <option key={g.id} value={g.id}>{t(`promo-clip.genres.${g.i18nKey}`)}</option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className={`mb-1 block ${labelCls}`}>{t("promo-clip.form.mood")}</span>
                <select aria-label={t("promo-clip.form.mood")} value={scratch.mood}
                  onChange={(e) => setScratch((s) => ({ ...s, mood: e.target.value }))} className={deskInputCls(isLight)}>
                  <option value="" disabled>{t("promo-clip.form.selectMood")}</option>
                  {PROMO_MOODS.map((m) => (
                    <option key={m.id} value={m.id}>{t(`promo-clip.moods.${m.i18nKey}`)}</option>
                  ))}
                </select>
              </label>
            </div>
          </div>
          <div className={blockCls}>
            {stepHead(3, t("promo-clip.steps.campaign"), !!scratch.platform && !!scratch.promoGoal && !!scratch.songHook.trim())}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block">
                <span className={`mb-1 block ${labelCls}`}>{t("promo-clip.form.platform")}</span>
                <select aria-label={t("promo-clip.form.platform")} value={scratch.platform}
                  onChange={(e) => setScratch((s) => ({ ...s, platform: e.target.value }))} className={deskInputCls(isLight)}>
                  <option value="" disabled>{t("promo-clip.form.selectPlatform")}</option>
                  {PROMO_PLATFORMS.map((p, i) => (
                    <option key={p.id} value={PROMO_PLATFORM_IDS[i]}>{platformStrings[i]}</option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className={`mb-1 block ${labelCls}`}>{t("promo-clip.form.promoGoal")}</span>
                <select aria-label={t("promo-clip.form.promoGoal")} value={scratch.promoGoal}
                  onChange={(e) => setScratch((s) => ({ ...s, promoGoal: e.target.value }))} className={deskInputCls(isLight)}>
                  <option value="" disabled>{t("promo-clip.form.selectGoal")}</option>
                  {PROMO_GOALS.map((g) => (
                    <option key={g.id} value={g.id}>{t(`promo-clip.goals.${g.i18nKey}`)}</option>
                  ))}
                </select>
              </label>
            </div>
            <label className="mt-4 block">
              <span className={`mb-1 block ${labelCls}`}>{t("promo-clip.form.songHook")}</span>
              <textarea value={scratch.songHook}
                onChange={(e) => { setScratch((s) => ({ ...s, songHook: e.target.value })); setHookError(false); }}
                placeholder={t("promo-clip.form.songHookPlaceholder")} aria-label={t("promo-clip.form.songHookPlaceholder")}
                className={`${deskInputCls(isLight)} min-h-[110px] resize-none ${hookError ? "border-red-500/50" : ""}`} />
              {hookError && <p className="mt-1 text-xs text-red-400">{t("promo-clip.form.hookRequired")}</p>}
            </label>
            <div className="mt-4">{fontPicker}</div>
            <div className={`mt-4 overflow-hidden rounded-xl border ${isLight ? "border-[#C9A84C]/30" : "border-white/[0.06]"}`}>
              <button type="button" aria-expanded={scratchAdvancedOpen} onClick={() => setScratchAdvancedOpen((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-3 bdv-touch-target">
                <span className={labelCls}>{t("promo-clip.advanced.specialInstructions")}</span>
                {scratchAdvancedOpen ? <ChevronUp className="h-4 w-4 text-white/50" /> : <ChevronDown className="h-4 w-4 text-white/50" />}
              </button>
              {scratchAdvancedOpen && (
                <div className={`border-t px-4 pb-4 pt-3 ${isLight ? "border-[#C9A84C]/20" : "border-white/[0.05]"}`}>
                  <textarea aria-label={t("promo-clip.advanced.specialInstructions")} value={scratch.specialInstructions}
                    onChange={(e) => setScratch((s) => ({ ...s, specialInstructions: e.target.value }))}
                    placeholder={t("promo-clip.advanced.instructionsPlaceholderScratch")}
                    className={`${deskInputCls(isLight)} min-h-[70px] resize-none`} />
                </div>
              )}
            </div>
            <div className="mt-4 flex flex-col items-start gap-3 sm:flex-row sm:items-center">
              <button type="button" onClick={() => void generateFromScratch()} disabled={loading}
                className="inline-flex items-center justify-center gap-2 rounded-full bg-[#d4af37] px-6 py-3 text-sm font-black text-black transition hover:scale-[1.01] disabled:cursor-not-allowed disabled:opacity-50 bdv-touch-target">
                {loading ? <><Loader2 className="h-5 w-5 animate-spin" /> {t("promo-clip.generating")}</> : <><Megaphone className="h-5 w-5" /> {t("promo-clip.generate")}</>}
              </button>
              <p className={`text-xs ${muted}`}>{t("promo-clip.costNote")}</p>
            </div>
          </div>
        </div>
      )}

      {/* ═══ OUTPUT ═══ */}
      {outOfCredits && <OutOfCredits />}
      {error && (
        <div className="rounded-xl border border-red-500/20 bg-red-500/5 p-4">
          <p role="alert" className="text-sm font-medium text-red-400">{error}</p>
        </div>
      )}
      {result && (
        <div className="flex flex-col gap-3" data-testid="world-promo-result">
          <p className={`flex items-center gap-2 text-sm font-black uppercase tracking-wider ${strong}`}>
            <Check className="h-4 w-4 text-emerald-400" /> {t("worldPromoClipBench.resultTitle")}
          </p>
          {resultSections.length > 0 ? (
            resultSections.map(([heading, content]) => (
              <div key={heading} className={blockCls}>
                <p className={`mb-2 ${labelCls}`}>{heading}</p>
                <p className={`whitespace-pre-wrap text-sm leading-relaxed ${isLight ? "text-[#2a1e07]" : "text-white/75"}`}>{content}</p>
              </div>
            ))
          ) : (
            <div className={blockCls}>
              <p className={`whitespace-pre-wrap text-sm leading-relaxed ${isLight ? "text-[#2a1e07]" : "text-white/75"}`}>{result.rawResult}</p>
            </div>
          )}
          <p className={`text-xs ${muted}`}>{t("worldPromoClipBench.planSaved")}</p>
          <button type="button" onClick={resetOutput}
            className={`inline-flex items-center gap-2 self-start rounded-full border px-5 py-2.5 text-sm font-semibold transition bdv-touch-target ${isLight ? "border-[#C9A84C]/50 text-[#7A5A12] hover:border-[#C9A84C]" : "border-white/15 text-white/70 hover:border-white/30 hover:text-white"}`}>
            {t("worldPromoClipBench.makeAnother")}
          </button>
        </div>
      )}
    </section>
  );
}
