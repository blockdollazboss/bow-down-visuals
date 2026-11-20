import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import { Mail, Sparkles } from "lucide-react";
import { JsonLd, ORGANIZATION_JSON_LD, WEBSITE_JSON_LD } from "@/components/seo/json-ld";
import { useTiltOnHover } from "@/hooks/use-tilt-on-hover";
import { InstagramIcon, TikTokIcon, YouTubeIcon, ThreadsIcon, SOCIAL_HANDLE, SOCIAL_PROFILES, type SocialProfileKey } from "@/components/social-icons";
import { ThemedLogo } from "@/components/ThemedLogo";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { SHORTS_NAV_ENTRY } from "@/lib/shorts-navigation";

const STUDIO_LINKS = [
  { labelKey: "nav.home", href: "/" },
  { labelKey: "betaAccess.pageTitle", href: "/beta-access" },
  { labelKey: "footer.downloadApp", href: "/app" },
  { labelKey: "terms.contactSupport", href: "/contact" },
];

const LEGAL = [
  { labelKey: "terms.title", href: "/terms" },
  { labelKey: "privacy.title", href: "/privacy" },
  { labelKey: "refundPolicy.title", href: "/refund-policy" },
  { labelKey: "footer.moderationRules", href: "/moderation" },
];

/* Link columns speak the six areas — the same taxonomy as the sidebar,
   the feature registry, and the hub workflows: Create, Branding, Promote,
   Social, Business / Get Paid, My Studio (+ Legal). The /for/* audience
   hubs sit in their own honestly-labeled "For Creators" column — they are
   SEO landing pages, not the app's Social surfaces. Every href lands on a
   real route — no redirect aliases. */
const CREATE_LINKS = [
  { labelKey: "footer.allAiTools", href: "/tools" },
  { labelKey: "footer.aiThumbnailMaker", href: "/tools/ai-thumbnail-maker" },
  { labelKey: "footer.aiMusicVideoMaker", href: "/tools/ai-music-video-maker" },
  { labelKey: "footer.aiSongMaker", href: "/tools/ai-song-maker" },
  /* Hook Studio lives under Create (sidebar + registry agree) — its SEO
     page sits with the other Create tool pages, not under Promote. */
  { labelKey: "footer.aiHookGenerator", href: "/tools/ai-hook-generator" },
  /* Template galleries (members; SEO lead magnets) — internal links from
     every page's footer are what make the galleries rank and convert. */
  { labelKey: "nav.templateLibrary", href: "/templates" },
  { labelKey: "videoTemplates.browseTitle", href: "/templates/videos" },
  { labelKey: "footer.thumbnailTemplates", href: "/templates/thumbnails" },
  { labelKey: "footer.hookTemplates", href: "/templates/hooks" },
  { labelKey: "footer.captionPacks", href: "/templates/captions" },
];

const BRANDING_LINKS = [
  { labelKey: "nav.brandingKit", href: "/branding-kit" },
  { labelKey: "logoMaker.title", href: "/branding-kit?tab=logo" },
  { labelKey: "introsOutros.title", href: "/branding-kit?tab=intros" },
  { labelKey: "footer.streamPacks", href: "/branding-kit?tab=stream" },
  { labelKey: "nav.brandingShop", href: "/branding-kit?tab=shop" },
];

const PROMOTE_LINKS = [
  { labelKey: "footer.promoGenerator", href: "/promote" },
  { labelKey: "footer.aiCaptionGenerator", href: "/tools/ai-caption-generator" },
  { labelKey: "footer.aiClipMaker", href: "/tools/ai-clip-maker" },
];

const BUSINESS_LINKS = [
  { labelKey: "nav.pricing", href: "/pricing" },
  { labelKey: "footer.moneyCoach", href: "/coach" },
  { labelKey: "nav.brandDeals", href: "/brand-deals" },
  { labelKey: "footer.distribute", href: "/distribute" },
  { labelKey: "nav.tips", href: "/tips" },
  { labelKey: "nav.memberships", href: "/memberships" },
  { labelKey: "nav.storefronts", href: "/storefronts" },
  { labelKey: "nav.myShop", href: "/my-shop" },
];

/* The app's real Social surfaces — the same doors the sidebar's Social
   section carries. */
const SOCIAL_LINKS = [
  { labelKey: "footer.homeFeed", href: "/home" },
  { labelKey: SHORTS_NAV_ENTRY.labelKey, href: SHORTS_NAV_ENTRY.href },
  { labelKey: "nav.explore", href: "/explore" },
  { labelKey: "nav.groups", href: "/groups" },
  { labelKey: "nav.contests", href: "/contests" },
  { labelKey: "nav.winnersCircle", href: "/winners" },
];

/* SEO audience hubs — landing pages per creator type, NOT app surfaces. */
const CREATOR_LINKS = [
  { labelKey: "footer.forCreators", href: "/for" },
  { labelKey: "footer.forYoutubers", href: "/for/youtubers" },
  { labelKey: "footer.forPodcasters", href: "/for/podcasters" },
  { labelKey: "footer.forStreamers", href: "/for/streamers" },
  { labelKey: "footer.forMusicians", href: "/for/musicians" },
  { labelKey: "footer.forTiktokers", href: "/for/tiktokers" },
  { labelKey: "footer.browseGenres", href: "/genres" },
];

/* Social channels — the brand's accounts are live; the bottom social
 * row links straight to the real profiles (SOCIAL_PROFILES in
 * social-icons.tsx, built from the owner's own handles). */
const SOCIAL_ICONS: Record<SocialProfileKey, typeof InstagramIcon> = {
  instagram: InstagramIcon,
  tiktok: TikTokIcon,
  youtube: YouTubeIcon,
  threads: ThreadsIcon,
};

export function SiteFooter() {
  const { t } = useTranslation();
  /* Same cursor-tilt + gold-glow treatment as the header brand mark. */
  const logoTilt = useTiltOnHover<HTMLAnchorElement>({ maxDeg: 8, maxShift: 6 });
  const isLight = useIsLightTheme();
  /* Theme-aware text tones: warm bronze on cream (light), white washes on black (dark). */
  const T = {
    label: isLight ? "text-[#8a6d2f]" : "text-white/50",
    link: isLight ? "text-[#4A3B22] hover:text-[#8a6d2f]" : "text-white/60 hover:text-white",
    body: isLight ? "text-[#4A3B22]/80" : "text-white/35",
    muted: isLight ? "text-[#8a6d2f]/70 hover:text-primary" : "text-white/40 hover:text-primary",
    copy: isLight ? "text-[#8a6d2f]/70" : "text-white/45",
    fine: isLight ? "text-[#8a6d2f]/50" : "text-white/35",
    icon: isLight ? "text-[#8a6d2f]" : "text-white/50",
    border: isLight ? "border-[#c9a84c]/25" : "border-[#C9A84C]/20",
    socialBorder: isLight ? "border-[#c9a84c]/40 bg-[#FDFBF5]" : "border-[#C9A84C]/30 bg-[#C9A84C]/[0.05]",
  };

  return (
    <footer className={`relative z-[2] border-t py-12 px-5 ${isLight ? "bg-gradient-to-b from-[#F7F1E3] to-[#EFE6D0] border-[#c9a84c]/25" : "bg-gradient-to-b from-[#14100a] to-[#0d0a04] border-[#C9A84C]/25"}`}>
      {/* z-[2]: the homepage lives in an isolated z-[1] stacking context whose
          fixed full-viewport stage backdrop would otherwise paint over the
          footer and swallow it. The footer must sit above the page root. */}
      {/* Hairline gold rule above the footer */}
      <div className="absolute top-0 left-0 right-0 h-px bg-gradient-to-r from-transparent via-primary/35 to-transparent" aria-hidden="true" />
      <JsonLd data={ORGANIZATION_JSON_LD} />
      <JsonLd data={WEBSITE_JSON_LD} />
      <div className="max-w-6xl mx-auto">

        {/* Top row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-10 gap-8 mb-10">

          {/* Create */}
          <nav className="flex flex-col gap-1 md:gap-2.5" aria-label={t("nav.create")}>
            <p className={`${T.label} text-[10px] font-bold uppercase tracking-widest mb-1`}>{t("nav.create")}</p>
            {CREATE_LINKS.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                className={`text-sm ${T.link} transition-colors w-fit flex items-center min-h-[40px] py-2 md:min-h-0 md:py-0`}
              >
                {t(l.labelKey)}
              </Link>
            ))}
          </nav>

          {/* Branding */}
          <nav className="flex flex-col gap-1 md:gap-2.5" aria-label={t("nav.branding")}>
            <p className={`${T.label} text-[10px] font-bold uppercase tracking-widest mb-1`}>{t("nav.branding")}</p>
            {BRANDING_LINKS.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                className={`text-sm ${T.link} transition-colors w-fit flex items-center min-h-[40px] py-2 md:min-h-0 md:py-0`}
              >
                {t(l.labelKey)}
              </Link>
            ))}
          </nav>

          {/* Promote */}
          <nav className="flex flex-col gap-1 md:gap-2.5" aria-label={t("nav.promote")}>
            <p className={`${T.label} text-[10px] font-bold uppercase tracking-widest mb-1`}>{t("nav.promote")}</p>
            {PROMOTE_LINKS.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                className={`text-sm ${T.link} transition-colors w-fit flex items-center min-h-[40px] py-2 md:min-h-0 md:py-0`}
              >
                {t(l.labelKey)}
              </Link>
            ))}
          </nav>

          {/* Social */}
          <nav className="flex flex-col gap-1 md:gap-2.5" aria-label={t("nav.social")}>
            <p className={`${T.label} text-[10px] font-bold uppercase tracking-widest mb-1`}>{t("nav.social")}</p>
            {SOCIAL_LINKS.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                className={`text-sm ${T.link} transition-colors w-fit flex items-center min-h-[40px] py-2 md:min-h-0 md:py-0`}
              >
                {t(l.labelKey)}
              </Link>
            ))}
          </nav>

          {/* For Creators — SEO audience hubs */}
          <nav className="flex flex-col gap-1 md:gap-2.5" aria-label={t("footer.forCreators")}>
            <p className={`${T.label} text-[10px] font-bold uppercase tracking-widest mb-1`}>{t("footer.forCreators")}</p>
            {CREATOR_LINKS.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                className={`text-sm ${T.link} transition-colors w-fit flex items-center min-h-[40px] py-2 md:min-h-0 md:py-0`}
              >
                {t(l.labelKey)}
              </Link>
            ))}
          </nav>

          {/* Business / Get Paid */}
          <nav className="flex flex-col gap-1 md:gap-2.5" aria-label={t("nav.getPaid")}>
            <p className={`${T.label} text-[10px] font-bold uppercase tracking-widest mb-1`}>{t("nav.getPaid")}</p>
            {BUSINESS_LINKS.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                className={`text-sm ${T.link} transition-colors w-fit flex items-center min-h-[40px] py-2 md:min-h-0 md:py-0`}
              >
                {t(l.labelKey)}
              </Link>
            ))}
          </nav>

          {/* My Studio */}
          <nav className="flex flex-col gap-1 md:gap-2.5" aria-label={t("nav.myStudio")}>
            <p className={`${T.label} text-[10px] font-bold uppercase tracking-widest mb-1`}>{t("nav.myStudio")}</p>
            {STUDIO_LINKS.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                className={`text-sm ${T.link} transition-colors w-fit flex items-center min-h-[40px] py-2 md:min-h-0 md:py-0`}
              >
                {t(l.labelKey)}
              </Link>
            ))}
          </nav>

          {/* Legal */}
          <nav className="flex flex-col gap-1 md:gap-2.5" aria-label={t("footer.legalHead")}>
            <p className={`${T.label} text-[10px] font-bold uppercase tracking-widest mb-1`}>{t("footer.legalHead")}</p>
            {LEGAL.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                className={`text-sm ${T.link} transition-colors w-fit flex items-center min-h-[40px] py-2 md:min-h-0 md:py-0`}
              >
                {t(l.labelKey)}
              </Link>
            ))}
          </nav>

          {/* Brand — right side */}
          <div className="sm:col-span-2 md:col-span-2">
            <Link href="/" ref={logoTilt} className="cursor-pointer inline-block rounded-lg" aria-label={t("footer.homeAriaLabel")}>
              <ThemedLogo className="h-40 w-auto" />
            </Link>
            <p className="font-display italic text-primary/85 text-[15px] mt-4">
              {t("footer.tagline")}
            </p>
            <span className="inline-flex items-center gap-1.5 mt-3 rounded-full border border-primary/40 bg-primary/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-primary">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              {t("footer.poweredBy")}
            </span>
            <p className={`${T.body} text-xs mt-3 max-w-xs leading-relaxed`}>
              {t("footer.studioBlurb")}
            </p>
            <a
              href="/contact"
              className={`inline-flex items-center gap-1.5 mt-4 py-2 -my-1 text-xs ${T.muted} transition-colors`}
            >
              <Mail className="h-3 w-3 shrink-0" />
              {t("footer.contactUs")}
            </a>
          </div>

        </div>

        {/* Bottom bar */}
        <div className={`border-t ${T.border} pt-6 flex flex-col sm:flex-row items-center justify-between gap-3`}>
          <p className={`${T.copy} text-xs pl-[14%] sm:pl-[10%]`}>{t("footer.copyright")}</p>
          <p className={`${T.fine} text-[10px] pl-[14%] sm:pl-[10%] mt-1`}>{t("footer.trademarkNote")}</p>
          {/* Social row — real links to the brand's live profiles */}
          <div className="flex flex-col items-center gap-2" aria-label={t("footer.socialMediaAria")}>
            <div className="flex items-center gap-3">
              {SOCIAL_PROFILES.map(({ label, handle, href, key }) => {
                const Icon = SOCIAL_ICONS[key];
                return (
                  <a
                    key={key}
                    data-social-link={key}
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`${label} — ${handle}`}
                    aria-label={`${label} — ${handle}`}
                    className={`h-10 w-10 rounded-full border ${T.socialBorder} inline-flex items-center justify-center ${T.icon} hover:text-primary hover:border-primary/40 transition-colors`}
                  >
                    <Icon className="h-5 w-5" />
                  </a>
                );
              })}
            </div>
            <a
              href={SOCIAL_PROFILES[0].href}
              target="_blank"
              rel="noopener noreferrer"
              className={`${T.muted} text-xs`}
            >
              {SOCIAL_HANDLE}
            </a>
          </div>
          <p className={`${T.fine} text-[10px] select-none`} title={t("footer.arcadeSecretsTitle")}>
            {t("footer.cheatCodeHint")}
          </p>
          <div className="flex items-center gap-4">
            <Link href="/terms"         className={`${T.copy} text-xs hover:opacity-70 transition-colors inline-flex items-center min-h-[40px] md:min-h-0 py-2`}>{t("footer.termsShort")}</Link>
            <Link href="/privacy"       className={`${T.copy} text-xs hover:opacity-70 transition-colors inline-flex items-center min-h-[40px] md:min-h-0 py-2`}>{t("footer.privacyShort")}</Link>
            <Link href="/refund-policy" className={`${T.copy} text-xs hover:opacity-70 transition-colors inline-flex items-center min-h-[40px] md:min-h-0 py-2`}>{t("footer.refundsShort")}</Link>
            <Link href="/moderation" className={`${T.copy} text-xs hover:opacity-70 transition-colors inline-flex items-center min-h-[40px] md:min-h-0 py-2`}>{t("footer.moderationShort")}</Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
