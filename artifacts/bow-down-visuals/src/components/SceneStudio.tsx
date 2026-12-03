import { apiErrorMessage, apiThrowMessage, plainErrorText } from "../lib/api-error";
import { useState, useRef, useCallback, useEffect } from "react";
import {
  Camera, Clock, MapPin, Zap, Film, Loader2,
  Sparkles, Video, CheckCircle2, AlertCircle, AlertTriangle, X,
  ChevronDown, ChevronUp, RotateCcw,
  ArrowUp, ArrowDown, Trash2, Plus, Save, Eye,
  ShieldCheck, Flag, Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useCreditConfirm } from "@/contexts/CreditConfirmContext";
import type { SceneData } from "@/lib/scene-parser";
import { getPreviousClipUrl } from "@/lib/scene-chaining";
import { getCreditCost } from "@/lib/credit-costs";
import { modelSupportsEndFrame, endFrameForPayload } from "@/lib/scene-end-frame";
import { CLIP_FORMAT_OPTIONS, FORMAT_TO_RATIO, feedFormatHint, type ClipFormat } from "@/lib/feed-formats";
import type { ArtistVault } from "@/components/ArtistVaultSelector";
import { r2UploadFile } from "@/lib/r2-storage";
import { OutOfCredits } from "@/components/OutOfCredits";
import { vaultToPayload, requestImprovedPrompt, sceneSeedPrompt, isWeakPrompt, ImprovePromptError, type ImprovePromptErrorType } from "@/lib/prompt-improve";
import { composeScenePrompt } from "@/lib/scene-look";
import { LookRailsPanel } from "@/components/SceneStudio/LookRailsPanel";
import { EffectsRail } from "@/components/SceneStudio/EffectsRail";
import { Link } from "wouter";
import { buildProposedReferenceSet, mergeSceneCast, normalizeReferenceSet, planSceneReferences, sortReferenceSet, REFERENCE_ROLE_LABEL, type SceneReference } from "@/lib/scene-references";
import { fetchBrandKit } from "@/lib/brand-kit";
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/lib/i18n";

/* ─── Section color badges ──────────────────────────────────── */
const SECTION_COLORS: Record<string, string> = {
  intro:  "bg-white/[0.12] text-zinc-200 border-white/20",
  verse:  "bg-blue-500/20 text-blue-300 border-blue-500/30",
  hook:   "bg-primary/20 text-primary border-primary/30",
  chorus: "bg-primary/20 text-primary border-primary/30",
  bridge: "bg-cyan-500/20 text-cyan-300 border-cyan-500/30",
  outro:  "bg-rose-500/20 text-rose-300 border-rose-500/30",
  pre:    "bg-orange-500/20 text-orange-300 border-orange-500/30",
  break:  "bg-green-500/20 text-green-300 border-green-500/30",
};

function sectionColor(section: string): string {
  const lower = section.toLowerCase();
  for (const key of Object.keys(SECTION_COLORS)) {
    if (lower.includes(key)) return SECTION_COLORS[key]!;
  }
  return "bg-white/10 text-white/60 border-white/20";
}

/* Does the vault have a usable HTTPS reference photo for image-to-video? */
function hasReferencePhoto(vault: ArtistVault): boolean {
  const url = vault.reference_image_url?.trim();
  return !!url && /^https:\/\//i.test(url);
}

/** Details captured for an "Improve Prompt" failure so the badge can explain what happened. */
interface ImproveFailure {
  message: string;
  errorType: ImprovePromptErrorType;
}

/** Short label + color treatment per failure type, so users can tell at a glance whether retrying will help. */
const IMPROVE_FAILURE_STYLE: Record<ImprovePromptErrorType, { labelKey: string; className: string }> = {
  rate_limit:     { labelKey: "sceneStudio.failRateLimited",   className: "text-amber-400" },
  content_policy: { labelKey: "sceneStudio.failContentPolicy", className: "text-orange-400" },
  invalid_prompt: { labelKey: "sceneStudio.failInvalidPrompt", className: "text-red-400" },
  server_error:   { labelKey: "sceneStudio.failServerError",   className: "text-red-400" },
  unknown:        { labelKey: "sceneStudio.failImproveFailed", className: "text-red-400" },
};

/* ─── Build artist consistency prefix for Runway prompt ──────
   When a reference photo will be sent to Runway (image-to-video), the photo
   anchors the artist's face/look, so we use a short identity note and let the
   scene description dominate (gen4.5 image-to-video caps promptText at ~1000
   chars). Without a photo we fall back to the full text-only consistency block.
   Linked co-stars are described so they appear in the scene together. */
function buildConsistencyPrefix(
  vault: ArtistVault,
  outfitLabel?: string | null,
  coStars?: { name: string; role: string; description: string }[],
): string {
  const coStarBlock = (coStars ?? []).length > 0
    ? [
        "CO-STARS IN THIS SCENE:",
        ...(coStars ?? []).map(
          (c) => `- ${c.name} (${c.role}): ${c.description}`,
        ),
        "All characters above appear together in the same scene. Keep each character's identity distinct and consistent.",
        "---",
      ].join("\n")
    : "";

  if (hasReferencePhoto(vault)) {
    const parts: string[] = [
      `SAME ARTIST AS REFERENCE PHOTO: ${vault.artist_name}. Keep the exact same face, skin tone, hairstyle and identity from the reference image. Do NOT create a new person.`,
    ];
    if (outfitLabel) parts.push(`Outfit: ${outfitLabel} — dress the artist in this exact outfit.`);
    else if (vault.clothing_style) parts.push(`Clothing: ${vault.clothing_style}`);
    if (vault.do_not_change_rules) parts.push(`Do Not Change: ${vault.do_not_change_rules}`);
    if (coStarBlock) parts.push(coStarBlock);
    parts.push("---");
    return parts.join("\n");
  }

  const parts: string[] = [
    `CHARACTER CONSISTENCY — ACTIVE ARTIST: ${vault.artist_name}`,
    `Use ${vault.artist_name} as the main character. Do NOT create a random new person.`,
    `Keep the exact same face, skin tone, hairstyle, body type, tattoos, jewelry, clothing style, and overall identity throughout.`,
  ];
  if (vault.personality)         parts.push(`Description: ${vault.personality}`);
  if (vault.visual_style)        parts.push(`Visual Style: ${vault.visual_style}`);
  if (vault.hair)                parts.push(`Hair: ${vault.hair}`);
  if (vault.tattoos)             parts.push(`Tattoos: ${vault.tattoos}`);
  if (vault.jewelry)             parts.push(`Jewelry: ${vault.jewelry}`);
  if (vault.clothing_style)      parts.push(`Clothing: ${vault.clothing_style}`);
  if (vault.brand_colors)        parts.push(`Brand Colors: ${vault.brand_colors}`);
  if (vault.consistency_prompt)  parts.push(`Consistency Guide: ${vault.consistency_prompt}`);
  if (vault.do_not_change_rules) parts.push(`⛔ Do Not Change: ${vault.do_not_change_rules}`);
  if (coStarBlock) parts.push(coStarBlock);
  parts.push("---");
  return parts.join("\n");
}

/* Does the given URL look like a usable, already-generated clip we can chain from? */
function hasUsableClip(url: string | null | undefined): boolean {
  return !!url && /^https:\/\//i.test(url);
}

/* ─── Composite cast reference ───────────────────────────────────
   When multiple characters share a scene, stitch their reference photos
   side-by-side (with name labels) into one image so the video model sees
   every face. Uploads to the artist-references bucket and returns a URL. */
async function buildCastReference(
  characters: { name: string; imageUrl: string }[],
  userId: string,
  token: string | null,
): Promise<string | null> {
  const withPhotos = characters.filter((c) => /^https:\/\//i.test(c.imageUrl));
  if (withPhotos.length < 2) return withPhotos[0]?.imageUrl ?? null;

  try {
    const imgs = await Promise.all(
      withPhotos.map(
        (c) =>
          new Promise<{ img: HTMLImageElement; name: string }>((resolve, reject) => {
            const img = new Image();
            img.crossOrigin = "anonymous";
            img.onload = () => resolve({ img, name: c.name });
            img.onerror = reject;
            img.src = c.imageUrl;
          }),
      ),
    );

    const tileW = 512;
    const tileH = 768;
    const labelH = 44;
    const canvas = document.createElement("canvas");
    canvas.width = tileW * imgs.length;
    canvas.height = tileH + labelH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return withPhotos[0]?.imageUrl ?? null;

    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    imgs.forEach(({ img, name }, i) => {
      const x = i * tileW;
      /* cover-fit */
      const scale = Math.max(tileW / img.width, tileH / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      ctx.drawImage(img, x + (tileW - dw) / 2, (tileH - dh) / 2, dw, dh);
      /* name label */
      ctx.fillStyle = "rgba(0,0,0,0.75)";
      ctx.fillRect(x, tileH, tileW, labelH);
      ctx.fillStyle = "#C9A84C";
      ctx.font = "bold 24px Georgia, serif";
      ctx.textAlign = "center";
      ctx.fillText(name.slice(0, 24), x + tileW / 2, tileH + 30);
    });

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.9),
    );
    if (!blob) return withPhotos[0]?.imageUrl ?? null;

    const filePath = `${userId}/cast/${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`;
    const publicUrl = await r2UploadFile(filePath, blob, "image/jpeg", token);
    return publicUrl;
  } catch {
    /* fall back to the main character's photo */
    return withPhotos[0]?.imageUrl ?? null;
  }
}

/* Wardrobe outfit as returned by GET /api/artist-vaults/:vaultId/outfits */
interface WardrobeOutfit { id: string; label: string; image_url: string; is_default: boolean; }

/* ─── Identity Set pick (Higgsfield G4) ───────────────────────────────
   When the artist's vault holds a labeled identity set, the server
   picks the best-matching photo per shot and returns the pick + why.
   The pick is shown in the generator and can be overridden — never
   silent. Label maps mirror the API server's lib/identity-set.ts. */
interface IdentityPoolEntry {
  id: string;
  imageUrl: string;
  angle: string;
  expression: string;
  wardrobe: string | null;
  source: string;
  isMain: boolean;
  score: number;
}
interface IdentityPick {
  id: string;
  imageUrl: string;
  angle: string;
  expression: string;
  source: string;
  isMain: boolean;
  reason: string;
  overridden: boolean;
}
const IDENTITY_ANGLE_LABELS: Record<string, string> = {
  front: "front",
  three_quarter_left: i18n.t("sceneStudio.threeQuarterLeft"),
  three_quarter_right: i18n.t("sceneStudio.threeQuarterRight"),
  left_profile: i18n.t("sceneStudio.leftProfile"),
  right_profile: i18n.t("sceneStudio.rightProfile"),
  back: "back",
  full_body: "full-body",
  close_up: "close-up",
};
const IDENTITY_EXPRESSION_LABELS: Record<string, string> = {
  neutral: "neutral",
  smile: "smiling",
  laughing: "laughing",
  serious: "serious",
  intense: "intense",
  singing: "singing",
  sad: "sad",
  surprised: "surprised",
};

/* ─── Inline Runway clip generator ─────────────────────────── */interface RunwayGeneratorProps {
  scene: SceneData;
  onUpdate: (patch: Partial<SceneData>) => void;
  artistVault?: ArtistVault | null;
  projectId?: string | null;
  /** Increment to auto-trigger generation (skips confirm) for "Create All" */
  createAllTrigger?: number;
  /** Final clip URL of the immediately-preceding scene, if it has one.
   *  When present, its last frame is used as the image reference so wardrobe/
   *  lighting/pose flow naturally between scenes instead of resetting to the
   *  static vault photo. */
  previousClipUrl?: string | null;
}

export function InlineRunwayGenerator({ scene, onUpdate, artistVault, projectId, createAllTrigger, previousClipUrl }: RunwayGeneratorProps) {
  const { t } = useTranslation();
  const { getAccessToken, refreshProfile } = useAuth();
  const { user } = useAuth();
  const { toast } = useToast();
  const { confirmedFetch } = useConfirmedApi();

  const [isGenerating, setIsGenerating] = useState(false);
  const [taskId, setTaskId]             = useState<string | null>(null);
  const [progress, setProgress]         = useState<number | null>(null);
  const [error, setError]               = useState<string | null>(null);
  const [showRemoveConfirm, setShowRemoveConfirm] = useState(false);
  const [outOfCredits, setOutOfCredits] = useState(false);
  const [showFinalPrompt, setShowFinalPrompt] = useState(false);
  /* Video model selection — Seedance 2.5 is the premium option with longer
     scenes and higher resolution, priced per second. */
  const [clipModel, setClipModel]     = useState<"gen4.5" | "seedance2_5" | "veo3_1">("gen4.5");
  /* Output shape (#30): wide / vertical / square / feed portrait. Default
     stays vertical — the ratio this generator has always sent. */
  const [clipFormat, setClipFormat]   = useState<ClipFormat>("9:16");
  /* The server's authoritative format notice (e.g. "Generated wide,
     reframed to square") from the last submission/poll — shown verbatim. */
  const [formatNotice, setFormatNotice] = useState<string | null>(null);
  const [clipDuration, setClipDuration] = useState(5);
  const [clipRes, setClipRes]         = useState<"720p" | "1080p">("720p");
  /* Draft mode (Seedance only): cheap 480p preview for iterating on the shot.
     The server returns the seed; "Enhance" re-submits the same seed at 1080p. */
  const [draftMode, setDraftMode] = useState(false);
  const [draftSeed, setDraftSeed] = useState<number | null>(null);
  const [referenceSource, setReferenceSource] = useState<"previous_scene" | "vault_photo" | "none" | null>(
    scene.referenceSource ?? null,
  );
  /* Viral Effects picks for this scene — persisted on the scene record so
     they survive re-renders and ride the next generation. */
  const [pickedEffectIds, setPickedEffectIds] = useState<string[]>(scene.effectIds ?? []);
  function handleEffectChange(ids: string[]) {
    setPickedEffectIds(ids);
    onUpdate({ effectIds: ids });
  }
  /* Plain-language note from the server's submit response when the picked
     model did not receive the whole reference set (never silent). */
  const [referenceNote, setReferenceNote] = useState<string | null>(null);
  /* The creator's brand-kit logo — the style entry of the reference set. */
  const [brandLogoUrl, setBrandLogoUrl] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  /* ── Wardrobe: the artist's outfits, picked per scene. The picked outfit's
        image becomes the visual reference for generation (instead of the base
        vault photo), so the character wears that outfit in the clip. ── */
  const [outfits, setOutfits] = useState<WardrobeOutfit[]>([]);
  const [pickedOutfitId, setPickedOutfitId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setOutfits([]);
    setPickedOutfitId(null);
    const vaultId = artistVault?.id;
    if (!vaultId) return;
    (async () => {
      try {
        const token = await getAccessToken();
        const res = await fetch(`/api/artist-vaults/${vaultId}/outfits`, {
          headers: { Authorization: `Bearer ${token ?? ""}` },
        });
        if (!res.ok || cancelled) return;
        const data = await res.json();
        const list: WardrobeOutfit[] = data.outfits ?? [];
        setOutfits(list);
        const def = list.find((o) => o.is_default);
        if (def) setPickedOutfitId(def.id);
      } catch {
        /* wardrobe is optional — generation works without it */
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artistVault?.id]);

  /* ── Characters in this scene: multi-select co-stars per scene. ── */
  const [allVaults, setAllVaults] = useState<ArtistVault[]>([]);
  const [pickedCoStarIds, setPickedCoStarIds] = useState<Set<string>>(new Set());

  const pickedOutfit = outfits.find((o) => o.id === pickedOutfitId) ?? null;
  const outfitRefUrl = pickedOutfit && /^https:\/\//i.test(pickedOutfit.image_url)
    ? pickedOutfit.image_url
    : null;

  /* ── Identity Set: the per-shot reference pick from the character's
        labeled photo set. Empty for single-photo characters — their
        generation path below is byte-identical to before. Selection
        failures clear the pick and generation falls back to the main
        photo; the pick can never break a generation. ── */
  const [identityPick, setIdentityPick] = useState<IdentityPick | null>(null);
  const [identityPool, setIdentityPool] = useState<IdentityPoolEntry[]>([]);
  const [identitySetCount, setIdentitySetCount] = useState(0);
  const [identityOverrideId, setIdentityOverrideId] = useState<string | null>(null);

  useEffect(() => { setIdentityOverrideId(null); }, [artistVault?.id]);

  useEffect(() => {
    let cancelled = false;
    const vaultId = artistVault?.id;
    if (!vaultId) {
      setIdentityPick(null);
      setIdentityPool([]);
      setIdentitySetCount(0);
      return;
    }
    const timer = setTimeout(() => {
      (async () => {
        try {
          const token = await getAccessToken();
          const res = await fetch(`/api/artist-vaults/${vaultId}/identity-photos/select`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
            body: JSON.stringify({
              cameraMovement: scene.cameraMovement ?? null,
              promptText: scene.aiVideoPrompt ?? scene.action ?? null,
              actionText: scene.action ?? null,
              mood: scene.mood ?? null,
              wardrobeHint: pickedOutfit?.label ?? null,
              overridePhotoId: identityOverrideId,
            }),
          });
          if (!res.ok || cancelled) return;
          const data = await res.json() as {
            chosen: Omit<IdentityPick, "reason" | "overridden"> | null;
            reason: string;
            overridden: boolean;
            setCount: number;
            pool: IdentityPoolEntry[];
          };
          if (cancelled) return;
          setIdentitySetCount(data.setCount ?? 0);
          setIdentityPool(data.pool ?? []);
          setIdentityPick(
            data.chosen ? { ...data.chosen, reason: data.reason, overridden: data.overridden } : null,
          );
        } catch {
          /* identity selection is an enhancement — generation works without it */
          if (!cancelled) {
            setIdentityPick(null);
            setIdentityPool([]);
            setIdentitySetCount(0);
          }
        }
      })();
    }, 500);
    return () => { cancelled = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artistVault?.id, scene.cameraMovement, scene.aiVideoPrompt, scene.action, scene.mood, pickedOutfit?.label, identityOverrideId]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const token = await getAccessToken();
        const res = await fetch("/api/artist-vaults", {
          headers: { Authorization: `Bearer ${token ?? ""}` },
        });
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (!cancelled) setAllVaults(data.vaults ?? []);
      } catch {
        /* character picker is optional */
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── Linked co-stars: characters linked in the vault appear in scenes together. ──
     Declared before the reference-set proposal below because the
     proposal consumes it. Linked co-stars keep their vault id (the
     dedupe key — names collide) and their reference photo, so they can
     anchor generation like a picked co-star instead of being
     described to the model as text only. */
  const [coStars, setCoStars] = useState<{ id: string; name: string; role: string; description: string; imageUrl: string | null }[]>([]);
  useEffect(() => {
    let cancelled = false;
    setCoStars([]);
    const vaultId = artistVault?.id;
    if (!vaultId) return;
    (async () => {
      try {
        const token = await getAccessToken();
        const res = await fetch(`/api/artist-vaults/${vaultId}/links`, {
          headers: { Authorization: `Bearer ${token ?? ""}` },
        });
        if (!res.ok || cancelled) return;
        const data = await res.json();
        const list: { id: string; name: string; role: string; description: string; imageUrl: string | null }[] = (data.links ?? [])
          .filter((l: any) => l.character)
          .map((l: any) => ({
            id: l.character.id as string,
            name: l.character.artist_name ?? t("sceneStudio.costarFallback"),
            role: String(l.role ?? "collaborator").split("-").map((w: string) => w[0]?.toUpperCase() + w.slice(1)).join(" "),
            imageUrl: (l.character.reference_image_url as string | null) ?? null,
            description: [
              l.character.personality,
              l.character.visual_style,
              l.character.clothing_style,
              l.character.jewelry,
            ].filter(Boolean).join(". ") || "character",
          }));
        if (!cancelled) setCoStars(list);
      } catch {
        /* co-stars are optional — generation works without them */
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artistVault?.id]);

  /* ── Reference set (multi-reference generation) ──────────────────────
     Proposed from the creator's OWN seed sources — Artist Vault photo,
     picked co-stars, brand-kit logo — plus the scene's location plate,
     reconciled at render. Visible in the picker below with role labels;
     nothing is attached silently. Once the creator edits the set (a
     removal, a cast change) the approved set persists on the scene and
     wins over the live proposal. */
  const proposedReferenceSet: SceneReference[] = buildProposedReferenceSet({
    characterPhotoUrl: artistVault && hasReferencePhoto(artistVault) ? artistVault.reference_image_url : null,
    characterName: artistVault?.artist_name ?? null,
    /* Picked co-stars AND vault-linked co-stars, merged by vault id:
       a linked co-star's photo anchors generation exactly like a
       picked one's does (previously links were prompt-text only and
       the model invented their faces). */
    coStars: mergeSceneCast({
      leadId: artistVault?.id ?? null,
      picked: allVaults
        .filter((v) => pickedCoStarIds.has(v.id) && hasReferencePhoto(v))
        .map((v) => ({ id: v.id, name: v.artist_name, imageUrl: v.reference_image_url })),
      linked: coStars.map((c) => ({ id: c.id, name: c.name, imageUrl: c.imageUrl })),
    }).map((c) => ({ name: c.name, imageUrl: c.imageUrl ?? "" })),
    brandLogoUrl,
  });
  const baseReferenceSet: SceneReference[] = scene.referenceSet
    ? normalizeReferenceSet(scene.referenceSet)
    : proposedReferenceSet;
  const effectiveReferenceSet: SceneReference[] = (() => {
    const plate = scene.locationImageUrl;
    if (!plate || !/^https:\/\//i.test(plate)) {
      return baseReferenceSet.filter((r) => r.role !== "location");
    }
    if (baseReferenceSet.some((r) => r.role === "location" && r.url === plate)) {
      return baseReferenceSet;
    }
    return sortReferenceSet([
      ...baseReferenceSet.filter((r) => r.role !== "location"),
      {
        role: "location" as const,
        url: plate,
        label: scene.location?.trim() || t("sceneStudio.locationAlt"),
        source: "location_library",
      },
    ]);
  })();
  const referencePlan = planSceneReferences(clipModel, effectiveReferenceSet);

  /* Remove one entry — the approved set persists on the scene. Removing
     the location plate also clears the scene's location image, since the
     plate IS that reference (one source of truth). */
  function removeReference(url: string) {
    const removed = effectiveReferenceSet.find((r) => r.url === url);
    const patch: Partial<SceneData> = {
      referenceSet: effectiveReferenceSet.filter((r) => r.url !== url),
    };
    if (removed?.role === "location" && scene.locationImageUrl === url) {
      patch.locationImageUrl = null;
    }
    onUpdate(patch);
  }

  /* Brand kit (style reference source) — optional; the set works without it. */
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const kit = await fetchBrandKit(getAccessToken);
        if (!cancelled) setBrandLogoUrl(kit?.logoUrl ?? null);
      } catch {
        /* brand kit is optional — the reference set works without it */
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function toggleCoStar(id: string) {
    setPickedCoStarIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    /* Keep a materialized reference set in sync with the cast: a picked
       co-star's photo joins the set, an unpicked one leaves it. */
    if (scene.referenceSet) {
      const vault = allVaults.find((v) => v.id === id);
      if (vault && hasReferencePhoto(vault)) {
        const url = vault.reference_image_url!;
        if (pickedCoStarIds.has(id)) {
          onUpdate({ referenceSet: effectiveReferenceSet.filter((r) => r.url !== url) });
        } else if (!effectiveReferenceSet.some((r) => r.url === url)) {
          onUpdate({
            referenceSet: sortReferenceSet([
              ...effectiveReferenceSet,
              { role: "character", url, label: vault.artist_name, source: "artist_vault" },
            ]),
          });
        }
      }
    }
  }

  /* Manually picked co-stars + vault-linked co-stars, deduped by vault id. */
  const sceneCoStars = (() => {
    const seen = new Set<string>();
    const out: { id: string; name: string; role: string; description: string }[] = [];
    const push = (id: string, name: string, role: string, description: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ id, name, role, description });
    };
    for (const v of allVaults) {
      if (!pickedCoStarIds.has(v.id)) continue;
      if (v.id === artistVault?.id) continue;
      push(v.id, v.artist_name, t("sceneStudio.costarFallback"), [
        v.personality, v.visual_style, v.clothing_style, v.jewelry,
      ].filter(Boolean).join(". ") || "character");
    }
    return out;
  })();

  const onUpdateRef = useRef(onUpdate);
  useEffect(() => { onUpdateRef.current = onUpdate; });

  /* Merge vault-linked co-stars (deduped by vault id — two distinct
     characters can share a name, and name-matching silently dropped
     one of them from the prompt). */
  const sceneCoStarsWithLinks = (() => {
    const seenIds = new Set(sceneCoStars.map((o) => o.id));
    const out = [...sceneCoStars];
    for (const c of coStars) {
      if (seenIds.has(c.id)) continue;
      seenIds.add(c.id);
      out.push(c);
    }
    return out;
  })();

  function stopPolling() {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }
  useEffect(() => () => stopPolling(), []);

  /* Auto-trigger from "Create All Video Clips" — skip confirm step */
  const hasClipForTrigger = !!scene.demoClipUrl && scene.demoClipUrl.startsWith("http");
  useEffect(() => {
    if (!createAllTrigger) return;
    if (hasClipForTrigger || isGenerating || outOfCredits) return;
    void startGeneration({ skipConfirm: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [createAllTrigger]);

  /* Build the final prompt that will actually be sent to Runway.
     The base + Director's Look Rails weave live in the ONE shared composer
     (lib/scene-look.ts) — byte-identical to the old inline build when no
     look pick applies. */
  function buildFinalPrompt(): string {
    const basePrompt = composeScenePrompt(scene);

    if (artistVault) {
      const prefix = buildConsistencyPrefix(artistVault, pickedOutfit?.label ?? null, sceneCoStarsWithLinks);
      return `${prefix}\n${basePrompt}`;
    }
    return basePrompt;
  }

  async function autoSaveClip(clipUrl: string, jobId: string, finalPrompt: string) {
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/generated-clips", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
        body: JSON.stringify({
          projectId:   projectId ?? null,
          sceneId:     scene.id ?? null,
          title:       scene.section || scene.timestamp || i18n.t("sceneStudio.sceneClip"),
          prompt:      scene.aiVideoPrompt || null,
          finalPrompt,
          runwayJobId: jobId,
          /* The character this clip was made as (0142, G8). */
          artistVaultId: artistVault?.id ?? null,
          videoUrl:    clipUrl,
          status:      "completed",
        }),
      });

      if (res.ok) {
        /* Clip saved — refresh credits display so dashboard shows the deduction */
        refreshProfile();
      } else {
        const body = await res.json().catch(() => ({})) as { creditMessage?: string };
        const creditMsg = body.creditMessage ?? t("sceneStudio.saveFailedDesc");
        toast({ title: t("sceneStudio.saveFailedTitle"), description: creditMsg, variant: "destructive" });
        refreshProfile(); /* refresh regardless so credits are up to date */
      }
    } catch {
      /* The clip is already in the UI, but it did NOT persist — say so,
         exactly like the non-ok branch above; silence here would let
         the creator believe a clip was saved when it was not. */
      toast({ title: t("sceneStudio.saveFailedTitle"), description: t("sceneStudio.saveFailedDesc"), variant: "destructive" });
      refreshProfile();
    }
  }

  function startPolling(id: string, finalPrompt: string, usedReferenceSource: "previous_scene" | "vault_photo" | "none") {
    stopPolling();
    pollRef.current = setInterval(async () => {
      try {
        const token = await getAccessToken();
        const res = await fetch(`/api/generate-runway-clip/${id}`, {
          headers: { Authorization: `Bearer ${token ?? ""}` },
        });
        const data = await res.json() as { status: string; url?: string; progress?: number; error?: string; formatNotice?: string | null };
        if (data.status === "succeeded" && data.url) {
          /* The delivered clip's format truth (native / reframed / reframe
             failed) — replaces the picker hint with the server's words. */
          if (data.formatNotice !== undefined) setFormatNotice(data.formatNotice);
          stopPolling();
          setIsGenerating(false);
          setTaskId(null);
          /* Auto-save clip to DB immediately — before any UI update */
          void autoSaveClip(data.url, id, finalPrompt);
          onUpdateRef.current({
            demoClipUrl: data.url,
            provider: i18n.t("sceneStudio.runway"),
            generationStatus: "completed",
            promptUsed: finalPrompt,
            generatedAt: new Date().toISOString(),
            referenceSource: usedReferenceSource,
          });
          toast({ title: t("sceneStudio.clipReadyTitle"), description: t("sceneStudio.clipReadyDesc") });
        } else if (data.status === "failed" || data.status === "cancelled") {
          stopPolling();
          setIsGenerating(false);
          setError(apiErrorMessage(data, t("sceneStudio.errGenFailed")));
          onUpdateRef.current({ generationStatus: "failed" });
        } else {
          setProgress(typeof data.progress === "number" ? data.progress : null);
        }
      } catch {
        stopPolling();
        setIsGenerating(false);
        setError(t("sceneStudio.errPollNetwork"));
        onUpdateRef.current({ generationStatus: "failed" });
      }
    }, 5000);
  }

  async function startGeneration(opts?: { skipConfirm?: boolean; enhance?: boolean }) {
    const finalPrompt = buildFinalPrompt();
    const chaining = hasUsableClip(previousClipUrl);
    /* Enhance = re-render the draft's keeper at 1080p with the same seed. */
    const isEnhance = opts?.enhance === true && draftSeed !== null;

    setIsGenerating(true);
    setError(null);
    setProgress(null);
    setReferenceNote(null);
    setFormatNotice(null);
    /* Optimistic guess for the "generating…" badge — server confirms/corrects
       via the response's referenceSource once the extraction actually runs. */
    setReferenceSource(
      chaining ? "previous_scene" : artistVault && hasReferencePhoto(artistVault) ? "vault_photo" : "none",
    );

    try {
      const token = await getAccessToken();

      /* Build the visual reference: composite cast photo when co-stars are in the scene. */
      /* Identity Set: when the character has a labeled photo set, the
         per-shot pick (shown + overridable in the picker) replaces the
         single main photo as the vault reference. With no set,
         vaultPhotoUrl is exactly the main photo — unchanged behavior. */
      const identityRefUrl =
        identitySetCount >= 1 && identityPick && /^https:\/\//i.test(identityPick.imageUrl)
          ? identityPick.imageUrl
          : null;
      const vaultPhotoUrl: string | null =
        identityRefUrl ??
        (artistVault && hasReferencePhoto(artistVault) ? artistVault.reference_image_url : null);
      let referenceImageUrl: string | null =
        outfitRefUrl ??
        scene.locationImageUrl ??
        vaultPhotoUrl;
      const castMembers = [
        ...(artistVault && vaultPhotoUrl
          ? [{ name: artistVault.artist_name, imageUrl: vaultPhotoUrl }]
          : []),
        /* Picked + linked co-stars (merged by vault id): a linked
           co-star's face belongs in the composite cast photo too,
           not just in the prompt text. */
        ...mergeSceneCast({
          leadId: artistVault?.id ?? null,
          picked: allVaults
            .filter((v) => pickedCoStarIds.has(v.id) && hasReferencePhoto(v))
            .map((v) => ({ id: v.id, name: v.artist_name, imageUrl: v.reference_image_url! })),
          linked: coStars
            .filter((c) => !!c.imageUrl && /^https:\/\//i.test(c.imageUrl))
            .map((c) => ({ id: c.id, name: c.name, imageUrl: c.imageUrl! })),
        }).map((c) => ({ name: c.name, imageUrl: c.imageUrl! })),
      ];
      if (castMembers.length >= 2 && !chaining && !outfitRefUrl && !scene.locationImageUrl) {
        const composite = await buildCastReference(castMembers, user?.id ?? "anon", token);
        if (composite) referenceImageUrl = composite;
      }

      const res = await confirmedFetch("/api/generate-runway-clip", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token ?? ""}` },
        body: JSON.stringify({
          promptText: finalPrompt,
          negativePrompt: scene.negativePrompt ?? "",
          ratio: FORMAT_TO_RATIO[clipFormat],
          /* #30: the requested shape; the server resolves native vs
             nearest-ratio + Smart Reframe per model and reports it back. */
          format: clipFormat,
          referenceImageUrl,
          /* The scene's approved reference set — the server maps it onto
             what the picked model actually accepts and reports back any
             reduction in `references.note` (never a silent drop). */
          referenceSet: effectiveReferenceSet.length > 0 ? effectiveReferenceSet : undefined,
          previousClipUrl: chaining ? previousClipUrl : null,
          /* End frame: undefined (field omitted) for models whose API has
             no last frame — gen4.5 never receives the parameter. */
          endFrameImageUrl: endFrameForPayload(clipModel, scene.endFrameImageUrl),
          model: clipModel,
          durationSec: clipModel === "veo3_1" ? 8 : clipModel === "seedance2_5" ? clipDuration : 5,
          resolution: isEnhance ? "1080p" : clipRes,
          draft: clipModel === "seedance2_5" && draftMode && !isEnhance,
          seed: isEnhance ? draftSeed : undefined,
          /* Viral Effects: woven server-side into the prompt. Enhance
             re-renders keep the scene's effects too. */
          effectIds: pickedEffectIds.length > 0 ? pickedEffectIds : undefined,
        }),
        overrideCost: isEnhance ? enhanceCost : clipCost,
        overrideFeature: isEnhance ? i18n.t("sceneStudio.enhanceDraftTo1080p") : i18n.t("sceneStudio.generateVideoClip"),
        skipConfirm: opts?.skipConfirm,
      });
      if (!res) { setIsGenerating(false); setProgress(null); return; } // user cancelled
      const data = await res.json() as { taskId?: string; error?: string; referenceSource?: "previous_scene" | "vault_photo" | "none"; seed?: number; isDraft?: boolean; formatNotice?: string | null; references?: { mode: string; submitted: number; inSet: number; reduced: boolean; note: string | null } };
      setFormatNotice(data.formatNotice ?? null);
      if (!res.ok || !data.taskId) throw new Error(apiThrowMessage(data, t("sceneStudio.errCreateClip")));
      const resolvedSource = data.referenceSource ?? "none";
      setReferenceSource(resolvedSource);
      /* Surface the server's reference accounting (e.g. a single-image
         model using 1 of N set references) right where the creator looks. */
      setReferenceNote(data.references?.note ?? null);
      /* Keep the draft's seed so "Enhance to 1080p" can re-render it. */
      if (typeof data.seed === "number") setDraftSeed(data.seed);
      setTaskId(data.taskId);
      startPolling(data.taskId, finalPrompt, resolvedSource);
    } catch (e) {
      const msg = plainErrorText(e, t("sceneStudio.errStartGen"));
      setIsGenerating(false);
      if (msg === "out_of_credits") {
        setOutOfCredits(true);
        refreshProfile();
        return;
      }
      setError(msg);
      onUpdateRef.current({ generationStatus: "failed" });
    }
  }

  function handleRemoveClip() {
    stopPolling();
    setIsGenerating(false);
    setTaskId(null);
    setError(null);
    setProgress(null);
    setReferenceNote(null);
    setShowRemoveConfirm(false);
    onUpdateRef.current({
      demoClipUrl: null,
      generationStatus: null,
      provider: null,
      promptUsed: null,
      generatedAt: null,
      referenceSource: null,
    });
    setReferenceSource(null);
  }

  const hasClip = !!scene.demoClipUrl && scene.demoClipUrl.startsWith("http");
  const finalPromptPreview = buildFinalPrompt();
  const hasArtist = !!artistVault;
  const willChain = hasUsableClip(previousClipUrl);

  /* Site-credit cost for the current picker selection. The per-second rates
     must match the server's SEEDANCE per-tier defaults (300 at 720p, 600 at 1080p,
     200 for drafts). */
  const SEEDANCE_CREDITS_PER_SEC_CLIENT_720P = 300;
  const SEEDANCE_CREDITS_PER_SEC_CLIENT_1080P = 600;
  const SEEDANCE_CREDITS_PER_SEC_CLIENT_DRAFT = 200;
  /* Veo 3.1 "Cinematic": fixed 8s clips at 150/sec = 1,200 VB per clip
     (owner ruling Oct 27, 2026 — premium upsell, not hidden; must match
     server VEO_CREDITS_PER_SEC_DEFAULT). */
  const VEO_CREDITS_PER_SEC_CLIENT = 150;
  const VEO_CLIP_DURATION_CLIENT = 8;
  /* Gen4.5 "Standard": flat per-clip price from the FE credit registry —
     the same entry confirmedFetch confirms against. The registry mirrors
     GEN45_CREDIT_COST in the server rail (routes/generate/clip-pricing.ts),
     which charges 400 VB flat. This value feeds BOTH the "Generate costs …"
     line and the spend-confirm dialog's overrideCost (both read clipCost),
     so the quoted price can never again drift from the charge — the old
     hard-coded 5 quoted 5 while the rail charged 400 (price audit #1,
     2026-11-02). */
  const GEN45_CLIP_COST_CLIENT = getCreditCost("/api/generate-runway-clip")?.cost ?? 400;
  const isDraftRequest = clipModel === "seedance2_5" && draftMode;
  const clipCost = clipModel === "veo3_1"
    ? VEO_CLIP_DURATION_CLIENT * VEO_CREDITS_PER_SEC_CLIENT
    : clipModel === "seedance2_5"
      ? clipDuration * (isDraftRequest ? SEEDANCE_CREDITS_PER_SEC_CLIENT_DRAFT : clipRes === "1080p" ? SEEDANCE_CREDITS_PER_SEC_CLIENT_1080P : SEEDANCE_CREDITS_PER_SEC_CLIENT_720P)
      : GEN45_CLIP_COST_CLIENT;
  /* Enhance cost: re-render the draft's keeper at 1080p. */
  const enhanceCost = clipModel === "seedance2_5" ? clipDuration * SEEDANCE_CREDITS_PER_SEC_CLIENT_1080P : 0;
  const genTimeHint = clipModel === "veo3_1" ? t("sceneStudio.timeVeo") : clipModel === "seedance2_5" ? t("sceneStudio.timeSeedance") : t("sceneStudio.timeStandard");

  /* Human-readable label for whichever reference the last/next generation used or will use. */
  function referenceLabel(source: "previous_scene" | "vault_photo" | "none" | null): string | null {
    if (source === "previous_scene") return t("sceneStudio.refChained");
    if (source === "vault_photo") return t("sceneStudio.refVaultPhoto");
    return null;
  }

  /* Generating state */
  if (isGenerating) {
    const label = referenceLabel(referenceSource);
    return (
      <div className="flex items-start gap-3 px-4 py-3 rounded-xl border border-primary/25 bg-primary/5">
        <Loader2 className="h-4 w-4 text-primary animate-spin shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-bold text-primary/90">{t("sceneStudio.generatingClip")}</p>
          {label && (
            <p className="text-[10px] text-primary/60 mt-0.5 flex items-center gap-1" data-testid="text-reference-source">
              <ShieldCheck className="h-3 w-3" /> {label}
            </p>
          )}
          {referenceNote && (
            <p className="text-[10px] text-primary/60 mt-0.5" data-testid="text-reference-note">
              {referenceNote}
            </p>
          )}
          <p className="text-[11px] text-white/50 mt-0.5">{genTimeHint}</p>
          {progress !== null && (
            <div className="mt-2 h-1 w-full rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-primary rounded-full transition-all duration-1000"
                style={{ width: `${Math.round(progress * 100)}%` }}
              />
            </div>
          )}
          {taskId && (
            <p className="text-[9px] text-white/50 font-mono mt-1">Task: {taskId.slice(0, 16)}…</p>
          )}
        </div>
      </div>
    );
  }

  /* Out of credits */
  if (outOfCredits) {
    return <OutOfCredits />;
  }

  /* Error state */
  if (error) {
    return (
      <div className="flex items-start gap-3 px-4 py-3 rounded-xl border border-red-500/30 bg-red-500/5">
        <AlertCircle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-bold text-red-300">{t("sceneStudio.generationFailed")}</p>
          <p role="alert" className="text-[11px] text-red-400/70 mt-0.5 break-words">{error}</p>
        </div>
        <button
          aria-label={t("sceneStudio.dismissAria")}
          onClick={() => { setError(null); }}
          className="text-white/50 hover:text-white/60 transition-colors shrink-0"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    );
  }

  /* Has clip */
  if (hasClip) {
    return (
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[10px] font-bold text-green-400 uppercase tracking-widest">
            <CheckCircle2 className="h-3 w-3" /> {t("sceneStudio.clipReadyBadge")}
          </span>
          {referenceLabel(scene.referenceSource ?? referenceSource) && (
            <span
              className="flex items-center gap-1 text-[9px] font-semibold text-primary/60"
              data-testid="text-reference-source"
            >
              <ShieldCheck className="h-2.5 w-2.5" /> {referenceLabel(scene.referenceSource ?? referenceSource)}
            </span>
          )}
          {showRemoveConfirm ? (
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] text-white/50">{t("sceneStudio.removeClipQ")}</span>
              <button
                onClick={handleRemoveClip}
                className="text-[10px] font-bold text-red-400 hover:text-red-300 transition-colors"
              >{t("sceneStudio.yesLabel")}</button>
              <button
                onClick={() => setShowRemoveConfirm(false)}
                className="text-[10px] text-white/50 hover:text-white/60 transition-colors"
              >{t("sceneStudio.noLabel")}</button>
            </div>
          ) : (
            <button
              onClick={() => setShowRemoveConfirm(true)}
              className="text-[10px] text-white/50 hover:text-white/50 transition-colors flex items-center gap-1"
            >
              <RotateCcw className="h-2.5 w-2.5" /> {t("sceneStudio.regenerate")}
            </button>
          )}
        </div>
        <video
          src={scene.demoClipUrl!}
          controls
          playsInline
          className="w-full rounded-xl bg-black border border-white/10 max-h-64"
        />
        {/* CREATE → PROMOTE handoff: a finished clip (effected or not) goes
            straight into the Promo Clips desk; the clip is already saved
            to the creator's library by autoSaveClip. */}
        <div className="flex items-center gap-2">
          <Link
            href="/video-editor?tab=promo-clips"
            data-testid="link-make-promo-clip"
            className="inline-flex items-center gap-1.5 text-[11px] font-bold px-3 py-1.5 rounded-full border border-primary/50 bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
          >
            <Film className="h-3 w-3" /> {t("sceneStudio.makePromoClip")}
          </Link>
          <span className="text-[10px] text-white/50">{t("sceneStudio.promoClipSub")}</span>
        </div>
      </div>
    );
  }

  /* Idle — show generate button + final prompt preview */
  return (
    <div className="space-y-3">
      {/* Reference/consistency badge — scene-chain takes priority over the vault photo */}
      {/* Wardrobe outfit picker — per scene. The picked outfit's photo becomes
          the visual reference so the artist wears it in this scene's clip. */}
      {hasArtist && outfits.length > 0 && (
        <div className="px-3 py-2 rounded-lg bg-white/[0.03] border border-white/[0.08]" data-testid="outfit-picker">
          <p className="text-[10px] font-bold text-white/50 uppercase tracking-wider mb-1.5">
            {t("sceneStudio.outfitHeading")}
          </p>
          <div className="flex gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => setPickedOutfitId(null)}
              title={t("sceneStudio.outfitBaseTitle")}
              className={`relative h-11 w-11 rounded-lg overflow-hidden border-2 transition-all shrink-0 ${
                pickedOutfitId === null ? "border-primary" : "border-transparent opacity-60 hover:opacity-100"
              }`}
            >
              {artistVault!.reference_video_url ? (
                <video src={artistVault!.reference_video_url} poster={artistVault!.reference_image_url ?? undefined} preload="none" muted loop playsInline className="h-full w-full object-cover object-top" />
              ) : artistVault!.reference_image_url ? (
                <img src={artistVault!.reference_image_url} alt={t("sceneStudio.baseLookAlt")} className="h-full w-full object-cover object-top" />
              ) : (
                <span className="flex h-full w-full items-center justify-center bg-white/10 text-[9px] text-white/50 font-bold">{t("sceneStudio.baseFallback")}</span>
              )}
            </button>
            {outfits.map((o) => (
              <button aria-label={o.label}
                key={o.id}
                type="button"
                onClick={() => setPickedOutfitId(o.id)}
                title={o.label}
                className={`relative h-11 w-11 rounded-lg overflow-hidden border-2 transition-all shrink-0 ${
                  pickedOutfitId === o.id ? "border-primary" : "border-transparent opacity-60 hover:opacity-100"
                }`}
              >
                <img src={o.image_url} alt={o.label} className="h-full w-full object-cover object-top" loading="lazy" />
              </button>
            ))}
          </div>
          <p className="text-[10px] text-white/50 mt-1.5">
            {pickedOutfit ? <>{t("sceneStudio.wearingLead")} <span className="text-white/70 font-semibold">{pickedOutfit.label}</span></> : t("sceneStudio.baseVaultLook")}
          </p>
        </div>
      )}

      {/* Identity Set picker — the server picks the best-matching identity
          photo for this shot and says why; tap any photo to override.
          Rendered only when the character actually has a set. */}
      {hasArtist && identitySetCount >= 1 && identityPool.length >= 2 && identityPick && (
        <div className="px-3 py-2 rounded-lg bg-white/[0.03] border border-white/[0.08]" data-testid="identity-picker">
          <p className="text-[10px] font-bold text-white/50 uppercase tracking-wider mb-1.5">
            {t("sceneStudio.identityHeading")}
          </p>
          <div className="flex gap-1.5 flex-wrap">
            {identityPool.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setIdentityOverrideId(p.id)}
                title={`${IDENTITY_ANGLE_LABELS[p.angle] ?? p.angle} · ${IDENTITY_EXPRESSION_LABELS[p.expression] ?? p.expression}${p.isMain ? ` · ${t("sceneStudio.mainPhoto")}` : ""}${p.source === "generated" ? ` · ${t("sceneStudio.aiGenerated")}` : ""}`}
                className={`relative h-11 w-11 rounded-lg overflow-hidden border-2 transition-all shrink-0 ${
                  identityPick.id === p.id ? "border-primary" : "border-transparent opacity-60 hover:opacity-100"
                }`}
              >
                <img src={p.imageUrl} alt={IDENTITY_ANGLE_LABELS[p.angle] ?? p.angle} className="h-full w-full object-cover object-top" loading="lazy" />
                {p.source === "generated" && (
                  <span className="absolute bottom-0 right-0 px-1 py-px text-[8px] font-black uppercase bg-amber-400 text-black rounded-tl-md">{t("sceneStudio.ai")}</span>
                )}
              </button>
            ))}
          </div>
          <p className="text-[10px] text-white/50 mt-1.5" data-testid="text-identity-pick-reason">
            <span className="text-white/70 font-semibold">
              {IDENTITY_ANGLE_LABELS[identityPick.angle] ?? identityPick.angle}
              {" · "}
              {IDENTITY_EXPRESSION_LABELS[identityPick.expression] ?? identityPick.expression}
              {identityPick.isMain ? ` · ${t("sceneStudio.mainPhoto")}` : ""}
              {identityPick.source === "generated" ? ` · ${t("sceneStudio.aiGenerated")}` : ""}
            </span>
            {" — "}
            {identityPick.reason}
          </p>
        </div>
      )}

      {/* Characters in this scene — multi-select co-stars */}
      {allVaults.length > 1 && (
        <div className="px-3 py-2 rounded-lg bg-white/[0.03] border border-white/[0.08]" data-testid="costar-picker">
          <p className="text-[10px] font-bold text-white/50 uppercase tracking-wider mb-1.5">
            {t("sceneStudio.costarHeading")}
          </p>
          <div className="flex gap-1.5 flex-wrap">
            {allVaults.filter((v) => v.id !== artistVault?.id).map((v) => {
              const selected = pickedCoStarIds.has(v.id);
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => toggleCoStar(v.id)}
                  title={v.artist_name}
                  className={`relative h-11 w-11 rounded-lg overflow-hidden border-2 transition-all shrink-0 ${
                    selected ? "border-primary" : "border-transparent opacity-60 hover:opacity-100"
                  }`}
                >
                  {v.reference_video_url ? (
                    <video src={v.reference_video_url} poster={v.reference_image_url ?? undefined} preload="none" muted loop playsInline className="h-full w-full object-cover object-top" />
                  ) : v.reference_image_url ? (
                    <img src={v.reference_image_url} alt={v.artist_name} className="h-full w-full object-cover object-top" loading="lazy" />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center bg-white/10 text-[9px] text-white/50 font-bold">
                      {v.artist_name.slice(0, 2).toUpperCase()}
                    </span>
                  )}
                  {selected && (
                    <span className="absolute inset-0 flex items-center justify-center bg-primary/30">
                      <CheckCircle2 className="h-5 w-5 text-white" />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          <p className="text-[10px] text-white/50 mt-1.5">
            {sceneCoStarsWithLinks.length > 0
              ? <>{t("sceneStudio.inSceneLead")} <span className="text-white/70 font-semibold">{sceneCoStarsWithLinks.map((c) => c.name).join(", ")}</span></>
              : t("sceneStudio.costarHint")}
          </p>
        </div>
      )}

      {willChain ? (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-primary/8 border border-primary/20" data-testid="text-reference-source">
          <ShieldCheck className="h-3.5 w-3.5 text-primary shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-[10px] font-bold text-primary uppercase tracking-wider">
              {t("sceneStudio.chainedTitle")}
            </p>
            <p className="text-[10px] text-white/50 leading-snug">
              {t("sceneStudio.chainedDesc")}
            </p>
          </div>
        </div>
      ) : hasArtist && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-primary/8 border border-primary/20" data-testid="text-reference-source">
          <ShieldCheck className="h-3.5 w-3.5 text-primary shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-[10px] font-bold text-primary uppercase tracking-wider">
              {t("sceneStudio.consistencyTitle")}
            </p>
            <p className="text-[10px] text-white/50 leading-snug">
              {t("sceneStudio.descArtistMain", { name: artistVault!.artist_name })}
              {pickedOutfit
                ? t("sceneStudio.descOutfit", { label: pickedOutfit.label })
                : hasReferencePhoto(artistVault!)
                  ? t("sceneStudio.descPhotoRef")
                  : t("sceneStudio.descTextOnly")}
            </p>
          </div>
        </div>
      )}

      {/* Final Prompt preview */}
      <div>
        <button aria-expanded={showFinalPrompt}
          onClick={() => setShowFinalPrompt((s) => !s)}
          className="flex items-center gap-1.5 text-[10px] font-bold text-white/50 hover:text-white/60 transition-colors mb-1.5"
        >
          <Eye className="h-3 w-3" />
          {showFinalPrompt ? t("sceneStudio.hideFinalPrompt") : t("sceneStudio.previewFinalPrompt")}
          {showFinalPrompt ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
        {showFinalPrompt && (
          <pre className="text-[10px] text-white/50 leading-relaxed whitespace-pre-wrap bg-white/[0.025] border border-white/[0.06] rounded-lg px-3 py-2.5 font-mono max-h-48 overflow-y-auto">
            {finalPromptPreview}
          </pre>
        )}
      </div>

      {/* Model + duration picker */}
      <div className="space-y-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[10px] font-bold text-white/50 uppercase tracking-wider">{t("sceneStudio.modelLabel")}</span>
          {([
            { id: "gen4.5", label: t("sceneStudio.modelStandard") },
            { id: "seedance2_5", label: t("sceneStudio.modelPremium") },
            { id: "veo3_1", label: t("sceneStudio.modelCinematic") },
          ] as const).map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setClipModel(m.id)}
              data-testid={`model-pick-${m.id}`}
              className={`text-[11px] font-bold px-2.5 py-1 rounded-full border transition-colors ${
                clipModel === m.id
                  ? "border-primary/60 bg-primary/15 text-primary"
                  : "border-white/10 bg-white/5 text-white/50 hover:text-white/70"
              }`}
            >
              {m.label}
              {m.id === "seedance2_5" && (
                <span className="ml-1 text-[9px] font-black uppercase tracking-wide text-primary/80">{t("sceneStudio.proBadge")}</span>
              )}
            </button>
          ))}
        </div>
        {/* Shape picker (#30): square + feed portrait beside wide/vertical.
            The hint says exactly how the picked model will produce the
            shape — native, or generated at the nearest ratio and Smart
            Reframed — and the server's own notice replaces it on submit. */}
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[10px] font-bold text-white/50 uppercase tracking-wider">{t("sceneStudio.shapeLabel")}</span>
          {CLIP_FORMAT_OPTIONS.map((o) => (
            <button
              key={o.format}
              type="button"
              onClick={() => { setClipFormat(o.format); setFormatNotice(null); }}
              data-testid={`format-pick-${o.format}`}
              title={o.blurb}
              className={`text-[11px] font-bold px-2.5 py-1 rounded-full border transition-colors ${
                clipFormat === o.format
                  ? "border-primary/60 bg-primary/15 text-primary"
                  : "border-white/10 bg-white/5 text-white/50 hover:text-white/70"
              }`}
            >
              {o.label}
            </button>
          ))}
        </div>
        {(formatNotice ?? feedFormatHint(clipModel, clipFormat, hasArtist || willChain)) && (
          <p data-testid="format-hint" className="text-[10px] text-white/50">
            {formatNotice ?? feedFormatHint(clipModel, clipFormat, hasArtist || willChain)}
          </p>
        )}
        {clipModel === "seedance2_5" && (
          <>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[10px] font-bold text-white/50 uppercase tracking-wider">{t("sceneStudio.lengthLabel")}</span>
            {[5, 10, 15, 30].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setClipDuration(d)}
                data-testid={`duration-pick-${d}s`}
                className={`text-[11px] font-bold px-2.5 py-1 rounded-full border transition-colors ${
                  clipDuration === d
                    ? "border-primary/60 bg-primary/15 text-primary"
                    : "border-white/10 bg-white/5 text-white/50 hover:text-white/70"
                }`}
              >
                {d}{t("sceneStudio.s")} </button>
            ))}
            <span className="text-[10px] font-bold text-white/50 uppercase tracking-wider ml-2">{t("sceneStudio.qualityLabel")}</span>
            {draftMode ? (
              <span className="text-[11px] font-bold px-2.5 py-1 rounded-full border border-primary/60 bg-primary/15 text-primary">
                {t("sceneStudio.draftPill")}
              </span>
            ) : (
              (["720p", "1080p"] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setClipRes(r)}
                  data-testid={`res-pick-${r}`}
                  className={`text-[11px] font-bold px-2.5 py-1 rounded-full border transition-colors ${
                    clipRes === r
                      ? "border-primary/60 bg-primary/15 text-primary"
                      : "border-white/10 bg-white/5 text-white/50 hover:text-white/70"
                  }`}
                >
                  {r}
                </button>
              ))
            )}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              role="switch"
              aria-checked={draftMode}
              onClick={() => setDraftMode(!draftMode)}
              data-testid="draft-mode-toggle"
              className="flex items-center gap-2 text-[11px] font-bold text-white/60 hover:text-white transition bdv-touch-target"
            >
              <span className={`relative h-5 w-9 rounded-full transition ${draftMode ? "bg-primary" : "bg-white/15"}`}>
                <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${draftMode ? "left-[18px]" : "left-0.5"}`} />
              </span>
              {t("sceneStudio.draftModeLabel")}
              <span className="text-[9px] font-black uppercase tracking-wide text-emerald-400/80">{t("sceneStudio.savePct")}</span>
            </button>
            {draftMode && (
              <span className="text-[10px] text-white/50">
                {t("sceneStudio.draftNote")}
              </span>
            )}
          </div>
          </>
        )}
      </div>

      {/* End frame (last-frame keyframe) — only models whose API accepts a
          last frame (Premium / Cinematic). For Standard the control is
          absent entirely, never shown disabled. */}
      {modelSupportsEndFrame(clipModel) && (
        <EndFramePicker scene={scene} onPick={onUpdate} />
      )}
      {/* Viral Effects rail — generation-time effect recipes + Turbo Effect Match */}
      <EffectsRail
        scene={scene}
        pickedIds={pickedEffectIds}
        onChange={handleEffectChange}
        getAccessToken={getAccessToken}
      />
      {/* Reference set — the images this scene shows the model, assembled
          from the creator's own vault / locations / brand kit. Every entry
          is labeled with its role and can be removed (removals persist on
          the scene); the picked model's real capacity is stated plainly. */}
      {effectiveReferenceSet.length > 0 && (
        <div className="px-3 py-2 rounded-lg bg-white/[0.03] border border-white/[0.08]" data-testid="reference-set-picker">
          <p className="text-[10px] font-bold text-white/50 uppercase tracking-wider mb-1.5">
            {t("sceneStudio.refSetHeading")}
          </p>
          <div className="flex gap-1.5 flex-wrap">
            {effectiveReferenceSet.map((r) => (
              <div
                key={r.url}
                className="relative h-11 w-11 rounded-lg overflow-hidden border border-white/10 shrink-0"
                title={`${REFERENCE_ROLE_LABEL[r.role]} — ${r.label}`}
              >
                <img src={r.url} alt={r.label} className="h-full w-full object-cover object-top" loading="lazy" />
                <button aria-label={t("sceneStudio.removeAria", { label: r.label })}
                  type="button"
                  onClick={() => removeReference(r.url)}
                  title={t("sceneStudio.removeAria", { label: r.label })}
                  data-testid={`reference-remove-${r.role}`}
                  className="absolute top-0 right-0 bg-black/70 text-white/80 hover:text-white rounded-bl-md p-0.5"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
                <span className="absolute bottom-0 inset-x-0 bg-black/60 text-[7px] font-bold uppercase tracking-wide text-white/80 text-center leading-tight py-px pointer-events-none">
                  {REFERENCE_ROLE_LABEL[r.role]}
                </span>
              </div>
            ))}
          </div>
          {referencePlan.summary && (
            <p className="text-[10px] text-white/50 mt-1.5" data-testid="reference-plan-note">
              {referencePlan.summary}
            </p>
          )}
        </div>
      )}

      {/* Generate controls — credit confirmation handled by the universal popup */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs text-white/50">{t("sceneStudio.generateCosts", { cost: clipCost.toLocaleString("en-US") })}</span>
        <Button
          size="sm"
          onClick={() => startGeneration()}
          className="gap-2 border border-primary/30 bg-primary/10 text-primary hover:bg-primary/20 font-bold text-xs h-8"
          variant="outline"
          data-testid={`btn-generate-runway`}
        >
          <Video className="h-3.5 w-3.5" />
          {isDraftRequest ? t("sceneStudio.generateDraft") : t("sceneStudio.generateClip")}
        </Button>
        {/* Enhance: re-render the draft keeper at 1080p with the same seed */}
        {hasClip && draftSeed !== null && draftMode && (
          <Button
            size="sm"
            onClick={() => startGeneration({ enhance: true })}
            className="gap-2 bg-primary text-black hover:bg-primary/90 font-bold text-xs h-8"
            data-testid="btn-enhance-draft"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {t("sceneStudio.enhanceBtn", { cost: enhanceCost.toLocaleString("en-US") })}
          </Button>
        )}
      </div>
    </div>
  );
}

/* ─── End-frame picker ──────────────────────────────────────────
   Optional last-frame keyframe for the scene: the image the generated
   clip must land on. Picked from — or uploaded into — the same Locations
   library the scene's start/location image comes from. Only rendered
   for models whose API accepts a last frame (lib/scene-end-frame). */
function EndFramePicker({ scene, onPick }: {
  scene: SceneData;
  onPick: (patch: Partial<SceneData>) => void;
}) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [locations, setLocations] = useState<LibraryLocation[] | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open && locations === null) {
      void fetchLocationsLibrary(getAccessToken).then(setLocations);
    }
  }, [open, locations, getAccessToken]);

  async function handleUpload(file: File) {
    setUploading(true);
    try {
      const token = await getAccessToken();
      const form = new FormData();
      form.append("image", file);
      form.append("label", i18n.t("sceneStudio.endFrameSceneSceneNumber", { sceneNumber: scene.sceneNumber }));
      const res = await fetch("/api/locations/upload", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: form,
      });
      const data = (await res.json()) as { location?: { image_url?: string }; error?: string };
      const url = data.location?.image_url;
      if (!res.ok || !url) throw new Error(apiErrorMessage(data, t("sceneStudio.uploadFailedTitle")));
      /* The upload joined the Locations library — drop the shared cache so
         the next open lists it alongside the other library images. */
      locationsCache = null;
      locationsFetch = null;
      setLocations(null);
      onPick({ endFrameImageUrl: url });
      setOpen(false);
      toast({ title: t("sceneStudio.endFrameSetTitle"), description: t("sceneStudio.endFrameSetDesc") });
    } catch (e) {
      toast({
        title: t("sceneStudio.uploadFailedTitle"),
        description: plainErrorText(e, t("sceneStudio.tryAgainFallback")),
        variant: "destructive",
      });
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="relative">
      <div className="flex items-center gap-2">
        <span className="text-[9px] font-black text-white/50 uppercase tracking-widest flex items-center gap-1.5 shrink-0">
          <Flag className="h-2.5 w-2.5" /> {t("sceneStudio.endFrameLabel")}
        </span>
        {scene.endFrameImageUrl ? (
          <div className="flex items-center gap-2 rounded-xl border border-primary/30 bg-primary/[0.07] pl-1 pr-2 py-1">
            <img
              src={scene.endFrameImageUrl}
              alt={t("sceneStudio.endFrameAlt")}
              className="h-8 w-12 rounded-lg object-cover"
            />
            <span className="text-xs font-semibold text-white/80 max-w-[160px] truncate">
              {t("sceneStudio.clipLandsHere")}
            </span>
            <button
              onClick={() => onPick({ endFrameImageUrl: null })}
              className="text-white/50 hover:text-white/80 transition-colors"
              title={t("sceneStudio.clearEndFrame")}
              aria-label={t("sceneStudio.clearEndFrame")}
              data-testid="end-frame-clear"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <button aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            className="flex items-center gap-1.5 h-8 px-3 rounded-lg border border-white/10 bg-white/[0.03] text-white/50 text-xs font-bold hover:text-white/80 hover:border-white/20 transition-colors"
            data-testid="end-frame-open"
          >
            <Flag className="h-3.5 w-3.5" />
            {t("sceneStudio.setEndFrame")}
            {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
        )}
      </div>

      {open && !scene.endFrameImageUrl && (
        <div className="absolute z-30 mt-2 w-[320px] max-w-[80vw] rounded-xl border border-white/10 bg-zinc-950 p-3 shadow-2xl shadow-black/60">
          <p className="text-[11px] text-white/50 leading-relaxed mb-2">
            {t("sceneStudio.endFrameIntroLead")} <span className="text-white/80 font-semibold">{t("sceneStudio.endFrameIntroEm")}</span> {t("sceneStudio.endFrameIntroTail")}
          </p>
          {locations === null ? (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-white/50" />
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 max-h-[280px] overflow-y-auto">
              {locations.map((l) => (
                <button
                  key={l.id}
                  onClick={() => {
                    onPick({ endFrameImageUrl: l.image_url });
                    setOpen(false);
                  }}
                  className="group rounded-lg overflow-hidden border border-white/10 hover:border-primary/50 transition-colors text-left"
                  title={t("sceneStudio.endFrameOnTitle", { label: l.label })}
                >
                  <img src={l.image_url} alt={l.label} className="h-16 w-full object-cover" loading="lazy" />
                  <p className="px-2 py-1.5 text-[11px] font-semibold text-white/70 group-hover:text-white truncate">
                    {l.label}
                  </p>
                </button>
              ))}
              <button
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
                className="rounded-lg border border-dashed border-white/15 hover:border-primary/50 transition-colors flex flex-col items-center justify-center gap-1 min-h-[92px] text-white/50 hover:text-white/80 disabled:opacity-50"
                data-testid="end-frame-upload"
              >
                {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                <span className="text-[11px] font-semibold">{uploading ? t("sceneStudio.uploading") : t("sceneStudio.uploadImage")}</span>
              </button>
            </div>
          )}
          {locations !== null && locations.length === 0 && (
            <p className="text-[11px] text-white/50 mt-2">{t("sceneStudio.locationsNote")}</p>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void handleUpload(f);
            }}
          />
        </div>
      )}
    </div>
  );
}

/* ─── Location picker ───────────────────────────────────────────
   Visual picker for the user's Locations library (/locations). Picking sets
   the scene's location label + locationImageUrl; clearing restores free text.
   The library is fetched once per page load and shared across scene cards. */
interface LibraryLocation {
  id: string;
  label: string;
  image_url: string;
}

let locationsCache: LibraryLocation[] | null = null;
let locationsFetch: Promise<LibraryLocation[]> | null = null;

function fetchLocationsLibrary(getAccessToken: () => Promise<string | null>): Promise<LibraryLocation[]> {
  if (locationsCache) return Promise.resolve(locationsCache);
  if (!locationsFetch) {
    locationsFetch = (async () => {
      try {
        const token = await getAccessToken();
        const res = await fetch("/api/locations", {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) throw new Error("locations library failed to load");
        const data = (await res.json()) as { locations?: LibraryLocation[] };
        /* Only a successful load may enter the shared cache: a failure
           cached as [] would dress up as "No locations saved yet." for
           the whole page session and never retry. */
        locationsCache = data.locations ?? [];
        return locationsCache;
      } catch (err) {
        locationsFetch = null;
        throw err;
      }
    })();
  }
  return locationsFetch;
}

function LocationPicker({ scene, onPick }: {
  scene: SceneData;
  onPick: (patch: Partial<SceneData>) => void;
}) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [open, setOpen] = useState(false);
  const [locations, setLocations] = useState<LibraryLocation[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadNonce, setLoadNonce] = useState(0);

  useEffect(() => {
    if (open && locations === null) {
      setLoadFailed(false);
      void fetchLocationsLibrary(getAccessToken).then(
        setLocations,
        () => setLoadFailed(true),
      );
    }
  }, [open, locations, getAccessToken, loadNonce]);

  const picked = scene.locationImageUrl
    ? locations?.find((l) => l.image_url === scene.locationImageUrl) ?? null
    : null;

  return (
    <div className="relative">
      <div className="flex items-center gap-2">
        <span className="text-[9px] font-black text-white/50 uppercase tracking-widest flex items-center gap-1.5 shrink-0">
          <MapPin className="h-2.5 w-2.5" /> {t("sceneStudio.locationLabel")}
        </span>
        {scene.locationImageUrl ? (
          <div className="flex items-center gap-2 rounded-xl border border-primary/30 bg-primary/[0.07] pl-1 pr-2 py-1">
            <img
              src={scene.locationImageUrl}
              alt={scene.location || t("sceneStudio.locationAlt")}
              className="h-8 w-12 rounded-lg object-cover"
            />
            <span className="text-xs font-semibold text-white/80 max-w-[160px] truncate">
              {picked?.label ?? scene.location ?? t("sceneStudio.locationLabel")}
            </span>
            <button
              onClick={() => onPick({ locationImageUrl: null })}
              className="text-white/50 hover:text-white/80 transition-colors"
              title={t("sceneStudio.clearLocationTitle")}
              aria-label={t("sceneStudio.clearLocationAria")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <button aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            className="flex items-center gap-1.5 h-8 px-3 rounded-lg border border-white/10 bg-white/[0.03] text-white/50 text-xs font-bold hover:text-white/80 hover:border-white/20 transition-colors"
          >
            <MapPin className="h-3.5 w-3.5" />
            {scene.location ? t("sceneStudio.pickImageNamed", { location: scene.location }) : t("sceneStudio.pickLocation")}
            {open ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>
        )}
      </div>

      {open && !scene.locationImageUrl && (
        <div className="absolute z-30 mt-2 w-[320px] max-w-[80vw] rounded-xl border border-white/10 bg-zinc-950 p-3 shadow-2xl shadow-black/60">
          {loadFailed ? (
            <div className="text-center py-4">
              <p className="text-xs text-white/50 mb-2">{t("sceneStudio.locationsLoadFailed")}</p>
              <button
                onClick={() => { setLoadFailed(false); setLoadNonce((n) => n + 1); }}
                className="text-xs font-bold text-primary hover:text-primary/80"
              >
                {t("sceneStudio.tryAgainBtn")}
              </button>
            </div>
          ) : locations === null ? (
            <div className="flex justify-center py-6">
              <Loader2 className="h-5 w-5 animate-spin text-white/50" />
            </div>
          ) : locations.length === 0 ? (
            <div className="text-center py-4">
              <p className="text-xs text-white/50 mb-2">{t("sceneStudio.noLocations")}</p>
              <a href="/locations" className="text-xs font-bold text-primary hover:text-primary/80">
                {t("sceneStudio.addLocationsLink")}
              </a>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 max-h-[280px] overflow-y-auto">
              {locations.map((l) => (
                <button
                  key={l.id}
                  onClick={() => {
                    onPick({ location: l.label, locationImageUrl: l.image_url });
                    setOpen(false);
                  }}
                  className="group rounded-lg overflow-hidden border border-white/10 hover:border-primary/50 transition-colors text-left"
                  title={t("sceneStudio.useLocationTitle", { label: l.label })}
                >
                  <img src={l.image_url} alt={l.label} className="h-16 w-full object-cover" loading="lazy" />
                  <p className="px-2 py-1.5 text-[11px] font-semibold text-white/70 group-hover:text-white truncate">
                    {l.label}
                  </p>
                </button>
              ))}
            </div>
          )}
          <a
            href="/locations"
            className="block mt-2 text-center text-[11px] font-bold text-white/50 hover:text-primary transition-colors"
          >
            {t("sceneStudio.manageLocations")}
          </a>
        </div>
      )}
    </div>
  );
}

/* ─── Scene card ────────────────────────────────────────────── */
interface SceneCardProps {
  scene: SceneData;
  index: number;
  onUpdate: (id: string, patch: Partial<SceneData>) => void;
  artistVault?: ArtistVault | null;
  videoStyle?: string;
  platform?: string;
  projectId?: string | null;
  /** Driven by "Improve All Prompts" — shows progress on this card during a bulk run. */
  externalImproving?: boolean;
  /** Details of why the last bulk "Improve All Prompts" run failed to improve this scene, if it did. */
  improveFailure?: ImproveFailure | null;
  /** Final clip URL of the immediately-preceding scene, used to chain continuity. */
  previousClipUrl?: string | null;
}

function SceneCard({ scene, index, onUpdate, artistVault, videoStyle, platform, projectId, externalImproving, improveFailure, previousClipUrl }: SceneCardProps) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const { toast } = useToast();
  const { confirmedFetch } = useConfirmedApi();

  const [collapsed, setCollapsed]         = useState(false);
  const [showPrompt, setShowPrompt]       = useState(false);
  const [aiPrompt, setAiPrompt]           = useState(scene.aiVideoPrompt);
  const [negPrompt, setNegPrompt]         = useState(scene.negativePrompt);
  const [improving, setImproving]         = useState(false);

  /* Keep local textarea state in sync if parent updates the scene */
  useEffect(() => { setAiPrompt(scene.aiVideoPrompt); }, [scene.aiVideoPrompt]);
  useEffect(() => { setNegPrompt(scene.negativePrompt); }, [scene.negativePrompt]);

  function handleUpdate(patch: Partial<SceneData>) {
    onUpdate(scene.id, patch);
  }

  function saveAiPrompt() {
    if (aiPrompt !== scene.aiVideoPrompt) handleUpdate({ aiVideoPrompt: aiPrompt });
  }

  function saveNegPrompt() {
    if (negPrompt !== scene.negativePrompt) handleUpdate({ negativePrompt: negPrompt });
  }

  async function handleImprovePrompt() {
    setShowPrompt(true);
    const seed = aiPrompt.trim() || sceneSeedPrompt(scene);
    if (!seed) {
      toast({ title: t("sceneStudio.enterPromptTitle"), description: t("sceneStudio.enterPromptDesc"), variant: "destructive" });
      return;
    }
    setImproving(true);
    try {
      const token = await getAccessToken();
      const improvedPrompt = await requestImprovedPrompt({
        token, prompt: seed, scene,
        artistVault: artistVault ? vaultToPayload(artistVault) : null,
        videoStyle, platform,
        fetchImpl: confirmedFetch,
      });
      if (!improvedPrompt) return; // user cancelled the credit confirmation
      setAiPrompt(improvedPrompt);
      handleUpdate({ aiVideoPrompt: improvedPrompt });
      toast({ title: t("sceneStudio.promptImprovedTitle"), description: t("sceneStudio.promptImprovedDesc") });
    } catch (err) {
      const message = err instanceof ImprovePromptError ? err.message : t("sceneStudio.errSomethingWentWrong");
      toast({ title: t("sceneStudio.couldNotImproveTitle"), description: message, variant: "destructive" });
    } finally {
      setImproving(false);
    }
  }

  const busy = improving || !!externalImproving;
  const hasClip = !!scene.demoClipUrl && scene.demoClipUrl.startsWith("http");
  const summary =
    scene.lyricLine || scene.action || scene.location || t("sceneStudio.sceneFallback", { n: index + 1 });

  return (
    <div
      className={`rounded-2xl border bg-white/[0.025] overflow-hidden transition-colors ${
        scene.approved
          ? "border-primary/40"
          : improveFailure
            ? "border-red-500/40"
            : "border-white/10 hover:border-white/20"
      }`}
      data-testid={`scene-card-${index}`}
    >
      {/* ── Card header ── */}
      <div className="flex items-center gap-3 px-5 py-3.5 border-b border-white/[0.06] bg-white/[0.02]">
        {/* Scene number */}
        <div className="h-7 w-7 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center shrink-0">
          <span className="text-[11px] font-black text-primary">{index + 1}</span>
        </div>

        {/* Timestamp */}
        {scene.timestamp && (
          <span className="flex items-center gap-1 text-xs text-white/50 shrink-0">
            <Clock className="h-3 w-3" />
            {scene.timestamp}
          </span>
        )}

        {/* Section badge */}
        {scene.section && (
          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${sectionColor(scene.section)}`}>
            {scene.section}
          </span>
        )}

        {/* Status indicator */}
        <span className="ml-auto flex items-center gap-2 shrink-0">
          {scene.approved && (
            <span className="flex items-center gap-1 text-[10px] font-bold text-primary">
              <CheckCircle2 className="h-3 w-3" /> {t("sceneStudio.approvedBadge")}
            </span>
          )}
          {!scene.approved && hasClip && (
            <span className="flex items-center gap-1 text-[10px] font-bold text-green-400">
              <CheckCircle2 className="h-3 w-3" /> {t("sceneStudio.clipReadyStatus")}
            </span>
          )}
          {improveFailure && (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className={`flex items-center gap-1 text-[10px] font-bold cursor-help ${IMPROVE_FAILURE_STYLE[improveFailure.errorType].className}`}
                    data-testid={`badge-improve-failed-${index}`}
                  >
                    <AlertCircle className="h-3 w-3" /> {t(IMPROVE_FAILURE_STYLE[improveFailure.errorType].labelKey)}
                  </span>
                </TooltipTrigger>
                <TooltipContent className="max-w-xs" data-testid={`tooltip-improve-failed-${index}`}>
                  {improveFailure.message}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}
          {!improveFailure && !busy && isWeakPrompt(scene) && (
            <button
              onClick={handleImprovePrompt}
              className="flex items-center gap-1 text-[10px] font-bold text-amber-400 hover:text-amber-300 transition-colors"
              title={t("sceneStudio.weakPromptTitle")}
              data-testid={`badge-weak-prompt-${index}`}
            >
              <AlertTriangle className="h-3 w-3" /> {t("sceneStudio.weakPromptBadge")}
            </button>
          )}
          {/* Collapse toggle */}
          <button aria-expanded={!collapsed}
            onClick={() => setCollapsed((c) => !c)}
            className="text-white/50 hover:text-white/60 transition-colors"
            aria-label={collapsed ? t("sceneStudio.expandAria") : t("sceneStudio.collapseAria")}
          >
            {collapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
          </button>
        </span>
      </div>

      {/* ── Card body ── */}
      {!collapsed && (
        <div className="px-5 py-4 space-y-4">

          {/* Scene summary (always visible) */}
          <p className="text-sm text-white/55 leading-relaxed border-l-2 border-primary/20 pl-3">
            {scene.lyricLine ? <span className="italic">"{summary}"</span> : summary}
          </p>

          {/* Action buttons (always visible) */}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={handleImprovePrompt}
              disabled={busy}
              className="h-8 text-xs gap-1.5 border-primary/20 bg-primary/5 text-primary/80 hover:bg-primary/15 hover:text-primary font-bold"
              data-testid={`btn-improve-prompt-${index}`}
            >
              {busy
                ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("sceneStudio.improvingLabel")}</>
                : <><Sparkles className="h-3.5 w-3.5" /> {t("sceneStudio.improvePromptBtn")}</>}
            </Button>

            <button aria-expanded={showPrompt}
              onClick={() => setShowPrompt((s) => !s)}
              className="flex items-center gap-1.5 h-8 px-3 rounded-lg border border-white/10 bg-white/[0.03] text-white/50 text-xs font-bold hover:text-white/80 hover:border-white/20 transition-colors"
              data-testid={`btn-toggle-prompt-${index}`}
            >
              <Zap className="h-3.5 w-3.5" />
              {showPrompt ? t("sceneStudio.hidePrompt") : t("sceneStudio.promptDetails")}
              {showPrompt ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>

            {hasClip && (
              <Button
                size="sm"
                onClick={() => handleUpdate({ approved: !scene.approved })}
                variant="outline"
                className={`h-8 text-xs gap-1.5 font-bold ${
                  scene.approved
                    ? "border-primary/40 bg-primary/15 text-primary hover:bg-primary/10"
                    : "border-white/10 bg-white/[0.03] text-white/50 hover:text-primary hover:border-primary/30 hover:bg-primary/10"
                }`}
                data-testid={`btn-approve-clip-${index}`}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {scene.approved ? t("sceneStudio.approvedCheck") : t("sceneStudio.approveClip")}
              </Button>
            )}
          </div>

          {/* Location picker — visual pick from the user's Locations library */}
          <LocationPicker scene={scene} onPick={handleUpdate} />

          {/* AI Video Prompt & scene details (collapsed by default) */}
          {showPrompt && (
            <div className="space-y-4 pt-1">
              {/* Visual description + Camera direction */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {(scene.location || scene.action) && (
                  <div className="rounded-xl bg-white/[0.03] border border-white/[0.05] px-3.5 py-3 space-y-1.5">
                    <p className="text-[9px] font-black text-white/50 uppercase tracking-widest flex items-center gap-1.5">
                      <MapPin className="h-2.5 w-2.5" /> {t("sceneStudio.visualDescription")}
                    </p>
                    {scene.location && (
                      <p className="text-xs text-white/60 leading-relaxed">
                        <span className="text-white/50">{t("sceneStudio.locationFieldLabel")}</span>{scene.location}
                      </p>
                    )}
                    {scene.locationImageUrl && (
                      <img
                        src={scene.locationImageUrl}
                        alt={scene.location || t("sceneStudio.locationAlt")}
                        className="mt-1.5 h-16 w-28 rounded-lg object-cover border border-white/10"
                        loading="lazy"
                      />
                    )}
                    {scene.action && (
                      <p className="text-xs text-white/60 leading-relaxed flex items-start gap-1.5">
                        <Zap className="h-3 w-3 text-primary/40 shrink-0 mt-0.5" />
                        {scene.action}
                      </p>
                    )}
                  </div>
                )}

                {(scene.cameraMovement || scene.lighting || scene.mood) && (
                  <div className="rounded-xl bg-white/[0.03] border border-white/[0.05] px-3.5 py-3 space-y-1.5">
                    <p className="text-[9px] font-black text-white/50 uppercase tracking-widest flex items-center gap-1.5">
                      <Camera className="h-2.5 w-2.5" /> {t("sceneStudio.cameraDirection")}
                    </p>
                    {scene.cameraMovement && (
                      <p className="text-xs text-white/60 leading-relaxed">
                        <span className="text-white/50">{t("sceneStudio.cameraFieldLabel")}</span>{scene.cameraMovement}
                      </p>
                    )}
                    {scene.lighting && (
                      <p className="text-xs text-white/60 leading-relaxed">
                        <span className="text-white/50">{t("sceneStudio.lightingFieldLabel")}</span>{scene.lighting}
                      </p>
                    )}
                    {scene.mood && (
                      <p className="text-xs text-white/60 leading-relaxed">
                        <span className="text-white/50">{t("sceneStudio.moodFieldLabel")}</span>{scene.mood}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Director's Look Rails — structured genre/era/lens/lighting/
                  emotion picks beside the free-text fields above */}
              <LookRailsPanel scene={scene} onPick={handleUpdate} />

              {/* AI Video Prompt */}
              <div className="space-y-2">
                <label className="text-[10px] font-black text-primary/70 uppercase tracking-widest flex items-center gap-1.5">
                  <Zap className="h-2.5 w-2.5" /> {t("sceneStudio.videoPromptLabel")}
                </label>
                <textarea aria-label={t("sceneStudio.videoPromptLabel")}
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  onBlur={saveAiPrompt}
                  rows={4}
                  placeholder={t("sceneStudio.videoPromptPlaceholder")}
                  className="w-full bg-white/[0.03] border border-white/[0.08] rounded-xl px-3.5 py-3 text-sm text-white/80 leading-relaxed resize-none focus:outline-none focus:border-primary/40 transition-colors placeholder:text-white/50"
                  data-testid={`textarea-ai-prompt-${index}`}
                />
              </div>

              {/* Negative Prompt */}
              <div className="space-y-2">
                <label className="text-[10px] font-black text-white/50 uppercase tracking-widest block">
                  {t("sceneStudio.negativePromptLabel")}
                </label>
                <textarea aria-label={t("sceneStudio.negativePromptLabel")}
                  value={negPrompt}
                  onChange={(e) => setNegPrompt(e.target.value)}
                  onBlur={saveNegPrompt}
                  rows={2}
                  placeholder={t("sceneStudio.negPromptPlaceholder")}
                  className="w-full bg-white/[0.02] border border-white/[0.06] rounded-xl px-3.5 py-2.5 text-xs text-white/50 leading-relaxed resize-none focus:outline-none focus:border-white/20 transition-colors placeholder:text-white/50"
                  data-testid={`textarea-neg-prompt-${index}`}
                />
              </div>
            </div>
          )}

          {/* Generate Runway Clip + preview */}
          <div className="pt-1 border-t border-white/[0.04]">
            <InlineRunwayGenerator
              scene={{ ...scene, aiVideoPrompt: aiPrompt, negativePrompt: negPrompt }}
              onUpdate={(patch) => handleUpdate(patch)}
              artistVault={artistVault}
              projectId={projectId}
              previousClipUrl={previousClipUrl}
            />
          </div>

          {/* Silent preview note */}
          <p className="text-[11px] text-white/50 flex items-start gap-1.5">
            <Film className="h-3 w-3 text-primary/40 shrink-0 mt-0.5" />
            {t("sceneStudio.silentNote")}
          </p>

        </div>
      )}
    </div>
  );
}

/* ─── SceneStudio ───────────────────────────────────────────── */
interface SceneStudioProps {
  scenes: SceneData[];
  onScenesChange: (scenes: SceneData[]) => void;
  artistVault?: ArtistVault | null;
  videoStyle?: string;
  platform?: string;
  /** When true, expose scene-management controls (reorder, add, remove). */
  manageable?: boolean;
  /** Explicit save action (e.g. persist timeline to project). Renders a Save button when provided. */
  onSave?: () => void;
  /** Saving spinner state for the Save button. */
  saving?: boolean;
  /** Project ID for auto-saving generated clips. */
  projectId?: string | null;
}

export function SceneStudio({
  scenes, onScenesChange, artistVault, videoStyle, platform,
  manageable = false, onSave, saving = false, projectId,
}: SceneStudioProps) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const { toast } = useToast();
  const { confirmedFetch } = useConfirmedApi();
  const { confirmSpend } = useCreditConfirm();
  const [improvingIds, setImprovingIds] = useState<Set<string>>(new Set());
  const [improveAllTotal, setImproveAllTotal] = useState(0);
  const improveAllActive = improveAllTotal > 0;
  /** Scene ID → failure detail from the most recent "Improve All Prompts" / "Retry Failed" run. */
  const [failedReasons, setFailedReasons] = useState<Map<string, ImproveFailure>>(new Map());

  const handleUpdate = useCallback(
    (id: string, patch: Partial<SceneData>) => {
      onScenesChange(scenes.map((s) => (s.id === id ? { ...s, ...patch } : s)));
      if (patch.aiVideoPrompt !== undefined) {
        setFailedReasons((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Map(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [scenes, onScenesChange],
  );

  const moveScene = useCallback(
    (index: number, dir: -1 | 1) => {
      const target = index + dir;
      if (target < 0 || target >= scenes.length) return;
      const next = [...scenes];
      [next[index], next[target]] = [next[target], next[index]];
      onScenesChange(next);
    },
    [scenes, onScenesChange],
  );

  const removeScene = useCallback(
    (id: string) => onScenesChange(scenes.filter((s) => s.id !== id)),
    [scenes, onScenesChange],
  );

  const addScene = useCallback(() => {
    const newScene: SceneData = {
      id: `scene-${Date.now()}`,
      sceneNumber: scenes.length + 1,
      timestamp: "", section: "", lyricLine: "", location: "",
      action: "", cameraMovement: "", lighting: "", mood: "",
      aiVideoPrompt: "", negativePrompt: "", approved: false, demoClipUrl: null,
      thumbnailUrl: null, clipId: null, runwayJobId: null,
      provider: null, generationStatus: null, promptUsed: null, generatedAt: null,
    };
    onScenesChange([...scenes, newScene]);
  }, [scenes, onScenesChange]);

  const runImprovePrompts = useCallback(
    async (targets: SceneData[], opts?: { isRetry?: boolean }) => {
      if (improveAllActive || targets.length === 0) return;

      // One confirmation for the whole batch (1 credit per prompt)
      const okToSpend = await confirmSpend({ cost: targets.length, feature: t("sceneStudio.improvePrompts") });
      if (!okToSpend) return;
      const skipConfirmFetch: typeof confirmedFetch = (url, init) =>
        confirmedFetch(url, { ...init, skipConfirm: true });

      setImproveAllTotal(targets.length);
      setImprovingIds(new Set(targets.map((s) => s.id)));

      let working = [...scenes];
      let ok = 0;
      const newlyFailed = new Map<string, ImproveFailure>();
      try {
        const token = await getAccessToken();

        await Promise.allSettled(
          targets.map(async (scene) => {
            try {
              const improved = await requestImprovedPrompt({
                token, prompt: sceneSeedPrompt(scene), scene,
                artistVault: artistVault ? vaultToPayload(artistVault) : null,
                videoStyle, platform,
                fetchImpl: skipConfirmFetch,
              });
              if (!improved) throw new Error("cancelled");
              working = working.map((s) => (s.id === scene.id ? { ...s, aiVideoPrompt: improved } : s));
              onScenesChange(working);
              ok++;
            } catch (err) {
              newlyFailed.set(scene.id, {
                message: err instanceof ImprovePromptError ? err.message : t("sceneStudio.errSomethingWentWrong"),
                errorType: err instanceof ImprovePromptError ? err.errorType : "unknown",
              });
            } finally {
              setImprovingIds((prev) => {
                const next = new Set(prev);
                next.delete(scene.id);
                return next;
              });
            }
          }),
        );

        setFailedReasons((prev) => {
          const next = new Map(prev);
          for (const t of targets) next.delete(t.id);
          for (const [id, reason] of newlyFailed) next.set(id, reason);
          return next;
        });

        const fail = newlyFailed.size;
        toast({
          title: fail === 0 ? t("sceneStudio.allImprovedTitle") : t("sceneStudio.improvedSomeTitle", { ok, total: targets.length }),
          description:
            fail === 0
              ? t(ok !== 1 ? "sceneStudio.enhancedDescOther" : "sceneStudio.enhancedDescOne", { count: ok })
              : t(fail !== 1 ? "sceneStudio.failedDescOther" : "sceneStudio.failedDescOne", { count: fail }),
          variant: fail === 0 ? undefined : "destructive",
        });
      } catch (err) {
        const reason: ImproveFailure = {
          message: err instanceof ImprovePromptError ? err.message : t("sceneStudio.errBatchStart"),
          errorType: err instanceof ImprovePromptError ? err.errorType : "unknown",
        };
        setFailedReasons((prev) => {
          const next = new Map(prev);
          for (const t of targets) next.set(t.id, reason);
          return next;
        });
        toast({
          title: opts?.isRetry ? t("sceneStudio.couldNotRetryTitle") : t("sceneStudio.couldNotImprovePluralTitle"),
          description: reason.message,
          variant: "destructive",
        });
      } finally {
        setImproveAllTotal(0);
        setImprovingIds(new Set());
      }
    },
    [scenes, artistVault, videoStyle, platform, getAccessToken, onScenesChange, toast, improveAllActive],
  );

  const handleImproveAllPrompts = useCallback(() => {
    const targets = scenes.filter((s) => sceneSeedPrompt(s).length > 0);
    if (targets.length === 0) {
      toast({
        title: t("sceneStudio.nothingToImproveTitle"),
        description: t("sceneStudio.nothingToImproveDesc"),
        variant: "destructive",
      });
      return;
    }
    setFailedReasons(new Map());
    void runImprovePrompts(targets);
  }, [scenes, toast, runImprovePrompts]);

  const failedScenes = scenes.filter((s) => failedReasons.has(s.id));

  const handleRetryFailed = useCallback(() => {
    if (failedScenes.length === 0) return;
    void runImprovePrompts(failedScenes, { isRetry: true });
  }, [failedScenes, runImprovePrompts]);

  if (scenes.length === 0 && !manageable) return null;

  const clipsReady = scenes.filter((s) => s.generationStatus === "completed").length;

  return (
    <div className="space-y-4" data-testid="scene-studio">
      {/* Section heading */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center">
            <Film className="h-4.5 w-4.5 text-primary" style={{ width: "1.125rem", height: "1.125rem" }} />
          </div>
          <div>
            <h2 className="text-lg font-black text-white uppercase tracking-wider">
              {t("sceneStudio.heading")}
            </h2>
            <p className="text-xs text-white/50 mt-0.5">
              {t(scenes.length !== 1 ? "sceneStudio.scenesCountOther" : "sceneStudio.scenesCountOne", { count: scenes.length })}
              {clipsReady > 0 ? t(clipsReady !== 1 ? "sceneStudio.clipsReadyPartOther" : "sceneStudio.clipsReadyPartOne", { count: clipsReady }) : ""}
            </p>
          </div>
        </div>
        {(scenes.length > 0 || manageable) && (
          <div className="flex items-center gap-2 flex-wrap">
            {scenes.length > 0 && (
              <Button
                size="sm" variant="outline"
                onClick={handleImproveAllPrompts}
                disabled={improveAllActive}
                className="border-primary/20 bg-primary/5 text-primary/80 hover:bg-primary/15 hover:text-primary font-bold gap-1.5 h-9"
                data-testid="btn-improve-all-prompts"
              >
                {improveAllActive
                  ? <><Loader2 className="h-4 w-4 animate-spin" /> {t("sceneStudio.improvingProgress", { done: improveAllTotal - improvingIds.size, total: improveAllTotal })}</>
                  : <><Sparkles className="h-4 w-4" /> {t("sceneStudio.improveAllBtn")}</>}
              </Button>
            )}
            {failedScenes.length > 0 && (
              <Button
                size="sm" variant="outline"
                onClick={handleRetryFailed}
                disabled={improveAllActive}
                className="border-red-500/30 bg-red-500/5 text-red-400 hover:bg-red-500/15 hover:text-red-300 font-bold gap-1.5 h-9"
                data-testid="btn-retry-failed-prompts"
              >
                <RotateCcw className="h-4 w-4" />
                {t("sceneStudio.retryFailedBtn", { count: failedScenes.length })}
              </Button>
            )}
            {manageable && (
              <>
                <Button
                  size="sm" variant="outline" onClick={addScene}
                  className="border-white/10 bg-white/5 text-white/70 hover:bg-white/10 hover:text-white gap-1.5 h-9"
                  data-testid="btn-add-scene"
                >
                  <Plus className="h-4 w-4" /> {t("sceneStudio.addSceneBtn")}
                </Button>
                {onSave && (
                  <Button
                    size="sm" onClick={onSave} disabled={saving}
                    className="gold-glow font-bold gap-1.5 h-9"
                    data-testid="btn-save-scenes"
                  >
                    {saving
                      ? <><Loader2 className="h-4 w-4 animate-spin" /> {t("sceneStudio.savingLabel")}</>
                      : <><Save className="h-4 w-4" /> {t("common.save")}</>}
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Wave 9 directing tools now live in the make-video flow (step 5),
          above the storyboard-approval gate — see pages/make-video.tsx. */}

      {/* Cards */}
      <div className="space-y-4">
        {scenes.map((scene, i) => (
          <div key={scene.id} className="space-y-1.5">
            {manageable && (
              <div className="flex items-center justify-end gap-1">
                <button aria-label={t("sceneStudio.moveUpAria")}
                  type="button" onClick={() => moveScene(i, -1)} disabled={i === 0}
                  className="h-7 w-7 rounded-lg border border-white/10 bg-white/5 flex items-center justify-center text-white/50 hover:text-white hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  title={t("sceneStudio.moveUpAria")} data-testid={`btn-scene-up-${i}`}
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button aria-label={t("sceneStudio.moveDownAria")}
                  type="button" onClick={() => moveScene(i, 1)} disabled={i === scenes.length - 1}
                  className="h-7 w-7 rounded-lg border border-white/10 bg-white/5 flex items-center justify-center text-white/50 hover:text-white hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  title={t("sceneStudio.moveDownAria")} data-testid={`btn-scene-down-${i}`}
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
                <button aria-label={t("sceneStudio.removeSceneAria")}
                  type="button" onClick={() => removeScene(scene.id)}
                  className="h-7 w-7 rounded-lg border border-red-500/20 bg-red-500/5 flex items-center justify-center text-red-400/70 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                  title={t("sceneStudio.removeSceneAria")} data-testid={`btn-scene-remove-${i}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            <SceneCard
              scene={scene}
              index={i}
              onUpdate={handleUpdate}
              artistVault={artistVault}
              videoStyle={videoStyle}
              platform={platform}
              projectId={projectId}
              externalImproving={improvingIds.has(scene.id)}
              improveFailure={failedReasons.get(scene.id) ?? null}
              previousClipUrl={getPreviousClipUrl(scenes, i)}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
