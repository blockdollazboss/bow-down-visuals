import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import {
  Loader2, Save, Eye, Wand2, Palette, LayoutGrid, ListVideo, Share2,
  Check, Plus, Trash2, ChevronUp, ChevronDown, EyeOff, GripVertical,
  Upload, Sparkles, Copy, ExternalLink, PartyPopper, X,
} from "lucide-react";
import type {
  CreatorProfile, ProfileSection, SectionType, ThemeConfig, VerticalId, FontId,
} from "@/lib/artist-profiles";
import {
  VERTICALS, THEME_PRESETS, SAFE_FONTS, SECTION_TYPE_LABELS,
  emptyProfile, fetchMyProfile, saveMyProfile, createProfile,
  presetById, themeVars, isValidHex, profileUrl,
  profileSlugError, PROFILE_SLUG_RULE,
} from "@/lib/artist-profiles";
import AiPageDesigner from "@/components/artist/ai-page-designer";
import LightningSetup from "@/components/artist/lightning-setup";
import ConfettiBurst from "@/components/artist/confetti-burst";
import RoyalCourtPicker from "@/components/artist/RoyalCourtPicker";
import SupporterBoardControls from "@/components/artist/SupporterBoardControls";
import ProfileLayoutEditor from "@/components/artist/ProfileLayoutEditor";
import ProfileTemplateStudio from "@/components/artist/ProfileTemplateStudio";
import FanArtReviewDesk from "@/components/artist/FanArtReviewDesk";
import { GetPaidChecklist } from "@/components/artist/get-paid-checklist";
import { HeroSection, ProfileSections } from "@/components/artist/profile-sections";
import { prefillWithSuggestion, suggestedBioForProfile } from "@/lib/suggest";
import { useToast } from "@/hooks/use-toast";
import { useTranslation } from "react-i18next";
import { useModalA11y } from "@/hooks/use-modal-a11y";
import i18n from "@/lib/i18n";
import { usePageTitle } from "@/hooks/use-page-title";
import { useAuth } from "@/contexts/AuthContext";

/* ─── Profile editor — /artist-setup (coordinator wires the route) ─────────
   Tabs: AI Designer (DEFAULT), Basics, Theme, Sections, Content, Publish.
   Manual editing is the advanced path; the AI designer is the front door. */

/* Difficulty ladder (standing): the AI Designer IS the 1-star path —
   one sentence in, finished page out. 2–3 stars = theme presets + guided
   tweaks. 4–6 stars = full manual (colors, fonts, sections, custom blocks).
   Publish and Save are NEVER gated. */
const TABS = [
  { id: "designer", labelKey: "artistSetup.tabDesigner", icon: Wand2, stars: 1 },
  { id: "basics", labelKey: "artistSetup.tabBasics", icon: Sparkles, stars: 1 },
  { id: "theme", labelKey: "artistSetup.tabTheme", icon: Palette, stars: 2 },
  { id: "sections", labelKey: "artistSetup.tabSections", icon: LayoutGrid, stars: 4 },
  { id: "content", labelKey: "artistSetup.tabContent", icon: ListVideo, stars: 4 },
  { id: "publish", labelKey: "artistSetup.tabPublish", icon: Share2, stars: 1 },
] as const;

type TabId = (typeof TABS)[number]["id"];

async function uploadImage(kind: "avatar" | "banner" | "background", file: File): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  form.append("kind", kind);
  const res = await fetch("/api/ai-page-designer/upload", { method: "POST", body: form });
  const data = await res.json();
  if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("artistSetup.uploadFailedFallback")));
  return data.url as string;
}

function ImageField({
  label, value, kind, onChange,
}: { label: string; value: string | null; kind: "avatar" | "banner" | "background"; onChange: (url: string) => void }) {
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();
  const { t } = useTranslation();

  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) {
      toast({ title: t("artistSetup.imageTooLargeTitle"), description: t("artistSetup.imageTooLargeDesc"), variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      const url = await uploadImage(kind, f);
      onChange(url);
      toast({ title: t("artistSetup.uploadedTitle"), description: t("artistSetup.uploadedDesc") });
    } catch (err) {
      toast({ title: t("artistSetup.uploadFailedTitle"), description: plainErrorText(err, t("artistSetup.tryAgainFallback")) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <label className="mb-1 block text-xs font-bold uppercase tracking-widest text-white/50">{label}</label>
      <div className="flex items-center gap-3">
        {value ? (
          <img src={value} alt="" className={`object-cover ${kind === "avatar" ? "h-16 w-16 rounded-full" : "h-16 w-28 rounded-lg"}`} />
        ) : (
          <span className={`flex items-center justify-center bg-white/5 text-white/50 ${kind === "avatar" ? "h-16 w-16 rounded-full" : "h-16 w-28 rounded-lg"}`}>
            <Upload className="h-5 w-5" />
          </span>
        )}
        <div className="flex flex-1 flex-col gap-2">
          <input aria-label={label}
            value={value ?? ""}
            onChange={(e) => onChange(e.target.value)}
            placeholder={t("artistSetup.pasteImageUrlPlaceholder")}
            className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50 focus:border-amber-400/60"
          />
          <button
            onClick={() => inputRef.current?.click()}
            disabled={busy}
            className="flex w-fit items-center gap-1.5 rounded-full border border-white/15 px-3 py-1.5 text-xs font-semibold text-white/70 transition hover:text-white disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {t("artistSetup.uploadImageButton")}
          </button>
          <input ref={inputRef} type="file" accept="image/*" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
        </div>
      </div>
    </div>
  );
}

/* ─── The reveal moment ─── */
function RevealOverlay({ profile, onClose }: { profile: CreatorProfile; onClose: () => void }) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const url = profileUrl(profile);
  const dialogRef = useModalA11y<HTMLDivElement>(true, onClose);
  const [copied, setCopied] = useState<"link" | "embed" | null>(null);
  /* Embed snippet — iframe of the public page, attribution riding along.
     (Worker 2's richer embeds can swap this snippet later.) */
  const embedSnippet =
    `<!-- ${t("artistSetup.embedComment")} -->\n<iframe src="${url}" width="100%" height="640" style="border:0;border-radius:16px" loading="lazy" title="${t("artistSetup.snippetTitle", { name: profile.display_name })}"></iframe>`;
  const copy = async (text: string, which: "link" | "embed") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      setTimeout(() => setCopied(null), 2000);
    } catch { /* noop */ }
  };
  const nativeShare = async () => {
    try {
      if (navigator.share) {
        await navigator.share({ title: t("artistSetup.snippetTitle", { name: profile.display_name }), url });
      } else {
        await copy(url, "link");
      }
    } catch { /* user cancelled */ }
  };
  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" className="fixed inset-0 z-[100] flex items-center justify-center bg-black/90 p-4 backdrop-blur">
      <ConfettiBurst />
      <button onClick={onClose} aria-label={t("common.close")} className="absolute right-4 top-4 text-white/50 hover:text-white">
        <X className="h-6 w-6" />
      </button>
      <div className={`${isLight ? "w-full max-w-lg rounded-3xl border border-amber-400/40 bg-gradient-to-b from-[#F7ECD2] to-[#FCF7EA] p-8 text-center shadow-[0_0_80px_rgba(212,175,55,0.25)]" : "w-full max-w-lg rounded-3xl border border-amber-400/40 bg-gradient-to-b from-[#1a1408] to-[#0d0a04] p-8 text-center shadow-[0_0_80px_rgba(212,175,55,0.25)]"}`}>
        <PartyPopper className="mx-auto h-12 w-12 text-amber-400" />
        <h2 className="mt-4 font-black text-3xl text-white" style={{ fontFamily: "'Cinzel', serif" }}>
          {t("artistSetup.revealTitle")}
        </h2>
        <p className="mt-3 text-white/70">
          {t("artistSetup.revealBodyLead")} <strong className="text-amber-300">{t("artistSetup.revealBodyStrong")}</strong>{t("artistSetup.revealBodyRest")}
        </p>
        <div className="mt-5 flex items-center gap-2 rounded-xl border border-white/10 bg-black/40 p-2 pl-4">
          <span className="flex-1 min-w-0 truncate text-left text-sm text-white/70">{url}</span>
          <button onClick={() => void copy(url, "link")} className="flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-2 text-xs font-bold text-black">
            {copied === "link" ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied === "link" ? t("artistSetup.copied") : t("common.copy")}
          </button>
        </div>
        {/* Instant share actions */}
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => void nativeShare()}
            className="flex items-center gap-1.5 rounded-full bg-amber-400 px-4 py-2 text-xs font-bold text-black transition hover:scale-105"
          >
            <Share2 className="h-3.5 w-3.5" /> {t("common.share")}
          </button>
          <button
            onClick={() => void copy(embedSnippet, "embed")}
            className="flex items-center gap-1.5 rounded-full border border-white/15 px-4 py-2 text-xs font-semibold text-white/70 transition hover:text-white"
            title={t("artistSetup.embedSnippetTitle")}
          >
            {copied === "embed" ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copied === "embed" ? t("artistSetup.embedCopied") : t("artistSetup.embedCode")}
          </button>
          <Link
            href="/home"
            className="flex items-center gap-1.5 rounded-full border border-white/15 px-4 py-2 text-xs font-semibold text-white/70 transition hover:text-white"
          >
            <Share2 className="h-3.5 w-3.5" /> {t("artistSetup.postFirstUpdate")}
          </Link>
        </div>
        <div className="mt-4 flex justify-center gap-2">
          <Link href={`/artist/${profile.slug}`} className="flex items-center gap-2 rounded-full bg-amber-400 px-6 py-2.5 text-sm font-bold text-black transition hover:scale-105">
            <ExternalLink className="h-4 w-4" /> {t("artistSetup.seeItLive")}
          </Link>
          <button onClick={onClose} className="rounded-full border border-white/15 px-6 py-2.5 text-sm font-semibold text-white/70">
            {t("artistSetup.keepEditing")}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function ArtistSetup() {
  const { t } = useTranslation();
  usePageTitle(t("artistSetup.pageTitle"), t("artistSetup.pageDescription"));
  const { toast } = useToast();
  const { profile: authProfile, user } = useAuth();
  const [tab, setTab] = useState<TabId>("designer");
  const [profile, setProfile] = useState<CreatorProfile | null>(null);
  const [exists, setExists] = useState(false);
  const [loading, setLoading] = useState(true);
  /* Stack-28 #27 / A3-F5: a FAILED load is not "no profile yet". It
     gets its own error state + retry and never constructs the
     new-creator emptyProfile (whose save walks the create branch
     against an existing profile). */
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [saving, setSaving] = useState(false);
  const [reveal, setReveal] = useState(false);
  /* Lightning mode: first-run express wizard (60 seconds to a live page).
     Shown when the user has no profile yet; the full editor is one tap away. */
  const [lightning, setLightning] = useState(true);
  const wasPublic = useRef(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const p = await fetchMyProfile();
        if (cancelled) return;
        if (p) { setProfile(p); setExists(true); wasPublic.current = p.is_public; }
        else {
          /* Ruthless prefill for the manual path too: auth name/avatar,
             then the artist vault's name/photo when one exists. */
          const meta = (user?.user_metadata ?? {}) as Record<string, string | undefined>;
          let preName = authProfile?.display_name || meta.full_name || meta.name || "";
          let preAvatar: string | null = meta.avatar_url || meta.picture || null;
          let preBio = "";
          try {
            const res = await fetch("/api/artist-vaults");
            const data = await res.json();
            const vaults = data.vaults ?? data ?? [];
            const v = Array.isArray(vaults) ? vaults[0] : null;
            if (v) {
              if (!preName && v.artist_name) preName = v.artist_name;
              if (!preAvatar && v.reference_image_url) preAvatar = v.reference_image_url;
              /* One suggestion brain (lib/suggest): the new profile's
                 bio arrives pre-filled from the brain, derived from
                 the Vault's own genre/personality/style words — the
                 raw vault description is the fallback when the brain
                 has nothing, and an empty bio stays empty. */
              preBio =
                suggestedBioForProfile({
                  displayName: preName,
                  genre: v.genre ?? null,
                  personality: v.personality ?? null,
                  visualStyle: v.visual_style ?? null,
                  voiceStyle: v.voice_style ?? null,
                }) ??
                v.description ??
                "";
            }
          } catch { /* prefill is best-effort */ }
          if (!cancelled) setProfile(emptyProfile({ display_name: preName, avatar_url: preAvatar, bio: preBio }));
        }
      } catch {
        if (!cancelled) setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [retryNonce]);

  const patch = (p: Partial<CreatorProfile>) => setProfile((prev) => (prev ? { ...prev, ...p } : prev));

  const save = async (p?: Partial<CreatorProfile>) => {
    if (!profile || saving) return;
    const next = { ...profile, ...(p ?? {}) };
    /* Form truth: refuse up front, with the server's own rule, what the
       server is certain to refuse — instead of a round trip that ends
       in a generic rejection. Display name is required on both rails;
       the slug rule binds at create (the update rail carries no slug). */
    if (!next.display_name.trim()) {
      toast({ title: t("artistSetup.saveFailedTitle"), description: t("artistSetup.displayNameRequiredDesc") });
      return;
    }
    if (!exists) {
      const slugErr = profileSlugError(next.slug);
      if (slugErr) {
        toast({ title: t("artistSetup.saveFailedTitle"), description: slugErr });
        return;
      }
    }
    setSaving(true);
    try {
      const saved = exists ? await saveMyProfile(next) : await createProfile(next);
      setProfile(saved);
      setExists(true);
      const justPublished = saved.is_public && !wasPublic.current;
      wasPublic.current = saved.is_public;
      toast({ title: t("artistSetup.savedTitle"), description: justPublished ? t("artistSetup.savedLiveDesc") : t("artistSetup.savedDesc") });
      if (justPublished) setReveal(true);
    } catch (err) {
      toast({ title: t("artistSetup.saveFailedTitle"), description: plainErrorText(err, t("artistSetup.tryAgainFallback")) });
    } finally {
      setSaving(false);
    }
  };

  /* One-click setup from the artist vault: name + photo prefilled. */
  const importFromVault = async () => {
    try {
      const res = await fetch("/api/artist-vaults");
      const data = await res.json();
      const vaults = data.vaults ?? data ?? [];
      const v = Array.isArray(vaults) ? vaults[0] : null;
      if (!v) {
        toast({ title: t("artistSetup.noVaultTitle"), description: t("artistSetup.noVaultDesc") });
        return;
      }
      patch({
        display_name: profile?.display_name || v.artist_name || "",
        avatar_url: profile?.avatar_url || v.reference_image_url || null,
        /* Same brain, same rule: fill the bio only while it's empty —
           the brain's starter (from the Vault's own words) first, the
           raw vault description as its fallback. */
        bio: prefillWithSuggestion(
          profile?.bio ?? "",
          suggestedBioForProfile({
            displayName: profile?.display_name || v.artist_name || "",
            genre: v.genre ?? null,
            personality: v.personality ?? null,
            visualStyle: v.visual_style ?? null,
            voiceStyle: v.voice_style ?? null,
          }) ?? v.description ?? null,
        ),
      });
      toast({ title: t("artistSetup.importedTitle"), description: t("artistSetup.importedDesc") });
    } catch {
      toast({ title: t("artistSetup.vaultUnreachableTitle"), description: t("artistSetup.vaultUnreachableDesc") });
    }
  };

  if (loadError) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 px-6 text-center" data-testid="artist-setup-load-error">
        <p className="text-lg font-bold text-white">{t("artistSetup.loadErrorTitle")}</p>
        <p className="max-w-sm text-sm text-white/50">
          {t("artistSetup.loadErrorBody")}
        </p>
        <button
          type="button"
          onClick={() => { setLoadError(false); setLoading(true); setRetryNonce((n) => n + 1); }}
          className="mt-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
        >
          {t("artistSetup.tryAgainButton")}
        </button>
      </div>
    );
  }

  if (loading || !profile) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-amber-400" />
      </div>
    );
  }

  /* First run: lightning wizard — live shareable profile in 60 seconds.
     The full editor stays one tap away (no forced funnel). */
  if (!exists && lightning) {
    return (
      <LightningSetup
        onCreated={(p) => {
          setProfile(p);
          setExists(true);
          wasPublic.current = true;
        }}
        onOpenEditor={(t) => {
          setTab(t);
          setLightning(false);
        }}
        onManual={() => setLightning(false)}
      />
    );
  }

  return (
    <div className="mx-auto max-w-5xl px-4 pb-28 pt-6">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-white sm:text-3xl" style={{ fontFamily: "'Cinzel', serif" }}>
            {t("artistSetup.heroTitle")}
          </h1>
          <p className="mt-1 text-sm text-white/60">
            {t("artistSetup.heroSubtitle")}
          </p>
        </div>
        <div className="flex gap-2">
          {!exists && (
            <button
              onClick={() => void importFromVault()}
              className="flex items-center gap-2 rounded-full border border-amber-400/40 px-4 py-2 text-sm font-bold text-amber-300 transition hover:scale-105"
            >
              <Sparkles className="h-4 w-4" /> {t("artistSetup.importFromVaultButton")}
            </button>
          )}
          {profile.slug && (
            <Link href={`/artist/${profile.slug}`} className="flex items-center gap-2 rounded-full border border-white/15 px-4 py-2 text-sm font-semibold text-white/70 transition hover:text-white">
              <Eye className="h-4 w-4" /> {t("artistSetup.viewPageButton")}
            </Link>
          )}
        </div>
      </div>

      {/* Tabs — mobile: horizontal scroll */}
      <div className="mb-6 flex gap-1 overflow-x-auto rounded-2xl border border-white/10 bg-white/5 p-1">
        {TABS.map((tb) => (
          <button
            key={tb.id}
            onClick={() => setTab(tb.id)}
            {...(tb.stars > 1 ? { "data-min-stars": tb.stars } : {})}
            className={`flex shrink-0 items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition ${
              tab === tb.id ? "bg-amber-400 text-black" : "text-white/60 hover:text-white"
            }`}
          >
            <tb.icon className="h-4 w-4" /> {t(tb.labelKey)}
            {tb.id === "designer" && <span className="rounded-full bg-black/20 px-1.5 text-[10px] font-black">{t("artistSetup.aiBadge")}</span>}
          </button>
        ))}
      </div>

      {tab === "designer" && (
        <AiPageDesigner profile={profile} onApply={(p) => void save(p)} onGoTab={(t) => setTab(t)} />
      )}
      {tab === "basics" && <BasicsTab profile={profile} patch={patch} exists={exists} />}
      {tab === "theme" && <ThemeTab profile={profile} patch={patch} />}
      {tab === "sections" && <SectionsTab profile={profile} patch={patch} />}
      {tab === "content" && <ContentTab profile={profile} patch={patch} />}
      {tab === "publish" && (
        <PublishTab
          profile={profile}
          patch={patch}
          onPublish={() => void save({ is_public: true })}
          onReveal={() => setReveal(true)}
          onGoTab={(t) => setTab(t)}
        />
      )}

      {/* Sticky save bar */}
      <div className="fixed bottom-0 left-0 right-0 border-t border-white/10 bg-black/80 p-3 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4">
          <span className="text-xs text-white/50">
            {profile.is_public ? t("artistSetup.statusPublic") : t("artistSetup.statusDraft")} · {profile.slug ? `/artist/${profile.slug}` : t("artistSetup.noLinkYet")}
          </span>
          <button
            onClick={() => void save()}
            disabled={saving}
            className="flex items-center gap-2 rounded-full bg-amber-400 px-6 py-2.5 text-sm font-bold text-black transition hover:scale-105 disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {t("artistSetup.saveChangesButton")}
          </button>
        </div>
      </div>

      {reveal && <RevealOverlay profile={profile} onClose={() => setReveal(false)} />}
    </div>
  );
}

/* ─── BASICS ─── */
function BasicsTab({ profile, patch, exists }: { profile: CreatorProfile; patch: (p: Partial<CreatorProfile>) => void; exists: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-widest text-white/50">{t("artistSetup.displayNameLabel")}</label>
          <input aria-label={t("artistSetup.displayNameLabel")}
            value={profile.display_name}
            onChange={(e) => patch({ display_name: e.target.value })}
            placeholder={t("artistSetup.displayNamePlaceholder")}
            maxLength={80}
            className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2.5 text-white outline-none placeholder:text-white/50 focus:border-amber-400/60"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-widest text-white/50">{t("artistSetup.linkSlugLabel")}</label>
          {exists ? (
            /* Form truth: the update rail (PUT /creator-profiles/me)
               carries no slug — an editable field here took the edit,
               showed "Saved", and silently kept the old link. Once the
               profile exists the slug is shown as what it is: fixed. */
            <>
              <div className="flex items-center gap-1">
                <span className="text-sm text-white/50">/artist/</span>
                <span className="w-full rounded-lg border border-white/10 bg-white/[0.02] px-3 py-2.5 text-white/70">
                  {profile.slug}
                </span>
              </div>
              <p className="mt-1 text-xs text-white/50">{t("artistSetup.slugFixedNote")}</p>
            </>
          ) : (
            <>
              <div className="flex items-center gap-1">
                <span className="text-sm text-white/50">/artist/</span>
                <input aria-label={t("artistSetup.linkSlugLabel")}
                  value={profile.slug}
                  onChange={(e) => patch({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "") })}
                  placeholder={t("artistSetup.slugPlaceholder")}
                  maxLength={40}
                  className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2.5 text-white outline-none placeholder:text-white/50 focus:border-amber-400/60"
                />
              </div>
              <p className="mt-1 text-xs text-white/50">{PROFILE_SLUG_RULE}</p>
              {profile.slug.length > 0 && profileSlugError(profile.slug) && (
                <p className="mt-1 text-xs text-red-300">{t("artistSetup.slugInvalidNote")}</p>
              )}
            </>
          )}
        </div>
      </div>

      {/* Local Scenes (Stack-200 N10): the creator's declared city —
          the ONLY source scene pages read. Free text in the creator's
          own words; blank means no scene page claims them. */}
      <div>
        <label className="mb-1 block text-xs font-bold uppercase tracking-widest text-white/50">{t("artistSetup.yourCityLabel")} <span className="normal-case text-white/50">{t("artistSetup.optionalSuffix")}</span></label>
        <input aria-label={t("artistSetup.yourCityAria")}
          value={profile.declared_city ?? ""}
          onChange={(e) => patch({ declared_city: e.target.value })}
          placeholder={t("artistSetup.cityPlaceholder")}
          maxLength={80}
          className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2.5 text-white outline-none placeholder:text-white/50 focus:border-amber-400/60"
        />
        <p className="mt-1 text-xs text-white/50">{t("artistSetup.cityNote")}</p>
      </div>

      {/* Custom domains live in their own flow (claim + DNS verify) —
          this used to be a write-only text field whose value the save
          silently dropped (0142, DE-20). It now points at the real
          domain settings instead of pretending to save. */}
      <div>
        <label className="mb-1 block text-xs font-bold uppercase tracking-widest text-white/50">{t("artistSetup.customDomainLabel")} <span className="normal-case text-white/50">{t("artistSetup.optionalSuffix")}</span></label>
        <Link
          href="/creator/domains"
          className="flex w-full items-center justify-between rounded-lg border border-white/10 bg-white/5 px-3 py-2.5 text-sm text-white/70 outline-none transition hover:border-amber-400/60 hover:text-white"
        >
          <span>{profile.custom_domain ? profile.custom_domain : t("artistSetup.connectDomainFallback")}</span>
          <ExternalLink className="h-4 w-4 shrink-0 text-white/50" />
        </Link>
        <p className="mt-1 text-xs text-white/50">{t("artistSetup.customDomainNote")}</p>
      </div>

      <div>
        <label className="mb-2 block text-xs font-bold uppercase tracking-widest text-white/50">{t("artistSetup.yourLaneLabel")}</label>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {VERTICALS.map((v) => (
            <button
              key={v.id}
              onClick={() => patch({ vertical: v.id as VerticalId })}
              className={`rounded-xl border p-2.5 text-center transition ${
                profile.vertical === v.id ? "border-amber-400 bg-amber-400/10" : "border-white/10 bg-white/5 hover:border-white/25"
              }`}
            >
              <div className="text-xl">{v.emoji}</div>
              <div className="mt-1 text-[11px] font-bold text-white">{v.label}</div>
            </button>
          ))}
        </div>
      </div>

      <div>
        <label className="mb-1 block text-xs font-bold uppercase tracking-widest text-white/50">
          {t("artistSetup.bioLabelLead")} <em>{t("artistSetup.bioLabelItalic")}</em>{t("artistSetup.bioLabelRest")}
        </label>
        <textarea aria-label={t("artistSetup.bioAriaLabel")}
          value={profile.bio}
          onChange={(e) => patch({ bio: e.target.value })}
          rows={5}
          maxLength={1200}
          placeholder={t("artistSetup.bioPlaceholder", { name: profile.display_name || t("artistSetup.youFallback") })}
          className="w-full rounded-lg border border-white/10 bg-white/5 p-3 text-sm text-white outline-none placeholder:text-white/50 focus:border-amber-400/60"
        />
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <ImageField label={t("artistSetup.profilePhotoLabel")} kind="avatar" value={profile.avatar_url} onChange={(url) => patch({ avatar_url: url })} />
        <ImageField label={t("artistSetup.bannerLabel")} kind="banner" value={profile.banner_url} onChange={(url) => patch({ banner_url: url })} />
      </div>

      <label className="flex cursor-pointer items-center justify-between rounded-xl border border-white/10 bg-white/5 p-4">
        <span>
          <span className="block text-sm font-bold text-white">{t("artistSetup.tipJarLabel")}</span>
          <span className="text-xs text-white/50">{t("artistSetup.tipJarDesc")}</span>
        </span>
        <input
          type="checkbox"
          checked={profile.tip_jar_enabled}
          onChange={(e) => patch({ tip_jar_enabled: e.target.checked })}
          className="h-5 w-5 accent-amber-400"
        />
      </label>
    </div>
  );
}

/* ─── THEME ─── */
const COLOR_FIELDS: { key: keyof ThemeConfig["colors"]; labelKey: string }[] = [
  { key: "background", labelKey: "artistSetup.colorBackground" },
  { key: "surface", labelKey: "artistSetup.colorSurface" },
  { key: "primary", labelKey: "artistSetup.colorPrimary" },
  { key: "accent", labelKey: "artistSetup.colorAccent" },
  { key: "text", labelKey: "artistSetup.colorText" },
  { key: "mutedText", labelKey: "artistSetup.colorMutedText" },
  { key: "cardBg", labelKey: "artistSetup.colorCard" },
  { key: "border", labelKey: "artistSetup.colorBorder" },
];

const BANNER_LAYOUT_KEYS: Record<string, string> = {
  "full-bleed": "artistSetup.layoutFullBleed",
  contained: "artistSetup.layoutContained",
  split: "artistSetup.layoutSplit",
};
const SPACING_KEYS: Record<string, string> = {
  compact: "artistSetup.spacingCompact",
  comfortable: "artistSetup.spacingComfortable",
  roomy: "artistSetup.spacingRoomy",
};
const CORNER_KEYS: Record<string, string> = {
  sharp: "artistSetup.cornersSharp",
  rounded: "artistSetup.cornersRounded",
  pill: "artistSetup.cornersPill",
};

function ThemeTab({ profile, patch }: { profile: CreatorProfile; patch: (p: Partial<CreatorProfile>) => void }) {
  const { t } = useTranslation();
  const theme = profile.theme_config;
  const setColor = (key: keyof ThemeConfig["colors"], v: string) => {
    if (!isValidHex(v)) return;
    patch({ theme_id: "custom", theme_config: { ...theme, themeId: "custom", colors: { ...theme.colors, [key]: v } } });
  };

  return (
    <div className="space-y-6">
      <div>
        <h3 className="mb-1 text-sm font-bold uppercase tracking-widest text-white/50">{t("artistSetup.presetsTitle")}</h3>
        <div className="grid gap-2 sm:grid-cols-3">
          {THEME_PRESETS.map((p) => (
            <button
              key={p.themeId}
              onClick={() => patch({ theme_id: p.themeId, theme_config: { ...p } })}
              className={`rounded-xl border p-3 text-left transition hover:-translate-y-0.5 ${
                theme.themeId === p.themeId ? "border-amber-400" : "border-white/10"
              }`}
              style={{ background: `linear-gradient(135deg, ${p.colors.background} 55%, ${p.colors.primary} 160%)` }}
            >
              <div className="mb-2 flex gap-1">
                {[p.colors.primary, p.colors.accent, p.colors.text].map((c) => (
                  <span key={c} className="h-5 w-5 rounded-full border border-white/20" style={{ backgroundColor: c }} />
                ))}
              </div>
              <div className="text-sm font-bold text-white">{p.name}</div>
              <div className="text-xs text-white/50">{p.blurb}</div>
            </button>
          ))}
        </div>
      </div>

      {/* 4+ stars: full manual color control */}
      <div data-min-stars="4">
        <h3 className="mb-2 text-sm font-bold uppercase tracking-widest text-white/50">{t("artistSetup.customColorsTitle")}</h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {COLOR_FIELDS.map(({ key, labelKey }) => (
            <label key={key} className="rounded-xl border border-white/10 bg-white/5 p-3">
              <span className="mb-1 block text-xs text-white/60">{t(labelKey)}</span>
              <span className="flex items-center gap-2">
                <input
                  type="color"
                  value={theme.colors[key]}
                  onChange={(e) => setColor(key, e.target.value)}
                  className="h-8 w-10 cursor-pointer rounded border border-white/20 bg-transparent"
                />
                <span className="font-mono text-xs text-white/70">{theme.colors[key]}</span>
              </span>
            </label>
          ))}
        </div>
      </div>

      {/* 4+ stars: full manual font control */}
      <div className="grid gap-4 sm:grid-cols-2" data-min-stars="4">
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-widest text-white/50">{t("artistSetup.headingFontLabel")}</label>
          <select aria-label={t("artistSetup.headingFontLabel")}
            value={theme.fonts.heading}
            onChange={(e) => patch({ theme_id: "custom", theme_config: { ...theme, themeId: "custom", fonts: { ...theme.fonts, heading: e.target.value as FontId } } })}
            className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2.5 text-white outline-none [&>option]:bg-black"
          >
            {SAFE_FONTS.map((f) => <option key={f.id} value={f.id}>{f.id}</option>)}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-widest text-white/50">{t("artistSetup.bodyFontLabel")}</label>
          <select aria-label={t("artistSetup.bodyFontLabel")}
            value={theme.fonts.body}
            onChange={(e) => patch({ theme_id: "custom", theme_config: { ...theme, themeId: "custom", fonts: { ...theme.fonts, body: e.target.value as FontId } } })}
            className="w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2.5 text-white outline-none [&>option]:bg-black"
          >
            {SAFE_FONTS.map((f) => <option key={f.id} value={f.id}>{f.id}</option>)}
          </select>
        </div>
      </div>

      {/* Guided tweaks (2-3 stars): banner layout */}
      <div>
        <label className="mb-1 block text-xs font-bold uppercase tracking-widest text-white/50">{t("artistSetup.bannerLayoutLabel")}</label>
        <div className="flex max-w-xs gap-1 rounded-lg border border-white/10 bg-white/5 p-1">
          {(["full-bleed", "contained", "split"] as const).map((l) => (
            <button
              key={l}
              onClick={() => patch({ theme_config: { ...theme, banner: { ...theme.banner, layout: l } } })}
              className={`flex-1 rounded-md px-2 py-1.5 text-xs font-semibold ${theme.banner.layout === l ? "bg-amber-400 text-black" : "text-white/60"}`}
            >
              {t(BANNER_LAYOUT_KEYS[l] ?? l)}
            </button>
          ))}
        </div>
      </div>

      {/* 4+ stars: spacing + corners */}
      <div className="grid gap-4 sm:grid-cols-2" data-min-stars="4">
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-widest text-white/50">{t("artistSetup.spacingLabel")}</label>
          <div className="flex gap-1 rounded-lg border border-white/10 bg-white/5 p-1">
            {(["compact", "comfortable", "roomy"] as const).map((s) => (
              <button
                key={s}
                onClick={() => patch({ theme_config: { ...theme, spacing: s } })}
                className={`flex-1 rounded-md px-2 py-1.5 text-xs font-semibold ${theme.spacing === s ? "bg-amber-400 text-black" : "text-white/60"}`}
              >
                {t(SPACING_KEYS[s] ?? s)}
              </button>
            ))}
          </div>
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-widest text-white/50">{t("artistSetup.cornersLabel")}</label>
          <div className="flex gap-1 rounded-lg border border-white/10 bg-white/5 p-1">
            {(["sharp", "rounded", "pill"] as const).map((c) => (
              <button
                key={c}
                onClick={() => patch({ theme_config: { ...theme, cornerRadius: c } })}
                className={`flex-1 rounded-md px-2 py-1.5 text-xs font-semibold ${theme.cornerRadius === c ? "bg-amber-400 text-black" : "text-white/60"}`}
              >
                {t(CORNER_KEYS[c] ?? c)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div>
        <label className="mb-1 flex justify-between text-xs font-bold uppercase tracking-widest text-white/50">
          <span>{t("artistSetup.bannerOverlayLabel")}</span>
          <span className="text-amber-300">{Math.round(theme.banner.overlayOpacity * 100)}%</span>
        </label>
        <input aria-label={t("artistSetup.bannerOverlayAria")}
          type="range"
          min={0}
          max={85}
          value={Math.round(theme.banner.overlayOpacity * 100)}
          onChange={(e) => patch({ theme_config: { ...theme, banner: { ...theme.banner, overlayOpacity: Number(e.target.value) / 100 } } })}
          className="w-full accent-amber-400"
        />
      </div>

      {/* Live theme preview */}
      <div>
        <h3 className="mb-2 text-sm font-bold uppercase tracking-widest text-white/50">{t("artistSetup.livePreviewTitle")}</h3>
        <div className="overflow-hidden rounded-2xl border border-white/10" style={themeVars(theme)}>
          <div style={{ backgroundColor: "var(--ap-bg)", color: "var(--ap-text)", fontFamily: "var(--ap-body-font)" }}>
            <HeroSection profile={profile} />
            <ProfileSections profile={profile} mode="preview" />
          </div>
        </div>
      </div>
    </div>
  );
}

/* ─── SECTIONS — drag to reorder (HTML5) + up/down buttons (mobile-clean) ─── */
function SectionsTab({ profile, patch }: { profile: CreatorProfile; patch: (p: Partial<CreatorProfile>) => void }) {
  const { t } = useTranslation();
  const [dragId, setDragId] = useState<string | null>(null);
  const [newType, setNewType] = useState<SectionType>("videos");

  const move = (id: string, dir: -1 | 1) => {
    const sections = [...profile.sections];
    const i = sections.findIndex((s) => s.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= sections.length) return;
    [sections[i], sections[j]] = [sections[j]!, sections[i]!];
    patch({ sections });
  };

  const drop = (targetId: string) => {
    if (!dragId || dragId === targetId) return;
    const sections = [...profile.sections];
    const from = sections.findIndex((s) => s.id === dragId);
    const to = sections.findIndex((s) => s.id === targetId);
    if (from < 0 || to < 0) return;
    const [moved] = sections.splice(from, 1);
    sections.splice(to, 0, moved!);
    patch({ sections });
    setDragId(null);
  };

  const add = () => {
    const id = `${newType}-${Date.now()}`;
    patch({ sections: [...profile.sections, { id, type: newType, title: SECTION_TYPE_LABELS[newType], visible: true }] });
  };

  const remove = (id: string) => patch({ sections: profile.sections.filter((s) => s.id !== id) });
  const rename = (id: string, title: string) =>
    patch({ sections: profile.sections.map((s) => (s.id === id ? { ...s, title } : s)) });
  const toggle = (id: string) =>
    patch({ sections: profile.sections.map((s) => (s.id === id ? { ...s, visible: !s.visible } : s)) });

  return (
    <div className="space-y-4">
      <p className="text-sm text-white/60">
        {t("artistSetup.sectionsIntro")}
      </p>
      <div className="space-y-2">
        {profile.sections.map((s: ProfileSection) => (
          <div
            key={s.id}
            draggable
            onDragStart={() => setDragId(s.id)}
            onDragOver={(e) => e.preventDefault()}
            onDrop={() => drop(s.id)}
            onDragEnd={() => setDragId(null)}
            className={`flex items-center gap-2 rounded-xl border bg-white/5 p-3 transition ${
              dragId === s.id ? "border-amber-400 opacity-60" : "border-white/10"
            } ${s.visible ? "" : "opacity-50"}`}
          >
            <GripVertical className="h-5 w-5 shrink-0 cursor-grab text-white/50" />
            <div className="min-w-0 flex-1">
              <input aria-label={t("artistSetup.sectionTitleAria")}
                value={s.title}
                onChange={(e) => rename(s.id, e.target.value)}
                maxLength={80}
                className="w-full bg-transparent text-sm font-bold text-white outline-none"
              />
              <span className="text-xs text-white/50">{SECTION_TYPE_LABELS[s.type]}{s.type === "hero" ? t("artistSetup.alwaysFirstSuffix") : ""}</span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button onClick={() => move(s.id, -1)} aria-label={t("artistSetup.moveUpAria")} className="rounded p-1.5 text-white/50 hover:bg-white/10 hover:text-white">
                <ChevronUp className="h-4 w-4" />
              </button>
              <button onClick={() => move(s.id, 1)} aria-label={t("artistSetup.moveDownAria")} className="rounded p-1.5 text-white/50 hover:bg-white/10 hover:text-white">
                <ChevronDown className="h-4 w-4" />
              </button>
              <button onClick={() => toggle(s.id)} aria-label={s.visible ? t("artistSetup.hideAria") : t("artistSetup.showAria")} className="rounded p-1.5 text-white/50 hover:bg-white/10 hover:text-white">
                {s.visible ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
              </button>
              {s.type !== "hero" && (
                <button onClick={() => remove(s.id)} aria-label={t("artistSetup.removeSectionAria")} className="rounded p-1.5 text-white/50 hover:bg-red-500/20 hover:text-red-300">
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <select aria-label={t("artistSetup.newSectionTypeAria")}
          value={newType}
          onChange={(e) => setNewType(e.target.value as SectionType)}
          className="flex-1 rounded-lg border border-white/10 bg-white/5 px-3 py-2.5 text-sm text-white outline-none [&>option]:bg-black"
        >
          {(Object.keys(SECTION_TYPE_LABELS) as SectionType[])
            .filter((t) => t !== "hero")
            .map((t) => <option key={t} value={t}>{SECTION_TYPE_LABELS[t]}</option>)}
        </select>
        <button
          onClick={add}
          className="flex items-center gap-1.5 rounded-lg bg-amber-400 px-4 py-2.5 text-sm font-bold text-black transition hover:scale-105"
        >
          <Plus className="h-4 w-4" /> {t("artistSetup.addButton")}
        </button>
      </div>
    </div>
  );
}

/* ─── CONTENT — featured media, socials, top creators, media kit, schedule ─── */
const SOCIAL_PLATFORMS = ["instagram", "tiktok", "youtube", "x", "twitch", "spotify", "website"];

function ContentTab({ profile, patch }: { profile: CreatorProfile; patch: (p: Partial<CreatorProfile>) => void }) {
  const { t } = useTranslation();
  const fm = profile.featured_media;
  const [newCreator, setNewCreator] = useState("");
  const [newSlot, setNewSlot] = useState({ day: "", time: "" });

  const setFm = (p: Partial<NonNullable<CreatorProfile["featured_media"]>>) =>
    patch({ featured_media: { kind: "video", id: `featured-${Date.now()}`, ...(fm ?? {}), ...p } });

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-white/10 bg-white/5 p-4">
        <h3 className="mb-2 text-sm font-bold uppercase tracking-widest text-white/50">{t("artistSetup.featuredMediaTitle")}</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-white/50">{t("artistSetup.kindLabel")}</label>
            <select aria-label={t("artistSetup.kindLabel")}
              value={fm?.kind ?? "video"}
              onChange={(e) => setFm({ kind: e.target.value as "track" | "video" | "episode" })}
              className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none [&>option]:bg-black"
            >
              <option value="track">{t("artistSetup.kindTrack")}</option>
              <option value="video">{t("artistSetup.kindVideo")}</option>
              <option value="episode">{t("artistSetup.kindEpisode")}</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs text-white/50">{t("artistSetup.titleLabel")}</label>
            <input aria-label={t("artistSetup.titleLabel")}
              value={fm?.title ?? ""}
              onChange={(e) => setFm({ title: e.target.value })}
              placeholder={t("artistSetup.featuredTitlePlaceholder")}
              className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-white/50">{t("artistSetup.mediaUrlLabel")}</label>
            <input aria-label={t("artistSetup.mediaUrlLabel")}
              value={fm?.url ?? ""}
              onChange={(e) => setFm({ url: e.target.value })}
              placeholder={t("artistSetup.urlPlaceholder")}
              className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-white/50">{t("artistSetup.thumbnailUrlLabel")}</label>
            <input aria-label={t("artistSetup.thumbnailUrlLabel")}
              value={fm?.thumbnailUrl ?? ""}
              onChange={(e) => setFm({ thumbnailUrl: e.target.value })}
              placeholder={t("artistSetup.urlPlaceholder")}
              className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50"
            />
          </div>
        </div>
        <p className="mt-2 text-xs text-white/50">{t("artistSetup.featuredNote")}</p>
      </div>

      <div className="rounded-xl border border-white/10 bg-white/5 p-4">
        <h3 className="mb-1 text-sm font-bold uppercase tracking-widest text-white/50">{t("artistSetup.merchTitle")}</h3>
        <p className="mb-2 text-xs text-white/50">{t("artistSetup.merchNote")}</p>
        <div className="space-y-2">
          {(profile.merch_items ?? []).map((m, i) => (
            <div key={m.id} className="grid gap-2 rounded-lg bg-black/30 p-2 sm:grid-cols-[1fr_1fr_auto]">
              <input aria-label={t("artistSetup.productNamePlaceholder")}
                value={m.title}
                onChange={(e) => patch({ merch_items: (profile.merch_items ?? []).map((x, j) => j === i ? { ...x, title: e.target.value } : x) })}
                placeholder={t("artistSetup.productNamePlaceholder")}
                className="rounded-lg border border-white/10 bg-transparent px-3 py-1.5 text-sm text-white outline-none placeholder:text-white/50"
              />
              <input aria-label={t("artistSetup.productUrlPlaceholder")}
                value={m.url ?? ""}
                onChange={(e) => patch({ merch_items: (profile.merch_items ?? []).map((x, j) => j === i ? { ...x, url: e.target.value } : x) })}
                placeholder={t("artistSetup.productUrlPlaceholder")}
                className="rounded-lg border border-white/10 bg-transparent px-3 py-1.5 text-sm text-white outline-none placeholder:text-white/50"
              />
              <div className="flex gap-2">
                <input aria-label={t("artistSetup.pricePlaceholder")}
                  value={m.price ?? ""}
                  onChange={(e) => patch({ merch_items: (profile.merch_items ?? []).map((x, j) => j === i ? { ...x, price: e.target.value } : x) })}
                  placeholder={t("artistSetup.pricePlaceholder")}
                  className="w-20 rounded-lg border border-white/10 bg-transparent px-3 py-1.5 text-sm text-white outline-none placeholder:text-white/50"
                />
                <button
                  onClick={() => patch({ merch_items: (profile.merch_items ?? []).filter((_, j) => j !== i) })}
                  aria-label={t("artistSetup.removeProductAria")}
                  className="rounded p-1.5 text-white/50 hover:text-red-300"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))}
        </div>
        <button
          onClick={() => patch({ merch_items: [...(profile.merch_items ?? []), { id: `merch-${Date.now()}`, title: "" }] })}
          className="mt-2 flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold text-white/70"
        >
          <Plus className="h-3.5 w-3.5" /> {t("artistSetup.addProductButton")}
        </button>
      </div>

      <div className="rounded-xl border border-white/10 bg-white/5 p-4">
        <h3 className="mb-1 text-sm font-bold uppercase tracking-widest text-white/50">{t("artistSetup.eventsTitle")}</h3>
        <p className="mb-2 text-xs text-white/50">{t("artistSetup.eventsNote")}</p>
        <div className="space-y-2">
          {(profile.events ?? []).map((e, i) => (
            <div key={e.id} className="grid gap-2 rounded-lg bg-black/30 p-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
              <input aria-label={t("artistSetup.eventNamePlaceholder")}
                value={e.title}
                onChange={(e2) => patch({ events: (profile.events ?? []).map((x, j) => j === i ? { ...x, title: e2.target.value } : x) })}
                placeholder={t("artistSetup.eventNamePlaceholder")}
                className="rounded-lg border border-white/10 bg-transparent px-3 py-1.5 text-sm text-white outline-none placeholder:text-white/50"
              />
              <input aria-label={t("artistSetup.eventDatePlaceholder")}
                value={e.date ?? ""}
                onChange={(e2) => patch({ events: (profile.events ?? []).map((x, j) => j === i ? { ...x, date: e2.target.value } : x) })}
                placeholder={t("artistSetup.eventDatePlaceholder")}
                className="rounded-lg border border-white/10 bg-transparent px-3 py-1.5 text-sm text-white outline-none placeholder:text-white/50"
              />
              <input aria-label={t("artistSetup.eventUrlPlaceholder")}
                value={e.url ?? ""}
                onChange={(e2) => patch({ events: (profile.events ?? []).map((x, j) => j === i ? { ...x, url: e2.target.value } : x) })}
                placeholder={t("artistSetup.eventUrlPlaceholder")}
                className="rounded-lg border border-white/10 bg-transparent px-3 py-1.5 text-sm text-white outline-none placeholder:text-white/50"
              />
              <button
                onClick={() => patch({ events: (profile.events ?? []).filter((_, j) => j !== i) })}
                aria-label={t("artistSetup.removeEventAria")}
                className="rounded p-1.5 text-white/50 hover:text-red-300"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
        <button
          onClick={() => patch({ events: [...(profile.events ?? []), { id: `event-${Date.now()}`, title: "" }] })}
          className="mt-2 flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold text-white/70"
        >
          <Plus className="h-3.5 w-3.5" /> {t("artistSetup.addDateButton")}
        </button>
      </div>

      <div className="rounded-xl border border-white/10 bg-white/5 p-4">
        <h3 className="mb-1 text-sm font-bold uppercase tracking-widest text-white/50">{t("artistSetup.socialLinksTitle")}</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          {SOCIAL_PLATFORMS.map((platform) => (
            <div key={platform} className="flex items-center gap-2">
              <span className="w-24 shrink-0 text-xs capitalize text-white/50">{platform}</span>
              <input aria-label={platform}
                value={profile.social_links[platform] ?? ""}
                onChange={(e) => patch({ social_links: { ...profile.social_links, [platform]: e.target.value } })}
                placeholder="https://…"
                className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/30 px-3 py-1.5 text-sm text-white outline-none placeholder:text-white/50"
              />
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-white/10 bg-white/5 p-4">
        <h3 className="mb-1 text-sm font-bold uppercase tracking-widest text-white/50">{t("artistSetup.topCreatorsTitle")}</h3>
        <p className="mb-2 text-xs text-white/50">{t("artistSetup.topCreatorsNote")}</p>
        <div className="flex flex-wrap gap-2">
          {profile.top_creators.map((s) => (
            <span key={s} className="flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-400/10 px-3 py-1 text-xs font-semibold text-amber-200">
              @{s}
              <button onClick={() => patch({ top_creators: profile.top_creators.filter((x) => x !== s) })} aria-label={t("artistSetup.removeCreatorAria", { name: s })}>
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
        <div className="mt-2 flex gap-2">
          <input aria-label={t("artistSetup.creatorSlugPlaceholder")}
            value={newCreator}
            onChange={(e) => setNewCreator(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newCreator && !profile.top_creators.includes(newCreator)) {
                patch({ top_creators: [...profile.top_creators, newCreator] });
                setNewCreator("");
              }
            }}
            placeholder={t("artistSetup.creatorSlugPlaceholder")}
            className="flex-1 rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50"
          />
          <button
            onClick={() => {
              if (newCreator && !profile.top_creators.includes(newCreator)) {
                patch({ top_creators: [...profile.top_creators, newCreator] });
                setNewCreator("");
              }
            }}
            className="rounded-lg bg-amber-400 px-4 py-2 text-sm font-bold text-black"
          >
            {t("artistSetup.addButton")}
          </button>
        </div>
      </div>

      <RoyalCourtPicker />

      <ProfileTemplateStudio />
      <SupporterBoardControls />

      <ProfileLayoutEditor />

      <FanArtReviewDesk />

      <div className="rounded-xl border border-white/10 bg-white/5 p-4">
        <h3 className="mb-1 text-sm font-bold uppercase tracking-widest text-white/50">{t("artistSetup.mediaKitTitle")}</h3>
        <p className="mb-2 text-xs text-white/50">{t("artistSetup.mediaKitNote")}</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {([["followers", "artistSetup.followersLabel", "artistSetup.followersPlaceholder"], ["avgViews", "artistSetup.avgViewsLabel", "artistSetup.avgViewsPlaceholder"], ["engagement", "artistSetup.engagementLabel", "artistSetup.engagementPlaceholder"]] as const).map(([k, labelKey, placeholderKey]) => (
            <div key={k}>
              <label className="mb-1 block text-xs text-white/50">{t(labelKey)}</label>
              <input aria-label={t(labelKey)}
                value={profile.media_kit?.[k] ?? ""}
                onChange={(e) => patch({ media_kit: { ...(profile.media_kit ?? {}), [k]: e.target.value } })}
                placeholder={t(placeholderKey)}
                className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50"
              />
            </div>
          ))}
        </div>
        <div className="mt-2">
          <label className="mb-1 block text-xs text-white/50">{t("artistSetup.audienceNoteLabel")}</label>
          <input aria-label={t("artistSetup.audienceNoteLabel")}
            value={profile.media_kit?.audienceNote ?? ""}
            onChange={(e) => patch({ media_kit: { ...(profile.media_kit ?? {}), audienceNote: e.target.value } })}
            placeholder={t("artistSetup.audienceNotePlaceholder")}
            className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50"
          />
        </div>
        <div className="mt-2">
          <label className="mb-1 block text-xs text-white/50">{t("artistSetup.ratesLabel")}</label>
          <textarea aria-label={t("artistSetup.ratesLabel")}
            value={(profile.media_kit?.rates ?? []).map((r) => `${r.label} — ${r.price}`).join("\n")}
            onChange={(e) => {
              const rates = e.target.value.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
                const [label, ...rest] = l.split("—");
                return { label: (label ?? "").trim(), price: rest.join("—").trim() };
              }).filter((r) => r.label);
              patch({ media_kit: { ...(profile.media_kit ?? {}), rates } });
            }}
            rows={3}
            placeholder={t("artistSetup.ratesPlaceholder")}
            className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50"
          />
        </div>
        <div className="mt-2">
          <label className="mb-1 block text-xs text-white/50">{t("artistSetup.collabEmailLabel")}</label>
          <input aria-label={t("artistSetup.collabEmailLabel")}
            value={profile.media_kit?.contactEmail ?? ""}
            onChange={(e) => patch({ media_kit: { ...(profile.media_kit ?? {}), contactEmail: e.target.value } })}
            placeholder={t("artistSetup.collabEmailPlaceholder")}
            className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50"
          />
        </div>
      </div>

      <div className="rounded-xl border border-white/10 bg-white/5 p-4">
        <h3 className="mb-1 text-sm font-bold uppercase tracking-widest text-white/50">{t("artistSetup.streamScheduleTitle")}</h3>
        <div className="grid gap-2 sm:grid-cols-3">
          <label className="flex items-center gap-2 text-sm text-white/70">
            <input
              type="checkbox"
              checked={profile.stream_schedule?.isLive ?? false}
              onChange={(e) => patch({ stream_schedule: { ...(profile.stream_schedule ?? {}), isLive: e.target.checked } })}
              className="h-4 w-4 accent-red-500"
            />
            {t("artistSetup.liveNowLabel")}
          </label>
          <div>
            <label className="mb-1 block text-xs text-white/50">{t("artistSetup.liveUrlLabel")}</label>
            <input aria-label={t("artistSetup.liveUrlLabel")}
              value={profile.stream_schedule?.liveUrl ?? ""}
              onChange={(e) => patch({ stream_schedule: { ...(profile.stream_schedule ?? {}), liveUrl: e.target.value } })}
              placeholder={t("artistSetup.urlPlaceholder")}
              className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-white/50">{t("artistSetup.platformLabel")}</label>
            <input aria-label={t("artistSetup.platformLabel")}
              value={profile.stream_schedule?.platform ?? ""}
              onChange={(e) => patch({ stream_schedule: { ...(profile.stream_schedule ?? {}), platform: e.target.value } })}
              placeholder={t("artistSetup.platformPlaceholder")}
              className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50"
            />
          </div>
        </div>
        <div className="mt-2">
          <label className="mb-1 block text-xs text-white/50">{t("artistSetup.nextStreamLabel")}</label>
          <input aria-label={t("artistSetup.nextStreamLabel")}
            value={profile.stream_schedule?.nextStream ?? ""}
            onChange={(e) => patch({ stream_schedule: { ...(profile.stream_schedule ?? {}), nextStream: e.target.value } })}
            placeholder={t("artistSetup.nextStreamPlaceholder")}
            className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50"
          />
        </div>
        <div className="mt-2 space-y-1">
          {(profile.stream_schedule?.schedule ?? []).map((s, i) => (
            <div key={i} className="flex items-center justify-between rounded-lg bg-black/30 px-3 py-1.5 text-sm text-white/80">
              <span>{s.day} · {s.time}{s.label ? ` — ${s.label}` : ""}</span>
              <button
                onClick={() => patch({ stream_schedule: { ...(profile.stream_schedule ?? {}), schedule: (profile.stream_schedule?.schedule ?? []).filter((_, j) => j !== i) } })}
                aria-label={t("artistSetup.removeSlotAria")}
                className="text-white/50 hover:text-red-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
        <div className="mt-2 flex gap-2">
          <input aria-label={t("artistSetup.slotDayPlaceholder")}
            value={newSlot.day}
            onChange={(e) => setNewSlot({ ...newSlot, day: e.target.value })}
            placeholder={t("artistSetup.slotDayPlaceholder")}
            className="flex-1 rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50"
          />
          <input aria-label={t("artistSetup.slotTimePlaceholder")}
            value={newSlot.time}
            onChange={(e) => setNewSlot({ ...newSlot, time: e.target.value })}
            placeholder={t("artistSetup.slotTimePlaceholder")}
            className="flex-1 rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none placeholder:text-white/50"
          />
          <button
            onClick={() => {
              if (newSlot.day && newSlot.time) {
                patch({ stream_schedule: { ...(profile.stream_schedule ?? {}), schedule: [...(profile.stream_schedule?.schedule ?? []), { ...newSlot }] } });
                setNewSlot({ day: "", time: "" });
              }
            }}
            className="rounded-lg bg-amber-400 px-4 py-2 text-sm font-bold text-black"
          >
            {t("artistSetup.addButton")}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── PUBLISH ─── */
function PublishTab({
  profile, patch, onPublish, onReveal, onGoTab,
}: {
  profile: CreatorProfile;
  patch: (p: Partial<CreatorProfile>) => void;
  onPublish: () => void;
  onReveal: () => void;
  onGoTab: (tab: "content" | "publish" | "basics") => void;
}) {
  const { t } = useTranslation();
  const url = profileUrl(profile);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* noop */ }
  };

  return (
    <div className="space-y-5">
      <GetPaidChecklist profile={profile} patch={patch} onGoTab={onGoTab} />

      <div className="rounded-2xl border border-amber-400/30 bg-gradient-to-b from-amber-400/10 to-transparent p-6 text-center">
        <h3 className="text-xl font-black text-white" style={{ fontFamily: "'Cinzel', serif" }}>
          {profile.is_public ? t("artistSetup.publishLiveTitle") : t("artistSetup.publishDraftTitle")}
        </h3>
        <p className="mx-auto mt-2 max-w-md text-sm text-white/60">
          {profile.is_public
            ? t("artistSetup.publishLiveBody")
            : t("artistSetup.publishDraftBody")}
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {!profile.is_public ? (
            <button
              onClick={onPublish}
              disabled={!profile.slug || !profile.display_name}
              className="flex items-center gap-2 rounded-full bg-amber-400 px-8 py-3 font-bold text-black transition hover:scale-105 disabled:opacity-40"
            >
              <Share2 className="h-4 w-4" /> {t("artistSetup.publishButton")}
            </button>
          ) : (
            <>
              <button
                onClick={() => patch({ is_public: false })}
                className="rounded-full border border-white/15 px-6 py-3 text-sm font-semibold text-white/70"
              >
                {t("artistSetup.unpublishButton")}
              </button>
              <button
                onClick={onReveal}
                className="rounded-full bg-amber-400 px-6 py-3 text-sm font-bold text-black transition hover:scale-105"
              >
                {t("artistSetup.replayRevealButton")}
              </button>
            </>
          )}
        </div>
        {(!profile.slug || !profile.display_name) && !profile.is_public && (
          <p className="mt-2 text-xs text-red-300">{t("artistSetup.publishNeedsBasics")}</p>
        )}
      </div>

      {profile.slug && (
        <div className="rounded-xl border border-white/10 bg-white/5 p-4">
          <label className="mb-1 block text-xs font-bold uppercase tracking-widest text-white/50">{t("artistSetup.yourLinkLabel")}</label>
          <div className="flex items-center gap-2">
            <span className="flex-1 min-w-0 truncate text-sm text-white/80">{url}</span>
            <button onClick={() => void copy()} className="flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-1.5 text-xs font-semibold text-white/70">
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? t("artistSetup.copied") : t("common.copy")}
            </button>
            <Link href={`/artist/${profile.slug}`} className="flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-bold text-black">
              <ExternalLink className="h-3.5 w-3.5" /> {t("artistSetup.openButton")}
            </Link>
          </div>
          {profile.referral_code && (
            <p className="mt-2 text-xs text-white/50">
              {t("artistSetup.referralNoteLead")} <span className="font-mono text-amber-300">?ref={profile.referral_code}</span> {t("artistSetup.referralNoteRest")}
            </p>
          )}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        {[
          { n: profile.follower_count.toLocaleString(), l: t("artistSetup.statFollowers") },
          { n: profile.total_plays.toLocaleString(), l: t("artistSetup.statTotalPlays") },
          { n: String(profile.sections.filter((s) => s.visible).length), l: t("artistSetup.statLiveSections") },
        ].map((s) => (
          <div key={s.l} className="rounded-xl border border-white/10 bg-white/5 p-4 text-center">
            <div className="text-2xl font-black text-amber-300">{s.n}</div>
            <div className="text-xs uppercase tracking-widest text-white/50">{s.l}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
