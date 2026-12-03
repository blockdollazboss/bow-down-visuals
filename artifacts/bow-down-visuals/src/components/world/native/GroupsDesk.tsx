import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Users, Search, Plus, ArrowLeft, Lock, Globe, Pin, Trash2, MessageSquare,
  Hash, Send, Loader2, Crown,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import {
  NativeCard, NativeLoadingState, NativeEmptyState, NativeErrorState,
} from "@/components/world/native";
import { GroupOnboarding } from "@/components/trust/GroupOnboarding";
import {
  groupsSearchPath, groupsMinePath, GROUPS_PATH, groupPath, groupJoinPath,
  groupLeavePath, groupFeedPath, groupPostsPath, groupPostPath,
  forumChannelsPath, forumChannelPath, forumChannelThreadsPath,
  forumThreadPath, forumThreadRepliesPath, forumReplyPath,
  normalizeGroups, normalizeGroupDetail, normalizeGroupFeed,
  normalizeForumChannels, normalizeForumThreads, normalizeForumThreadDetail,
  forumChannelKnock,
  groupMembershipAction, groupFeedCanPost, forumReplyAllowed,
  forumModerationVisible, groupSlugFromName, groupCreateReady,
  buildGroupCreateBody, takePendingGroupSlug,
  type WorldGroup, type GroupDetail, type GroupFeedPost, type ForumCaps,
  type ForumChannel, type ForumThread, type ForumReply,
} from "@/lib/world/groups-desk";

/* ─── Groups + group forums, in-world (stack-100 items 76 + 77) ────
   The Community Hall groups desk, on the community router's own
   rails — the same /api/groups/* endpoints pages/groups.tsx and
   pages/group-detail.tsx call. Browse/search/create/join/leave,
   the group feed, and the full forum (channels, threads, replies,
   pin/lock) complete HERE; nothing ejects the walker to the 2D
   groups pages. Verbs render only where the rail's own fields
   allow them (viewer_role, forum caps, per-row can_delete /
   can_moderate) and the server re-enforces every call. Guests
   browse the public directory the rail itself serves them and get
   the honest sign-in pitch for member verbs. */

function useAuthHeaders() {
  const { getAccessToken } = useAuth();
  return async (): Promise<Record<string, string>> => {
    const token = await getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };
}

async function apiJson<T>(
  authHeaders: () => Promise<Record<string, string>>,
  path: string,
  init?: { method?: string; body?: unknown },
): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: { "Content-Type": "application/json", ...(await authHeaders()) },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & {
    error?: string; message?: string;
  };
  if (!res.ok) throw new Error(apiErrorMessage(data, `Request failed (${res.status})`));
  return data as T;
}

const goldBtn =
  "inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3.5 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50 disabled:hover:scale-100 bdv-touch-target";
const chipBtn = (isLight: boolean) =>
  `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target disabled:opacity-50 ${
    isLight
      ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
      : "border-white/15 text-white/75 hover:text-white"
  }`;
const inputCls = (isLight: boolean) =>
  `w-full rounded-xl border px-3 py-2 text-sm outline-none transition focus:border-[#d4af37] bdv-touch-target ${
    isLight
      ? "border-[#C9A84C]/40 bg-white/60 text-[#2a1e07] placeholder:text-[#6B5B36]/60"
      : "border-white/10 bg-white/5 text-white placeholder:text-white/50"
  }`;

export function GroupsDesk({ isLight, isGuest, onOpenStation }: {
  isLight: boolean;
  isGuest: boolean;
  /** In-World door for the tier-gate knock: memberships live at the
   *  Crowns desk (station crowns-desk, websitePath /memberships), so
   *  the join door swaps the panel there instead of ejecting the
   *  walker same-tab to /memberships (stack50-wave3 B-04). The
   *  server's join_url is always internal (/memberships, optionally
   *  ?creator=<id>); the Crowns desk's shop pattern cannot consume
   *  the creator intent, so absent this prop the door falls back to
   *  the house transfer pattern — the exact join_url in a NEW tab. */
  onOpenStation?: (stationId: string) => void;
}) {
  const { t } = useTranslation();
  const authHeaders = useAuthHeaders();
  const { user } = useAuth();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  const [groups, setGroups] = useState<WorldGroup[] | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [mineOnly, setMineOnly] = useState(false);
  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);

  const [openSlug, setOpenSlug] = useState<string | null>(null);

  /* ── directory ── */
  useEffect(() => {
    let cancelled = false;
    setListFailed(false);
    (async () => {
      try {
        const path = mineOnly && user?.id ? groupsMinePath(user.id) : groupsSearchPath(query);
        const d = await apiJson(authHeaders, path);
        if (!cancelled) setGroups(normalizeGroups(d));
      } catch {
        if (!cancelled) setListFailed(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, query, mineOnly, user?.id]);

  /* A notification tap (item 78) parks the group to open here. */
  useEffect(() => {
    const pending = takePendingGroupSlug(window.sessionStorage);
    if (pending) setOpenSlug(pending);
  }, []);

  /* ── create ── */
  const [showCreate, setShowCreate] = useState(false);
  const [cName, setCName] = useState("");
  const [cDesc, setCDesc] = useState("");
  const [cPublic, setCPublic] = useState(true);
  const [creating, setCreating] = useState(false);
  const cSlug = groupSlugFromName(cName);

  const createGroup = async () => {
    if (!groupCreateReady(cName, cSlug) || creating) return;
    setCreating(true);
    setNotice(null);
    try {
      const d = await apiJson<{ group: WorldGroup }>(authHeaders, GROUPS_PATH, {
        method: "POST",
        body: buildGroupCreateBody(cName, cSlug, cDesc, cPublic),
      });
      setCName(""); setCDesc(""); setShowCreate(false);
      setNotice(t("worldSocialDesk.groupsCreatedNotice"));
      setTick((n) => n + 1);
      if (d.group?.slug) setOpenSlug(d.group.slug);
    } catch (e) {
      setNotice(plainErrorText(e, t("worldSocialDesk.groupsCreateError")));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div data-testid="world-groups-desk" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 px-1">
        <h3 className={`inline-flex items-center gap-2 text-sm font-black ${strong}`}>
          <Users className="h-4 w-4 text-[#d4af37]" /> {t("worldSocialDesk.groupsTitle")}
        </h3>
        <span className={`text-xs ${muted}`}>{t("worldSocialDesk.groupsIntro")}</span>
        {!isGuest && (
          <button type="button" data-testid="world-groups-create-toggle" onClick={() => setShowCreate((s) => !s)} aria-expanded={showCreate} className={`${goldBtn} ml-auto`}>
            <Plus className="h-3.5 w-3.5" /> {t("worldSocialDesk.groupsStartButton")}
          </button>
        )}
      </div>

      {notice && (
        <p data-testid="world-groups-notice" className={`px-1 text-xs font-semibold ${isLight ? "text-[#6B5B36]" : "text-[#e8c86a]"}`}>{notice}</p>
      )}

      {openSlug ? (
        <GroupRoom
          slug={openSlug}
          isLight={isLight}
          isGuest={isGuest}
          authHeaders={authHeaders}
          onBack={() => { setOpenSlug(null); setTick((n) => n + 1); }}
          onNotice={setNotice}
          onOpenStation={onOpenStation}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 px-1">
            <label className={`inline-flex flex-1 min-w-[180px] items-center gap-2 rounded-xl border px-3 py-2 bdv-touch-target ${isLight ? "border-[#C9A84C]/40 bg-white/60" : "border-white/10 bg-white/5"}`}>
              <Search className={`h-4 w-4 ${muted}`} />
              <input
                data-testid="world-groups-search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("worldSocialDesk.groupsSearchPlaceholder")} aria-label={t("worldSocialDesk.groupsSearchPlaceholder")}
                className={`w-full bg-transparent text-sm outline-none ${strong} placeholder:text-current placeholder:opacity-40`}
              />
            </label>
            {!isGuest && user?.id && (
              <button type="button" data-testid="world-groups-mine" onClick={() => setMineOnly((m) => !m)} className={chipBtn(isLight)} aria-pressed={mineOnly}>
                {mineOnly ? t("worldSocialDesk.groupsMineActive") : t("worldSocialDesk.groupsMine")}
              </button>
            )}
          </div>

          {showCreate && !isGuest && (
            <NativeCard isLight={isLight}>
              <div className="flex flex-col gap-2" data-testid="world-groups-create-form">
                <input data-testid="world-groups-create-name" aria-label={t("worldSocialDesk.groupsNameField")} value={cName} onChange={(e) => setCName(e.target.value)} placeholder={t("worldSocialDesk.groupsNameField")} maxLength={80} className={inputCls(isLight)} />
                {cName.trim() && (
                  <p className={`text-xs ${muted}`}>{t("worldSocialDesk.groupsAddressPrefix")}<span className="font-bold">/groups/{cSlug || "…"}</span></p>
                )}
                <textarea value={cDesc} aria-label={t("worldSocialDesk.groupsAboutField")} onChange={(e) => setCDesc(e.target.value)} placeholder={t("worldSocialDesk.groupsAboutField")} rows={2} maxLength={2000} className={inputCls(isLight)} />
                <label className={`inline-flex items-center gap-2 text-xs font-semibold bdv-touch-target ${muted}`}>
                  <input type="checkbox" checked={cPublic} onChange={(e) => setCPublic(e.target.checked)} />
                  {cPublic ? t("worldSocialDesk.groupsPublicLabel") : t("worldSocialDesk.groupsPrivateLabel")}
                </label>
                <button type="button" data-testid="world-groups-create-submit" disabled={!groupCreateReady(cName, cSlug) || creating} onClick={() => void createGroup()} className={goldBtn}>
                  {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} {t("worldSocialDesk.groupsCreateSubmit")}
                </button>
              </div>
            </NativeCard>
          )}

          {listFailed ? (
            <NativeErrorState isLight={isLight} message={t("worldSocialDesk.groupsLoadError")} onRetry={() => setTick((n) => n + 1)} />
          ) : groups === null ? (
            <NativeLoadingState isLight={isLight} message={t("worldSocialDesk.groupsLoading")} />
          ) : groups.length === 0 ? (
            <NativeEmptyState
              isLight={isLight}
              message={mineOnly ? t("worldSocialDesk.groupsEmptyMine") : t("worldSocialDesk.groupsEmptyNone")}
              detail={isGuest ? t("worldSocialDesk.groupsEmptyDetailGuest") : t("worldSocialDesk.groupsEmptyDetailMember")}
            />
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {groups.map((g) => (
                <NativeCard key={g.id} isLight={isLight}>
                  <button type="button" data-testid={`world-group-open-${g.slug}`} onClick={() => setOpenSlug(g.slug)} className="flex w-full flex-col gap-1 text-left bdv-touch-target">
                    <span className={`inline-flex items-center gap-2 text-sm font-black ${strong}`}>
                      {g.name}
                      {g.is_public ? <Globe className="h-3.5 w-3.5 text-[#d4af37]" /> : <Lock className="h-3.5 w-3.5 text-[#d4af37]" />}
                    </span>
                    {g.description && <span className={`line-clamp-2 text-xs ${muted}`}>{g.description}</span>}
                    <span className={`text-xs font-semibold ${muted}`}>{t(g.member_count === 1 ? "worldSocialDesk.groupsMembersOne" : "worldSocialDesk.groupsMembersMany", { count: g.member_count })}</span>
                  </button>
                </NativeCard>
              ))}
            </div>
          )}
          {isGuest && (
            <p className={`px-1 text-xs ${muted}`}>{t("worldSocialDesk.groupsGuestNote")}</p>
          )}
        </>
      )}
    </div>
  );
}

/* ─── One group: detail + feed + forum ───────────────────────────── */

function GroupRoom({
  slug, isLight, isGuest, authHeaders, onBack, onNotice, onOpenStation,
}: {
  slug: string;
  isLight: boolean;
  isGuest: boolean;
  authHeaders: () => Promise<Record<string, string>>;
  onBack: () => void;
  onNotice: (n: string | null) => void;
  onOpenStation?: (stationId: string) => void;
}) {
  const { t } = useTranslation();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const [detail, setDetail] = useState<GroupDetail | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [tab, setTab] = useState<"feed" | "forum">("feed");
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const load = useCallback(async () => {
    setFailed(null);
    try {
      const d = await apiJson(authHeaders, groupPath(slug));
      const parsed = normalizeGroupDetail(d);
      if (!parsed) throw new Error(t("worldSocialDesk.groupsLoadGroupError"));
      setDetail(parsed);
    } catch (e) {
      setFailed(plainErrorText(e, t("worldSocialDesk.groupsLoadGroupError")));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, reloadKey]);

  useEffect(() => { void load(); }, [load]);

  const membership = detail ? groupMembershipAction(detail.viewer_role, isGuest) : null;

  const joinLeave = async () => {
    if (busy || !detail) return;
    setBusy(true);
    onNotice(null);
    try {
      if (membership === "join") {
        await apiJson(authHeaders, groupJoinPath(slug), { method: "POST" });
        onNotice(t("worldSocialDesk.groupsJoinedNotice", { name: detail.group.name }));
      } else if (membership === "leave") {
        await apiJson(authHeaders, groupLeavePath(slug), { method: "POST" });
        onNotice(t("worldSocialDesk.groupsLeftNotice", { name: detail.group.name }));
      }
      setReloadKey((k) => k + 1);
    } catch (e) {
      onNotice(plainErrorText(e, t("worldSocialDesk.groupsActionError")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="world-group-room" className="flex flex-col gap-3">
      <button type="button" onClick={onBack} className={`inline-flex items-center gap-1.5 self-start px-1 text-xs font-bold ${muted} hover:opacity-80`}>
        <ArrowLeft className="h-3.5 w-3.5" /> {t("worldSocialDesk.groupsAllGroups")}
      </button>
      {failed ? (
        <NativeErrorState isLight={isLight} message={failed} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : !detail ? (
        <NativeLoadingState isLight={isLight} message={t("worldSocialDesk.groupsOpeningGroup")} />
      ) : (
        <>
          <div className="flex flex-wrap items-start gap-3 px-1">
            <div className="min-w-0 flex-1">
              <h4 className={`flex items-center gap-2 text-base font-black ${strong}`}>
                {detail.group.name}
                {detail.group.is_public ? <Globe className="h-4 w-4 text-[#d4af37]" /> : <Lock className="h-4 w-4 text-[#d4af37]" />}
              </h4>
              {detail.group.description && <p className={`mt-1 text-sm ${muted}`}>{detail.group.description}</p>}
              <p className={`mt-1 text-xs font-semibold ${muted}`}>
                {t(detail.group.member_count === 1 ? "worldSocialDesk.groupsMembersOne" : "worldSocialDesk.groupsMembersMany", { count: detail.group.member_count })}
                {detail.owner_profile && <>{t("worldSocialDesk.groupsLedBy", { name: detail.owner_profile.displayName })}</>}
                {detail.viewer_role && <>{detail.viewer_role === "owner" ? t("worldSocialDesk.groupsYouOwner") : t("worldSocialDesk.groupsYouRole", { role: detail.viewer_role })}</>}
              </p>
              {detail.members.length > 0 && (
                <p className={`mt-1 text-xs ${muted}`}>
                  {t("worldSocialDesk.groupsInCrew", { names: detail.members.slice(0, 8).map((m) => m.profile?.displayName ?? t("worldSocialDesk.groupsCreatorFallback")).join(", ") })}
                  {detail.members.length > 8 ? "…" : ""}
                </p>
              )}
            </div>
            {membership === "join" && (
              <button type="button" data-testid="world-group-join" disabled={busy} onClick={() => void joinLeave()} className={goldBtn}>{t("worldSocialDesk.groupsJoinButton")}</button>
            )}
            {membership === "leave" && (
              <button type="button" data-testid="world-group-leave" disabled={busy} onClick={() => void joinLeave()} className={chipBtn(isLight)}>{t("worldSocialDesk.groupsLeaveButton")}</button>
            )}
            {membership === "owner" && (
              <span className={`inline-flex items-center gap-1.5 rounded-full border border-[#d4af37]/40 px-3 py-1.5 text-xs font-bold ${strong}`}>
                <Crown className="h-3.5 w-3.5 text-[#d4af37]" /> {t("worldSocialDesk.groupsYourGroup")}
              </span>
            )}
            {membership === "sign-in" && (
              <span className={`text-xs font-semibold ${muted}`}>{t("worldSocialDesk.groupsSignInToJoin")}</span>
            )}
          </div>

          {/* W9-B26 — group onboarding, mounted whole: join questions
              set by admins, requests reviewed with the answers in
              view, and the role ladder (owner > admin > moderator >
              member) — the panel only shows the controls your rung
              actually has, on the /api/groups/:slug/join-questions,
              /my-role and /join-requests rails inside it. Members
              come from this room's own detail read. The panel's own
              dark ground is kept in both themes. */}
          <div data-testid="world-group-onboarding" className="rounded-2xl bg-[#0d0a04] p-3 text-white">
            <GroupOnboarding
              slug={slug}
              members={detail.members.map((m) => ({ user_id: m.user_id, role: m.role }))}
            />
          </div>

          <div className="flex gap-2 px-1" role="tablist" aria-label={t("worldSocialDesk.groupsSectionsAria")}>
            {(["feed", "forum"] as const).map((tabKey) => (
              <button
                key={tabKey}
                type="button"
                role="tab"
                aria-selected={tab === tabKey}
                data-testid={`world-group-tab-${tabKey}`}
                onClick={() => setTab(tabKey)}
                className={tab === tabKey ? goldBtn : chipBtn(isLight)}
              >
                {tabKey === "feed" ? <MessageSquare className="h-3.5 w-3.5" /> : <Hash className="h-3.5 w-3.5" />}
                {tabKey === "feed" ? t("worldSocialDesk.groupsTabFeed") : t("worldSocialDesk.groupsTabForum")}
              </button>
            ))}
          </div>

          {tab === "feed" ? (
            <GroupFeed slug={slug} isLight={isLight} isGuest={isGuest} authHeaders={authHeaders} viewerRole={detail.viewer_role} onNotice={onNotice} />
          ) : (
            <GroupForum slug={slug} isLight={isLight} isGuest={isGuest} authHeaders={authHeaders} onNotice={onNotice} onOpenStation={onOpenStation} />
          )}
        </>
      )}
    </div>
  );
}

/* ─── The group feed ─────────────────────────────────────────────── */

function GroupFeed({
  slug, isLight, isGuest, authHeaders, viewerRole, onNotice,
}: {
  slug: string;
  isLight: boolean;
  isGuest: boolean;
  authHeaders: () => Promise<Record<string, string>>;
  viewerRole: string | null;
  onNotice: (n: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const [posts, setPosts] = useState<GroupFeedPost[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const canPost = groupFeedCanPost(viewerRole, isGuest);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    (async () => {
      try {
        const d = await apiJson(authHeaders, groupFeedPath(slug));
        if (!cancelled) setPosts(normalizeGroupFeed(d).posts);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, tick]);

  const post = async () => {
    if (!draft.trim() || busy) return;
    setBusy(true);
    try {
      await apiJson(authHeaders, groupPostsPath(slug), { method: "POST", body: { body: draft.trim() } });
      setDraft("");
      setTick((n) => n + 1);
    } catch (e) {
      onNotice(plainErrorText(e, t("worldSocialDesk.groupsPostError")));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await apiJson(authHeaders, groupPostPath(slug, id), { method: "DELETE" });
      setTick((n) => n + 1);
    } catch (e) {
      onNotice(plainErrorText(e, t("worldSocialDesk.groupsDeletePostError")));
    }
  };

  if (failed) return <NativeErrorState isLight={isLight} message={t("worldSocialDesk.groupsFeedError")} onRetry={() => setTick((n) => n + 1)} />;
  if (posts === null) return <NativeLoadingState isLight={isLight} message={t("worldSocialDesk.groupsFeedLoading")} />;

  return (
    <div data-testid="world-group-feed" className="flex flex-col gap-2">
      {canPost ? (
        <div className="flex items-start gap-2 px-1">
          <textarea
            data-testid="world-group-feed-composer"
            aria-label={t("worldSocialDesk.groupsFeedComposerAria")}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t("worldSocialDesk.groupsFeedComposerPlaceholder")}
            rows={2}
            maxLength={2000}
            className={inputCls(isLight)}
          />
          <button type="button" data-testid="world-group-feed-post" disabled={!draft.trim() || busy} onClick={() => void post()} className={goldBtn}>
            <Send className="h-3.5 w-3.5" /> {t("worldSocialDesk.groupsPostButton")}
          </button>
        </div>
      ) : (
        <p className={`px-1 text-xs ${muted}`}>
          {isGuest ? t("worldSocialDesk.groupsFeedGuestNote") : t("worldSocialDesk.groupsFeedMemberNote")}
        </p>
      )}
      {posts.length === 0 ? (
        <NativeEmptyState isLight={isLight} message={t("worldSocialDesk.groupsFeedEmpty")} detail={canPost ? t("worldSocialDesk.groupsFeedEmptyDetail") : undefined} />
      ) : (
        posts.map((p) => (
          <NativeCard key={p.id} isLight={isLight}>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className={`text-xs font-bold ${strong}`}>
                  {p.author?.displayName ?? t("worldSocialDesk.groupsCreatorFallback")}
                  <span className={`ml-2 font-semibold ${muted}`}>{p.created_at ? new Date(p.created_at).toLocaleDateString(i18n.language) : ""}</span>
                </p>
                <p className={`mt-1 whitespace-pre-wrap text-sm ${strong}`}>{p.body}</p>
              </div>
              {p.can_delete && !isGuest && (
                <button type="button" data-testid={`world-group-feed-delete-${p.id}`} onClick={() => void remove(p.id)} className={chipBtn(isLight)} aria-label={t("worldSocialDesk.groupsDeletePostAria")}>
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </NativeCard>
        ))
      )}
    </div>
  );
}

/* ─── The group forum (item 77) ──────────────────────────────────── */

function GroupForum({
  slug, isLight, isGuest, authHeaders, onNotice, onOpenStation,
}: {
  slug: string;
  isLight: boolean;
  isGuest: boolean;
  authHeaders: () => Promise<Record<string, string>>;
  onNotice: (n: string | null) => void;
  onOpenStation?: (stationId: string) => void;
}) {
  const { t } = useTranslation();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const [channels, setChannels] = useState<ForumChannel[] | null>(null);
  const [caps, setCaps] = useState<ForumCaps | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [threadId, setThreadId] = useState<string | null>(null);
  /* Tier gate (#19): the locked channel whose knock door is showing,
     and the owner's gate options for the create form (rail-supplied). */
  const [knockChannelId, setKnockChannelId] = useState<string | null>(null);
  const [gateOptions, setGateOptions] = useState<{ id: string; name: string }[]>([]);

  const [chName, setChName] = useState("");
  const [chDesc, setChDesc] = useState("");
  const [chGate, setChGate] = useState("");
  const [chBusy, setChBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    (async () => {
      try {
        const d = await apiJson(authHeaders, forumChannelsPath(slug));
        if (cancelled) return;
        const parsed = normalizeForumChannels(d);
        setChannels(parsed.channels);
        setCaps(parsed.caps);
        setGateOptions(parsed.gateOptions);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, tick]);

  const createChannel = async () => {
    if (!chName.trim() || chBusy) return;
    setChBusy(true);
    try {
      await apiJson(authHeaders, forumChannelsPath(slug), {
        method: "POST",
        body: {
          name: chName.trim(), description: chDesc.trim(),
          ...(chGate ? { min_fan_tier_id: chGate } : {}),
        },
      });
      setChName(""); setChDesc(""); setChGate("");
      setTick((n) => n + 1);
    } catch (e) {
      onNotice(plainErrorText(e, t("worldSocialDesk.groupsCreateChannelError")));
    } finally {
      setChBusy(false);
    }
  };

  const deleteChannel = async (id: string) => {
    try {
      await apiJson(authHeaders, forumChannelPath(slug, id), { method: "DELETE" });
      if (channelId === id) { setChannelId(null); setThreadId(null); }
      setTick((n) => n + 1);
    } catch (e) {
      onNotice(plainErrorText(e, t("worldSocialDesk.groupsDeleteChannelError")));
    }
  };

  if (failed) return <NativeErrorState isLight={isLight} message={t("worldSocialDesk.groupsForumError")} onRetry={() => setTick((n) => n + 1)} />;
  if (channels === null || caps === null) return <NativeLoadingState isLight={isLight} message={t("worldSocialDesk.groupsForumLoading")} />;

  if (threadId && channelId) {
    return (
      <ForumThreadView
        slug={slug}
        threadId={threadId}
        isLight={isLight}
        isGuest={isGuest}
        authHeaders={authHeaders}
        onBack={() => setThreadId(null)}
        onNotice={onNotice}
      />
    );
  }

  if (channelId) {
    const channel = channels.find((c) => c.id === channelId);
    return (
      <ForumChannelView
        slug={slug}
        channelId={channelId}
        channelName={channel?.name ?? t("worldSocialDesk.groupsChannelFallback")}
        isLight={isLight}
        isGuest={isGuest}
        authHeaders={authHeaders}
        onBack={() => setChannelId(null)}
        onOpenThread={setThreadId}
        onNotice={onNotice}
      />
    );
  }

  /* The knock door (#19): a gated room this viewer can't enter shows
     what it is, which tier opens it, and the join path — in-world,
     never a dead end or a bare error. */
  const knockChannel = knockChannelId ? channels.find((c) => c.id === knockChannelId) : undefined;
  const knock = knockChannel ? forumChannelKnock(knockChannel) : null;
  if (knockChannel && knock) {
    return (
      <div data-testid="world-forum-tier-gate-knock" className="flex flex-col gap-3">
        <button type="button" onClick={() => setKnockChannelId(null)} className={chipBtn(isLight)}>
          <ArrowLeft className="h-3.5 w-3.5" /> {t("worldSocialDesk.groupsAllChannels")}
        </button>
        <NativeCard isLight={isLight}>
          <div className="flex flex-col items-center gap-2 px-2 py-3 text-center">
            <Lock className="h-6 w-6 text-[#d4af37]" />
            <p className={`text-base font-black ${strong}`}>{knockChannel.name}</p>
            {knockChannel.description && <p className={`text-xs ${muted}`}>{knockChannel.description}</p>}
            <p className={`max-w-md text-sm ${strong}`}>{knock.message}</p>
            {knock.history_note && <p className={`max-w-md text-xs ${muted}`}>{knock.history_note}</p>}
            {knock.join_url ? (
              onOpenStation ? (
                <button type="button" onClick={() => onOpenStation("crowns-desk")} className={goldBtn} data-testid="world-forum-tier-gate-join">
                  {knock.viewer_status === "paused" ? t("worldSocialDesk.groupsKnockResume") : knock.viewer_status === "lapsed" ? t("worldSocialDesk.groupsKnockRejoin") : knock.viewer_status === "below_tier" ? t("worldSocialDesk.groupsKnockUpgrade") : t("worldSocialDesk.groupsKnockJoin")}
                </button>
              ) : (
                <a href={knock.join_url} target="_blank" rel="noreferrer" className={goldBtn} data-testid="world-forum-tier-gate-join">
                  {knock.viewer_status === "paused" ? t("worldSocialDesk.groupsKnockResume") : knock.viewer_status === "lapsed" ? t("worldSocialDesk.groupsKnockRejoin") : knock.viewer_status === "below_tier" ? t("worldSocialDesk.groupsKnockUpgrade") : t("worldSocialDesk.groupsKnockJoin")}
                </a>
              )
            ) : (
              <p className={`text-xs ${muted}`}>{t("worldSocialDesk.groupsKnockNoJoin")}</p>
            )}
          </div>
        </NativeCard>
      </div>
    );
  }

  return (
    <div data-testid="world-group-forum" className="flex flex-col gap-2">
      {channels.length === 0 ? (
        <NativeEmptyState
          isLight={isLight}
          message={t("worldSocialDesk.groupsChannelsEmpty")}
          detail={caps.can_manage_channels ? t("worldSocialDesk.groupsChannelsEmptyDetailManage") : t("worldSocialDesk.groupsChannelsEmptyDetailMember")}
        />
      ) : (
        channels.map((c) => (
          <NativeCard key={c.id} isLight={isLight}>
            <div className="flex items-center gap-2">
              <button type="button" data-testid={`world-forum-channel-${c.id}`} onClick={() => (forumChannelKnock(c) ? setKnockChannelId(c.id) : setChannelId(c.id))} className="min-w-0 flex-1 text-left bdv-touch-target">
                <span className={`flex items-center gap-2 text-sm font-black ${strong}`}><Hash className="h-4 w-4 text-[#d4af37]" /> {c.name}</span>
                {c.description && <span className={`mt-0.5 block truncate text-xs ${muted}`}>{c.description}</span>}
                <span className={`text-xs font-semibold ${muted}`}>{t(c.thread_count === 1 ? "worldSocialDesk.groupsThreadsOne" : "worldSocialDesk.groupsThreadsMany", { count: c.thread_count })}</span>
                {c.gate && (
                  <span className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-[#d4af37]">
                    <Lock className="h-3 w-3" /> {c.gate.tier_name ? t("worldSocialDesk.groupsGateTierUp", { tier: c.gate.tier_name }) : t("worldSocialDesk.groupsGateMembersOnly")}
                    {!c.gate.viewer_has_access && <span className={muted}>{t("worldSocialDesk.groupsGateLockedForYou")}</span>}
                  </span>
                )}
              </button>
              {caps.can_manage_channels && !isGuest && (
                <button type="button" data-testid={`world-forum-channel-delete-${c.id}`} onClick={() => void deleteChannel(c.id)} className={chipBtn(isLight)} aria-label={t("worldSocialDesk.groupsCloseChannelAria", { name: c.name })}>
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </NativeCard>
        ))
      )}
      {caps.can_manage_channels && !isGuest && (
        <div className="flex flex-col gap-2 px-1" data-testid="world-forum-channel-create">
          <div className="flex gap-2">
            <input value={chName} aria-label={t("worldSocialDesk.groupsChannelNameField")} onChange={(e) => setChName(e.target.value)} placeholder={t("worldSocialDesk.groupsChannelNameField")} maxLength={60} className={inputCls(isLight)} />
            <button type="button" data-testid="world-forum-channel-create-submit" disabled={!chName.trim() || chBusy} onClick={() => void createChannel()} className={goldBtn}>
              <Plus className="h-3.5 w-3.5" /> {t("worldSocialDesk.groupsOpenChannelButton")}
            </button>
          </div>
          <input value={chDesc} aria-label={t("worldSocialDesk.groupsChannelDescField")} onChange={(e) => setChDesc(e.target.value)} placeholder={t("worldSocialDesk.groupsChannelDescField")} maxLength={500} className={inputCls(isLight)} />
          <select value={chGate} onChange={(e) => setChGate(e.target.value)} className={inputCls(isLight)} aria-label={t("worldSocialDesk.groupsChannelGateAria")} data-testid="world-forum-channel-gate">
            <option value="">{t("worldSocialDesk.groupsGateOpenOption")}</option>
            {gateOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>{t("worldSocialDesk.groupsGateTierOption", { name: opt.name })}</option>
            ))}
          </select>
        </div>
      )}
      {!caps.can_post && (
        <p className={`px-1 text-xs ${muted}`}>
          {isGuest ? t("worldSocialDesk.groupsForumGuestNote") : t("worldSocialDesk.groupsForumMemberNote")}
        </p>
      )}
    </div>
  );
}

function ForumChannelView({
  slug, channelId, channelName, isLight, isGuest, authHeaders, onBack, onOpenThread, onNotice,
}: {
  slug: string;
  channelId: string;
  channelName: string;
  isLight: boolean;
  isGuest: boolean;
  authHeaders: () => Promise<Record<string, string>>;
  onBack: () => void;
  onOpenThread: (id: string) => void;
  onNotice: (n: string | null) => void;
}) {
  const { t } = useTranslation();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const [threads, setThreads] = useState<ForumThread[] | null>(null);
  const [caps, setCaps] = useState<ForumCaps | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    (async () => {
      try {
        const d = await apiJson(authHeaders, forumChannelThreadsPath(slug, channelId));
        if (cancelled) return;
        const parsed = normalizeForumThreads(d);
        setThreads(parsed.threads);
        setCaps(parsed.caps);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, channelId, tick]);

  const startThread = async () => {
    if (!title.trim() || !body.trim() || busy) return;
    setBusy(true);
    try {
      const d = await apiJson<{ thread: ForumThread }>(authHeaders, forumChannelThreadsPath(slug, channelId), {
        method: "POST",
        body: {
          title: title.trim(),
          body: body.trim(),
          tags: tags.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 5),
        },
      });
      setTitle(""); setBody(""); setTags("");
      if (d.thread?.id) onOpenThread(d.thread.id);
      else setTick((n) => n + 1);
    } catch (e) {
      onNotice(plainErrorText(e, t("worldSocialDesk.groupsStartThreadError")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="world-forum-channel" className="flex flex-col gap-2">
      <button type="button" onClick={onBack} className={`inline-flex items-center gap-1.5 self-start px-1 text-xs font-bold bdv-touch-target ${muted}`}>
        <ArrowLeft className="h-3.5 w-3.5" /> {t("worldSocialDesk.groupsAllChannels")}
      </button>
      <h5 className={`flex items-center gap-2 px-1 text-sm font-black ${strong}`}><Hash className="h-4 w-4 text-[#d4af37]" /> {channelName}</h5>
      {failed ? (
        <NativeErrorState isLight={isLight} message={t("worldSocialDesk.groupsThreadsError")} onRetry={() => setTick((n) => n + 1)} />
      ) : threads === null ? (
        <NativeLoadingState isLight={isLight} message={t("worldSocialDesk.groupsThreadsLoading")} />
      ) : (
        <>
          {threads.length === 0 ? (
            <NativeEmptyState isLight={isLight} message={t("worldSocialDesk.groupsThreadsEmpty")} detail={caps?.can_post ? t("worldSocialDesk.groupsThreadsEmptyDetail") : undefined} />
          ) : (
            threads.map((th) => (
              <NativeCard key={th.id} isLight={isLight}>
                <button type="button" data-testid={`world-forum-thread-${th.id}`} onClick={() => onOpenThread(th.id)} className="flex w-full flex-col gap-1 text-left bdv-touch-target">
                  <span className={`flex items-center gap-2 text-sm font-black ${strong}`}>
                    {th.is_pinned && <Pin className="h-3.5 w-3.5 text-[#d4af37]" />}
                    {th.title}
                    {th.is_locked && <Lock className="h-3.5 w-3.5 text-[#d4af37]" />}
                  </span>
                  <span className={`text-xs font-semibold ${muted}`}>
                    {t("worldSocialDesk.groupsThreadMeta", {
                      by: t("worldSocialDesk.groupsThreadBy", { name: th.author?.displayName ?? t("worldSocialDesk.groupsCreatorFallback") }),
                      replies: t(th.reply_count === 1 ? "worldSocialDesk.groupsRepliesOne" : "worldSocialDesk.groupsRepliesMany", { count: th.reply_count }),
                    })}
                    {th.tags.length > 0 && <>{t("worldSocialDesk.groupsThreadTagsSuffix", { tags: th.tags.map((x) => `#${x}`).join(" ") })}</>}
                  </span>
                </button>
              </NativeCard>
            ))
          )}
          {caps?.can_post && !isGuest && (
            <div className="flex flex-col gap-2 px-1" data-testid="world-forum-thread-create">
              <input value={title} aria-label={t("worldSocialDesk.groupsThreadTitleField")} onChange={(e) => setTitle(e.target.value)} placeholder={t("worldSocialDesk.groupsThreadTitleField")} maxLength={120} className={inputCls(isLight)} />
              <textarea value={body} aria-label={t("worldSocialDesk.groupsThreadBodyAria")} onChange={(e) => setBody(e.target.value)} placeholder={t("worldSocialDesk.groupsThreadBodyPlaceholder")} rows={3} maxLength={5000} className={inputCls(isLight)} />
              <input value={tags} aria-label={t("worldSocialDesk.groupsTagsField")} onChange={(e) => setTags(e.target.value)} placeholder={t("worldSocialDesk.groupsTagsField")} className={inputCls(isLight)} />
              <button type="button" data-testid="world-forum-thread-create-submit" disabled={!title.trim() || !body.trim() || busy} onClick={() => void startThread()} className={`${goldBtn} self-start`}>
                <Plus className="h-3.5 w-3.5" /> {t("worldSocialDesk.groupsStartThreadButton")}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ForumThreadView({
  slug, threadId, isLight, isGuest, authHeaders, onBack, onNotice,
}: {
  slug: string;
  threadId: string;
  isLight: boolean;
  isGuest: boolean;
  authHeaders: () => Promise<Record<string, string>>;
  onBack: () => void;
  onNotice: (n: string | null) => void;
}) {
  const { t } = useTranslation();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  const [thread, setThread] = useState<ForumThread | null>(null);
  const [replies, setReplies] = useState<ForumReply[]>([]);
  const [caps, setCaps] = useState<ForumCaps | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    (async () => {
      try {
        const d = await apiJson(authHeaders, forumThreadPath(slug, threadId));
        if (cancelled) return;
        const parsed = normalizeForumThreadDetail(d);
        if (!parsed) { setFailed(true); return; }
        setThread(parsed.thread);
        setReplies(parsed.replies);
        setCaps(parsed.caps);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slug, threadId, tick]);

  const reply = async () => {
    if (!draft.trim() || busy) return;
    setBusy(true);
    try {
      await apiJson(authHeaders, forumThreadRepliesPath(slug, threadId), { method: "POST", body: { body: draft.trim() } });
      setDraft("");
      setTick((n) => n + 1);
    } catch (e) {
      onNotice(plainErrorText(e, t("worldSocialDesk.groupsReplyError")));
    } finally {
      setBusy(false);
    }
  };

  const moderate = async (patch: { is_pinned?: boolean; is_locked?: boolean }) => {
    try {
      await apiJson(authHeaders, forumThreadPath(slug, threadId), { method: "PATCH", body: patch });
      setTick((n) => n + 1);
    } catch (e) {
      onNotice(plainErrorText(e, t("worldSocialDesk.groupsModerationError")));
    }
  };

  const deleteThread = async () => {
    try {
      await apiJson(authHeaders, forumThreadPath(slug, threadId), { method: "DELETE" });
      onNotice(t("worldSocialDesk.groupsThreadRemovedNotice"));
      onBack();
    } catch (e) {
      onNotice(plainErrorText(e, t("worldSocialDesk.groupsDeleteThreadError")));
    }
  };

  const deleteReply = async (replyId: string) => {
    try {
      await apiJson(authHeaders, forumReplyPath(slug, threadId, replyId), { method: "DELETE" });
      setTick((n) => n + 1);
    } catch (e) {
      onNotice(plainErrorText(e, t("worldSocialDesk.groupsDeleteReplyError")));
    }
  };

  if (failed) return <NativeErrorState isLight={isLight} message={t("worldSocialDesk.groupsThreadError")} onRetry={() => setTick((n) => n + 1)} />;
  if (!thread || !caps) return <NativeLoadingState isLight={isLight} message={t("worldSocialDesk.groupsThreadLoading")} />;

  const canReply = forumReplyAllowed(thread, caps, isGuest);
  const showMod = forumModerationVisible(thread, isGuest);

  return (
    <div data-testid="world-forum-thread" className="flex flex-col gap-2">
      <button type="button" onClick={onBack} className={`inline-flex items-center gap-1.5 self-start px-1 text-xs font-bold bdv-touch-target ${muted}`}>
        <ArrowLeft className="h-3.5 w-3.5" /> {t("worldSocialDesk.groupsBackToThreads")}
      </button>
      <NativeCard isLight={isLight}>
        <div className="flex flex-col gap-1">
          <p className={`flex items-center gap-2 text-sm font-black ${strong}`}>
            {thread.is_pinned && <Pin className="h-4 w-4 text-[#d4af37]" />}
            {thread.title}
            {thread.is_locked && <Lock className="h-4 w-4 text-[#d4af37]" />}
          </p>
          <p className={`text-xs font-semibold ${muted}`}>{t("worldSocialDesk.groupsThreadBy", { name: thread.author?.displayName ?? t("worldSocialDesk.groupsCreatorFallback") })}</p>
          <p className={`whitespace-pre-wrap text-sm ${strong}`}>{thread.body}</p>
          {(showMod || thread.can_delete) && (
            <div className="mt-1 flex flex-wrap gap-2">
              {showMod && (
                <>
                  <button type="button" data-testid="world-forum-thread-pin" onClick={() => void moderate({ is_pinned: !thread.is_pinned })} className={chipBtn(isLight)}>
                    <Pin className="h-3.5 w-3.5" /> {thread.is_pinned ? t("worldSocialDesk.groupsUnpin") : t("worldSocialDesk.groupsPin")}
                  </button>
                  <button type="button" data-testid="world-forum-thread-lock" onClick={() => void moderate({ is_locked: !thread.is_locked })} className={chipBtn(isLight)}>
                    <Lock className="h-3.5 w-3.5" /> {thread.is_locked ? t("worldSocialDesk.groupsUnlock") : t("worldSocialDesk.groupsLock")}
                  </button>
                </>
              )}
              {thread.can_delete && (
                <button type="button" data-testid="world-forum-thread-delete" onClick={() => void deleteThread()} className={chipBtn(isLight)}>
                  <Trash2 className="h-3.5 w-3.5" /> {t("worldSocialDesk.groupsDeleteThread")}
                </button>
              )}
            </div>
          )}
        </div>
      </NativeCard>

      {replies.map((r) => (
        <NativeCard key={r.id} isLight={isLight}>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className={`text-xs font-bold ${strong}`}>{r.author?.displayName ?? t("worldSocialDesk.groupsCreatorFallback")}</p>
              <p className={`mt-0.5 whitespace-pre-wrap text-sm ${strong}`}>{r.body}</p>
            </div>
            {r.can_delete && !isGuest && (
              <button type="button" data-testid={`world-forum-reply-delete-${r.id}`} onClick={() => void deleteReply(r.id)} className={chipBtn(isLight)} aria-label={t("worldSocialDesk.groupsDeleteReplyAria")}>
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </NativeCard>
      ))}

      {canReply ? (
        <div className="flex items-start gap-2 px-1">
          <textarea
            data-testid="world-forum-reply-composer"
            aria-label={t("worldSocialDesk.groupsReplyComposerAria")}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t("worldSocialDesk.groupsReplyComposerPlaceholder")}
            rows={2}
            maxLength={5000}
            className={inputCls(isLight)}
          />
          <button type="button" data-testid="world-forum-reply-post" disabled={!draft.trim() || busy} onClick={() => void reply()} className={goldBtn}>
            <Send className="h-3.5 w-3.5" /> {t("worldSocialDesk.groupsReplyButton")}
          </button>
        </div>
      ) : (
        <p className={`px-1 text-xs ${muted}`}>
          {thread.is_locked && caps.can_post
            ? t("worldSocialDesk.groupsLockedNote")
            : isGuest
              ? t("worldSocialDesk.groupsReplyGuestNote")
              : t("worldSocialDesk.groupsReplyMemberNote")}
        </p>
      )}
    </div>
  );
}
