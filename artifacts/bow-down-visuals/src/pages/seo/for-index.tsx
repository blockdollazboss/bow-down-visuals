import { Link } from "wouter";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { ArrowRight, Users } from "lucide-react";
import {
  SeoPageShell,
  SeoHero,
  SeoSiblingNav,
  SeoCtaBanner,
  collectionJsonLd,
} from "@/components/seo/seo-shell";
import { VERTICAL_HUBS, TOOL_PAGES, GENRE_HUBS } from "@/data/seo-pages";
import { useTranslation } from "react-i18next";

const SITE = "https://bowdownvisuals.com";
const TITLE = "seoForIndex.ai_tools_by_creator_type_youtubers";
const DESCRIPTION =
  "seoForIndex.ai_toolkits_tuned_for_your_kind_of_creator";

/* ─── /for — directory of creator vertical hubs (SEO index page) ───────── */

export default function ForIndex() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  return (
    <SeoPageShell
      title={t(TITLE)}
      metaDescription={t(DESCRIPTION)}
      breadcrumb={[{ label: t("nav.home"), href: "/" }, { label: t("footer.forCreators") }]}
      jsonLdBlocks={[
        collectionJsonLd(
          t(TITLE),
          t(DESCRIPTION),
          "/for",
          VERTICAL_HUBS.map((v) => ({
            name: `AI Tools for ${v.audience}`,
            url: `${SITE}${v.path}`,
            description: v.metaDescription,
          })),
        ),
      ]}
    >
      <SeoHero
        kicker={t("seoForIndex.pick_your_lane")}
        h1Lead={t("seoForIndex.built_for_your_kind")}
        h1Gold={t("seoForIndex.of_creator")}
        intro={[
          t("seoForIndex.generic_tools_make_generic_content_each_hub"),
          t("seoForIndex.find_your_lane_steal_the_workflow_and_start"),
        ]}
        primaryCta={{ label: t("seoForIndex.browse_all_ai_tools"), href: "/tools" }}
        secondaryCta={{ label: t("seoForIndex.see_live_creator_charts"), href: "/browse" }}
      />

      <section className="mb-14">
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {VERTICAL_HUBS.map((v) => (
            <Link
              key={v.slug}
              href={v.path}
              className={`group flex flex-col rounded-2xl border p-6 transition-colors hover:border-[#e8c86a]/40 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}
            >
              <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-[#e8c86a]/12">
                <Users className="h-5 w-5 text-[#e8c86a]" />
              </div>
              <h2 className="text-lg font-bold mb-2 group-hover:text-[#e8c86a] transition-colors">
                {t("seoForIndex.ai_tools_for")} {v.audience}
              </h2>
              <p className="text-sm text-white/50 mb-5 flex-1">{v.metaDescription}</p>
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#e8c86a]">
                {t("seoForIndex.explore_the_hub")} <ArrowRight className="h-4 w-4" />
              </span>
            </Link>
          ))}
        </div>
      </section>

      <SeoSiblingNav
        heading={t("seoForIndex.every_ai_tool")}
        links={TOOL_PAGES.map((t) => ({
          label: t.name,
          href: t.path,
          blurb: t.metaDescription,
        }))}
      />

      <SeoSiblingNav
        heading={t("seoForIndex.make_music_by_genre")}
        links={GENRE_HUBS.map((g) => ({
          label: `Make ${g.name} with AI`,
          href: g.path,
          blurb: g.metaDescription,
        }))}
      />

      <SeoCtaBanner
        heading={t("seoForIndex.find_your_unfair_advantage")}
        blurb={t("seoForIndex.pick_your_lane_grab_the_workflow_and_ship")}
        cta={{ label: t("seoForIndex.get_started"), href: "/signup" }}
      />
    </SeoPageShell>
  );
}
