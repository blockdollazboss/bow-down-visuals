import { Link } from "wouter";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { ArrowRight, Wrench } from "lucide-react";
import {
  SeoPageShell,
  SeoHero,
  SeoSiblingNav,
  SeoCtaBanner,
  collectionJsonLd,
} from "@/components/seo/seo-shell";
import { TOOL_PAGES, VERTICAL_HUBS, GENRE_HUBS } from "@/data/seo-pages";
import { useTranslation } from "react-i18next";

const SITE = "https://bowdownvisuals.com";
const TITLE = "seoToolsIndex.ai_tools_for_creators_thumbnails_hooks";
const DESCRIPTION =
  "seoToolsIndex.every_ai_tool_on_bow_down_visuals_thumbnail";

/* ─── /tools — directory of every AI tool (SEO index page) ─────────────── */

export default function ToolsIndex() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  return (
    <SeoPageShell
      title={t(TITLE)}
      metaDescription={t(DESCRIPTION)}
      breadcrumb={[{ label: t("nav.home"), href: "/" }, { label: t("seoToolsIndex.ai_tools") }]}
      jsonLdBlocks={[
        collectionJsonLd(
          t(TITLE),
          t(DESCRIPTION),
          "/tools",
          TOOL_PAGES.map((t) => ({
            name: t.name,
            url: `${SITE}${t.path}`,
            description: t.metaDescription,
          })),
        ),
      ]}
    >
      <SeoHero
        kicker={t("seoToolsIndex.the_toolkit")}
        h1Lead={t("seoForIndex.ai_tools_for")}
        h1Gold={t("worldBoards.chTabCreators")}
        intro={[
          t("seoToolsIndex.one_connected_toolkit_for_the_entire"),
          t("seoToolsIndex.members_browse_everything_free_credits_only"),
        ]}
        primaryCta={{ label: t("seoToolsIndex.open_the_thumbnail_maker"), href: "/thumbnail-maker" }}
        secondaryCta={{ label: t("seoToolsIndex.see_pricing"), href: "/pricing" }}
      />

      <section className="mb-14">
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          <Link
            href="/free-tools"
            className={`group flex flex-col rounded-2xl border p-6 transition-colors hover:border-[#e8c86a]/40 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}
          >
            <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-[#e8c86a]/12">
              <Wrench className="h-5 w-5 text-[#e8c86a]" />
            </div>
            <h2 className="text-lg font-bold mb-2 group-hover:text-[#e8c86a] transition-colors">
              {t("features.registry.free-tools.name")}
            </h2>
            <p className="text-sm text-white/50 mb-5 flex-1">
              {t("seoToolsIndex.score_your_video_s_opening_hook_or_title")}
            </p>
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#e8c86a]">
              {t("seoToolsIndex.try_it_free")} <ArrowRight className="h-4 w-4" />
            </span>
          </Link>
          {TOOL_PAGES.map((tool) => (
            <Link
              key={tool.slug}
              href={tool.path}
              className={`group flex flex-col rounded-2xl border p-6 transition-colors hover:border-[#e8c86a]/40 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}
            >
              <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-[#e8c86a]/12">
                <Wrench className="h-5 w-5 text-[#e8c86a]" />
              </div>
              <h2 className="text-lg font-bold mb-2 group-hover:text-[#e8c86a] transition-colors">
                {tool.name}
              </h2>
              <p className="text-sm text-white/50 mb-5 flex-1">{tool.metaDescription}</p>
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#e8c86a]">
                {t("seoToolsIndex.learn_more")} <ArrowRight className="h-4 w-4" />
              </span>
            </Link>
          ))}
        </div>
      </section>

      <SeoSiblingNav
        heading={t("seoToolsIndex.who_are_you_creating_as")}
        links={VERTICAL_HUBS.map((v) => ({
          label: `AI Tools for ${v.audience}`,
          href: v.path,
          blurb: v.metaDescription,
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
        heading={t("command.brief_cta_create")}
        blurb={t("seoToolsIndex.pick_a_tool_browse_its_templates_and")}
        cta={{ label: t("seoForIndex.get_started"), href: "/signup" }}
      />
    </SeoPageShell>
  );
}
