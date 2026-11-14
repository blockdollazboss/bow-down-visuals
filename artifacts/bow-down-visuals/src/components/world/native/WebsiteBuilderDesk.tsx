import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle, CheckCircle2, Download, Eye, FileCode2, FolderOpen, Globe,
  History, LayoutTemplate, Loader2, Palette, Plus, RotateCcw, Save, Shuffle,
  Sparkles, Trash2, Wand2,
} from "lucide-react";
import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { NativeCard } from "@/components/world/native/NativeCard";
import {
  NativeEmptyState,
  NativeErrorState,
  NativeLoadingState,
} from "@/components/world/native/NativeStates";
import { deskInputCls, useDeskAuthHeaders } from "@/components/world/native/CreateDeskLeaf";
import {
  cloneTemplateFiles,
  parseGalleryTemplates,
  starterBrief,
  type GalleryTemplate,
} from "@/lib/website-builder-gallery";
import {
  fetchBrandKit,
  saveBrandKit,
  saveLogoToBrandKit,
  brandKitColorRoleLabel,
  type BrandKit,
} from "@/lib/brand-kit";
import {
  captureQuestionsFor,
  pickedTagline,
  withEditedColor,
  kitSavePatch,
  designSystemParts,
  type LayoutDensity,
} from "@/lib/website-builder-brand";
import {
  WEBSITE_BUILDER_EDIT_PATH,
  WEBSITE_BUILDER_GENERATE_PATH,
  WEBSITE_BUILDER_PROJECTS_PATH,
  WEBSITE_BRAND_KIT_COST_VB,
  WEBSITE_BUILDER_TEMPLATES,
  WEBSITE_BUILDER_TEMPLATES_PATH,
  WEBSITE_BUILD_COST_VB,
  WEBSITE_DESCRIPTION_MAX,
  WEBSITE_DESCRIPTION_MIN,
  WEBSITE_EDIT_COST_VB,
  WEBSITE_EDIT_MAX,
  WEBSITE_NAME_MAX,
  buildPreviewHtml,
  buildWebsiteEditBody,
  buildWebsiteGenerateBody,
  buildWebsiteSaveBody,
  isWebsiteTemplateKey,
  normalizeWebsiteEditResult,
  normalizeWebsiteGenerateResult,
  normalizeWebsiteProjectDetail,
  normalizeWebsiteProjects,
  normalizeWebsiteSaveResult,
  normalizeWebsiteVersionPayload,
  websiteBuilderOutOfCredits,
  websiteBriefReady,
  websiteEditReady,
  websiteProjectPath,
  websiteProjectRestorePath,
  websiteProjectVersionPath,
  websiteSourceLabel,
  websiteZipFileName,
  websiteZipFolderName,
  type WebsiteBrandCheck,
  type WebsiteFiles,
  type WebsiteProjectSummary,
  type WebsiteSeededFrom,
  type WebsiteTemplateKey,
  type WebsiteVersionMeta,
} from "@/lib/world/website-builder-desk";

/* ─── Website Builder, in-world (stack100 wave 4, item 23, #97) ────
   The whole builder at My Studio, on the builder's own rails — the
   same endpoints pages/website-builder.tsx calls: describe a site,
   the AI builds the complete package (3,000 Bucs, registry-priced),
   conversational edits (200 Bucs), saved projects with version
   history and restore (free), a private preview, and the zip
   download — all in the room, no page pull-up.

   The export model is the page's, unchanged and stated in the desk:
   you own the files outright, you host them on your own domain,
   NOTHING is published or hosted on bowdownvisuals.com.

   Money honesty, mirrored from the page: build/edit ride the
   standing CreditConfirm path with NO desk-side price override —
   the popup names the registry's own cost and feature — and a
   declined confirm sends nothing and charges nothing. The rails
   charge before the AI call and refund on failure, so a failed
   build or edit reads "refunded", never dressed as success; a build
   whose server save failed keeps its files in the desk and offers
   the explicit retry save, exactly like the page.

   Members only, like the board itself: the My Studio board never
   renders for a guest (guest-pitch instead), and every rail is
   requireAuth server-side besides.

   Brand step (brand-system step 5 — World parity with step 4's 2D
   panel): "the brand we'll build with" sits between the gallery
   shelf and the brief, in the desk's own chrome but with the 2D
   panel's exact content, labels and states — the member's saved
   kit read through the shared lib/brand-kit rail (fetchBrandKit,
   GET /api/brand-kit, free), adjustments written back through the
   same rail (saveBrandKit's PUT patch built by
   lib/website-builder-brand's kitSavePatch; the logo through
   saveLogoToBrandKit), capture questions for the missing pieces
   only (captureQuestionsFor), the font-pair pick + answers riding
   the generate request through generateBrandFields (folded in by
   the seam's buildWebsiteGenerateBody), and the no-kit state with
   the "Make my brand first" door at the registry price. The door
   goes IN-WORLD: the World has a native Branding Kit desk
   (station "branding-kit-desk" in the Branding Atelier), so the
   door rides the host's onOpenStation panel-swap — the same
   mechanism the Quest Board's "Go do it" uses. A host that passes
   no onOpenStation gets the World law's prescribed fallback for a
   native panel's external door instead: a plain new-tab anchor to
   /branding-kit (that station's own websitePath), never a redirect
   of this panel. The results surface the response's seededFrom
   design-system summary and its step-6 brandCheck line, through
   the 2D panel's own websiteBuilder.* keys — parity means the
   same words, so the brand step deliberately speaks the page's
   namespace, not worldDeskRemainder. */

const goldBtn =
  "inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3.5 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50 disabled:hover:scale-100 bdv-touch-target";
const chipBtn = (isLight: boolean) =>
  `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target disabled:opacity-50 ${
    isLight
      ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
      : "border-white/15 text-white/75 hover:text-white"
  }`;

declare global {
  interface Window {
    JSZip?: any;
  }
}

/* The page's zip mechanism, kept: JSZip from the same CDN build. */
function loadJsZip(): Promise<any> {
  if (window.JSZip) return Promise.resolve(window.JSZip);
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js";
    s.onload = () => resolve(window.JSZip);
    s.onerror = () => reject(new Error("Could not load zip library"));
    document.head.appendChild(s);
  });
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString();
  } catch {
    return "";
  }
}

const BLD_TPL_KEY: Record<string, { label: string; blurb: string }> = {
  "artist-site": { label: "bldTplArtistLabel", blurb: "bldTplArtistBlurb" },
  "press-kit": { label: "bldTplPressLabel", blurb: "bldTplPressBlurb" },
  "link-in-bio": { label: "bldTplLinkLabel", blurb: "bldTplLinkBlurb" },
  "tour-page": { label: "bldTplTourLabel", blurb: "bldTplTourBlurb" },
};

export function WebsiteBuilderDesk({
  isLight,
  onOpenStation,
}: {
  isLight: boolean;
  /** In-world navigation (the host's panel-swap): the brand step's
   *  no-kit door rides it to the native Branding Kit desk. Optional
   *  — a host without it gets the door's new-tab website fallback. */
  onOpenStation?: (stationId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const authHeaders = useDeskAuthHeaders();
  const { confirmedFetch } = useConfirmedApi();
  const { refreshProfile, getAccessToken } = useAuth();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const errCls = isLight ? "text-[#8a2f1b]" : "text-red-300";
  const amberBox = isLight
    ? "border-[#C9A84C]/50 bg-[#C9A84C]/10 text-[#6B5B36]"
    : "border-amber-500/40 bg-amber-500/10 text-amber-200";

  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);

  /* Saved projects */
  const [projects, setProjects] = useState<WebsiteProjectSummary[] | null>(null);
  const [projectsFailed, setProjectsFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const [opening, setOpening] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  /* Gallery shelf */
  const [gallery, setGallery] = useState<GalleryTemplate[]>([]);
  const [remixedFrom, setRemixedFrom] = useState<string | null>(null);

  /* The brief */
  const [template, setTemplate] = useState<WebsiteTemplateKey>("artist-site");
  const [businessName, setBusinessName] = useState("");
  const [description, setDescription] = useState("");
  const [style, setStyle] = useState("");
  const [colorScheme, setColorScheme] = useState("");

  /* The working build */
  const [building, setBuilding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [files, setFiles] = useState<WebsiteFiles | null>(null);
  const [seededFrom, setSeededFrom] = useState<WebsiteSeededFrom | null>(null);
  const [brandCheck, setBrandCheck] = useState<WebsiteBrandCheck | null>(null);
  const [editRequest, setEditRequest] = useState("");
  const [showPreview, setShowPreview] = useState(true);

  /* ── Brand step (brand-system step 5) ──────────────────────────
     The same state the 2D panel keeps: the kit read through the
     shared brand rail, the capture answers, and the in-place
     adjustment drafts. Every save goes back through the rail —
     the desk never keeps a private copy of the brand. */
  const [brandKit, setBrandKit] = useState<BrandKit | null>(null);
  const [brandLoaded, setBrandLoaded] = useState(false);
  const [brandLoadFailed, setBrandLoadFailed] = useState(false);
  const [fontPairIndex, setFontPairIndex] = useState(0);
  const [imageryStyle, setImageryStyle] = useState("");
  const [avoidList, setAvoidList] = useState("");
  const [layoutDensity, setLayoutDensity] = useState<LayoutDensity | null>(null);
  const [brandSaveState, setBrandSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [editingColorIndex, setEditingColorIndex] = useState<number | null>(null);
  const [colorHexDraft, setColorHexDraft] = useState("");
  const [colorNameDraft, setColorNameDraft] = useState("");
  const [logoUrlDraft, setLogoUrlDraft] = useState("");

  /* Persistence */
  const [projectId, setProjectId] = useState<string | null>(null);
  const [currentVersion, setCurrentVersion] = useState<number | null>(null);
  const [viewingVersion, setViewingVersion] = useState<number | null>(null);
  const [versions, setVersions] = useState<WebsiteVersionMeta[]>([]);
  const [showVersions, setShowVersions] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [savingRetry, setSavingRetry] = useState(false);
  /* The per-build client id: sent with generate + retry saves so a
     retried save lands on the same server project (the rail upserts
     by (user, clientRef)). Minted lazily; reset on Start-New. */
  const clientRefRef = useRef<string | null>(null);

  function buildClientRef(): string {
    if (!clientRefRef.current) clientRefRef.current = crypto.randomUUID();
    return clientRefRef.current;
  }

  /* Saved projects load with the desk. A failed load is a failed
     load — the error state with a retry, never an empty shelf. */
  useEffect(() => {
    let cancelled = false;
    setProjectsFailed(false);
    (async () => {
      try {
        const res = await fetch(WEBSITE_BUILDER_PROJECTS_PATH, {
          headers: await authHeaders(),
        });
        if (!res.ok) throw new Error(`projects ${res.status}`);
        const parsed = normalizeWebsiteProjects(await res.json());
        if (!parsed) throw new Error("projects shape");
        if (!cancelled) setProjects(parsed);
      } catch {
        if (!cancelled) setProjectsFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  /* Template gallery — real starter builds served by the API. If the
     fetch fails, the shelf simply does not render; the brief flow is
     untouched (the page's behavior). */
  useEffect(() => {
    let cancelled = false;
    fetch(WEBSITE_BUILDER_TEMPLATES_PATH)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled) setGallery(parseGalleryTemplates(data));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  /* The brand kit loads with the desk (GET /api/brand-kit, free).
     A failed load is stated honestly in the panel — the brief flow
     below is untouched and a build still proceeds, exactly the 2D
     panel's brandLoadFailed state. */
  useEffect(() => {
    let cancelled = false;
    fetchBrandKit(getAccessToken)
      .then((kit) => {
        if (cancelled) return;
        setBrandKit(kit);
        setBrandLoaded(true);
        if (kit) {
          if (kit.imageryStyle) setImageryStyle(kit.imageryStyle);
          if (kit.avoidList) setAvoidList(kit.avoidList);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBrandLoadFailed(true);
          setBrandLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const capture = captureQuestionsFor(brandKit);
  const tagline = pickedTagline(brandKit);

  /* One save path for every kit adjustment: PUT the read-modify-write
     patch built from the GET shape, then adopt the server's record. */
  async function saveKit(next: BrandKit) {
    setBrandSaveState("saving");
    try {
      const saved = await saveBrandKit(getAccessToken, kitSavePatch(next));
      setBrandKit(saved);
      setBrandSaveState("saved");
    } catch {
      setBrandSaveState("error");
    }
  }

  async function saveColorEdit() {
    if (!brandKit || editingColorIndex === null) return;
    if (!/^#[0-9a-fA-F]{6}$/.test(colorHexDraft.trim()) || !colorNameDraft.trim()) {
      setBrandSaveState("error");
      return;
    }
    await saveKit(
      withEditedColor(brandKit, editingColorIndex, {
        hex: colorHexDraft.trim(),
        name: colorNameDraft.trim(),
      }),
    );
    setEditingColorIndex(null);
  }

  async function saveTaglinePick(value: string) {
    if (!brandKit) return;
    await saveKit({ ...brandKit, selectedTagline: value });
  }

  async function saveLogoSwap() {
    if (!logoUrlDraft.trim()) return;
    setBrandSaveState("saving");
    try {
      const result = await saveLogoToBrandKit(getAccessToken, logoUrlDraft.trim());
      setBrandKit(result.brandKit);
      setLogoUrlDraft("");
      setBrandSaveState("saved");
    } catch {
      setBrandSaveState("error");
    }
  }

  /* "Keep these in my brand" — the capture answers become the kit's
     saved imageryStyle / avoidList (same PUT rail, free). */
  async function saveCaptureToBrand() {
    if (!brandKit) return;
    await saveKit({
      ...brandKit,
      imageryStyle: imageryStyle.trim() || null,
      avoidList: avoidList.trim() || null,
    });
  }

  async function loadVersions(id: string) {
    const res = await fetch(websiteProjectPath(id), { headers: await authHeaders() });
    if (!res.ok) throw new Error(`detail ${res.status}`);
    const detail = normalizeWebsiteProjectDetail(await res.json());
    if (!detail) throw new Error("detail shape");
    setVersions(detail.versions);
    return detail;
  }

  /* Re-open: restore the EXACT saved build — files, template, and the
     brief that produced the version — into the desk. */
  async function openProject(id: string, version?: number) {
    setOpening(true);
    setError(null);
    try {
      const detail = await loadVersions(id);
      const target = version ?? detail.project.latestVersion;
      const res = await fetch(websiteProjectVersionPath(id, target), {
        headers: await authHeaders(),
      });
      if (!res.ok) throw new Error(`version ${res.status}`);
      const payload = normalizeWebsiteVersionPayload(await res.json());
      if (!payload) throw new Error("version shape");
      setFiles(payload.files);
      if (isWebsiteTemplateKey(detail.project.template)) {
        setTemplate(detail.project.template);
      }
      setBusinessName(detail.project.name);
      setDescription(payload.brief.description);
      setStyle(payload.brief.style);
      setColorScheme(payload.brief.colorScheme);
      setSeededFrom(null);
      setBrandCheck(null);
      setRemixedFrom(null);
      setProjectId(id);
      setCurrentVersion(detail.project.latestVersion);
      setViewingVersion(target);
      setSaveFailed(false);
      setShowPreview(true);
    } catch {
      setError(t("worldDeskRemainder.bldOpenFailed"));
    } finally {
      setOpening(false);
    }
  }

  /* The explicit save behind the retry button (and the only write
     path that runs without an AI call): posts the working files to
     the projects endpoint — appending to the open project, or
     creating under this build's clientRef. FREE. */
  async function retrySave() {
    if (!files || savingRetry) return;
    setSavingRetry(true);
    setError(null);
    try {
      const res = await fetch(WEBSITE_BUILDER_PROJECTS_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(
          buildWebsiteSaveBody({
            projectId,
            clientRef: buildClientRef(),
            template,
            businessName,
            brief: { description, style, colorScheme },
            files,
          }),
        ),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("worldDeskRemainder.bldSaveFailed")));
      const saved = normalizeWebsiteSaveResult(data);
      if (!saved) throw new Error("save shape");
      setProjectId(saved.project.id);
      setCurrentVersion(saved.version);
      setViewingVersion(saved.version);
      setSaveFailed(false);
      setTick((t) => t + 1);
      void loadVersions(saved.project.id).catch(() => {});
    } catch (err) {
      setError(plainErrorText(err, t("worldDeskRemainder.bldSaveFailed")));
    } finally {
      setSavingRetry(false);
    }
  }

  /* Restore = the old version becomes a NEW head version server-side;
     the response payload is the restored build, loaded here. FREE. */
  async function restoreVersion(version: number) {
    if (!projectId || opening) return;
    setOpening(true);
    setError(null);
    try {
      const res = await fetch(websiteProjectRestorePath(projectId, version), {
        method: "POST",
        headers: await authHeaders(),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("worldDeskRemainder.bldRestoreFailed")));
      const payload = normalizeWebsiteVersionPayload(data);
      if (!payload) throw new Error("restore shape");
      setFiles(payload.files);
      setDescription(payload.brief.description);
      setStyle(payload.brief.style);
      setColorScheme(payload.brief.colorScheme);
      setCurrentVersion(payload.version);
      setViewingVersion(payload.version);
      setShowPreview(true);
      void loadVersions(projectId).catch(() => {});
      setTick((t) => t + 1);
    } catch (err) {
      setError(plainErrorText(err, t("worldDeskRemainder.bldRestoreFailed")));
    } finally {
      setOpening(false);
    }
  }

  async function deleteBuild(id: string) {
    setError(null);
    try {
      const res = await fetch(websiteProjectPath(id), {
        method: "DELETE",
        headers: await authHeaders(),
      });
      if (!res.ok) throw new Error(`delete ${res.status}`);
      setProjects((prev) => (prev ? prev.filter((p) => p.id !== id) : prev));
      setConfirmDeleteId(null);
      if (id === projectId) startNewSite();
    } catch {
      setError(t("worldDeskRemainder.bldDeleteFailed"));
    }
  }

  function startNewSite() {
    setFiles(null);
    setSeededFrom(null);
    setBrandCheck(null);
    setRemixedFrom(null);
    setProjectId(null);
    setCurrentVersion(null);
    setViewingVersion(null);
    setVersions([]);
    setShowVersions(false);
    setSaveFailed(false);
    setEditRequest("");
    setBusinessName("");
    setDescription("");
    setStyle("");
    setColorScheme("");
    clientRefRef.current = null;
  }

  /* Remix: start from the template's real files — preview, edits, and
     download all work on it exactly like a generated build — and
     prefill the brief from the template's starter brief. FREE. */
  function remix(tpl: GalleryTemplate) {
    if (!isWebsiteTemplateKey(tpl.id)) return;
    setTemplate(tpl.id);
    const brief = starterBrief(tpl);
    setDescription(brief.description);
    setStyle(brief.style);
    setColorScheme(brief.colorScheme);
    setFiles(cloneTemplateFiles(tpl));
    setSeededFrom(null);
    setBrandCheck(null);
    setShowPreview(true);
    setRemixedFrom(tpl.name);
    setError(null);
  }

  async function generate() {
    if (!websiteBriefReady({ businessName, description, style, colorScheme }) || building) return;
    setBuilding(true);
    setError(null);
    setOutOfCredits(false);
    setFiles(null);
    setSeededFrom(null);
    setBrandCheck(null);
    setRemixedFrom(null);
    try {
      const res = await confirmedFetch(WEBSITE_BUILDER_GENERATE_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(
          buildWebsiteGenerateBody({
            template,
            businessName,
            description,
            style,
            colorScheme,
            projectId,
            clientRef: buildClientRef(),
            /* Brand step answers (brand-system step 5): the seam
               folds them through generateBrandFields — the picked
               font pair + the capture answers, identically to the
               2D page's generate body. */
            brand: {
              imageryStyle,
              avoidList,
              layoutDensity,
              fontPairIndex,
              hasKit: !!brandKit,
            },
          }),
        ),
      });
      if (!res) return; // declined the confirmation — nothing sent, nothing charged
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (websiteBuilderOutOfCredits(res.status, data)) {
        setOutOfCredits(true);
        return;
      }
      if (!res.ok) {
        throw new Error(apiErrorMessage(data, t("worldDeskRemainder.bldGenerationFailed")));
      }
      const result = normalizeWebsiteGenerateResult(data);
      if (!result) throw new Error(t("worldDeskRemainder.bldGenerationFailed"));
      setFiles(result.files);
      setSeededFrom(result.seededFrom);
      setBrandCheck(result.brandCheck);
      setShowPreview(true);
      if (result.projectId) {
        setProjectId(result.projectId);
        setCurrentVersion(result.version);
        setViewingVersion(result.version);
        setTick((t) => t + 1);
        void loadVersions(result.projectId).catch(() => {});
      }
      setSaveFailed(!result.saved);
      refreshProfile();
    } catch (err) {
      setError(plainErrorText(err, t("worldDeskRemainder.bldGenerationFailed")));
    } finally {
      setBuilding(false);
    }
  }

  async function applyEdit() {
    if (!files || !websiteEditReady(files, editRequest) || editing) return;
    setEditing(true);
    setError(null);
    setOutOfCredits(false);
    try {
      const res = await confirmedFetch(WEBSITE_BUILDER_EDIT_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(
          buildWebsiteEditBody({
            template,
            businessName,
            currentFiles: files,
            editRequest,
            projectId,
          }),
        ),
      });
      if (!res) return; // declined the confirmation — nothing sent, nothing charged
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (websiteBuilderOutOfCredits(res.status, data)) {
        setOutOfCredits(true);
        return;
      }
      if (!res.ok) {
        throw new Error(apiErrorMessage(data, t("worldDeskRemainder.bldEditFailed")));
      }
      const result = normalizeWebsiteEditResult(data);
      if (!result) throw new Error(t("worldDeskRemainder.bldEditFailed"));
      setFiles(result.files);
      setEditRequest("");
      if (result.projectId) {
        setCurrentVersion(result.version);
        setViewingVersion(result.version);
        setSaveFailed(!result.saved);
        void loadVersions(result.projectId).catch(() => {});
        setTick((t) => t + 1);
      }
      refreshProfile();
    } catch (err) {
      setError(plainErrorText(err, t("worldDeskRemainder.bldEditFailed")));
    } finally {
      setEditing(false);
    }
  }

  async function downloadZip() {
    if (!files || downloading) return;
    setDownloading(true);
    setError(null);
    try {
      const JSZip = await loadJsZip();
      const zip = new JSZip();
      const folder = zip.folder(websiteZipFolderName(businessName));
      for (const [path, content] of Object.entries(files)) {
        folder.file(path, content);
      }
      const blob = await folder.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = websiteZipFileName(businessName);
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError(t("worldDeskRemainder.bldZipFailed"));
    } finally {
      setDownloading(false);
    }
  }

  const briefReady = websiteBriefReady({ businessName, description, style, colorScheme });
  const fileNames = files ? Object.keys(files) : [];

  /* The capture questions — only the pieces the account doesn't
     already hold (scope §2 step 3). Shared by the kit and no-kit
     panel states; in the no-kit state every question shows. The
     desk's chrome, the 2D panel's exact words. */
  const captureBlock = (
    <div className="space-y-2" data-testid="world-website-builder-brand-capture">
      {capture.imagery && (
        <div>
          <label className={`mb-1 block text-xs font-semibold ${strong}`}>
            {t("websiteBuilder.brandImageryQuestion")}
          </label>
          <input
            className={deskInputCls(isLight)}
            aria-label={t("websiteBuilder.brandImageryQuestion")}
            value={imageryStyle}
            onChange={(e) => setImageryStyle(e.target.value)}
            placeholder={t("websiteBuilder.brandImageryPlaceholder")}
            maxLength={500}
          />
        </div>
      )}
      {capture.avoid && (
        <div>
          <label className={`mb-1 block text-xs font-semibold ${strong}`}>
            {t("websiteBuilder.brandAvoidQuestion")}
          </label>
          <input
            className={deskInputCls(isLight)}
            aria-label={t("websiteBuilder.brandAvoidQuestion")}
            value={avoidList}
            onChange={(e) => setAvoidList(e.target.value)}
            placeholder={t("websiteBuilder.brandAvoidPlaceholder")}
            maxLength={1000}
          />
        </div>
      )}
      {capture.density && (
        <div>
          <p className={`mb-1 text-xs font-semibold ${strong}`}>
            {t("websiteBuilder.brandDensityQuestion")}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["big-hero", "websiteBuilder.brandDensityBigHero"],
                ["balanced", "websiteBuilder.brandDensityBalanced"],
                ["compact", "websiteBuilder.brandDensityCompact"],
              ] as const
            ).map(([value, key]) => (
              <button
                key={value}
                type="button"
                onClick={() => setLayoutDensity(value)}
                aria-pressed={layoutDensity === value}
                className={layoutDensity === value ? goldBtn : chipBtn(isLight)}
              >
                {t(key)}
              </button>
            ))}
          </div>
        </div>
      )}
      {brandKit && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={chipBtn(isLight)}
            onClick={() => void saveCaptureToBrand()}
            disabled={brandSaveState === "saving"}
          >
            {t("websiteBuilder.brandKeepInBrand")}
          </button>
          {brandSaveState === "saving" && (
            <span className={`text-[11px] ${muted}`}>{t("websiteBuilder.brandSaving")}</span>
          )}
          {brandSaveState === "saved" && (
            <span className={`text-[11px] font-semibold ${strong}`}>{t("websiteBuilder.brandSaved")}</span>
          )}
          {brandSaveState === "error" && (
            <span className={`text-[11px] font-semibold ${errCls}`}>{t("websiteBuilder.brandSaveFailed")}</span>
          )}
        </div>
      )}
    </div>
  );

  return (
    <NativeCard isLight={isLight} title={t("worldDeskRemainder.bldTitle")}>
      <div data-testid="world-website-builder-desk" className="space-y-3">
        <p className={`text-sm ${muted}`}>
          {t("worldDeskRemainder.bldIntro", {
            buildCost: WEBSITE_BUILD_COST_VB.toLocaleString(i18n.language),
            editCost: WEBSITE_EDIT_COST_VB,
          })}
        </p>

        {error ? <p className={`text-xs ${errCls}`}>{error}</p> : null}
        {outOfCredits ? (
          <p className={`text-xs font-semibold ${strong}`}>{t("worldDeskRemainder.bldOutOfCredits")}</p>
        ) : null}

        {/* Save-failed banner: the build exists, the save didn't land */}
        {saveFailed && files ? (
          <div
            className={`flex flex-wrap items-center gap-3 rounded-xl border p-3 text-xs ${amberBox}`}
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <p className="flex-1">{t("worldDeskRemainder.bldSaveFailedLine")}</p>
            <button
              type="button"
              className={goldBtn}
              disabled={savingRetry}
              onClick={() => void retrySave()}
            >
              {savingRetry ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              {t("worldDeskRemainder.bldRetrySave")}
            </button>
          </div>
        ) : null}

        {/* Saved sites — the member's builder projects. No preview
            thumbnails are stored, so each row says plainly that the
            preview renders live when the site is opened. */}
        <div data-testid="world-website-builder-projects" className="space-y-1.5">
          <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
            <FolderOpen className="mr-1.5 inline h-3.5 w-3.5 text-[#d4af37]" />
            {t("worldDeskRemainder.bldSavedSites")}
          </p>
          {projects === null && !projectsFailed ? (
            <NativeLoadingState isLight={isLight} message={t("worldDeskRemainder.bldLoadingSites")} />
          ) : projectsFailed ? (
            <NativeErrorState
              isLight={isLight}
              message={t("worldDeskRemainder.bldSitesLoadFailed")}
              onRetry={() => setTick((t) => t + 1)}
            />
          ) : projects && projects.length === 0 ? (
            <NativeEmptyState
              isLight={isLight}
              message={t("worldDeskRemainder.bldNoSites")}
              detail={t("worldDeskRemainder.bldNoSitesDetail")}
            />
          ) : (
            projects?.map((p) => (
              <div
                key={p.id}
                className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 ${
                  p.id === projectId
                    ? "border-[#d4af37]/60 bg-[#d4af37]/10"
                    : isLight
                      ? "border-[#C9A84C]/40 bg-white/50"
                      : "border-white/10 bg-white/5"
                }`}
              >
                <Globe className="h-4 w-4 shrink-0 text-[#d4af37]" />
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-xs font-bold ${strong}`}>{p.name}</span>
                  <span className={`block text-[11px] ${muted}`}>
                    {t("worldDeskRemainder.bldProjectMeta", {
                      label:
                        p.templateLabel ||
                        (BLD_TPL_KEY[p.template]
                          ? t(`worldDeskRemainder.${BLD_TPL_KEY[p.template].label}`)
                          : t("worldDeskRemainder.bldTitle")),
                      version: p.latestVersion,
                      count: p.fileCount,
                      date: formatDate(p.updatedAt),
                    })}
                  </span>
                  <span className={`block text-[11px] ${muted}`}>{t("worldDeskRemainder.bldPreviewOpensNote")}</span>
                </span>
                <button
                  type="button"
                  className={chipBtn(isLight)}
                  disabled={opening}
                  onClick={() => void openProject(p.id)}
                >
                  <FolderOpen className="h-3.5 w-3.5" /> {t("worldDeskRemainder.bldOpen")}
                </button>
                {confirmDeleteId === p.id ? (
                  <button
                    type="button"
                    className={goldBtn}
                    onClick={() => void deleteBuild(p.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" /> {t("worldDeskRemainder.bldConfirmDelete")}
                  </button>
                ) : (
                  <button
                    type="button"
                    className={chipBtn(isLight)}
                    onClick={() => setConfirmDeleteId(p.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" /> {t("worldDeskRemainder.bldDelete")}
                  </button>
                )}
              </div>
            ))
          )}
        </div>

        {/* Template gallery — real starter builds, one per creator
            niche. Remix seeds a build with the template's actual
            files. The shelf is simply absent if the read fails. */}
        {gallery.length > 0 ? (
          <div data-testid="world-website-builder-gallery" className="space-y-1.5">
            <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
              <LayoutTemplate className="mr-1.5 inline h-3.5 w-3.5 text-[#d4af37]" />
              {t("worldDeskRemainder.bldGalleryTitle")}
            </p>
            <p className={`text-xs ${muted}`}>
              {t("worldDeskRemainder.bldGalleryIntro")}
            </p>
            {gallery.map((tpl) => (
              <div
                key={tpl.id}
                className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 ${
                  isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"
                }`}
              >
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-xs font-bold ${strong}`}>
                    {tpl.name} <span className={muted}>· {tpl.verticalLabel}</span>
                  </span>
                  <span className={`block text-[11px] ${muted}`}>
                    {t("worldDeskRemainder.bldGalleryRow", { bestFor: tpl.bestFor, count: Object.keys(tpl.files).length })}
                  </span>
                </span>
                <button type="button" className={chipBtn(isLight)} onClick={() => remix(tpl)}>
                  <Shuffle className="h-3.5 w-3.5" /> {t("worldDeskRemainder.bldRemix")}
                </button>
              </div>
            ))}
          </div>
        ) : null}

        {/* The brief */}
        <div data-testid="world-website-builder-brief" className="space-y-2">
          <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
            {t("worldDeskRemainder.bldStep1")}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {WEBSITE_BUILDER_TEMPLATES.map((tpl) => (
              <button
                key={tpl.key}
                type="button"
                aria-pressed={template === tpl.key}
                className={template === tpl.key ? goldBtn : chipBtn(isLight)}
                onClick={() => setTemplate(tpl.key)}
              >
                {BLD_TPL_KEY[tpl.key] ? t(`worldDeskRemainder.${BLD_TPL_KEY[tpl.key].label}`) : tpl.label}
              </button>
            ))}
          </div>
          <p className={`text-xs ${muted}`}>
            {BLD_TPL_KEY[template] ? t(`worldDeskRemainder.${BLD_TPL_KEY[template].blurb}`) : (WEBSITE_BUILDER_TEMPLATES.find((tpl) => tpl.key === template)?.blurb ?? "")}
          </p>

          {/* Brand step (brand-system step 5) — the brand we'll build
              with, read from the member's saved kit; adjustments write
              back through the kit rail, never a private copy. Sits
              between the brief's step 1 (pick the shape) and step 2
              (describe the site) — the scope §2 order, the same place
              the 2D panel holds between its template picker and its
              describe form. */}
          <div data-testid="world-website-builder-brand" className="space-y-2">
            <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
              <Palette className="mr-1.5 inline h-3.5 w-3.5 text-[#d4af37]" />
              {t("websiteBuilder.brandPanelTitle")}
            </p>
            <div
              className={`space-y-3 rounded-xl border px-3 py-3 ${
                isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"
              }`}
            >
              {!brandLoaded ? (
                <p className={`flex items-center gap-2 text-xs ${muted}`}>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("websiteBuilder.brandLoading")}
                </p>
              ) : brandLoadFailed ? (
                <p className={`text-xs ${errCls}`}>{t("websiteBuilder.brandLoadFailed")}</p>
              ) : brandKit ? (
                <>
                  <div>
                    <p className={`text-sm font-bold ${strong}`}>{brandKit.brandName}</p>
                    {brandKit.vibe ? <p className={`text-xs ${muted}`}>{brandKit.vibe}</p> : null}
                    {tagline ? (
                      <p className="mt-0.5 text-xs italic text-[#d4af37]" data-testid="world-website-builder-brand-tagline">
                        &ldquo;{tagline}&rdquo;
                      </p>
                    ) : null}
                  </div>

                  {/* Colors — swatch, name, role; edit writes the kit. */}
                  <div>
                    <p className={`mb-1.5 text-xs font-semibold ${strong}`}>{t("websiteBuilder.brandColorsTitle")}</p>
                    <div className="space-y-1.5">
                      {brandKit.colors.map((c, i) => (
                        <div
                          key={c.role}
                          className={`rounded-xl border px-3 py-2 ${
                            isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"
                          }`}
                          data-testid="world-website-builder-brand-color"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className="h-8 w-8 shrink-0 rounded-lg border border-white/20"
                              style={{ backgroundColor: c.hex }}
                            />
                            <span className="min-w-0 flex-1">
                              <span className={`block truncate text-xs font-bold ${strong}`}>{c.name}</span>
                              <span className={`block text-[11px] ${muted}`}>
                                {brandKitColorRoleLabel(c.role, {
                                  primary: t("brandingKit.colorRole.primary"),
                                  secondary: t("brandingKit.colorRole.secondary"),
                                  accent: t("brandingKit.colorRole.accent"),
                                  neutral: t("brandingKit.colorRole.neutral"),
                                  background: t("brandingKit.colorRole.background"),
                                })}
                                {" · "}
                                {c.hex}
                              </span>
                            </span>
                            <button
                              type="button"
                              className={chipBtn(isLight)}
                              onClick={() => {
                                setEditingColorIndex(i);
                                setColorHexDraft(c.hex);
                                setColorNameDraft(c.name);
                              }}
                            >
                              {t("websiteBuilder.brandEditColor")}
                            </button>
                          </div>
                          {editingColorIndex === i ? (
                            <div className="mt-2 space-y-1.5">
                              <input
                                className={deskInputCls(isLight)}
                                aria-label={t("websiteBuilder.brandColorHexLabel")}
                                value={colorHexDraft}
                                onChange={(e) => setColorHexDraft(e.target.value)}
                                maxLength={7}
                              />
                              <input
                                className={deskInputCls(isLight)}
                                aria-label={t("websiteBuilder.brandColorNameLabel")}
                                value={colorNameDraft}
                                onChange={(e) => setColorNameDraft(e.target.value)}
                                maxLength={80}
                              />
                              <button
                                type="button"
                                className={goldBtn}
                                onClick={() => void saveColorEdit()}
                                disabled={brandSaveState === "saving"}
                              >
                                {t("websiteBuilder.brandSaveColor")}
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Logo — the kit's real image, never a substitute. */}
                  <div>
                    <p className={`mb-1.5 text-xs font-semibold ${strong}`}>{t("websiteBuilder.brandLogoLabel")}</p>
                    {brandKit.logoUrl ? (
                      <img
                        src={brandKit.logoUrl}
                        alt={t("websiteBuilder.brandLogoLabel")}
                        data-testid="world-website-builder-brand-logo"
                        className={`max-h-20 rounded-xl border object-contain p-1.5 ${
                          isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"
                        }`}
                      />
                    ) : (
                      <p className={`text-xs ${muted}`}>{t("websiteBuilder.brandNoLogo")}</p>
                    )}
                    <div className="mt-2 flex flex-col gap-1.5 sm:flex-row">
                      <input
                        className={deskInputCls(isLight)}
                        aria-label={t("websiteBuilder.brandLogoUrlLabel")}
                        value={logoUrlDraft}
                        onChange={(e) => setLogoUrlDraft(e.target.value)}
                        placeholder={t("websiteBuilder.brandLogoUrlPlaceholder")}
                        maxLength={2000}
                      />
                      <button
                        type="button"
                        className={chipBtn(isLight)}
                        onClick={() => void saveLogoSwap()}
                        disabled={brandSaveState === "saving" || !logoUrlDraft.trim()}
                      >
                        {t("websiteBuilder.brandSaveLogo")}
                      </button>
                    </div>
                  </div>

                  {/* Font pairs — the pick rides the generate request. */}
                  <div>
                    <p className={`mb-1.5 text-xs font-semibold ${strong}`}>{t("websiteBuilder.brandFontsTitle")}</p>
                    <div className="space-y-1.5">
                      {brandKit.fonts.map((f, i) => (
                        <button
                          key={`${f.heading}-${f.body}-${i}`}
                          type="button"
                          onClick={() => setFontPairIndex(i)}
                          aria-pressed={fontPairIndex === i}
                          data-testid="world-website-builder-brand-font-pair"
                          className={`block w-full rounded-xl border px-3 py-2 text-left transition ${
                            fontPairIndex === i
                              ? "border-[#d4af37]/60 bg-[#d4af37]/10"
                              : isLight
                                ? "border-[#C9A84C]/40 bg-white/50"
                                : "border-white/10 bg-white/5"
                          }`}
                        >
                          <span className={`text-xs font-semibold ${strong}`}>
                            {t("websiteBuilder.brandFontPair", { heading: f.heading, body: f.body })}
                          </span>
                          {f.usage ? <span className={`block text-[11px] ${muted}`}>{f.usage}</span> : null}
                          {fontPairIndex === i ? (
                            <span className="mt-0.5 flex items-center gap-1 text-[11px] font-semibold text-[#d4af37]">
                              <CheckCircle2 className="h-3 w-3" /> {t("websiteBuilder.brandFontPairSelected")}
                            </span>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Tagline pick — writes the kit. */}
                  {brandKit.taglines.length > 1 ? (
                    <div>
                      <label className={`mb-1 block text-xs font-semibold ${strong}`}>
                        {t("websiteBuilder.brandTaglinePickLabel")}
                      </label>
                      <select
                        className={deskInputCls(isLight)}
                        aria-label={t("websiteBuilder.brandTaglinePickLabel")}
                        value={tagline ?? ""}
                        onChange={(e) => void saveTaglinePick(e.target.value)}
                      >
                        {brandKit.taglines.map((line) => (
                          <option key={line} value={line}>
                            {line}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : null}

                  {brandSaveState !== "idle" ? (
                    <p className="text-[11px]">
                      {brandSaveState === "saving" && <span className={muted}>{t("websiteBuilder.brandSaving")}</span>}
                      {brandSaveState === "saved" && <span className={`font-semibold ${strong}`}>{t("websiteBuilder.brandSaved")}</span>}
                      {brandSaveState === "error" && <span className={`font-semibold ${errCls}`}>{t("websiteBuilder.brandSaveFailed")}</span>}
                    </p>
                  ) : null}

                  {captureBlock}
                </>
              ) : (
                <>
                  <div>
                    <p className={`text-sm font-bold ${strong}`}>{t("websiteBuilder.brandNoKitTitle")}</p>
                    <p className={`mt-0.5 text-xs ${muted}`}>{t("websiteBuilder.brandNoKitDesc")}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {/* The door: in-world to the native Branding Kit
                        desk when the host offers navigation; the
                        prescribed new-tab website door otherwise. */}
                    {onOpenStation ? (
                      <button
                        type="button"
                        className={goldBtn}
                        data-testid="world-website-builder-brand-door"
                        onClick={() => onOpenStation("branding-kit-desk")}
                      >
                        {t("websiteBuilder.brandMakeFirst")}
                      </button>
                    ) : (
                      <a
                        href="/branding-kit"
                        target="_blank"
                        rel="noopener noreferrer"
                        className={goldBtn}
                        data-testid="world-website-builder-brand-door"
                      >
                        {t("websiteBuilder.brandMakeFirst")}
                      </a>
                    )}
                    <span className={`text-xs font-semibold ${strong}`}>
                      {t("websiteBuilder.brandKitPrice", { cost: WEBSITE_BRAND_KIT_COST_VB })}
                    </span>
                  </div>
                  <div
                    className={`rounded-xl border px-3 py-2 ${
                      isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"
                    }`}
                  >
                    <p className={`text-xs font-semibold ${strong}`}>{t("websiteBuilder.brandBuildTimeLabel")}</p>
                    <p className={`mt-0.5 text-xs ${muted}`}>{t("websiteBuilder.brandBuildTimeDesc")}</p>
                  </div>
                  {captureBlock}
                </>
              )}
            </div>
          </div>

          <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
            {t("worldDeskRemainder.bldStep2")}
          </p>
          <input
            className={deskInputCls(isLight)}
            placeholder={t("worldDeskRemainder.bldNamePlaceholder")}
            maxLength={WEBSITE_NAME_MAX}
            value={businessName}
            onChange={(e) => setBusinessName(e.target.value)}
            aria-label={t("worldDeskRemainder.bldNameAria")}
          />
          <textarea
            className={deskInputCls(isLight)}
            placeholder={t("worldDeskRemainder.bldDescribePlaceholder", { min: WEBSITE_DESCRIPTION_MIN })}
            rows={4}
            maxLength={WEBSITE_DESCRIPTION_MAX}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            aria-label={t("worldDeskRemainder.bldDescribeAria")}
          />
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              className={deskInputCls(isLight)}
              placeholder={t("worldDeskRemainder.bldStylePlaceholder")}
              maxLength={500}
              value={style}
              onChange={(e) => setStyle(e.target.value)}
              aria-label={t("worldDeskRemainder.bldStyleAria")}
            />
            <input
              className={deskInputCls(isLight)}
              placeholder={t("worldDeskRemainder.bldColorsPlaceholder")}
              maxLength={200}
              value={colorScheme}
              onChange={(e) => setColorScheme(e.target.value)}
              aria-label={t("worldDeskRemainder.bldColorsAria")}
            />
          </div>
          <button
            type="button"
            className={goldBtn}
            disabled={!briefReady || building}
            onClick={() => void generate()}
          >
            {building ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {building
              ? t("worldDeskRemainder.bldBuilding")
              : t("worldDeskRemainder.bldBuildButton", { cost: WEBSITE_BUILD_COST_VB.toLocaleString(i18n.language) })}
          </button>
          <p className={`text-[11px] ${muted}`}>{t("worldDeskRemainder.bldFeeNote")}</p>
        </div>

        {/* The working build */}
        {files ? (
          <div data-testid="world-website-builder-result" className="space-y-2">
            {seededFrom ? (
              <p className={`rounded-xl border px-3 py-2 text-xs ${muted} ${isLight ? "border-[#C9A84C]/40" : "border-white/10"}`}>
                <span className={`font-semibold ${strong}`}>{t("worldDeskRemainder.bldSeededBanner")}</span>{" "}
                {seededFrom.songs + seededFrom.videos + seededFrom.products + seededFrom.shows > 0
                  ? t("worldDeskRemainder.bldSeededBody", {
                      songs: seededFrom.songs,
                      videos: seededFrom.videos,
                      products: seededFrom.products,
                      shows: seededFrom.shows,
                    })
                  : t("worldDeskRemainder.bldSeededEmpty")}
                {seededFrom.brandKit ? t("worldDeskRemainder.bldSeededBrandKit") : ""}
                {seededFrom.designSystem ? (
                  <>
                    {" "}
                    {t("websiteBuilder.seededDesignSystem", {
                      colors: designSystemParts(seededFrom.designSystem).colors,
                      fontPair:
                        designSystemParts(seededFrom.designSystem).fontPair ||
                        t("websiteBuilder.seededDesignSystemNoFont"),
                      logo: designSystemParts(seededFrom.designSystem).logoPresent
                        ? t("websiteBuilder.seededDesignSystemLogo")
                        : t("websiteBuilder.seededDesignSystemNoLogo"),
                    })}
                  </>
                ) : null}
              </p>
            ) : null}
            {/* The step-6 brand check, reported honestly: passed,
                repaired in the same charge, failed with the remaining
                violations named, or skipped when nothing enforceable
                resolved — never dressed as a pass. */}
            {brandCheck ? (
              <p
                data-testid="world-website-builder-brand-check"
                className={`rounded-xl border px-3 py-2 text-xs ${muted} ${isLight ? "border-[#C9A84C]/40" : "border-white/10"}`}
              >
                {brandCheck.status === "passed"
                  ? t("websiteBuilder.brandCheckPassed")
                  : brandCheck.status === "repaired"
                    ? t("websiteBuilder.brandCheckRepaired")
                    : brandCheck.status === "failed"
                      ? t("websiteBuilder.brandCheckFailed", {
                          violations: brandCheck.violations.join("; "),
                        })
                      : t("websiteBuilder.brandCheckSkipped")}
              </p>
            ) : null}
            {remixedFrom ? (
              <p className={`rounded-xl border px-3 py-2 text-xs ${muted} ${isLight ? "border-[#C9A84C]/40" : "border-white/10"}`}>
                {t("worldDeskRemainder.bldRemixBanner", { name: remixedFrom })}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
                {t("worldDeskRemainder.bldStep3")}
              </p>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  className={chipBtn(isLight)}
                  aria-expanded={showPreview}
                  onClick={() => setShowPreview((v) => !v)}
                >
                  <FileCode2 className="h-3.5 w-3.5" />
                  {showPreview ? t("worldDeskRemainder.bldViewFiles") : t("worldDeskRemainder.bldViewPreview")}
                </button>
                <button
                  type="button"
                  className={goldBtn}
                  disabled={downloading}
                  onClick={() => void downloadZip()}
                >
                  {downloading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  {downloading ? t("worldDeskRemainder.bldZipping") : t("worldDeskRemainder.bldDownloadZip")}
                </button>
              </div>
            </div>

            {projectId ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-semibold ${
                    isLight
                      ? "border-[#C9A84C]/50 text-[#6B5B36]"
                      : "border-[#d4af37]/40 bg-[#d4af37]/10 text-[#e8c86a]"
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {t("worldDeskRemainder.bldSavedVersion", { version: currentVersion ?? "" })}
                </span>
                <button
                  type="button"
                  className={chipBtn(isLight)}
                  aria-expanded={showVersions}
                  onClick={() => setShowVersions((v) => !v)}
                >
                  <History className="h-3.5 w-3.5" /> {t("worldDeskRemainder.bldVersionHistory")}
                </button>
                <button type="button" className={chipBtn(isLight)} onClick={startNewSite}>
                  <Plus className="h-3.5 w-3.5" /> {t("worldDeskRemainder.bldStartNew")}
                </button>
              </div>
            ) : null}

            {projectId &&
            viewingVersion !== null &&
            currentVersion !== null &&
            viewingVersion !== currentVersion ? (
              <p className={`rounded-xl border px-3 py-2 text-[11px] ${amberBox}`}>
                {t("worldDeskRemainder.bldViewingVersion", { version: viewingVersion })}
              </p>
            ) : null}

            {projectId && showVersions ? (
              <div data-testid="world-website-builder-versions" className="space-y-1.5">
                {versions.map((v) => (
                  <div
                    key={v.id}
                    className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 ${
                      isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"
                    }`}
                  >
                    <span className="min-w-0 flex-1 text-xs">
                      <span className={`font-semibold ${strong}`}>{t("worldDeskRemainder.bldVersionRow", { version: v.version })}</span>
                      <span className={muted}>
                        {" · "}
                        {websiteSourceLabel(v.source, {
                          initial: t("worldDeskRemainder.bldSourceInitial"),
                          rebuild: t("worldDeskRemainder.bldSourceRebuild"),
                          edit: t("worldDeskRemainder.bldSourceEdit"),
                          restore: t("worldDeskRemainder.bldSourceRestore"),
                          savedCopy: t("worldDeskRemainder.bldSourceSavedCopy"),
                        })}
                        {" · "}
                        {t("worldDeskRemainder.bldFilesCount", { count: v.fileCount })}
                        {" · "}
                        {formatDate(v.createdAt)}
                      </span>
                      {v.version === currentVersion ? (
                        <span className="ml-2 rounded-full bg-[#d4af37]/20 px-2 py-0.5 text-[10px] font-bold text-[#d4af37]">
                          {t("worldDeskRemainder.bldCurrent")}
                        </span>
                      ) : null}
                      {v.note ? (
                        <span className={`block text-[11px] italic ${muted}`}>
                          &ldquo;{v.note}&rdquo;
                        </span>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      className={chipBtn(isLight)}
                      disabled={opening || v.version === viewingVersion}
                      onClick={() => projectId && void openProject(projectId, v.version)}
                    >
                      <Eye className="h-3.5 w-3.5" /> {t("worldDeskRemainder.bldView")}
                    </button>
                    {v.version !== currentVersion ? (
                      <button
                        type="button"
                        className={chipBtn(isLight)}
                        disabled={opening}
                        onClick={() => void restoreVersion(v.version)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> {t("worldDeskRemainder.bldRestore")}
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            {showPreview ? (
              <div
                className={`overflow-hidden rounded-2xl border ${
                  isLight ? "border-[#C9A84C]/40" : "border-white/10"
                }`}
              >
                <div
                  className={`flex items-center gap-2 border-b px-3 py-2 ${
                    isLight ? "border-[#C9A84C]/30 bg-white/40" : "border-white/10 bg-white/5"
                  }`}
                >
                  <span className="h-2.5 w-2.5 rounded-full bg-red-500/70" />
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-500/70" />
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-500/70" />
                  <span className={`ml-2 text-[11px] ${muted}`}>
                    {t("worldDeskRemainder.bldPrivatePreview")}
                  </span>
                </div>
                <iframe
                  title={t("worldDeskRemainder.bldPreviewTitle")}
                  sandbox="allow-scripts"
                  srcDoc={buildPreviewHtml(files)}
                  className="h-[420px] w-full bg-white"
                />
              </div>
            ) : (
              <div className="space-y-1.5">
                {fileNames.map((name) => (
                  <div
                    key={name}
                    className={`flex items-center justify-between rounded-xl border px-3 py-2 ${
                      isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"
                    }`}
                  >
                    <span className={`flex items-center gap-2 font-mono text-xs ${strong}`}>
                      <FileCode2 className="h-3.5 w-3.5 text-[#d4af37]" /> {name}
                    </span>
                    <span className={`text-[11px] ${muted}`}>
                      {t("worldDeskRemainder.bldFileSize", { size: (new Blob([files[name]]).size / 1024).toFixed(1) })}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Conversational edits */}
            <div className="space-y-2">
              <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>
                <Wand2 className="mr-1.5 inline h-3.5 w-3.5 text-[#d4af37]" />
                {t("worldDeskRemainder.bldEditsTitle")}
              </p>
              <p className={`text-xs ${muted}`}>
                {t("worldDeskRemainder.bldEditsIntro", { cost: WEBSITE_EDIT_COST_VB })}
              </p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  className={deskInputCls(isLight)}
                  placeholder={t("worldDeskRemainder.bldEditPlaceholder")}
                  maxLength={WEBSITE_EDIT_MAX}
                  value={editRequest}
                  onChange={(e) => setEditRequest(e.target.value)}
                  aria-label={t("worldDeskRemainder.bldEditAria")}
                />
                <button
                  type="button"
                  className={goldBtn}
                  disabled={editing || !websiteEditReady(files, editRequest)}
                  onClick={() => void applyEdit()}
                >
                  {editing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Wand2 className="h-3.5 w-3.5" />
                  )}
                  {editing
                    ? t("worldDeskRemainder.bldApplying")
                    : t("worldDeskRemainder.bldApplyEdit", { cost: WEBSITE_EDIT_COST_VB })}
                </button>
              </div>
            </div>

            <p className={`rounded-xl border px-3 py-2 text-xs ${muted} ${isLight ? "border-[#C9A84C]/40" : "border-white/10"}`}>
              <span className={`font-semibold ${strong}`}>{t("worldDeskRemainder.bldOwnershipLead")}</span> {t("worldDeskRemainder.bldOwnershipBody")}
            </p>
          </div>
        ) : null}
      </div>
    </NativeCard>
  );
}
