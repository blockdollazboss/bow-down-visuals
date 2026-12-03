import { apiErrorMessage, plainErrorText } from "../../lib/api-error";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImagePlus, Link2, Music2, ShoppingBag, CalendarDays, Sparkles, Plus, X, BarChart3, Globe, Users, Heart, Crown, AlertTriangle } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { apiJson, type Attachment, type FeedPost } from "@/lib/social-api";
import { CONTENT_WARNING_LABELS, CONTENT_WARNING_DISPLAY_NAMES, type ContentWarningLabel } from "@/lib/content-warnings";
import { EmojiTray, useKingArtTheme } from "./KingEmoji";
import { AltTextField } from "@/components/accessibility/AltTextField";
import { gifImageAttachment, insertAtCursor, type KingGifDef } from "@/lib/king-emoji";

/* The composer — difficulty ladder via data-min-stars (never gates posting):
   1★  simple box + AI "write it for me"
   2-3★ media attach, thread mode ("add another"), polls
   4-6★ scheduling, audience targeting
   Money guidance is always on: "attach your product" + sell-word nudges. */

const SELL_RE = /\b(buy|sale|drop|merch|presave|pre-save|ticket|discount|shop|link in bio|out now|stream it)\b/i;

export function Composer({
  onPosted,
  quoteOf,
  replyTo,
  placeholder,
}: {
  onPosted?: (post: FeedPost) => void;
  quoteOf?: { id: string; body: string; authorName: string } | null;
  replyTo?: string | null;
  placeholder?: string;
}) {
  const { getAccessToken } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const kingTheme = useKingArtTheme();
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [body, setBody] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [threadExtras, setThreadExtras] = useState<string[]>([]);
  const [pollOptions, setPollOptions] = useState<string[]>([]);
  const [pollOpen, setPollOpen] = useState(false);
  const [pollDraft, setPollDraft] = useState("");
  const [scheduledFor, setScheduledFor] = useState("");
  const [audience, setAudience] = useState<"public" | "followers" | "close_friends" | "members">("public");
  /* Members audience (Wave 4 #33): the floor tier on MY OWN fan-club
     ladder — null = every member. My tiers load lazily the first time
     the Members audience is picked (GET /api/memberships/tiers). */
  const [minTierId, setMinTierId] = useState<string | null>(null);
  const [myTiers, setMyTiers] = useState<Array<{ id: string; name: string }> | null>(null);
  const [tiersFailed, setTiersFailed] = useState(false);
  /* Content warnings (Wave 4 #40): MY labels for this post — the
     creator's honesty tool. Labelled media renders covered until a
     fan taps to reveal it. Only the author can ever set these. */
  const [contentWarnings, setContentWarnings] = useState<ContentWarningLabel[]>([]);

  function toggleContentWarning(label: ContentWarningLabel) {
    setContentWarnings((prev) => (prev.includes(label) ? prev.filter((l) => l !== label) : [...prev, label]));
  }
  const [urlDraft, setUrlDraft] = useState("");
  const [showUrlBox, setShowUrlBox] = useState(false);
  const [urlMode, setUrlMode] = useState<"media" | "product" | "track" | "event">("media");
  const [assistPrompt, setAssistPrompt] = useState("");
  const [showAssist, setShowAssist] = useState(false);
  const [assisting, setAssisting] = useState(false);
  /* Stack400 C-36: when the rail answers a replay (the stored draft
     of an earlier identical ask), this line says so plainly — the
     member already paid for those words; silence would read as a
     stuck generator. Cleared on the next ask. */
  const [assistNote, setAssistNote] = useState<string | null>(null);
  /* The member's AI-boosts standing (stack300): with plan boosts
     left, a draft is boost-funded, not 100 Bucs — the price copy
     below says which before anyone spends. Null = not read yet (or
     the read failed): the historic 100-Bucs copy stands, which is
     the real past-allowance price. */
  const [boostsLeft, setBoostsLeft] = useState<number | null>(null);

  /* One standing read, shared by the box-open effect (price copy) and
     assist() (the skipConfirm decision). Null = the read failed or the
     payload carried no number: standing unknown. */
  async function readBoostsLeft(): Promise<number | null> {
    try {
      const me = await apiJson<{ aiBoostsRemaining?: number | null }>(getAccessToken, "/api/creator-tiers/me");
      return typeof me.aiBoostsRemaining === "number" ? me.aiBoostsRemaining : null;
    } catch {
      return null;
    }
  }

  useEffect(() => {
    if (!showAssist) return;
    let cancelled = false;
    (async () => {
      const fresh = await readBoostsLeft();
      if (!cancelled && fresh !== null) setBoostsLeft(fresh);
      /* Standing unknown — the 100-Bucs copy stays. */
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAssist, getAccessToken]);

  const assistCostLabel =
    boostsLeft !== null && boostsLeft > 0
      ? `Free with a plan boost — ${boostsLeft} left this month`
      : "100 Visual Bucs";
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasProduct = attachments.some((a) => a.kind === "product");
  const showMoneyNudge = useMemo(
    () => SELL_RE.test(body) && !hasProduct && body.trim().length > 10,
    [body, hasProduct],
  );

  function addAttachment(a: Attachment) {
    setAttachments((prev) => (prev.length >= 10 ? prev : [...prev, a]));
  }

  async function loadMyTiers() {
    if (myTiers !== null) return;
    try {
      const data = await apiJson<{ tiers: Array<{ id: string; name: string; isActive?: boolean }> }>(
        getAccessToken,
        "/api/memberships/tiers",
        { method: "GET" },
      );
      setMyTiers((data.tiers ?? []).filter((t) => t.isActive !== false).map((t) => ({ id: t.id, name: t.name })));
      setTiersFailed(false);
    } catch {
      /* Empty-lie fix: a failed tiers load is NOT "no fan tiers" —
         leave myTiers null (unloaded) and raise the failed flag so the
         members audience row shows an honest error + retry instead of
         telling a creator with paid tiers to go create one. */
      setTiersFailed(true);
    }
  }

  /* King tray: stickers insert their :shortcode: at the caret (stored
     as text, rendered by RichText everywhere the post travels). GIFs
     ride the image-attachment path on posts; replies carry no
     attachments, so there the GIF falls back to its :gif-…: token. */
  function insertBodyToken(token: string) {
    const el = bodyRef.current;
    const next = insertAtCursor(body, token, el?.selectionStart ?? null, el?.selectionEnd ?? null, 500);
    setBody(next.value);
    requestAnimationFrame(() => {
      if (el) {
        el.focus();
        el.setSelectionRange(next.caret, next.caret);
      }
    });
  }

  function pickGif(gif: KingGifDef): boolean {
    if (replyTo) return false;
    const att = gifImageAttachment(gif.code, kingTheme);
    if (!att) return false;
    addAttachment(att);
    return true;
  }

  function attachUrl() {
    const url = urlDraft.trim();
    if (!url) return;
    const isVideo = /\.(mp4|webm|mov)(\?|$)/i.test(url);
    addAttachment(isVideo ? { kind: "video", url } : { kind: "image", url });
    setUrlDraft("");
    setShowUrlBox(false);
  }

  function attachMoney(kind: "product" | "track" | "event") {
    /* Link-graph rule: unparseable links are rejected, never attached —
       a product mention with no destination is a bug. */
    const url = urlDraft.trim();
    setShowUrlBox(false);
    setError(null);
    if (kind === "product") {
      const m = url.match(/\/store\/buy\/([^/]+)\/([0-9a-f-]{36})/i);
      const shop = url.match(/\/shop\/([a-z0-9-]+)/i);
      if (m) addAttachment({ kind: "product", id: m[2], kindSlug: m[1], title: t("composer.my_drop") });
      else if (shop) addAttachment({ kind: "product", id: `shop-${shop[1]}`, kindSlug: "shop", storeSlug: shop[1], title: t("composer.my_shop") });
      else setError(t("composer.paste_your_drop_link_store_buy_or_shop_link_2"));
      setUrlDraft("");
      return;
    }
    if (kind === "track") {
      const m = url.match(/\/(track|watch)\/([0-9a-f-]{36})/i);
      if (m && m[1].toLowerCase() === "track") addAttachment({ kind: "track", id: m[2], title: t("composer.my_track") });
      else if (m) addAttachment({ kind: "watch", id: m[2], title: t("composer.my_video") });
      else setError(t("composer.paste_your_sound_link_track_or_watch_so"));
      setUrlDraft("");
      return;
    }
    addAttachment({ kind: "event", id: `event-${Date.now()}`, title: url || t("composer.my_event") });
    setUrlDraft("");
  }

  async function assist() {
    if (!assistPrompt.trim() || assisting) return;
    setAssisting(true);
    setError(null);
    setAssistNote(null);
    try {
      /* Funding order on the rail (api-server routes/social.ts): a
         plan boost pays first when one remains; only past the
         allowance does the 100 VB charge land — the two never both
         fire. So the spend rides confirmedFetch exactly like the
         World composer's PostAssistBlock (Stack 50 Wave 6 A6-06),
         with one composer-specific truth: this surface's price copy
         already said "Free with a plan boost" — with boosts known
         left, the call rides skipConfirm so no 100 VB dialog blocks
         (or mislabels) a boost-funded draft. Standing unknown or
         exhausted → the registry-priced CreditConfirm shows first,
         and a cancel sends nothing and charges nothing.
         W7-A03: the skip decision rides a FRESH re-read taken right
         here, immediately before the assist call — never the
         box-open standing in `boostsLeft` state. That standing can go
         stale-exhausted inside one assist-box session (last boost
         spent on another surface/tab, month rollover, or a
         server-side boost-ledger failure degrading the rail to the
         100 VB charge path), and a stale `> 0` would have sent
         skipConfirm on a call the server then charged — an
         unconfirmed charge under "Free with a plan boost" copy. A
         fresh `> 0` still skips the dialog exactly as before; a fresh
         0, or a failed fresh read, falls back to CreditConfirm. */
      const freshBoostsLeft = await readBoostsLeft();
      if (freshBoostsLeft !== null) setBoostsLeft(freshBoostsLeft);
      const boostFunded = freshBoostsLeft !== null && freshBoostsLeft > 0;
      const res = await confirmedFetch("/api/posts/assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: assistPrompt.trim(), tone: "hype" }),
        ...(boostFunded ? { skipConfirm: true } : {}),
      });
      if (!res) return; /* member cancelled the spend confirmation */
      const data = (await res.json().catch(() => ({}))) as {
        draft?: string;
        boost?: { applied: boolean; allowance: number; used: number; remaining: number } | null;
        replayed?: boolean;
        error?: string;
        message?: string;
      };
      if (!res.ok) {
        throw new Error(apiErrorMessage(data, `Request failed (${res.status})`));
      }
      if (data.boost) setBoostsLeft(data.boost.remaining);
      const draft = data.draft;
      if (draft) setBody((b) => (b ? `${b}\n\n${draft}` : draft).slice(0, 500));
      if (data.replayed) {
        setAssistNote(t("worldSocialDesk.assistReplayNote"));
      }
      setAssistPrompt("");
      setShowAssist(false);
    } catch (e) {
      setError(plainErrorText(e, t("composer.couldn_t_draft_that")));
    } finally {
      setAssisting(false);
    }
  }

  async function publish() {
    if ((!body.trim() && attachments.length === 0 && pollOptions.length === 0) || posting) return;
    setPosting(true);
    setError(null);
    try {
      if (replyTo) {
        const data = await apiJson<{ post: FeedPost }>(getAccessToken, `/api/posts/${replyTo}/reply`, {
          method: "POST",
          body: JSON.stringify({ body: body.trim().slice(0, 500) }),
        });
        setBody("");
        onPosted?.(data.post);
        return;
      }
      const payload: Record<string, unknown> = {
        body: body.trim().slice(0, 500) || (pollOptions.length ? "📊" : ""),
        media_urls: attachments,
        kind: quoteOf ? "quote" : "post",
        quote_of: quoteOf?.id ?? null,
        audience,
        min_tier_id: audience === "members" ? minTierId : null,
        content_warnings: contentWarnings,
        scheduled_for: scheduledFor || null,
      };
      if (pollOptions.length >= 2) payload.poll = pollOptions;
      const data = await apiJson<{ post: FeedPost }>(getAccessToken, "/api/posts", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      /* Thread mode: "add another" — each extra becomes a reply chained below. */
      let parentId: string | null = data.post.id;
      for (const extra of threadExtras) {
        if (!extra.trim()) continue;
        const r: { post: FeedPost } = await apiJson(getAccessToken, `/api/posts/${parentId}/reply`, {
          method: "POST",
          body: JSON.stringify({ body: extra.trim().slice(0, 500) }),
        });
        parentId = r.post.id;
      }
      setBody("");
      setAttachments([]);
      setThreadExtras([]);
      setPollOptions([]);
      setPollOpen(false);
      setContentWarnings([]);
      setScheduledFor("");
      onPosted?.(data.post);
    } catch (e) {
      setError(plainErrorText(e, t("composer.couldn_t_publish_that_post")));
    } finally {
      setPosting(false);
    }
  }

  return (
    <div className="rounded-2xl border border-[#2a2a2a] bg-[#111] p-4">
      {quoteOf && (
        <div className="mb-3 rounded-xl border border-[#d4af37]/30 bg-[#0d0d0d] p-3">
          <p className="text-xs font-semibold text-[#d4af37]">{t("composer.quoting")} {quoteOf.authorName}</p>
          <p className="mt-1 line-clamp-2 text-sm text-neutral-300">{quoteOf.body}</p>
        </div>
      )}

      <textarea aria-label={placeholder ?? t("composer.what_s_moving_in_your_world")}
        ref={bodyRef}
        value={body}
        onChange={(e) => setBody(e.target.value.slice(0, 500))}
        placeholder={placeholder ?? t("composer.what_s_moving_in_your_world")}
        rows={3}
        className="w-full resize-none bg-transparent text-[15px] text-white placeholder:text-neutral-400 focus:outline-none"
      />

      {/* thread extras (not in reply mode — a reply is one shot) */}
      {!replyTo && threadExtras.map((extra, i) => (
        <div key={i} className="mt-2 flex items-start gap-2">
          <span className="mt-2 text-[#d4af37]">↳</span>
          <textarea aria-label={`Thread ${i + 2}…`}
            value={extra}
            onChange={(e) => {
              const next = [...threadExtras];
              next[i] = e.target.value.slice(0, 500);
              setThreadExtras(next);
            }}
            placeholder={`Thread ${i + 2}…`}
            rows={2}
            className="flex-1 resize-none rounded-xl border border-[#2a2a2a] bg-[#0d0d0d] p-2.5 text-sm text-white placeholder:text-neutral-400 focus:border-[#d4af37] focus:outline-none"
          />
          <button
            onClick={() => setThreadExtras(threadExtras.filter((_, j) => j !== i))}
            aria-label={t("composer.remove_thread_post")}
            className="mt-2 text-neutral-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}

      {/* poll builder (2-3★) */}
      {!replyTo && <div data-min-stars="2">
        {pollOpen && (
          <>
            {pollOptions.length > 0 && (
              <div className="mt-2 space-y-1.5">
                {pollOptions.map((o, i) => (
                  <div key={i} className="flex items-center gap-2 rounded-lg border border-[#2a2a2a] bg-[#0d0d0d] px-3 py-2 text-sm text-white">
                    <BarChart3 className="h-4 w-4 text-[#d4af37]" />
                    <span className="flex-1 truncate">{o}</span>
                    <button onClick={() => setPollOptions(pollOptions.filter((_, j) => j !== i))} aria-label={t("composer.remove_option")} className="text-neutral-400 hover:text-white">
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            {pollOptions.length < 4 && (
              <div className="mt-2 flex gap-2">
                <input aria-label={pollOptions.length === 0 ? t("composer.poll_option_1") : t("composer.add_another_option")}
                  value={pollDraft}
                  onChange={(e) => setPollDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && pollDraft.trim()) {
                      setPollOptions([...pollOptions, pollDraft.trim().slice(0, 80)]);
                      setPollDraft("");
                    }
                  }}
                  placeholder={pollOptions.length === 0 ? t("composer.poll_option_1") : t("composer.add_another_option")}
                  maxLength={80}
                  className="flex-1 rounded-lg border border-[#2a2a2a] bg-[#0d0d0d] px-3 py-2 text-sm text-white placeholder:text-neutral-400 focus:border-[#d4af37] focus:outline-none"
                />
                <button
                  onClick={() => {
                    if (pollDraft.trim()) {
                      setPollOptions([...pollOptions, pollDraft.trim().slice(0, 80)]);
                      setPollDraft("");
                    }
                  }}
                  className="rounded-lg border border-[#d4af37]/40 px-3 text-sm font-semibold text-[#d4af37]"
                >
                  {t("splits.add")}
                </button>
              </div>
            )}
          </>
        )}
      </div>}

      {/* attachment chips */}
      {attachments.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {attachments.map((a, i) => (
            <span key={i} className="flex items-center gap-1.5 rounded-full border border-[#d4af37]/40 bg-[#1a1408] px-3 py-1 text-xs text-[#d4af37]">
              {a.kind === "product" ? <ShoppingBag className="h-3.5 w-3.5" /> : a.kind === "track" || a.kind === "video" ? <Music2 className="h-3.5 w-3.5" /> : <ImagePlus className="h-3.5 w-3.5" />}
              {a.kind} · {a.kind === "image" || a.kind === "video" ? a.url.slice(0, 24) : a.kind === "poll" ? "poll" : a.title || "attached"}
              <button onClick={() => setAttachments(attachments.filter((_, j) => j !== i))} aria-label={t("messages.remove_attachment")} className="text-[#d4af37]/70 hover:text-[#d4af37]">
                <X className="h-3.5 w-3.5" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* #29 accessibility descriptions — one editable field per image /
          video attachment, right where the media is attached. The alt
          rides inside the attachment and renders as the image's alt on
          every surface the post reaches. */}
      {!replyTo && attachments.map((a, i) =>
        a.kind === "image" || a.kind === "video" ? (
          <AltTextField
            key={`alt-${i}`}
            compact
            imageUrl={a.kind === "video" ? (a.thumb ?? a.url) : a.url}
            value={a.alt ?? ""}
            onChange={(alt) =>
              setAttachments((prev) =>
                prev.map((p, j) => (j === i && (p.kind === "image" || p.kind === "video") ? { ...p, alt: alt || undefined } : p)),
              )
            }
            label={a.kind === "video" ? t("composer.describe_the_video_cover_for_screen_readers") : t("composer.describe_this_image_for_screen_readers")}
          />
        ) : null,
      )}

      {/* money nudge — guide them to the money, every step */}
      {showMoneyNudge && (
        <div className={`mt-3 rounded-xl border border-[#d4af37]/50 p-3 ${isLight ? "bg-gradient-to-r from-[#F4E7C3] to-[#FCF7EA]" : "bg-gradient-to-r from-[#1a1408] to-transparent"}`}>
          <p className={`text-sm ${isLight ? "text-[#7A5A12]" : "text-[#f5e08c]"}`}>
            💰 This post could sell — <button className="font-bold underline" onClick={() => { setUrlMode("product"); setShowUrlBox(true); }}>{t("composer.link_your_drop")}</button> and let it earn while you sleep.
          </p>
        </div>
      )}

      {/* URL attach box */}
      {showUrlBox && (
        <div className="mt-2 flex gap-2">
          <input aria-label={
              urlMode === "product"
                ? t("composer.paste_your_drop_link_store_buy_or_shop_link")
                : urlMode === "track"
                  ? t("composer.paste_your_sound_link_track_or_watch")
                  : urlMode === "event"
                    ? t("composer.name_this_event_links_to_shows")
                    : t("worldStories.mediaUrlLabel")
            }
            value={urlDraft}
            onChange={(e) => setUrlDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                if (urlMode === "media") attachUrl();
                else attachMoney(urlMode);
              }
            }}
            placeholder={
              urlMode === "product"
                ? t("composer.paste_your_drop_link_store_buy_or_shop_link")
                : urlMode === "track"
                  ? t("composer.paste_your_sound_link_track_or_watch")
                  : urlMode === "event"
                    ? t("composer.name_this_event_links_to_shows")
                    : t("worldStories.mediaUrlLabel")
            }
            className="flex-1 rounded-lg border border-[#2a2a2a] bg-[#0d0d0d] px-3 py-2 text-sm text-white placeholder:text-neutral-400 focus:border-[#d4af37] focus:outline-none"
          />
          <button
            onClick={() => (urlMode === "media" ? attachUrl() : attachMoney(urlMode))}
            className="rounded-lg border border-[#d4af37]/40 px-3 text-sm font-semibold text-[#d4af37]"
            aria-label={t("composer.attach_link")}
          >
            <Link2 className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* AI assist (1★) */}
      <div data-min-stars="1">
        {showAssist ? (
          <div className="mt-2 flex gap-2">
            <input aria-label={`What should it say? (${assistCostLabel})`}
              value={assistPrompt}
              onChange={(e) => setAssistPrompt(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && assist()}
              placeholder={`What should it say? (${assistCostLabel})`}
              maxLength={300}
              className="flex-1 rounded-lg border border-[#d4af37]/40 bg-[#0d0d0d] px-3 py-2 text-sm text-white placeholder:text-neutral-400 focus:border-[#d4af37] focus:outline-none"
            />
            <button onClick={assist} disabled={assisting || !assistPrompt.trim()} className="rounded-lg bg-[#d4af37] px-4 text-sm font-bold text-black disabled:opacity-40">
              {assisting ? "…" : t("composer.write")}
            </button>
          </div>
        ) : null}
      </div>
      {assistNote && <p className="mt-2 text-xs text-[#d4af37]">{assistNote}</p>}

      {/* schedule + audience (4-6★) */}
      {!replyTo && <div data-min-stars="4" className="mt-2 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-xs text-neutral-400">
          <CalendarDays className="h-4 w-4 text-[#d4af37]" />
          <input
            type="datetime-local"
            value={scheduledFor}
            onChange={(e) => setScheduledFor(e.target.value)}
            className="rounded-lg border border-[#2a2a2a] bg-[#0d0d0d] px-2 py-1.5 text-xs text-white focus:border-[#d4af37] focus:outline-none"
          />
        </label>
        <div className="flex overflow-hidden rounded-lg border border-[#2a2a2a] text-xs">
          <button onClick={() => setAudience("public")} className={`flex items-center gap-1 px-3 py-1.5 ${audience === "public" ? "bg-[#d4af37] font-bold text-black" : "text-neutral-400"}`}>
            <Globe className="h-3.5 w-3.5" /> {t("worldStories.audienceEveryone")}
          </button>
          <button onClick={() => setAudience("followers")} className={`flex items-center gap-1 px-3 py-1.5 ${audience === "followers" ? "bg-[#d4af37] font-bold text-black" : "text-neutral-400"}`}>
            <Users className="h-3.5 w-3.5" /> {t("command.aud_followers")}
          </button>
          <button onClick={() => setAudience("close_friends")} className={`flex items-center gap-1 px-3 py-1.5 ${audience === "close_friends" ? "bg-[#d4af37] font-bold text-black" : "text-neutral-400"}`} title={t("composer.only_your_close_friends_circle_can_see_it")}>
            <Heart className="h-3.5 w-3.5" /> {t("worldStories.audienceCloseFriends")}
          </button>
          <button onClick={() => { setAudience("members"); void loadMyTiers(); }} className={`flex items-center gap-1 px-3 py-1.5 ${audience === "members" ? "bg-[#d4af37] font-bold text-black" : "text-neutral-400"}`} title={t("composer.only_your_fan_club_members_can_read_it")}>
            <Crown className="h-3.5 w-3.5" /> {t("team.membersTitle")}
          </button>
        </div>
        {audience === "members" && (
          <div className="flex w-full items-center gap-2 text-xs text-neutral-400">
            <Crown className="h-4 w-4 shrink-0 text-[#d4af37]" />
            {myTiers === null ? (
              tiersFailed ? (
                <span className="flex flex-wrap items-center gap-2 text-red-300" data-testid="composer-tiers-load-error">
                  {t("composerTiers.loadError")}
                  <button type="button" onClick={() => void loadMyTiers()}
                    className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 px-3 py-1 text-xs font-semibold text-amber-200/80 transition hover:bg-amber-500/10">
                    {t("composerTiers.retry")}
                  </button>
                </span>
              ) : (
                <span>{t("composer.loading_your_tiers")}</span>
              )
            ) : myTiers.length === 0 ? (
              <span>{t("composer.no_fan_tiers_yet_create_one_under")}</span>
            ) : (
              <>
                <span className="shrink-0">{t("composer.who_can_read_it_2")}</span>
                <select aria-label={t("composer.who_can_read_it")}
                  value={minTierId ?? ""}
                  onChange={(e) => setMinTierId(e.target.value || null)}
                  className="rounded-lg border border-[#2a2a2a] bg-[#0d0d0d] px-2 py-1.5 text-xs text-white focus:border-[#d4af37] focus:outline-none"
                >
                  <option value="">{t("composer.every_member")}</option>
                  {myTiers.map((tier) => (
                    <option key={tier.id} value={tier.id}>{tier.name} {t("postCard.and_up")}</option>
                  ))}
                </select>
              </>
            )}
          </div>
        )}
      </div>}

      {/* content warnings (Wave 4 #40) — my labels, my post: labelled
          media stays covered until a fan taps to reveal it */}
      {!replyTo && (
        <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="composer-content-warnings">
          <span className="flex items-center gap-1.5 text-xs text-neutral-400">
            <AlertTriangle className="h-4 w-4 text-amber-400" /> {t("composer.content_warning")}
          </span>
          {CONTENT_WARNING_LABELS.map((label) => {
            const on = contentWarnings.includes(label);
            return (
              <button
                key={label}
                type="button"
                onClick={() => toggleContentWarning(label)}
                aria-pressed={on}
                className={`rounded-full border px-3 py-1.5 text-xs ${on ? "border-amber-400 bg-amber-400/15 font-bold text-amber-200" : "border-[#2a2a2a] text-neutral-400 hover:border-amber-400/50"}`}
              >
                {CONTENT_WARNING_DISPLAY_NAMES[label]}
              </button>
            );
          })}
          {contentWarnings.length > 0 && (
            <span className="w-full text-[11px] text-neutral-400">
              {t("composer.your_media_will_post_covered_behind_this")}
            </span>
          )}
        </div>
      )}

      {error && <p role="alert" className="mt-2 text-xs text-red-400">{error}</p>}

      {/* action row — posting is never gated */}
      <div className="mt-3 flex items-center justify-between border-t border-[#1f1f1f] pt-3">
        <div className="flex items-center gap-1">
          {/* the King's tray — stickers + GIFs, on posts AND replies */}
          <EmojiTray onPickToken={insertBodyToken} onPickGif={pickGif} />
        {!replyTo && <>
          <button aria-label={t("composer.attach_image_video_link")} aria-expanded={showUrlBox} data-min-stars="2" onClick={() => { setUrlMode("media"); setShowUrlBox((v) => !v); }} title="Attach image/video link" className="rounded-full p-2 text-[#d4af37] hover:bg-[#d4af37]/10">
            <ImagePlus className="h-5 w-5" />
          </button>
          <button aria-label={t("composer.attach_your_sound_links_to_its_page")} data-min-stars="2" onClick={() => { setUrlMode("track"); setShowUrlBox(true); }} title="Attach your sound (links to its page)" className="rounded-full p-2 text-[#d4af37] hover:bg-[#d4af37]/10">
            <Music2 className="h-5 w-5" />
          </button>
          <button aria-label={t("composer.attach_your_event_links_to_shows")} data-min-stars="2" onClick={() => { setUrlMode("event"); setShowUrlBox(true); }} title="Attach your event (links to /shows)" className="rounded-full p-2 text-[#d4af37] hover:bg-[#d4af37]/10">
            <CalendarDays className="h-5 w-5" />
          </button>
          <button aria-label={t("composer.add_another_thread")} data-min-stars="2" onClick={() => setThreadExtras([...threadExtras, ""])} title="Add another (thread)" className="rounded-full p-2 text-[#d4af37] hover:bg-[#d4af37]/10">
            <Plus className="h-5 w-5" />
          </button>
          <button aria-label={t("composer.add_poll")} aria-expanded={pollOpen} data-min-stars="2" onClick={() => { setPollOpen((v) => !v); if (pollOpen) setPollOptions([]); }} title="Add poll" className={`rounded-full p-2 hover:bg-[#d4af37]/10 ${pollOpen ? "bg-[#d4af37]/15 text-[#f5e08c]" : "text-[#d4af37]"}`}>
            <BarChart3 className="h-5 w-5" />
          </button>
          {/* money buttons — always visible, never gated */}
          <button onClick={() => { setUrlMode("product"); setShowUrlBox(true); }} title={t("composer.attach_your_product_link_your_drop")} className="flex items-center gap-1 rounded-full p-2 text-[#d4af37] hover:bg-[#d4af37]/10">
            <ShoppingBag className="h-5 w-5" />
            <span className="hidden text-xs font-semibold sm:inline">{t("composer.link_your_drop")}</span>
          </button>
          <button aria-expanded={showAssist} data-min-stars="1" onClick={() => setShowAssist((v) => !v)} title={`Write it for you (${assistCostLabel})`} className="flex items-center gap-1 rounded-full p-2 text-[#d4af37] hover:bg-[#d4af37]/10">
            <Sparkles className="h-5 w-5" />
            <span className="hidden text-xs font-semibold sm:inline">{t("composer.write_it_for_me")}</span>
          </button>
        </>}
        </div>
        <div className="flex items-center gap-3">
          <span className={`text-xs ${body.length >= 500 ? "text-red-400" : "text-neutral-400"}`}>{body.length}/500</span>
          <button
            onClick={publish}
            disabled={posting || (!body.trim() && attachments.length === 0 && pollOptions.length < 2)}
            className="rounded-full bg-[#d4af37] px-6 py-2 text-sm font-bold text-black disabled:opacity-40"
          >
            {posting ? "Posting…" : replyTo ? t("groupDetail.reply") : scheduledFor ? t("goLive.scheduleButton") : t("share.x_short")}
          </button>
        </div>
      </div>
      {pollOptions.length === 1 && (
        <p className="mt-1 text-right text-[11px] text-neutral-400">{t("composer.polls_need_at_least_2_options_add_another")}</p>
      )}
    </div>
  );
}
