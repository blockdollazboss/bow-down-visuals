import { useEffect, useState } from "react";
import { Link } from "wouter";
import { User, Store, Scissors, Music2, Clapperboard } from "lucide-react";
import { resolveStoreSlug, type MediaKind } from "@/lib/streaming";
import { useTranslation } from "react-i18next";

/* ─── Creator link strip (Worker 2) ───
   The link-graph glue on every media page. Every link is two-way safe:
   profile, store (only rendered when the storefront resolves — never a
   dead link), use-this-sound (audio pages + videos with linked sound),
   duet/stitch (video pages). No dead ends.
   Deep-link params are consumed by the video editor (the /clip-maker
   alias target, Repurpose tab): ?sound=track:<id> attaches the track as
   a project soundtrack stem; ?duet=video:<id> loads the video into
   Repurpose as the base clip. Links spell the real route directly so
   the params survive navigation. */

export function MediaLinkBar({
  kind,
  id,
  artistSlug,
  artistName,
  soundId,
  soundTitle,
  duetsEnabled,
}: {
  kind: MediaKind;
  id: string;
  artistSlug?: string | null;
  artistName?: string;
  soundId?: string | null;
  soundTitle?: string | null;
  /* Duet Rails (#173): the original creator's per-video switch.
     false = NO duet door is offered here (the API refuses the duet
     POST too). Undefined = the surface didn't say — treated as the
     switch's default (open), matching the API's own default. */
  duetsEnabled?: boolean;
}) {
  const { t } = useTranslation();
  const [storeSlug, setStoreSlug] = useState<string | null>(null);

  useEffect(() => {
    if (!artistSlug) return;
    let alive = true;
    resolveStoreSlug(artistSlug).then((s) => { if (alive) setStoreSlug(s); });
    return () => { alive = false; };
  }, [artistSlug]);

  const items: Array<{ href: string; label: string; icon: React.ReactNode; title: string }> = [];

  if (artistSlug) {
    items.push({
      href: `/artist/${artistSlug}`,
      label: t("nav.profile"),
      title: `More from ${artistName ?? "this creator"}`,
      icon: <User className="h-4 w-4" />,
    });
  }
  if (storeSlug) {
    items.push({
      href: `/shop/${storeSlug}`,
      label: t("wishlist.kindStore"),
      title: `${artistName ?? "Creator"}'s store`,
      icon: <Store className="h-4 w-4" />,
    });
  }
  if (kind === "track") {
    // Use this sound → the editor attaches it as the project soundtrack stem.
    items.push({
      href: `/video-editor?tab=repurpose&sound=track:${id}`,
      label: t("sounds.useThisSound"),
      title: t("mediaLinkBar.make_a_clip_with_this_audio"),
      icon: <Music2 className="h-4 w-4" />,
    });
  } else {
    if (soundId) {
      items.push({
        href: `/track/${soundId}`,
        label: soundTitle ? `♪ ${soundTitle}` : t("mediaLinkBar.this_sound"),
        title: t("mediaLinkBar.the_sound_in_this_video"),
        icon: <Music2 className="h-4 w-4" />,
      });
    }
    if (duetsEnabled !== false) {
      items.push({
        href: `/video-editor?tab=repurpose&duet=video:${id}`,
        label: t("mediaLinkBar.duet_stitch"),
        title: t("mediaLinkBar.duet_or_stitch_this_video"),
        icon: <Scissors className="h-4 w-4" />,
      });
    }
  }

  /* A duets-off video still gets its honest "duets off" note even
     when it has no other links to show. */
  if (items.length === 0 && !(kind === "video" && duetsEnabled === false)) return null;

  return (
    <nav aria-label={t("mediaLinkBar.creator_links")} className="flex flex-wrap gap-2">
      {items.map((it) => (
        <Link key={it.label} href={it.href}>
          <span
            title={it.title}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/12 px-3.5 py-1.5 text-xs font-semibold text-white/60 hover:text-[#e8c86a] hover:border-[#e8c86a]/50 transition-colors"
          >
            {it.icon}
            <span className="max-w-40 truncate">{it.label}</span>
          </span>
        </Link>
      ))}
      {kind === "video" && duetsEnabled === false && (
        <span className="inline-flex items-center gap-1.5 text-[11px] text-white/30 px-1 py-1.5"
          data-testid="duets-off-note">
          <Scissors className="h-3.5 w-3.5" /> {t("mediaLinkBar.duets_off_the_creator_turned_them_off_for")}
        </span>
      )}
      {kind === "video" && duetsEnabled !== false && (
        <span className="inline-flex items-center gap-1.5 text-[11px] text-white/30 px-1 py-1.5">
          <Clapperboard className="h-3.5 w-3.5" /> {t("mediaLinkBar.made_for_remixing")}
        </span>
      )}
    </nav>
  );
}
