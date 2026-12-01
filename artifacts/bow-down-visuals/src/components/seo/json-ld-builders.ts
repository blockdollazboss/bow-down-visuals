/**
 * Pure JSON-LD builders (no JSX).
 *
 * Kept in a plain .ts module (not the .tsx) so unit tests can import
 * the real builders under the repo's vitest setup — the same reason
 * the serializer lives in json-ld-serialize.ts.
 */

const SITE_URL = "https://bowdownvisuals.com";

/* Stack 1000 C07: the BreadcrumbList for the trail the SEO shell
   renders visually. A crumb with an href gets its absolute URL; the
   final crumb (the current page, no href) gets the page's canonical
   path when the caller passes one — otherwise it is left out rather
   than emitted name-only, which no rich result can use. */
export function breadcrumbJsonLd(
  trail: { label: string; href?: string }[],
  canonicalPath?: string,
) {
  const items: { "@type": "ListItem"; position: number; name: string; item: string }[] = [];
  trail.forEach((crumb, i) => {
    const url = crumb.href
      ? `${SITE_URL}${crumb.href}`
      : i === trail.length - 1 && canonicalPath
        ? `${SITE_URL}${canonicalPath}`
        : null;
    if (!url) return;
    items.push({ "@type": "ListItem", position: items.length + 1, name: crumb.label, item: url });
  });
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items,
  };
}
