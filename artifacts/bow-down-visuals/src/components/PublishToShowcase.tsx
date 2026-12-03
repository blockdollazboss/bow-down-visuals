import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { Share2, Loader2, Check } from "lucide-react";

/* ─── Publish to showcase (opt-in) ───
   Drop this next to any user creation (thumbnail, clip, song) to let the
   creator publish it to the public showcase. Free — no credits. */

interface PublishToShowcaseProps {
  mediaType: "image" | "video" | "song";
  mediaUrl: string;
  thumbnailUrl?: string | null;
  defaultTitle?: string;
}

export function PublishToShowcase({ mediaType, mediaUrl, thumbnailUrl, defaultTitle }: PublishToShowcaseProps) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(defaultTitle ?? "");
  const [description, setDescription] = useState("");
  const [creatorName, setCreatorName] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [publishedSlug, setPublishedSlug] = useState<string | null>(null);

  async function handlePublish() {
    if (!title.trim()) {
      toast({ title: t("showcasePublish.toastNeedTitle"), description: t("showcasePublish.toastNeedTitleDesc"), variant: "destructive" });
      return;
    }
    setPublishing(true);
    try {
      const token = await getAccessToken();
      const res = await fetch("/api/showcase/publish", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          mediaType,
          mediaUrl,
          thumbnailUrl: thumbnailUrl ?? null,
          creatorName: creatorName.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(apiErrorMessage(data, t("showcasePublish.errPublishFallback")));
      setPublishedSlug(data.item.slug);
      toast({ title: t("showcasePublish.toastPublished"), description: t("showcasePublish.toastPublishedDesc") });
    } catch (err) {
      toast({
        title: t("showcasePublish.toastFailed"),
        description: plainErrorText(err, t("showcasePublish.toastFailedFallback")),
        variant: "destructive",
      });
    } finally {
      setPublishing(false);
    }
  }

  if (publishedSlug) {
    return (
      <a
        href={`/showcase/${publishedSlug}`}
        className="inline-flex items-center gap-2 text-xs font-bold text-emerald-400 hover:underline"
      >
        <Check className="h-3.5 w-3.5" /> {t("showcasePublish.viewLink")}
      </a>
    );
  }

  return (
    <div>
      <Button
        size="sm"
        variant="outline"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="gap-2 border-white/15 text-white/60 hover:border-[#e8c86a]/50 hover:text-white text-xs h-8"
      >
        <Share2 className="h-3.5 w-3.5" /> {t("showcasePublish.btnToggle")}
      </Button>
      {open && (
        <div className="mt-3 rounded-xl border border-white/10 bg-black/60 p-4 space-y-3">
          <div>
            <label className="text-[11px] font-bold text-white/50 uppercase tracking-wider">{t("showcasePublish.titleLabel")}</label>
            <input aria-label={t("showcasePublish.titleLabel")}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("showcasePublish.titlePlaceholder")}
              maxLength={120}
              className="mt-1 w-full rounded-lg bg-white/[0.05] border border-white/10 px-3 py-2 text-sm text-white placeholder:text-white/50 focus:border-[#e8c86a]/50 focus:outline-none"
            />
          </div>
          <div>
            <label className="text-[11px] font-bold text-white/50 uppercase tracking-wider">{t("showcasePublish.descLabel")} <span className="text-white/50 normal-case">{t("showcasePublish.optionalTag")}</span></label>
            <textarea aria-label={t("showcasePublish.descLabel")}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("showcasePublish.descPlaceholder")}
              maxLength={500}
              rows={2}
              className="mt-1 w-full rounded-lg bg-white/[0.05] border border-white/10 px-3 py-2 text-sm text-white placeholder:text-white/50 focus:border-[#e8c86a]/50 focus:outline-none resize-none"
            />
          </div>
          <div>
            <label className="text-[11px] font-bold text-white/50 uppercase tracking-wider">{t("showcasePublish.creatorLabel")} <span className="text-white/50 normal-case">{t("showcasePublish.optionalTag")}</span></label>
            <input aria-label={t("showcasePublish.creatorLabel")}
              value={creatorName}
              onChange={(e) => setCreatorName(e.target.value)}
              placeholder={t("showcasePublish.creatorPlaceholder")}
              maxLength={60}
              className="mt-1 w-full rounded-lg bg-white/[0.05] border border-white/10 px-3 py-2 text-sm text-white placeholder:text-white/50 focus:border-[#e8c86a]/50 focus:outline-none"
            />
          </div>
          <Button
            size="sm"
            onClick={handlePublish}
            disabled={publishing}
            className="w-full bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black hover:brightness-110 text-xs h-9"
          >
            {publishing ? <><Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" /> {t("showcasePublish.publishing")}</> : t("showcasePublish.btnPublish")}
          </Button>
          <p className="text-[11px] text-white/50 text-center">
            {t("showcasePublish.note")}
          </p>
        </div>
      )}
    </div>
  );
}
