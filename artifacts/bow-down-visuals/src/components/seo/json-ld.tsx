/**
 * Renders a `<script type="application/ld+json">` block for structured data.
 *
 * Works identically during the build-time SSR prerender (entry-server.tsx +
 * scripts/prerender.mjs) and after client hydration, so crawlers see the
 * schema.org markup directly in the HTML response.
 */
import { SOCIAL_PROFILES } from "@/components/social-icons";
import { serializeJsonLd } from "./json-ld-serialize";

export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return (
    <script
      type="application/ld+json"
      // eslint-disable-next-line react/no-danger
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  );
}

const SITE_URL = "https://bowdownvisuals.com";

export const ORGANIZATION_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "Organization",
  name: "Bow Down Visuals",
  url: SITE_URL,
  logo: `${SITE_URL}/logo-static.webp`,
  /* Aligned with the site meta description (index.html) — the older
     "song lyrics, music video treatments…" line was a stale, narrower
     description contradicting the cards (W3 lane 16, D-10). */
  description:
    "The AI studio for every creator — songs, videos, promo clips, branding, and business tools. Create, brand, promote, and get paid: pay only for what you create.",
  /* sameAs = the house social profiles, read from the SOCIAL_PROFILES
     registry (social-icons.tsx) so this can never drift from the footer's
     real links. Filled by join26 (the find-doors lane's named leftover). */
  sameAs: SOCIAL_PROFILES.map((profile) => profile.href),
};

export const WEBSITE_JSON_LD = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "Bow Down Visuals",
  url: SITE_URL,
};

export function buildFaqJsonLd(faqs: { q: string; a: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.a,
      },
    })),
  };
}

export { breadcrumbJsonLd } from "./json-ld-builders";
