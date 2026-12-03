import { plainErrorText } from "../../lib/api-error";
import { useEffect, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson, getSeenStories, type Story } from "@/lib/social-api";
import { Avatar } from "./Avatar";
import { StoryViewer } from "./StoryViewer";
import { useTranslation } from "react-i18next";

/* Horizontal stories rail: one avatar per creator, GOLD ring = unviewed.
   "+ Your story" opens the story composer (URL + caption, 24h expiry). */
export function StoriesRail() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [stories, setStories] = useState<Story[]>([]);
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const [viewerIdx, setViewerIdx] = useState<number | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [mediaUrl, setMediaUrl] = useState("");
  const [caption, setCaption] = useState("");
  const [storyAudience, setStoryAudience] = useState<"public" | "close_friends">("public");
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const data = await apiJson<{ stories: Story[] }>(getAccessToken, "/api/stories/feed");
      setStories(data.stories);
      setSeen(getSeenStories());
    } catch {
      /* rail stays empty rather than breaking the feed */
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Group by creator: newest story first within each, creators by recency. */
  const groups = useMemo(() => {
    const map = new Map<string, Story[]>();
    for (const s of stories) {
      const arr = map.get(s.profile_id) ?? [];
      arr.push(s);
      map.set(s.profile_id, arr);
    }
    return [...map.entries()].sort(
      (a, b) => new Date(b[1][0].created_at).getTime() - new Date(a[1][0].created_at).getTime(),
    );
  }, [stories]);

  const flat = useMemo(() => groups.flatMap(([, arr]) => arr), [groups]);
  const unviewedCount = (arr: Story[]) => arr.filter((s) => !seen.has(s.id)).length;

  async function postStory() {
    if (!mediaUrl.trim() || posting) return;
    setPosting(true);
    setError(null);
    try {
      await apiJson(getAccessToken, "/api/stories", {
        method: "POST",
        body: JSON.stringify({ media_url: mediaUrl.trim(), caption: caption.trim().slice(0, 280), audience: storyAudience }),
      });
      setMediaUrl("");
      setCaption("");
      setComposerOpen(false);
      load();
    } catch (e) {
      setError(plainErrorText(e, t("worldStories.postFailed")));
    } finally {
      setPosting(false);
    }
  }

  return (
    <div>
      <div className="flex gap-4 overflow-x-auto pb-2 pt-1" style={{ scrollbarWidth: "thin" }}>
        {/* Your story */}
        <button aria-expanded={composerOpen}
          onClick={() => setComposerOpen((v) => !v)}
          className="flex w-[72px] shrink-0 flex-col items-center gap-1.5"
          aria-label={t("worldStories.postAStory")}
        >
          <span className="relative flex h-[68px] w-[68px] items-center justify-center rounded-full border-2 border-dashed border-[#d4af37]/50 bg-[#141414]">
            <Plus className="h-6 w-6 text-[#d4af37]" />
          </span>
          <span className="w-full truncate text-center text-[11px] text-neutral-300">{t("worldStories.yourStory")}</span>
        </button>

        {groups.map(([profileId, arr]) => {
          const author = arr[0].author;
          const unviewed = unviewedCount(arr);
          return (
            <button
              key={profileId}
              onClick={() => setViewerIdx(flat.findIndex((s) => s.id === arr[0].id))}
              className="flex w-[72px] shrink-0 flex-col items-center gap-1.5"
              aria-label={`${author?.display_name ?? "Creator"}'s stories${unviewed ? `, ${unviewed} unviewed` : ""}`}
            >
              <span
                className={`rounded-full ${
                  unviewed > 0
                    ? "bg-gradient-to-tr from-[#d4af37] via-[#f5e08c] to-[#b8860b] p-[3px]"
                    : "border border-[#2a2a2a] p-[3px]"
                }`}
              >
                <Avatar author={author} size={62} showBadge={false} />
              </span>
              <span className="w-full truncate text-center text-[11px] text-neutral-300">
                {author?.display_name ?? t("splits.creatorFallback")}
              </span>
            </button>
          );
        })}
      </div>

      {composerOpen && (
        <div className="mt-3 rounded-xl border border-[#d4af37]/30 bg-[#111] p-4">
          <p className="mb-2 text-sm font-semibold text-[#d4af37]">{t("worldStories.newStoryTitle")}</p>
          <input aria-label={t("worldStories.mediaUrlLabel")}
            value={mediaUrl}
            onChange={(e) => setMediaUrl(e.target.value)}
            placeholder={t("worldStories.mediaUrlLabel")}
            className="mb-2 w-full rounded-lg border border-[#2a2a2a] bg-[#0d0d0d] px-3 py-2 text-sm text-white placeholder:text-neutral-400 focus:border-[#d4af37] focus:outline-none"
          />
          <input aria-label={t("worldStories.captionLabel")}
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder={t("worldStories.captionLabel")}
            maxLength={280}
            className="mb-3 w-full rounded-lg border border-[#2a2a2a] bg-[#0d0d0d] px-3 py-2 text-sm text-white placeholder:text-neutral-400 focus:border-[#d4af37] focus:outline-none"
          />
          <div className="mb-3 flex overflow-hidden rounded-lg border border-[#2a2a2a] text-xs w-fit">
            <button type="button" onClick={() => setStoryAudience("public")} className={`px-3 py-1.5 ${storyAudience === "public" ? "bg-[#d4af37] font-bold text-black" : "text-neutral-400"}`}>{t("worldStories.audienceEveryone")}</button>
            <button type="button" onClick={() => setStoryAudience("close_friends")} className={`px-3 py-1.5 ${storyAudience === "close_friends" ? "bg-[#d4af37] font-bold text-black" : "text-neutral-400"}`}>{t("worldStories.audienceCloseFriends")}</button>
          </div>
          {error && <p role="alert" className="mb-2 text-xs text-red-400">{error}</p>}
          <button
            onClick={postStory}
            disabled={!mediaUrl.trim() || posting}
            className="rounded-full bg-[#d4af37] px-5 py-2 text-sm font-bold text-black disabled:opacity-40"
          >
            {posting ? "Posting…" : t("worldStories.postStory")}
          </button>
        </div>
      )}

      {viewerIdx !== null && flat[viewerIdx] && (
        <StoryViewer
          stories={flat}
          startIndex={viewerIdx}
          onClose={() => {
            setViewerIdx(null);
            setSeen(getSeenStories());
          }}
        />
      )}
    </div>
  );
}
