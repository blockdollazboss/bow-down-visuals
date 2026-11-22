import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ImagePlus, X, Loader2, Tv2, LogOut, Droplets, Type, Fingerprint,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import {
  INTRO_STYLE_DEFS, OUTRO_CTA_PRESETS,
  type EditorSettings,
  type IntroCardSettings, type OutroCardSettings,
  type BrandingWatermarkSettings, type TitleOverlaySettings,
  type IntroCardPreset, type CardDuration,
} from "@/lib/editor-settings";
import { EditorCard, Field, Segmented, TextInput } from "@/components/editor/controls";
import { fetchBrandKit, type BrandKit } from "@/lib/brand-kit";

interface Props {
  settings: EditorSettings;
  setSettings: (s: EditorSettings) => void;
  artistName?: string | null;
  songTitle?: string | null;
}

const DURATION_OPTIONS = [
  { value: "1", labelKey: "brandingSection.durations.s1" },
  { value: "2", labelKey: "brandingSection.durations.s2" },
  { value: "3", labelKey: "brandingSection.durations.s3" },
  { value: "5", labelKey: "brandingSection.durations.s5" },
];

const POSITION_OPTIONS = [
  { value: "top-left",     labelKey: "brandingSection.positions.topLeft" },
  { value: "top-right",    labelKey: "brandingSection.positions.topRight" },
  { value: "bottom-left",  labelKey: "brandingSection.positions.bottomLeft" },
  { value: "bottom-right", labelKey: "brandingSection.positions.bottomRight" },
];

const OPACITY_OPTIONS = [
  { value: "low",    labelKey: "brandingSection.opacity.low" },
  { value: "medium", labelKey: "brandingSection.opacity.medium" },
  { value: "high",   labelKey: "brandingSection.opacity.high" },
];

const SIZE_OPTIONS = [
  { value: "small",  labelKey: "brandingSection.sizes.small" },
  { value: "medium", labelKey: "brandingSection.sizes.medium" },
  { value: "large",  labelKey: "brandingSection.sizes.large" },
];

const TITLE_STYLE_OPTIONS = [
  { value: "clean-white", labelKey: "brandingSection.titleStyles.cleanWhite" },
  { value: "luxury-gold", labelKey: "brandingSection.titleStyles.luxuryGold" },
  { value: "minimal",     labelKey: "brandingSection.titleStyles.minimal" },
];

function StylePresetGrid({
  value,
  onChange,
}: {
  value: IntroCardPreset;
  onChange: (v: IntroCardPreset) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
      {INTRO_STYLE_DEFS.map((p) => {
        const active = value === p.id;
        return (
          <button
            key={p.id}
            type="button"
            onClick={() => onChange(p.id)}
            className={`text-left rounded-xl border bg-gradient-to-br p-3 transition-all ${
              active ? `${p.accent} opacity-100` : "border-white/[0.08] bg-white/[0.02] hover:border-white/20"
            }`}
          >
            <p className={`text-xs font-black ${active ? "text-white" : "text-white/60"}`}>{t(p.nameKey)}</p>
            <p className="text-[10px] text-white/35 mt-0.5 leading-relaxed">{t(p.descKey)}</p>
          </button>
        );
      })}
    </div>
  );
}

export function BrandingSection({ settings, setSettings, artistName, songTitle }: Props) {
  const { t } = useTranslation();
  const b = settings.branding;
  const { getAccessToken } = useAuth();
  const [wmUploading, setWmUploading] = useState(false);
  const [wmError, setWmError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [showLogoPreview, setShowLogoPreview] = useState(true);

  /* Linkage (DE-5): the creator's brand kit is the source of truth for
     the logo + tagline — read it once and offer both with no re-upload
     and no re-typing. A missing/unreachable kit simply hides the offers;
     the upload path below is untouched. */
  const [brandKit, setBrandKit] = useState<BrandKit | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const kit = await fetchBrandKit(getAccessToken);
        if (!cancelled) setBrandKit(kit);
      } catch {
        /* no kit offer — the manual paths still work */
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const kitTagline = brandKit?.selectedTagline ?? brandKit?.taglines[0] ?? null;

  function setBranding<K extends keyof typeof b>(key: K, value: (typeof b)[K]) {
    setSettings({ ...settings, branding: { ...b, [key]: value } });
  }
  function setIntro(patch: Partial<IntroCardSettings>) {
    setBranding("introCard", { ...b.introCard, ...patch });
  }
  function setOutro(patch: Partial<OutroCardSettings>) {
    setBranding("outroCard", { ...b.outroCard, ...patch });
  }
  function setWm(patch: Partial<BrandingWatermarkSettings>) {
    setBranding("watermark", { ...b.watermark, ...patch });
  }
  function setTitle(patch: Partial<TitleOverlaySettings>) {
    setBranding("titleOverlay", { ...b.titleOverlay, ...patch });
  }

  async function handleLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const allowed = ["image/png", "image/jpeg", "image/webp", "image/gif"];
    if (!allowed.includes(file.type)) { setWmError(t("brandingSection.errUploadType")); return; }
    if (file.size > 5 * 1024 * 1024) { setWmError(t("brandingSection.errUploadSize")); return; }
    setWmUploading(true);
    setWmError(null);
    try {
      const token = await getAccessToken();
      const buf = await file.arrayBuffer();
      const res = await fetch("/api/upload-watermark", {
        method: "POST",
        headers: { "Content-Type": file.type, Authorization: `Bearer ${token ?? ""}` },
        body: buf,
      });
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        throw new Error(apiErrorMessage(body, t("brandingSection.errUploadFailed")));
      }
      const { url } = (await res.json()) as { url: string };
      setWm({ customLogoUrl: url });
    } catch (err) {
      setWmError(plainErrorText(err, t("brandingSection.errUploadFailed")));
    } finally {
      setWmUploading(false);
    }
  }

  const durationOptions = DURATION_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }));
  const opacityOptions = OPACITY_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }));
  const sizeOptions = SIZE_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }));
  const titleStyleOptions = TITLE_STYLE_OPTIONS.map((o) => ({ value: o.value, label: t(o.labelKey) }));

  const ic = b.introCard;
  const oc = b.outroCard;
  const wm = b.watermark;
  const to = b.titleOverlay;

  return (
    <div className="space-y-5">

      {/* ── Intro Card ── */}
      <EditorCard
        title={t("brandingSection.introTitle")}
        subtitle={t("brandingSection.introSubtitle")}
        icon={<Tv2 className="h-4 w-4" />}
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-white/80">{t("brandingSection.enableIntro")}</p>
              <p className="text-[11px] text-white/35">{t("brandingSection.enableIntroHint")}</p>
            </div>
            <Switch
              checked={ic.enabled}
              onCheckedChange={(v) => setIntro({ enabled: v })}
              aria-label={t("brandingSection.enableIntro")}
              data-testid="branding-intro-toggle"
            />
          </div>

          {ic.enabled && (
            <>
              <StylePresetGrid value={ic.stylePreset} onChange={(v) => setIntro({ stylePreset: v })} />

              <div className="space-y-3">
                <Field label={t("brandingSection.artistNameLabel")}>
                  <TextInput
                    value={ic.artistName || artistName || ""}
                    placeholder={artistName ?? t("brandingSection.artistNamePlaceholder")}
                    onChange={(v) => setIntro({ artistName: v })}
                    testId="branding-intro-artist"
                  />
                </Field>
                <Field label={t("brandingSection.songTitleLabel")}>
                  <TextInput
                    value={ic.songTitle || songTitle || ""}
                    placeholder={songTitle ?? t("brandingSection.songTitlePlaceholder")}
                    onChange={(v) => setIntro({ songTitle: v })}
                    testId="branding-intro-song"
                  />
                </Field>
                <Field label={t("brandingSection.taglineLabel")}>
                  <TextInput
                    value={ic.tagline}
                    placeholder={t("brandingSection.taglinePlaceholder")}
                    onChange={(v) => setIntro({ tagline: v })}
                    testId="branding-intro-tagline"
                  />
                  {kitTagline && !ic.tagline && (
                    <button
                      type="button"
                      onClick={() => setIntro({ tagline: kitTagline })}
                      className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] font-semibold text-primary/80 transition hover:text-primary"
                      data-testid="branding-intro-brand-tagline"
                    >
                      <Fingerprint className="h-3 w-3" />
                      {t("brandingSection.useBrandTagline", { tagline: kitTagline })}
                    </button>
                  )}
                </Field>
              </div>

              <Field label={t("brandingSection.durationLabel")}>
                <Segmented
                  value={String(ic.duration)}
                  options={durationOptions}
                  onChange={(v) => setIntro({ duration: Number(v) as CardDuration })}
                />
              </Field>
            </>
          )}
        </div>
      </EditorCard>

      {/* ── Outro Card ── */}
      <EditorCard
        title={t("brandingSection.outroTitle")}
        subtitle={t("brandingSection.outroSubtitle")}
        icon={<LogOut className="h-4 w-4" />}
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-white/80">{t("brandingSection.enableOutro")}</p>
              <p className="text-[11px] text-white/35">{t("brandingSection.enableOutroHint")}</p>
            </div>
            <Switch
              checked={oc.enabled}
              onCheckedChange={(v) => setOutro({ enabled: v })}
              aria-label={t("brandingSection.enableOutro")}
              data-testid="branding-outro-toggle"
            />
          </div>

          {oc.enabled && (
            <>
              <StylePresetGrid value={oc.stylePreset} onChange={(v) => setOutro({ stylePreset: v })} />

              <div className="space-y-3">
                <Field label={t("brandingSection.mainTextLabel")}>
                  <TextInput
                    value={oc.textLine1}
                    placeholder={t("brandingSection.mainTextPlaceholder")}
                    onChange={(v) => setOutro({ textLine1: v })}
                    testId="branding-outro-line1"
                  />
                </Field>
                <Field label={t("brandingSection.secondLineLabel")}>
                  <TextInput
                    value={oc.textLine2}
                    placeholder={t("brandingSection.secondLinePlaceholder")}
                    onChange={(v) => setOutro({ textLine2: v })}
                    testId="branding-outro-line2"
                  />
                </Field>
              </div>

              <Field label={t("brandingSection.ctaLabel")}>
                <div className="grid grid-cols-2 gap-2">
                  {OUTRO_CTA_PRESETS.map((cta) => {
                    const active = oc.ctaPreset === cta.id;
                    return (
                      <button aria-pressed={active}
                        key={cta.id}
                        type="button"
                        onClick={() => setOutro({ ctaPreset: cta.id })}
                        className={`text-left rounded-lg border px-3 py-2 text-xs transition-all ${
                          active
                            ? "border-primary/60 bg-primary/[0.07] text-white font-semibold"
                            : "border-white/[0.08] bg-white/[0.02] text-white/50 hover:border-white/20"
                        }`}
                      >
                        {t(cta.labelKey)}
                      </button>
                    );
                  })}
                </div>
                {oc.ctaPreset === "custom" && (
                  <TextInput
                    value={oc.customCtaText}
                    placeholder={t("brandingSection.customCtaPlaceholder")}
                    onChange={(v) => setOutro({ customCtaText: v })}
                    testId="branding-outro-cta-custom"
                  />
                )}
              </Field>

              <Field label={t("brandingSection.durationLabel")}>
                <Segmented
                  value={String(oc.duration)}
                  options={durationOptions}
                  onChange={(v) => setOutro({ duration: Number(v) as CardDuration })}
                />
              </Field>
            </>
          )}
        </div>
      </EditorCard>

      {/* ── Watermark & Logo ── */}
      <EditorCard
        title={t("brandingSection.wmTitle")}
        subtitle={t("brandingSection.wmSubtitle")}
        icon={<Droplets className="h-4 w-4" />}
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-white/80">{t("brandingSection.enableWm")}</p>
              <p className="text-[11px] text-white/35">{t("brandingSection.enableWmHint")}</p>
            </div>
            <Switch
              checked={wm.enabled}
              onCheckedChange={(v) => setWm({ enabled: v })}
              aria-label={t("brandingSection.enableWm")}
              data-testid="branding-wm-toggle"
            />
          </div>

          {wm.enabled && (
            <>
              {/* BDV watermark toggle */}
              <div className="flex items-center justify-between rounded-xl border border-white/[0.07] bg-white/[0.02] px-4 py-3">
                <div>
                  <p className="text-xs font-semibold text-white/70">{t("brandingSection.bdvWmLabel")}</p>
                  <p className="text-[10px] text-white/30">{t("brandingSection.bdvWmHint")}</p>
                </div>
                <Switch
                  checked={wm.bdvWatermark}
                  onCheckedChange={(v) => setWm({ bdvWatermark: v })}
                  aria-label={t("brandingSection.bdvWmLabel")}
                  data-testid="branding-wm-bdv"
                />
              </div>

              {/* Custom logo upload */}
              <div className="space-y-2">
                <p className="text-xs font-semibold text-white/50">{t("brandingSection.customLogoLabel")}</p>
                {wm.customLogoUrl && showLogoPreview && (
                  <div className="relative inline-block">
                    <img
                      src={wm.customLogoUrl}
                      alt={t("brandingSection.customLogoAlt")}
                      className="h-14 object-contain rounded-lg border border-white/10 bg-white/5 p-1"
                    />
                    <button
                      type="button"
                      aria-label={t("brandingSection.removeCustomLogo")}
                      onClick={() => setWm({ customLogoUrl: null })}
                      className="absolute -top-2 -right-2 h-5 w-5 rounded-full bg-zinc-800 border border-white/10 flex items-center justify-center hover:bg-red-500/20"
                    >
                      <X className="h-3 w-3 text-white/60" />
                    </button>
                  </div>
                )}
                {wmError && <p className="text-xs text-red-400">{wmError}</p>}
                <input aria-label={t("brandingSection.uploadLogoAria")}
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={handleLogoUpload}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={wmUploading}
                    className="gap-2 border-white/15"
                    data-testid="branding-wm-upload"
                  >
                    {wmUploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />}
                    {wmUploading ? t("brandingSection.uploading") : wm.customLogoUrl ? t("brandingSection.replaceLogo") : t("brandingSection.uploadYourLogo")}
                  </Button>
                  {brandKit?.logoUrl && wm.customLogoUrl !== brandKit.logoUrl && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => { setShowLogoPreview(true); setWm({ customLogoUrl: brandKit.logoUrl }); }}
                      className="gap-2 border-primary/40 text-primary hover:bg-primary/10"
                      data-testid="branding-wm-brand-kit"
                    >
                      <Fingerprint className="h-3.5 w-3.5" />
                      {t("brandingSection.useBrandLogo")}
                    </Button>
                  )}
                </div>
                {brandKit?.logoUrl && wm.customLogoUrl === brandKit.logoUrl && (
                  <p className="text-[11px] text-primary/70">{t("brandingSection.brandKitLogoNote")}</p>
                )}
              </div>

              {/* Position */}
              <Field label={t("captionStyler.positionLabel")}>
                <div className="grid grid-cols-2 gap-2">
                  {POSITION_OPTIONS.map((p) => {
                    const active = wm.position === p.value;
                    return (
                      <button aria-pressed={active}
                        key={p.value}
                        type="button"
                        onClick={() => setWm({ position: p.value as typeof wm.position })}
                        className={`rounded-lg border px-3 py-2 text-xs text-left transition-all ${
                          active
                            ? "border-primary/60 bg-primary/[0.07] text-white font-semibold"
                            : "border-white/[0.08] bg-white/[0.02] text-white/50 hover:border-white/20"
                        }`}
                      >
                        {t(p.labelKey)}
                      </button>
                    );
                  })}
                </div>
              </Field>

              {/* Opacity + Size in a grid */}
              <div className="grid grid-cols-2 gap-4">
                <Field label={t("brandingSection.opacityLabel")}>
                  <Segmented
                    value={wm.opacity}
                    options={opacityOptions}
                    onChange={(v) => setWm({ opacity: v as typeof wm.opacity })}
                  />
                </Field>
                <Field label={t("brandingSection.sizeLabel")}>
                  <Segmented
                    value={wm.size}
                    options={sizeOptions}
                    onChange={(v) => setWm({ size: v as typeof wm.size })}
                  />
                </Field>
              </div>
            </>
          )}
        </div>
      </EditorCard>

      {/* ── Title Overlay ── */}
      <EditorCard
        title={t("brandingSection.titleOverlayTitle")}
        subtitle={t("brandingSection.titleOverlaySubtitle")}
        icon={<Type className="h-4 w-4" />}
      >
        <div className="space-y-4">
          {/* Artist name */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-white/70">{t("brandingSection.showArtistName")}</p>
                <p className="text-[10px] text-white/30">{t("brandingSection.showArtistNameHint")}</p>
              </div>
              <Switch
                checked={to.showArtistName}
                onCheckedChange={(v) => setTitle({ showArtistName: v })}
                aria-label={t("brandingSection.showArtistName")}
                data-testid="branding-title-artist-toggle"
              />
            </div>
            {to.showArtistName && (
              <TextInput
                value={to.artistNameText || artistName || ""}
                placeholder={artistName ?? "Artist name…"}
                onChange={(v) => setTitle({ artistNameText: v })}
                testId="branding-title-artist-text"
              />
            )}
          </div>

          {/* Song title */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold text-white/70">{t("brandingSection.showSongTitle")}</p>
                <p className="text-[10px] text-white/30">{t("brandingSection.showSongTitleHint")}</p>
              </div>
              <Switch
                checked={to.showSongTitle}
                onCheckedChange={(v) => setTitle({ showSongTitle: v })}
                aria-label={t("brandingSection.showSongTitle")}
                data-testid="branding-title-song-toggle"
              />
            </div>
            {to.showSongTitle && (
              <TextInput
                value={to.songTitleText || songTitle || ""}
                placeholder={songTitle ?? "Song title…"}
                onChange={(v) => setTitle({ songTitleText: v })}
                testId="branding-title-song-text"
              />
            )}
          </div>

          {/* Style preset */}
          {(to.showArtistName || to.showSongTitle) && (
            <Field label={t("brandingSection.textStyleLabel")}>
              <Segmented
                value={to.stylePreset}
                options={titleStyleOptions}
                onChange={(v) => setTitle({ stylePreset: v as typeof to.stylePreset })}
              />
            </Field>
          )}
        </div>
      </EditorCard>

    </div>
  );
}
