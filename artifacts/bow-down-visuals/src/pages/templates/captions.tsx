import { useState } from "react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { MarketingBadge } from "@/components/MarketingBadge";
import { LuxReveal } from "@/components/LuxReveal";
import { JsonLd } from "@/components/seo/json-ld";
import { usePageTitle } from "@/hooks/use-page-title";
import { useTranslation } from "react-i18next";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { ArrowRight, Sparkles } from "lucide-react";
import {
  CAPTION_PACKS,
  CAPTION_CATEGORIES,
} from "@/data/caption-templates";

/* ─── Caption pack gallery (members) ───
   Sign-in required to browse (access law: /templates* is locked for guests). "Use this pack" deep-links into Hook Studio's captions
   tab with ?tab=captions&template=<slug> — login + credits kick in at
   generation. */

const PLATFORM_LABEL: Record<string, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  twitter: "nicheAnalyzerPanel.platformX",
};

export default function CaptionPacks() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  usePageTitle(
    t("templatesCaptions.social_media_caption_packs_free_ideas_ai"),
    t("templatesCaptions.browse_free_caption_packs_for_launches")
  );
  const [category, setCategory] = useState<string>("All");

  const filtered =
    category === "All"
      ? CAPTION_PACKS
      : CAPTION_PACKS.filter((p) => p.category === category);

  const itemListJsonLd = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: t("templatesCaptions.social_media_caption_packs"),
    description:
      t("templatesCaptions.free_caption_packs_for_launches_promos_and"),
    url: "https://bowdownvisuals.com/templates/captions",
    numberOfItems: CAPTION_PACKS.length,
    itemListElement: CAPTION_PACKS.map((p, i) => ({
      "@type": "ListItem",
      position: i + 1,
      url: `https://bowdownvisuals.com/templates/captions#${p.slug}`,
      name: p.title,
    })),
  };

  return (
    <div className="min-h-screen bg-black text-white">
      <JsonLd data={itemListJsonLd} />
      <div className="mx-auto max-w-6xl px-6 py-16">
        <LuxReveal>
          <div className="text-center mb-10">
            <MarketingBadge variant="kicker">{t("videoTemplatesPage.kicker")}</MarketingBadge>
            <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">
              {t("hooks.pfCaptionLabel")} <span className="text-[#e8c86a]">{t("templatesCaptions.packs")}</span>
            </h1>
            <p className="mt-4 text-white/50 max-w-2xl mx-auto">
              {t("templatesCaptions.done_for_you_caption_starters_for_launches")}
            </p>
          </div>
        </LuxReveal>

        {/* Category filter */}
        <div className="flex flex-wrap justify-center gap-2 mb-10">
          {CAPTION_CATEGORIES.map((cat) => (
            <button
              key={cat}
              onClick={() => setCategory(cat)}
              className={`rounded-full px-4 py-1.5 text-sm font-medium transition ${
                category === cat
                  ? "bg-[#e8c86a] text-black"
                  : "border border-white/15 text-white/60 hover:border-white/30 hover:text-white"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {/* Pack cards */}
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((pack, i) => (
            <LuxReveal key={pack.slug} delay={Math.min(i * 0.05, 0.3)}>
              <article
                id={pack.slug}
                className={`group rounded-2xl border p-6 transition-colors h-full flex flex-col ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3] text-[#2A1E07] shadow-[0_10px_30px_rgba(122,90,18,0.12)] hover:border-[#C9A84C]/70" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04] hover:border-[#e8c86a]/40"}`}
              >
                <div className="flex items-start justify-between mb-4">
                  <span className="text-4xl">{pack.emoji}</span>
                  <span className={`rounded-full border border-[#c9a84c]/30 bg-[#c9a84c]/10 px-3 py-1 text-xs font-medium ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
                    {pack.category}
                  </span>
                </div>
                <h2 className="text-xl font-bold mb-2">{pack.title}</h2>
                <p className={`text-sm mb-4 flex-1 ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{pack.blurb}</p>
                <div className={`rounded-xl border px-4 py-3 mb-3 ${isLight ? "bg-[#C9A84C]/[0.10] border-[#C9A84C]/30" : "bg-black/40 border-white/[0.07]"}`}>
                  <p className={`text-[11px] uppercase tracking-wider mb-1 ${isLight ? "text-[#8A7A56]" : "text-white/35"}`}>
                    {t("templatesCaptions.topic_starter")}
                  </p>
                  <p className={`text-sm font-bold ${isLight ? "text-[#2A1E07]" : "text-white/90"}`}>
                    “{pack.topic}”
                  </p>
                </div>
                <div className="flex gap-2 mb-5">
                  <span className={`rounded-full px-3 py-1 text-[11px] ${isLight ? "bg-[#C9A84C]/15 text-[#6B5B36]" : "bg-white/[0.06] text-white/60"}`}>
                    {PLATFORM_LABEL[pack.platform] ?? pack.platform}
                  </span>
                  <span className={`rounded-full px-3 py-1 text-[11px] ${isLight ? "bg-[#C9A84C]/15 text-[#6B5B36]" : "bg-white/[0.06] text-white/60"}`}>
                    {pack.tone}
                  </span>
                </div>
                <Link href={`/hooks?tab=captions&template=${pack.slug}`}>
                  <Button className="w-full bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black hover:brightness-110">
                    <Sparkles className="h-4 w-4 mr-2" />
                    {t("templatesCaptions.use_this_pack")}
                    <ArrowRight className="h-4 w-4 ml-2" />
                  </Button>
                </Link>
              </article>
            </LuxReveal>
          ))}
        </div>

        {/* Bottom CTA */}
        <div className="mt-16 text-center rounded-2xl border border-[#c9a84c]/25 bg-gradient-to-b from-[#c9a84c]/[0.07] to-transparent p-10">
          <h2 className="text-2xl font-bold mb-3">
            {t("templatesCaptions.need_captions_for_something_else")}
          </h2>
          <p className="text-white/50 mb-6 max-w-xl mx-auto text-sm">
            {t("templatesCaptions.hook_studio_writes_captions_for_any_topic")}
          </p>
          <Link href="/hooks?tab=captions">
            <Button
              variant="outline"
              className="border-[#c9a84c]/40 text-[#e8c86a] hover:bg-[#c9a84c]/10"
            >
              {t("templatesCaptions.open_caption_writer")} <ArrowRight className="h-4 w-4 ml-2" />
            </Button>
          </Link>
        </div>

        {/* SEO copy block */}
        <div className="mt-16 max-w-3xl mx-auto text-sm text-white/40 space-y-4">
          <h2 className="text-lg font-bold text-white/70">
            {t("templatesCaptions.why_captions_do_more_than_you_think")}
          </h2>
          <p>
            {t("templatesCaptions.a_great_caption_does_three_jobs_it_gives")}
          </p>
          <p>
            Every pack above is built on caption structures that drive saves,
            shares, and comments across TikTok, Instagram, YouTube, and X.
            Pick a pack, set your tone, and let the AI draft options — then
            make the final call with your own voice.
          </p>
        </div>
      </div>
    </div>
  );
}
