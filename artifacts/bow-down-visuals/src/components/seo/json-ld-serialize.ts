/**
 * Serialize JSON-LD for a `<script type="application/ld+json">` block.
 *
 * JSON.stringify does NOT neutralize `</script>`: creator-controlled
 * strings (display name, bio, album/track titles) flow into these
 * blocks on public pages, so a stored `</script>` sequence would break
 * out of the block and inject markup on the site's own origin. Escape
 * `</` as `<\/` — the exact guard the server-side twin already applies
 * (api-server/src/lib/og-preview.ts). `\/` is a valid JSON string
 * escape, so parsers read the original text back unchanged.
 *
 * Kept in a plain .ts module (not the .tsx) so unit tests can import
 * the real serializer under the repo's vitest setup.
 */
export function serializeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data).replace(/<\//g, "<\\/");
}
