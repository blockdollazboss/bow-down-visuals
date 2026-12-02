import { apiErrorMessage, plainErrorText } from "../../lib/api-error";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import {
  Sparkles, Wand2, RefreshCw, Check, Loader2, Image as ImageIcon,
  Palette, ArrowRight, ArrowLeft, Zap,
} from "lucide-react";
import type {
  CreatorProfile, ThemeConfig, ProfileSection, VerticalId,
} from "@/lib/artist-profiles";
import {
  VERTICALS, starterTemplate, presetById, themeVars,
} from "@/lib/artist-profiles";
import { extractPalette } from "@/lib/palette";
import { HeroSection, ProfileSections } from "./profile-sections";
import { GetPaidChecklist } from "./get-paid-checklist";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useToast } from "@/hooks/use-toast";
import { useTranslation } from "react-i18next";
import i18n from "@/lib/i18n";

/* ─── AI Page Designer — the DEFAULT setup path ───────────────────────────
   "Describe your vibe" → one click → full theme_config + sections layout,
   tuned to the creator's vertical. Preview before applying. Regenerate.
   Also: AI palette extraction from cover art (FREE, client-side), AI bio
   writer, AI banner art generator. Manual editing is the advanced option. */

interface DesignResult {
  themeConfig: ThemeConfig;
  sections: ProfileSection[];
  rationale: string;
}

export default function AiPageDesigner({
  profile,
  onApply,
  onGoTab,
}: {
  profile: CreatorProfile;
  onApply: (patch: Partial<CreatorProfile>) => void;
  onGoTab?: (tab: "content" | "publish" | "basics") => void;
}) {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { confirmedFetch } = useConfirmedApi();
  const { toast } = useToast();
  const [step, setStep] = useState(0);
  const [vertical, setVertical] = useState<VerticalId>(profile.vertical || "other");
  const [vibe, setVibe] = useState("");
  const [palette, setPalette] = useState<string[]>([]);
  const [paletteLoading, setPaletteLoading] = useState(false);
  const [baseThemeId, setBaseThemeId] = useState(profile.theme_id || "midnight-gold");
  const [design, setDesign] = useState<DesignResult | null>(null);
  const [generating, setGenerating] = useState(false);
  const [applying, setApplying] = useState(false);
  const [bioFacts, setBioFacts] = useState("");
  const [bioDraft, setBioDraft] = useState("");
  const [bioLoading, setBioLoading] = useState(false);
  const [bannerLoading, setBannerLoading] = useState(false);
  const [hint, setHint] = useState("");

  /* Free per-vertical layout hint for the instant starter-template path. */
  useEffect(() => {
    fetch(`/api/ai-page-designer/vertical-hints?vertical=${vertical}`)
      .then((r) => r.json())
      .then((j) => {
        const v = (j.verticals ?? []).find((x: { id: string }) => x.id === vertical);
        if (v?.tip) setHint(v.tip);
      })
      .catch(() => undefined);
  }, [vertical]);

  const verticalMeta = VERTICALS.find((v) => v.id === vertical)!;

  async function samplePalette() {
    const art = profile.avatar_url || profile.banner_url;
    if (!art) {
      toast({ title: i18n.t("aiPageDesigner.noArtToSampleYet"), description: i18n.t("aiPageDesigner.addPhotoOrCoverArt") });
      return;
    }
    setPaletteLoading(true);
    try {
      const colors = await extractPalette(art, 5);
      setPalette(colors);
      toast({ title: i18n.t("aiPageDesigner.paletteStolen"), description: i18n.t("aiPageDesigner.lengthColorsPulledFromYour", { length: colors.length }) });
    } catch {
      toast({ title: i18n.t("aiPageDesigner.couldnTSampleThatImage"), description: i18n.t("aiPageDesigner.tryDifferentPhoto") });
    } finally {
      setPaletteLoading(false);
    }
  }

  function applyStarterTemplate() {
    const tpl = starterTemplate(vertical);
    onApply({
      vertical,
      theme_id: tpl.themeId,
      theme_config: { ...presetById(tpl.themeId) },
      sections: tpl.sections,
      ai_design: { ...(profile.ai_design ?? {}), starterTemplate: tpl.vertical, designedAt: new Date().toISOString() },
    });
    toast({ title: i18n.t("aiPageDesigner.templateDroppedIn"), description: tpl.hint });
    setStep(4);
  }

  async function generate(regen = false) {
    if (vibe.trim().length < 10) {
      toast({ title: i18n.t("aiPageDesigner.giveMeLittleMore"), description: i18n.t("aiPageDesigner.sentenceOrTwoAboutYour") });
      return;
    }
    setGenerating(true);
    try {
      const res = await confirmedFetch("/api/ai-page-designer/theme", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vertical,
          vibe: vibe.trim(),
          displayName: profile.display_name || i18n.t("aiPageDesigner.creator"),
          palette,
          baseThemeId,
          regenerate: regen,
        }),
      });
      if (!res) return; /* credit confirmation dismissed */
      const data = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("aiPageDesigner.designFailed")));
      setDesign({ themeConfig: data.themeConfig, sections: data.sections, rationale: data.rationale });
      setStep(3);
    } catch (err) {
      toast({ title: i18n.t("aiPageDesigner.designerStumbled"), description: plainErrorText(err, i18n.t("aiPageDesigner.tryAgain")) });
    } finally {
      setGenerating(false);
    }
  }

  function applyDesign() {
    if (!design) return;
    setApplying(true);
    onApply({
      vertical,
      theme_id: design.themeConfig.themeId,
      theme_config: design.themeConfig,
      sections: design.sections,
      ai_design: {
        ...(profile.ai_design ?? {}),
        vibe,
        palette,
        rationale: design.rationale,
        designedAt: new Date().toISOString(),
      },
    });
    setApplying(false);
    toast({ title: i18n.t("aiPageDesigner.lookAtYou"), description: i18n.t("aiPageDesigner.yourPageJustGotCheat") });
    setStep(4);
  }

  async function writeBio() {
    if (bioFacts.trim().length < 10) {
      toast({ title: i18n.t("aiPageDesigner.feedWriter"), description: i18n.t("aiPageDesigner.fewFactsWinsStyleWhat") });
      return;
    }
    setBioLoading(true);
    try {
      const res = await confirmedFetch("/api/ai-page-designer/bio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vertical,
          displayName: profile.display_name || i18n.t("aiPageDesigner.creator"),
          facts: bioFacts.trim(),
        }),
      });
      if (!res) return; /* credit confirmation dismissed */
      const data = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("aiPageDesigner.bioFailed")));
      setBioDraft(data.bio);
    } catch (err) {
      toast({ title: i18n.t("aiPageDesigner.writerStumbled"), description: plainErrorText(err, i18n.t("aiPageDesigner.tryAgain")) });
    } finally {
      setBioLoading(false);
    }
  }

  async function generateBanner() {
    if (vibe.trim().length < 10) {
      toast({ title: i18n.t("aiPageDesigner.describeYourVibeFirst"), description: i18n.t("aiPageDesigner.bannerArtistNeedsYourVibe") });
      return;
    }
    setBannerLoading(true);
    try {
      const res = await confirmedFetch("/api/ai-page-designer/banner", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vertical, vibe: vibe.trim(), palette }),
      });
      if (!res) return; /* credit confirmation dismissed */
      const data = await res.json();
      if (!res.ok) throw new Error(apiErrorMessage(data, i18n.t("aiPageDesigner.bannerFailed")));
      onApply({ banner_url: data.url });
      toast({ title: i18n.t("aiPageDesigner.bannerLanded"), description: i18n.t("aiPageDesigner.freshArtStraightOntoYour") });
    } catch (err) {
      toast({ title: i18n.t("aiPageDesigner.bannerArtistStumbled"), description: plainErrorText(err, i18n.t("aiPageDesigner.tryAgain")) });
    } finally {
      setBannerLoading(false);
    }
  }

  const previewProfile: CreatorProfile | null = design
    ? { ...profile, vertical, theme_config: design.themeConfig, sections: design.sections }
    : null;

  return (
    <div className="space-y-6">
      {/* Stepper */}
      <div className="flex items-center gap-2 text-xs font-semibold">
        {[t("aiPageDesigner.yourLane"), t("aiPageDesigner.yourVibe"), t("aiPageDesigner.magic"), t("aiPageDesigner.reveal"), t("aiPageDesigner.getPaid")].map((label, i) => (
          <button
            key={label}
            onClick={() => setStep(i)}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 transition ${
              step === i ? "bg-amber-400 text-black" : "bg-white/5 text-white/50 hover:text-white"
            }`}
          >
            <span className="hidden sm:inline">{i + 1}. {label}</span>
            <span className="sm:hidden">{i + 1}</span>
          </button>
        ))}
      </div>

      {step === 0 && (
        <div>
          <h3 className="mb-1 text-lg font-bold text-white">{t("aiPageDesigner.whatLaneAreYouIn")}</h3>
          <p className="mb-4 text-sm text-white/60"> {t("aiPageDesigner.everythingOnThisSiteIs")} </p>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
            {VERTICALS.map((v) => (
              <button
                key={v.id}
                onClick={() => setVertical(v.id)}
                className={`rounded-xl border p-3 text-center transition hover:-translate-y-0.5 ${
                  vertical === v.id ? "border-amber-400 bg-amber-400/10" : "border-white/10 bg-white/5"
                }`}
              >
                <div className="text-2xl">{v.emoji}</div>
                <div className="mt-1 text-xs font-bold text-white">{v.label}</div>
                <div className="mt-0.5 hidden text-[10px] text-white/50 sm:block">{v.tagline}</div>
              </button>
            ))}
          </div>
          {hint && (
            <p className="mt-3 flex items-start gap-2 text-sm text-amber-200/80">
              <Zap className="mt-0.5 h-4 w-4 shrink-0" /> {hint}
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              onClick={() => setStep(1)}
              className="flex items-center gap-2 rounded-full bg-amber-400 px-5 py-2.5 text-sm font-bold text-black transition hover:scale-105"
            > {t("aiPageDesigner.continue")} <ArrowRight className="h-4 w-4" />
            </button>
            <button
              onClick={applyStarterTemplate}
              className="rounded-full border border-white/15 px-5 py-2.5 text-sm font-semibold text-white/70 transition hover:text-white"
            > {t("aiPageDesigner.skipItDropIn")} {verticalMeta.label} {t("aiPageDesigner.starterTemplate")} </button>
          </div>
        </div>
      )}

      {step === 1 && (
        <div>
          <h3 className="mb-1 text-lg font-bold text-white">{t("aiPageDesigner.describeYourVibe")}</h3>
          <p className="mb-4 text-sm text-white/60"> {t("aiPageDesigner.twoSentencesDarkLuxuryWith")} </p>
          <textarea aria-label={vertical === "gaming"
              ? t("aiPageDesigner.eGHighOctaneNeon")
              : vertical === "influencer"
                ? t("aiPageDesigner.eGPolishedButReal")
                : vertical === "podcast"
                  ? t("aiPageDesigner.eGLateNightConversation")
                  : t("aiPageDesigner.eGDarkLuxuryWith")}
            value={vibe}
            onChange={(e) => setVibe(e.target.value)}
            rows={4}
            maxLength={800}
            placeholder={vertical === "gaming"
              ? t("aiPageDesigner.eGHighOctaneNeon")
              : vertical === "influencer"
                ? t("aiPageDesigner.eGPolishedButReal")
                : vertical === "podcast"
                  ? t("aiPageDesigner.eGLateNightConversation")
                  : t("aiPageDesigner.eGDarkLuxuryWith")}
            className="w-full rounded-xl border border-white/10 bg-white/5 p-4 text-sm text-white outline-none placeholder:text-white/50 focus:border-amber-400/60"
          />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              onClick={samplePalette}
              disabled={paletteLoading}
              className="flex items-center gap-2 rounded-full border border-white/15 px-4 py-2 text-xs font-semibold text-white/70 transition hover:text-white disabled:opacity-50"
            >
              {paletteLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Palette className="h-3.5 w-3.5" />} {t("aiPageDesigner.stealColorsFromMyArt")} </button>
            {palette.length > 0 && (
              <span className="flex items-center gap-1">
                {palette.map((c) => (
                  <span key={c} title={c} className="h-6 w-6 rounded-full border border-white/20" style={{ backgroundColor: c }} />
                ))}
              </span>
            )}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              onClick={() => setStep(0)}
              className="flex items-center gap-2 rounded-full border border-white/15 px-5 py-2.5 text-sm font-semibold text-white/70"
            >
              <ArrowLeft className="h-4 w-4" /> {t("aiPageDesigner.back")} </button>
            <button
              onClick={() => void generate(false)}
              disabled={generating || vibe.trim().length < 10}
              className={`flex items-center gap-2 rounded-full px-6 py-2.5 text-sm font-bold transition disabled:cursor-not-allowed ${vibe.trim().length < 10 && !generating ? (isLight ? "border border-[#C9A84C]/60 bg-[#EFE3C2] text-[#7A5A12] shadow-none" : "border border-primary/30 bg-primary/20 text-primary/70 shadow-none") : "bg-amber-400 text-black hover:scale-105"}`}
            >
              {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />} {t("aiPageDesigner.designMyPage400Visual")} </button>
          </div>
          <p className="mt-2 text-xs text-white/40"> {t("aiPageDesigner.oneClickFullPageTheme")} {verticalMeta.label.toLowerCase()}{t("aiPageDesigner.sYouLlPreviewBefore")} </p>
        </div>
      )}

      {step === 2 && (
        <div className="py-10 text-center">
          <Loader2 className="mx-auto h-10 w-10 animate-spin text-amber-400" />
          <p className="mt-4 font-semibold text-white">{t("aiPageDesigner.designerIsCooking")}</p>
          <p className="mt-1 text-sm text-white/50">{t("aiPageDesigner.readingYourVibeTuningIt")} {verticalMeta.label.toLowerCase()}{t("aiPageDesigner.s")}</p>
        </div>
      )}

      {step === 3 && design && previewProfile && (
        <div>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-lg font-bold text-white">{t("aiPageDesigner.reveal2")}</h3>
              {design.rationale && <p className="max-w-xl text-sm text-amber-200/80">"{design.rationale}"</p>}
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => void generate(true)}
                disabled={generating}
                className="flex items-center gap-2 rounded-full border border-white/15 px-4 py-2 text-xs font-semibold text-white/70 transition hover:text-white disabled:opacity-50"
              >
                {generating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />} {t("aiPageDesigner.regenerate")} </button>
              <button
                onClick={applyDesign}
                disabled={applying}
                className="flex items-center gap-2 rounded-full bg-amber-400 px-5 py-2 text-sm font-bold text-black transition hover:scale-105 disabled:opacity-50"
              >
                {applying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} {t("aiPageDesigner.thisIsOneApplyIt")} </button>
            </div>
          </div>
          {/* Live preview in the generated theme */}
          <div className="overflow-hidden rounded-2xl border border-white/10" style={themeVars(design.themeConfig)}>
            <div style={{ backgroundColor: "var(--ap-bg)", color: "var(--ap-text)", fontFamily: "var(--ap-body-font)" }}>
              <HeroSection profile={previewProfile} />
              <ProfileSections profile={previewProfile} mode="preview" />
            </div>
          </div>
          <p className="mt-2 text-xs text-white/40"> {t("aiPageDesigner.previewOnlyNothingIsLive")} </p>
        </div>
      )}

      {step === 4 && (
        <GetPaidChecklist
          profile={profile}
          patch={onApply}
          onGoTab={(t) => onGoTab?.(t)}
        />
      )}

      {/* ── Bio writer + banner generator: always available ── */}
      <div className="grid gap-4 border-t border-white/10 pt-6 sm:grid-cols-2">
        <div className="rounded-xl border border-white/10 bg-white/5 p-4">
          <h4 className="mb-1 flex items-center gap-2 text-sm font-bold text-white">
            <Sparkles className="h-4 w-4 text-amber-400" /> {t("aiPageDesigner.bioWriter100VisualBucs")} </h4>
          <p className="mb-2 text-xs text-white/50">{t("aiPageDesigner.fewFactsIn")} {verticalMeta.label.toLowerCase()}{t("aiPageDesigner.readyBioOut")}</p>
          <textarea aria-label={t("aiPageDesigner.winsStyleWhatYouRe")}
            value={bioFacts}
            onChange={(e) => setBioFacts(e.target.value)}
            rows={3}
            maxLength={1000}
            placeholder={t("aiPageDesigner.winsStyleWhatYouRe")}
            className="w-full rounded-lg border border-white/10 bg-black/30 p-3 text-sm text-white outline-none placeholder:text-white/50 focus:border-amber-400/60"
          />
          <div className="mt-2 flex gap-2">
            <button
              onClick={() => void writeBio()}
              disabled={bioLoading}
              className="rounded-full bg-amber-400 px-4 py-2 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-40"
            >
              {bioLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t("aiPageDesigner.writeMyBio")}
            </button>
            {bioDraft && (
              <button
                onClick={() => { onApply({ bio: bioDraft }); toast({ title: t("aiPageDesigner.bioSet"), description: t("aiPageDesigner.lookingSharp") }); }}
                className="rounded-full border border-emerald-400/40 px-4 py-2 text-xs font-bold text-emerald-300"
              > {t("aiPageDesigner.useThisBio")} </button>
            )}
          </div>
          {bioDraft && <p className="mt-2 rounded-lg bg-black/30 p-3 text-sm text-white/80">{bioDraft}</p>}
        </div>

        <div className="rounded-xl border border-white/10 bg-white/5 p-4">
          <h4 className="mb-1 flex items-center gap-2 text-sm font-bold text-white">
            <ImageIcon className="h-4 w-4 text-amber-400" /> {t("aiPageDesigner.aiBannerArt200Visual")} </h4>
          <p className="mb-2 text-xs text-white/50"> {t("aiPageDesigner.cinematicGoldAndBlackBanner")}{palette.length > 0 ? t("aiPageDesigner.andStolenPalette") : ""}.
          </p>
          <button
            onClick={() => void generateBanner()}
            disabled={bannerLoading}
            className="flex items-center gap-2 rounded-full bg-amber-400 px-4 py-2 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-40"
          >
            {bannerLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />} {t("aiPageDesigner.generateBanner")} </button>
          {profile.banner_url && (
            <img src={profile.banner_url} alt={t("aiPageDesigner.bannerPreview")} className="mt-3 h-24 w-full rounded-lg object-cover" />
          )}
          <Link href="/artist-setup" className="mt-3 inline-block text-xs text-white/40 underline"> {t("aiPageDesigner.fineTuneEverythingInManual")} </Link>
        </div>
      </div>
    </div>
  );
}
