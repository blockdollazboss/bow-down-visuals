import { plainErrorText } from "../lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useRoute } from "wouter";
import { Users, Crown, Trash2, Send, Megaphone, ShieldAlert, Hash, MessagesSquare, Pin, Lock, ArrowLeft, Plus, Ban, Settings2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import {
  useCommunityApi, ShareButton, Loading, ErrorBox, profileLink, timeAgo,
  goldInput, goldButton, ghostButton,
  friendlyLoadError,
} from "@/lib/community-ui";
import { usePageTitle } from "@/hooks/use-page-title";
import { GroupOnboarding } from "@/components/trust/GroupOnboarding";
import { ReportButton } from "@/components/social/ReportButton";

/* ─── /groups/:slug — group detail ─────────────────────────────────────────
   About / feed / members. Join & chat never gated (1 star). Moderation tools
   (remove member, delete posts) sit at 4+ stars; broadcast DMs at 5+.
   Money path: owners get the paid-tier nudge -> /memberships.
   Group settings (stack1400 ruling #10): name / description / cover /
   public-private, edited by owner+admin from the About tab; ownership
   transfer (owner only) rides the Members tab's t("groupDetail.makeOwner") button.
   Group deletion stays admin-assisted — no delete control here. */

interface ProfileCard { slug: string; displayName: string; avatarUrl: string | null }
interface GroupDetail {
  id: string; slug: string; name: string; description: string;
  cover_url: string | null; member_count: number; is_public: boolean;
}
interface Member {
  user_id: string; role: string; joined_at: string; profile: ProfileCard | null;
  /* Server-computed per-member caps (the ladder, applied by the API):
     can_remove drives the Remove button; assignable_roles drives the
     role buttons in GroupOnboarding. The page never re-derives them. */
  can_remove: boolean; assignable_roles: string[];
  /* can_ban (stack1400 #11) drives the Ban button — remove-and-ban:
     the member goes AND a durable ban keeps them out until unbanned. */
  can_ban: boolean;
}
/* One row of the banned list (stack1400 #11): who, by whom, when, why. */
interface GroupBan {
  user_id: string; banned_by_user_id: string; reason: string | null; created_at: string;
  profile: ProfileCard | null; banned_by_profile: ProfileCard | null;
}
interface Post {
  id: string; body: string; like_count: number; created_at: string;
  author_user_id: string; author: ProfileCard | null; can_delete: boolean;
}

/* Group forums (0185): channels inside the group, threads inside a
   channel, replies inside a thread. The server computes what the
   viewer may do (can_post / can_moderate / can_manage_channels) from
   the group's role ladder — the page never re-derives permissions. */
/* Tier-gated channels (#19): a channel may be a members-only room —
   open to fan members of the group owner's fan club at a tier and
   up. The server computes the gate verdict per viewer; a locked
   viewer gets the knock (what the room is, which tier opens it, and
   the existing fan-club join door), never a bare error. */
interface ForumGateKnock {
  channel: { id: string; name: string; description: string };
  required_tier: { id: string; name: string } | null;
  join_url: string | null;
  viewer_status: "not_member" | "below_tier" | "lapsed" | "paused";
  message: string;
  history_note: string;
}
interface ForumChannelGate {
  tier_id: string; tier_name: string | null;
  viewer_has_access: boolean; viewer_status: string | null;
  knock: ForumGateKnock | null;
}
interface ForumChannel {
  id: string; name: string; description: string; position: number;
  thread_count: number; created_at: string;
  min_fan_tier_id: string | null; gate: ForumChannelGate | null;
}
interface ForumThread {
  id: string; channel_id: string; title: string; body: string; tags: string[];
  reply_count: number; last_reply_at: string | null;
  is_pinned: boolean; is_locked: boolean; created_at: string;
  author_user_id: string; author: ProfileCard | null;
  can_delete: boolean; can_moderate: boolean;
}
interface ForumReply {
  id: string; thread_id: string; body: string; created_at: string;
  author_user_id: string; author: ProfileCard | null; can_delete: boolean;
}
interface ForumCaps { can_post: boolean; can_moderate: boolean; can_manage_channels: boolean }

const TAB_LABEL_KEYS = {
  about: "groupDetail.tab_about", feed: "groupDetail.tab_feed", forum: "groupDetail.tab_forum", members: "groupDetail.tab_members",
} as const;

export default function GroupDetail() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const [, params] = useRoute("/groups/:slug");
  const slug = params?.slug ?? "";
  const api = useCommunityApi();
  const { user } = useAuth();
  const [group, setGroup] = useState<GroupDetail | null>(null);
  usePageTitle(group?.name ?? t("groupDetail.groupFallback"), t("groupDetail.pageDesc"));
  const [ownerProfile, setOwnerProfile] = useState<{ slug: string; displayName: string } | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  /* Bans (stack1400 #11): the viewer's own ban power comes from the
     server (can_ban on the detail payload); the banned list loads
     lazily when a viewer who holds that power opens the members tab. */
  const [canBan, setCanBan] = useState(false);
  const [bans, setBans] = useState<GroupBan[]>([]);
  const [bansLoaded, setBansLoaded] = useState(false);
  const [posts, setPosts] = useState<Post[]>([]);
  const [viewerRole, setViewerRole] = useState<string | null>(null);
  const [tab, setTab] = useState<"about" | "feed" | "forum" | "members">("feed");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [broadcast, setBroadcast] = useState("");
  const [showBroadcast, setShowBroadcast] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /* Group settings form (owner/admin): seeded from the loaded group
     when opened; save sends only what actually changed. A blank cover
     field on a group that HAS a cover means "clear it" (explicit null
     on the wire — the API's absent-vs-null rule). */
  const [showSettings, setShowSettings] = useState(false);
  const [settingsName, setSettingsName] = useState("");
  const [settingsDesc, setSettingsDesc] = useState("");
  const [settingsCover, setSettingsCover] = useState("");
  const [settingsPublic, setSettingsPublic] = useState(true);
  /* Forum state: channel list -> threads of the open channel -> one
     open thread with its replies. Loaded lazily on first forum visit. */
  const [channels, setChannels] = useState<ForumChannel[]>([]);
  const [forumCaps, setForumCaps] = useState<ForumCaps>({ can_post: false, can_moderate: false, can_manage_channels: false });
  const [forumLoaded, setForumLoaded] = useState(false);
  const [channelId, setChannelId] = useState<string | null>(null);
  const [threads, setThreads] = useState<ForumThread[]>([]);
  const [openThread, setOpenThread] = useState<{ thread: ForumThread; replies: ForumReply[] } | null>(null);
  const [showChannelForm, setShowChannelForm] = useState(false);
  const [channelName, setChannelName] = useState("");
  const [channelDesc, setChannelDesc] = useState("");
  /* Tier gate (#19): the owner's tiers the channel settings can
     gate on (server-supplied, managers only), the gate chosen in
     the create form, and the knock door shown for a locked room. */
  const [gateOptions, setGateOptions] = useState<{ id: string; name: string }[]>([]);
  const [channelGateTier, setChannelGateTier] = useState("");
  const [knock, setKnock] = useState<ForumGateKnock | null>(null);
  const [showThreadForm, setShowThreadForm] = useState(false);
  const [threadTitle, setThreadTitle] = useState("");
  const [threadBody, setThreadBody] = useState("");
  const [threadTags, setThreadTags] = useState("");
  const [replyDraft, setReplyDraft] = useState("");

  /* The feed settles on its own (dashboard pattern): a feed failure
     shows its own error inside the feed tab — it must never replace
     the group that already loaded with a full-page error. */
  const [feedError, setFeedError] = useState<string | null>(null);

  async function loadFeed() {
    try {
      const f = (await api.get(`/api/groups/${slug}/feed`)) as { posts: Post[]; viewer_role: string | null };
      setPosts(f.posts);
      if (f.viewer_role) setViewerRole(f.viewer_role);
      setFeedError(null);
    } catch (e) {
      setFeedError(friendlyLoadError(e, "the group feed"));
    }
  }

  async function load() {
    setLoading(true); setError(null); setFeedError(null);
    try {
      const d = (await api.get(`/api/groups/${slug}`)) as {
        group: GroupDetail; owner_profile: { slug: string; displayName: string } | null;
        members: Member[]; viewer_role: string | null; can_ban?: boolean;
      };
      setGroup(d.group); setOwnerProfile(d.owner_profile); setMembers(d.members); setViewerRole(d.viewer_role);
      setCanBan(!!d.can_ban); setBansLoaded(false);
    } catch (e) {
      setError(friendlyLoadError(e, "this group"));
      setLoading(false);
      return;
    }
    /* Stack-28 #30 / A3-F9: the page spinner clears on the CORE data.
       The feed settles in its own section (it already carries its own
       feedError state) — awaiting it here blocked the whole group
       header/members/about behind the slower feed fetch. */
    setLoading(false);
    void loadFeed();
  }

  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [slug]);

  async function join() {
    setBusy(true);
    try { await api.post(`/api/groups/${slug}/join`); setNotice(t("groupDetail.joinedNotice")); await load(); }
    catch (e) { setNotice(plainErrorText(e, t("groupDetail.joinFailed"))); }
    finally { setBusy(false); }
  }
  async function leave() {
    setBusy(true);
    try { await api.post(`/api/groups/${slug}/leave`); setNotice(t("groupDetail.leftNotice")); await load(); }
    catch (e) { setNotice(plainErrorText(e, t("groupDetail.leaveFailed"))); }
    finally { setBusy(false); }
  }
  async function post() {
    if (!draft.trim()) return;
    setBusy(true);
    try { await api.post(`/api/groups/${slug}/posts`, { body: draft.trim() }); setDraft(""); await load(); }
    catch (e) { setNotice(plainErrorText(e, t("groupDetail.postFailed"))); }
    finally { setBusy(false); }
  }
  async function deletePost(id: string) {
    if (!window.confirm(t("groupDetail.deletePostConfirm"))) return;
    try { await api.del(`/api/groups/${slug}/posts/${id}`); await load(); }
    catch (e) { setNotice(plainErrorText(e, t("groupDetail.deleteFailed"))); }
  }
  async function removeMember(userId: string) {
    if (!window.confirm(t("groupDetail.removeMemberConfirm"))) return;
    try { await api.del(`/api/groups/${slug}/members/${userId}`); setNotice(t("groupDetail.memberRemovedNotice")); await load(); }
    catch (e) { setNotice(plainErrorText(e, t("groupDetail.removeFailed"))); }
  }
  /* Remove-and-ban (stack1400 #11): the member goes and a durable ban
     keeps them out — they can't rejoin or be re-admitted until an
     admin unbans them. Rides the member-removal door with ?ban=1. */
  async function banMember(userId: string) {
    if (!window.confirm(t("groupDetail.banConfirm"))) return;
    try {
      await api.del(`/api/groups/${slug}/members/${userId}?ban=1`);
      setNotice(t("groupDetail.bannedNotice"));
      setBansLoaded(false);
      await load();
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.banFailed"))); }
  }
  async function loadBans() {
    try {
      const d = (await api.get(`/api/groups/${slug}/bans`)) as { bans: GroupBan[] };
      setBans(d.bans); setBansLoaded(true);
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.bannedListFailed"))); }
  }
  useEffect(() => {
    if (tab === "members" && canBan && !bansLoaded) { void loadBans(); }
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [tab, canBan, bansLoaded]);
  async function unban(userId: string) {
    if (!window.confirm(t("groupDetail.unbanConfirm"))) return;
    try { await api.del(`/api/groups/${slug}/bans/${userId}`); setNotice(t("groupDetail.unbannedNotice")); await loadBans(); }
    catch (e) { setNotice(plainErrorText(e, t("groupDetail.unbanFailed"))); }
  }
  /* ── Group settings + ownership (stack1400 ruling #10) ─────────────── */
  function openSettings() {
    if (!group) return;
    setSettingsName(group.name);
    setSettingsDesc(group.description);
    setSettingsCover(group.cover_url ?? "");
    setSettingsPublic(group.is_public);
    setShowSettings(true);
  }
  async function saveSettings() {
    if (!group) return;
    const patch: { name?: string; description?: string; cover_url?: string | null; is_public?: boolean } = {};
    if (settingsName.trim() && settingsName.trim() !== group.name) patch.name = settingsName.trim();
    if (settingsDesc !== group.description) patch.description = settingsDesc;
    const cover = settingsCover.trim();
    if (cover && cover !== group.cover_url) patch.cover_url = cover;
    if (!cover && group.cover_url) patch.cover_url = null;
    if (settingsPublic !== group.is_public) patch.is_public = settingsPublic;
    if (Object.keys(patch).length === 0) { setNotice(t("groupDetail.nothingChangedNotice")); setShowSettings(false); return; }
    setBusy(true);
    try {
      await api.patch(`/api/groups/${slug}`, patch);
      setNotice(t("groupDetail.settingsSavedNotice"));
      setShowSettings(false);
      await load();
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.settingsSaveFailed"))); }
    finally { setBusy(false); }
  }
  async function transferOwnership(m: Member) {
    const name = m.profile?.displayName ?? t("groupDetail.thisMember");
    if (!window.confirm(t("groupDetail.transferConfirm", { group: group?.name, name }))) return;
    setBusy(true);
    try {
      await api.post(`/api/groups/${slug}/transfer`, { user_id: m.user_id });
      setNotice(t("groupDetail.transferNotice", { name }));
      await load();
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.transferFailed"))); }
    finally { setBusy(false); }
  }
  async function sendBroadcast() {
    if (!broadcast.trim()) return;
    setBusy(true);
    try {
      const d = (await api.post(`/api/groups/${slug}/broadcast`, { body: broadcast.trim() })) as { sent: number };
      setNotice(t("groupDetail.broadcastSentNotice", { count: d.sent }));
      setBroadcast(""); setShowBroadcast(false);
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.broadcastFailed"))); }
    finally { setBusy(false); }
  }

  /* ── Forum actions ─────────────────────────────────────────────────── */
  /** Pull the knock out of a gated refusal, when the server sent
   *  one — the door renders from it, not from the error line. */
  function knockFromError(e: unknown): ForumGateKnock | null {
    const data = (e as { data?: { tier_gate?: ForumGateKnock } })?.data;
    return data?.tier_gate ?? null;
  }
  async function loadThreadsFor(id: string) {
    try {
      const d = (await api.get(`/api/groups/${slug}/forum/channels/${id}/threads`)) as { threads: ForumThread[] };
      setKnock(null);
      setThreads(d.threads);
    } catch (e) {
      const k = knockFromError(e);
      if (k) { setKnock(k); setThreads([]); return; }
      throw e;
    }
  }
  /** Open a channel: a room this viewer is gated out of shows its
   *  knock door (from the channel list's own gate payload) instead
   *  of a thread list the server would refuse anyway. */
  async function openChannelDoor(c: ForumChannel) {
    setChannelId(c.id); setOpenThread(null); setShowThreadForm(false);
    if (c.gate && !c.gate.viewer_has_access && c.gate.knock) {
      setKnock(c.gate.knock); setThreads([]);
      return;
    }
    setKnock(null);
    try { await loadThreadsFor(c.id); }
    catch (e) { setNotice(plainErrorText(e, t("groupDetail.loadThreadsFailed"))); }
  }
  async function loadForum(openFirst = true) {
    try {
      const d = (await api.get(`/api/groups/${slug}/forum/channels`)) as {
        channels: ForumChannel[]; can_post: boolean; can_moderate: boolean; can_manage_channels: boolean;
        gate_options?: { id: string; name: string }[];
      };
      setChannels(d.channels);
      setGateOptions(d.gate_options ?? []);
      setForumCaps({ can_post: d.can_post, can_moderate: d.can_moderate, can_manage_channels: d.can_manage_channels });
      setForumLoaded(true);
      const target = (channelId && d.channels.some((c) => c.id === channelId)) ? channelId : d.channels[0]?.id ?? null;
      setChannelId(target);
      const targetChannel = d.channels.find((c) => c.id === target) ?? null;
      if (targetChannel && openFirst) await openChannelDoor(targetChannel);
      if (!target) setThreads([]);
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.loadForumFailed"))); }
  }
  useEffect(() => {
    if (tab === "forum" && !forumLoaded) { void loadForum(); }
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [tab, forumLoaded]);
  async function openChannel(id: string) {
    const c = channels.find((x) => x.id === id);
    if (c) { await openChannelDoor(c); return; }
    setChannelId(id); setOpenThread(null); setShowThreadForm(false);
    try { await loadThreadsFor(id); }
    catch (e) { setNotice(plainErrorText(e, t("groupDetail.loadThreadsFailed"))); }
  }
  async function createChannel() {
    if (!channelName.trim()) return;
    setBusy(true);
    try {
      await api.post(`/api/groups/${slug}/forum/channels`, {
        name: channelName.trim(), description: channelDesc.trim(),
        ...(channelGateTier ? { min_fan_tier_id: channelGateTier } : {}),
      });
      setChannelName(""); setChannelDesc(""); setChannelGateTier(""); setShowChannelForm(false);
      setForumLoaded(false); await loadForum();
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.openChannelFailed"))); }
    finally { setBusy(false); }
  }
  /** Channel settings: set or clear the open channel's tier gate.
   *  Rides the same PATCH the rename uses — the gate is a channel
   *  setting, docked here in the forum, never a standalone page. */
  async function setChannelGate(tierId: string) {
    if (!channelId) return;
    setBusy(true);
    try {
      await api.patch(`/api/groups/${slug}/forum/channels/${channelId}`, {
        min_fan_tier_id: tierId === "" ? null : tierId,
      });
      setNotice(tierId === "" ? t("groupDetail.roomReopenedNotice") : t("groupDetail.roomGatedNotice"));
      setForumLoaded(false); await loadForum();
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.gateChangeFailed"))); }
    finally { setBusy(false); }
  }
  async function closeChannel(id: string) {
    if (!window.confirm(t("groupDetail.closeChannelConfirm"))) return;
    try {
      await api.del(`/api/groups/${slug}/forum/channels/${id}`);
      if (channelId === id) { setChannelId(null); setThreads([]); setOpenThread(null); }
      setForumLoaded(false); await loadForum(false);
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.closeChannelFailed"))); }
  }
  async function createThread() {
    if (!channelId || !threadTitle.trim() || !threadBody.trim()) return;
    setBusy(true);
    try {
      const tags = threadTags.split(",").map((t) => t.trim()).filter(Boolean);
      await api.post(`/api/groups/${slug}/forum/channels/${channelId}/threads`, {
        title: threadTitle.trim(), body: threadBody.trim(), tags,
      });
      setThreadTitle(""); setThreadBody(""); setThreadTags(""); setShowThreadForm(false);
      await loadThreadsFor(channelId);
      setForumLoaded(false); await loadForum(false);
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.startThreadFailed"))); }
    finally { setBusy(false); }
  }
  async function openThreadView(id: string) {
    try {
      const d = (await api.get(`/api/groups/${slug}/forum/threads/${id}`)) as { thread: ForumThread; replies: ForumReply[] };
      setOpenThread(d); setReplyDraft("");
    } catch (e) {
      const k = knockFromError(e);
      if (k) { setKnock(k); setOpenThread(null); return; }
      setNotice(plainErrorText(e, t("groupDetail.loadThreadFailed")));
    }
  }
  async function postReply() {
    if (!openThread || !replyDraft.trim()) return;
    setBusy(true);
    try {
      await api.post(`/api/groups/${slug}/forum/threads/${openThread.thread.id}/replies`, { body: replyDraft.trim() });
      setReplyDraft("");
      await openThreadView(openThread.thread.id);
      if (channelId) await loadThreadsFor(channelId);
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.postReplyFailed"))); }
    finally { setBusy(false); }
  }
  async function deleteThread(id: string) {
    if (!window.confirm(t("groupDetail.deleteThreadConfirm"))) return;
    try {
      await api.del(`/api/groups/${slug}/forum/threads/${id}`);
      if (openThread?.thread.id === id) setOpenThread(null);
      if (channelId) await loadThreadsFor(channelId);
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.deleteThreadFailed"))); }
  }
  async function deleteReply(threadId: string, replyId: string) {
    if (!window.confirm(t("groupDetail.deleteReplyConfirm"))) return;
    try {
      await api.del(`/api/groups/${slug}/forum/threads/${threadId}/replies/${replyId}`);
      await openThreadView(threadId);
      if (channelId) await loadThreadsFor(channelId);
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.deleteReplyFailed"))); }
  }
  async function moderateThread(thread: ForumThread, patch: { is_pinned?: boolean; is_locked?: boolean }) {
    try {
      const d = (await api.patch(`/api/groups/${slug}/forum/threads/${thread.id}`, patch)) as { thread: ForumThread };
      setThreads((prev) => prev.map((x) => (x.id === thread.id ? d.thread : x)));
      if (openThread?.thread.id === thread.id) setOpenThread({ thread: d.thread, replies: openThread.replies });
      if (channelId) await loadThreadsFor(channelId);
    } catch (e) { setNotice(plainErrorText(e, t("groupDetail.updateThreadFailed"))); }
  }

  if (loading) return <div className="min-h-screen bg-black text-white"><Loading label={t("groupDetail.loadingCrew")} /></div>;
  if (error || !group) return (
    <div className="min-h-screen bg-black px-6 py-16 text-white"><ErrorBox message={error ?? t("groupDetail.groupNotFound")} onRetry={load} /></div>
  );

  const isOwner = viewerRole === "owner";
  const isMod = viewerRole === "owner" || viewerRole === "admin" || viewerRole === "mod" || viewerRole === "moderator";
  const isMember = !!viewerRole;
  /* Settings editing rides the ladder's editSettings rung (admin+). */
  const canEditSettings = viewerRole === "owner" || viewerRole === "admin";

  return (
    <div className="min-h-screen bg-black text-white">
      {group.cover_url && <img src={group.cover_url} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="h-56 w-full object-cover" />}
      <div className="mx-auto max-w-4xl px-6 py-10">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-4xl font-bold">{group.name}</h1>
            <p className="mt-2 flex items-center gap-2 text-sm text-white/60">
              <Users className="h-4 w-4" /> {t("groupDetail.membersLine", { count: group.member_count.toLocaleString() })}
              {ownerProfile && (
                <span>{t("groupDetail.runBy")} <Link href={profileLink(ownerProfile.slug)} className="text-[#e8c86a] hover:underline">{ownerProfile.displayName}</Link></span>
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <ShareButton path={`/groups/${group.slug}`} />
            {user && !isMember && (
              <button type="button" onClick={join} disabled={busy} className={goldButton}>
                {busy ? t("groupDetail.joining") : t("groupDetail.joinCrew")}
              </button>
            )}
            {user && isMember && !isOwner && (
              <button type="button" onClick={leave} disabled={busy} className={ghostButton}>{t("groupDetail.leave")}</button>
            )}
          </div>
        </div>

        {notice && (
          <div className="mt-4 rounded-lg border border-[#e8c86a]/30 bg-[#e8c86a]/10 px-4 py-2 text-sm text-[#e8c86a]">
            {notice}
          </div>
        )}

        {isOwner && (
          <div className="mt-4 rounded-xl border border-[#e8c86a]/25 bg-[#0d0a02] p-4 text-sm">
            <p className="font-semibold text-[#e8c86a]">{t("groupDetail.ownerMoveTitle")}</p>
            <p className="mt-1 text-white/60">{t("groupDetail.ownerMoveDesc")}</p>
            <Link href="/memberships" className="mt-2 inline-block text-[#e8c86a] hover:underline">{t("groupDetail.setupPaidTiers")}</Link>
          </div>
        )}

        <div className="mt-6">
          <GroupOnboarding slug={slug} members={members} />
        </div>

        <div className="mt-6 flex gap-2 border-b border-white/10">
          {(["about", "feed", "forum", "members"] as const).map((tabId) => (
            <button key={tabId} type="button" onClick={() => setTab(tabId)}
              className={`px-4 py-2 text-sm font-semibold capitalize transition ${tab === tabId ? "border-b-2 border-[#e8c86a] text-[#e8c86a]" : "text-white/60 hover:text-white"}`}>
              {t(TAB_LABEL_KEYS[tabId])}
            </button>
          ))}
        </div>

        {tab === "about" && (
          <div className={`mt-6 space-y-4 rounded-3xl border p-5 sm:p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <p className="whitespace-pre-wrap text-white/80">{group.description || t("groupDetail.noDescription")}</p>
            <div className="flex flex-wrap gap-3 text-sm">
              <Link href="/events" className="text-[#e8c86a]/80 hover:text-[#e8c86a]">{t("groupDetail.upcomingEvents")}</Link>
              <Link href="/explore" className="text-[#e8c86a]/80 hover:text-[#e8c86a]">{t("groupDetail.exploreEverything")}</Link>
            </div>
          </div>
        )}

        {tab === "about" && canEditSettings && (
          <div className={`mt-4 rounded-3xl border p-5 sm:p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
            <div className="flex items-center justify-between">
              <p className="flex items-center gap-2 font-semibold text-[#e8c86a]">
                <Settings2 className="h-4 w-4" /> {t("groupDetail.groupSettings")}
                <span className="text-xs font-normal text-white/40">{t("groupDetail.ownerAdminsNote")}</span>
              </p>
              <button aria-expanded={showSettings} type="button" onClick={() => (showSettings ? setShowSettings(false) : openSettings())} className={ghostButton}>
                {showSettings ? t("groupDetail.hide") : t("groupDetail.edit")}
              </button>
            </div>
            {showSettings && (
              <div className="mt-4 space-y-3">
                <input aria-label={t("groupDetail.groupName")} value={settingsName} onChange={(e) => setSettingsName(e.target.value)} maxLength={80}
                  placeholder={t("groupDetail.groupName")} className={goldInput} />
                <textarea aria-label={t("groupDetail.groupDescription")} value={settingsDesc} onChange={(e) => setSettingsDesc(e.target.value)} rows={3} maxLength={2000}
                  placeholder={t("groupDetail.aboutPlaceholder")} className={goldInput} />
                <input aria-label={t("groupDetail.coverLabel")} value={settingsCover} onChange={(e) => setSettingsCover(e.target.value)} maxLength={500}
                  placeholder={t("groupDetail.coverLabel")} className={goldInput} />
                <label className="flex items-center gap-2 text-sm text-white/80">
                  <input type="checkbox" checked={settingsPublic} onChange={(e) => setSettingsPublic(e.target.checked)} className="h-4 w-4 accent-[#e8c86a]" />
                  {t("groupDetail.publicGroupLabel")}
                </label>
                <div className="flex justify-end">
                  <button type="button" onClick={saveSettings} disabled={busy || !settingsName.trim()} className={goldButton}>
                    {busy ? t("groupDetail.saving") : t("groupDetail.saveSettings")}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === "feed" && (
          <div className="mt-6 space-y-4">
            {user && isMember && (
              <div className="rounded-xl border border-white/10 bg-[#0d0a02] p-4">
                <textarea aria-label={t("groupDetail.saySomething")} value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} maxLength={2000}
                  placeholder={t("groupDetail.saySomething")} className={goldInput} />
                <div className="mt-2 flex justify-end">
                  <button type="button" onClick={post} disabled={busy || !draft.trim()} className={goldButton}>
                    <span className="inline-flex items-center gap-2"><Send className="h-4 w-4" /> {t("groupDetail.post")}</span>
                  </button>
                </div>
              </div>
            )}
            {feedError ? (
              <ErrorBox message={feedError} onRetry={loadFeed} />
            ) : (<>
            {posts.map((p) => (
              <div key={p.id} className="rounded-xl border border-white/10 bg-[#0d0a02] p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {p.author?.avatarUrl && <img loading="lazy" src={p.author.avatarUrl} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="h-8 w-8 rounded-full object-cover" />}
                    <div>
                      {p.author
                        ? <Link href={profileLink(p.author.slug)} className="text-sm font-semibold text-[#e8c86a] hover:underline">{p.author.displayName}</Link>
                        : <span className="text-sm font-semibold text-white/70">{t("groupDetail.aMember")}</span>}
                      <p className="text-xs text-white/40">{timeAgo(p.created_at)}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    {/* Anyone can report, guests included (owner-approved
                        Moderation and Takedown Rules, Nov 11, 2026) —
                        hidden on your own posts. */}
                    {p.author_user_id !== user?.id && (
                      <ReportButton targetType="post" targetId={p.id} variant="icon" />
                    )}
                    {p.can_delete && (
                      <button aria-label={t("groupDetail.deletePost")} type="button" onClick={() => deletePost(p.id)} data-min-stars={isMod && p.author_user_id !== user?.id ? "4" : "1"}
                        className="text-white/40 hover:text-red-400" title={t("groupDetail.deletePost")}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
                <p className="mt-2 whitespace-pre-wrap text-white/85">{p.body}</p>
              </div>
            ))}
            {posts.length === 0 && <p className="py-8 text-center text-white/40">{t("groupDetail.feedEmpty")}</p>}
            </>)}
          </div>
        )}

        {tab === "forum" && (
          <div className="mt-6">
            {!forumLoaded ? (
              <Loading label={t("groupDetail.loadingForum")} />
            ) : openThread ? (
              /* ── One thread, with its replies ─────────────────────── */
              <div>
                <button type="button" onClick={() => setOpenThread(null)} className="inline-flex items-center gap-1 text-sm text-[#e8c86a] hover:underline">
                  <ArrowLeft className="h-4 w-4" /> {t("groupDetail.backToThreads")}
                </button>
                <div className="mt-4 rounded-xl border border-white/10 bg-[#0d0a02] p-4">
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="flex flex-wrap items-center gap-2 text-xl font-bold">
                      {openThread.thread.is_pinned && <Pin className="h-4 w-4 text-[#e8c86a]" />}
                      {openThread.thread.title}
                      {openThread.thread.is_locked && <Lock className="h-4 w-4 text-white/50" />}
                    </h2>
                    <div className="flex items-center gap-2">
                      {/* Report dock (approved Moderation and Takedown
                          Rules) — hidden on your own thread. */}
                      {openThread.thread.author_user_id !== user?.id && (
                        <ReportButton targetType="post" targetId={openThread.thread.id} variant="icon" />
                      )}
                      {openThread.thread.can_moderate && (
                        <>
                          <button type="button" onClick={() => moderateThread(openThread.thread, { is_pinned: !openThread.thread.is_pinned })}
                            className="text-xs text-white/50 hover:text-[#e8c86a]">
                            {openThread.thread.is_pinned ? t("groupDetail.unpin") : t("groupDetail.pin")}
                          </button>
                          <button type="button" onClick={() => moderateThread(openThread.thread, { is_locked: !openThread.thread.is_locked })}
                            className="text-xs text-white/50 hover:text-[#e8c86a]">
                            {openThread.thread.is_locked ? t("groupDetail.unlock") : t("groupDetail.lock")}
                          </button>
                        </>
                      )}
                      {openThread.thread.can_delete && (
                        <button aria-label={t("groupDetail.deleteThread")} type="button" onClick={() => deleteThread(openThread.thread.id)} className="text-white/40 hover:text-red-400" title={t("groupDetail.deleteThread")}>
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="mt-1 text-xs text-white/40">
                    {openThread.thread.author
                      ? <Link href={profileLink(openThread.thread.author.slug)} className="text-[#e8c86a] hover:underline">{openThread.thread.author.displayName}</Link>
                      : t("groupDetail.aMember")} · {timeAgo(openThread.thread.created_at)}
                  </p>
                  {openThread.thread.tags.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {openThread.thread.tags.map((tag) => (
                        <span key={tag} className="rounded-full border border-[#e8c86a]/30 bg-[#e8c86a]/10 px-2 py-0.5 text-xs text-[#e8c86a]">#{tag}</span>
                      ))}
                    </div>
                  )}
                  <p className="mt-3 whitespace-pre-wrap text-white/85">{openThread.thread.body}</p>
                </div>

                <div className="mt-4 space-y-3">
                  {openThread.replies.map((r) => (
                    <div key={r.id} className="rounded-xl border border-white/10 bg-[#0d0a02] p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {r.author?.avatarUrl && <img loading="lazy" src={r.author.avatarUrl} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="h-8 w-8 rounded-full object-cover" />}
                          <div>
                            {r.author
                              ? <Link href={profileLink(r.author.slug)} className="text-sm font-semibold text-[#e8c86a] hover:underline">{r.author.displayName}</Link>
                              : <span className="text-sm font-semibold text-white/70">{t("groupDetail.aMember")}</span>}
                            <p className="text-xs text-white/40">{timeAgo(r.created_at)}</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          {/* Report dock (approved Moderation and
                              Takedown Rules) — hidden on your own replies. */}
                          {r.author_user_id !== user?.id && (
                            <ReportButton targetType="comment" targetId={r.id} variant="icon" />
                          )}
                          {r.can_delete && (
                            <button aria-label={t("groupDetail.deleteReply")} type="button" onClick={() => deleteReply(openThread.thread.id, r.id)} className="text-white/40 hover:text-red-400" title={t("groupDetail.deleteReply")}>
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>
                      <p className="mt-2 whitespace-pre-wrap text-white/85">{r.body}</p>
                    </div>
                  ))}
                  {openThread.replies.length === 0 && (
                    <p className="py-6 text-center text-white/40">{t("groupDetail.noRepliesYet")}</p>
                  )}
                </div>

                {openThread.thread.is_locked && !forumCaps.can_moderate ? (
                  <p className="mt-4 flex items-center gap-2 rounded-xl border border-white/10 bg-[#0d0a02] p-4 text-sm text-white/50">
                    <Lock className="h-4 w-4" /> {t("groupDetail.threadLockedNote")}
                  </p>
                ) : forumCaps.can_post ? (
                  <div className="mt-4 rounded-xl border border-white/10 bg-[#0d0a02] p-4">
                    <textarea aria-label={t("groupDetail.writeReply")} value={replyDraft} onChange={(e) => setReplyDraft(e.target.value)} rows={3} maxLength={5000}
                      placeholder={t("groupDetail.writeReply")} className={goldInput} />
                    <div className="mt-2 flex justify-end">
                      <button type="button" onClick={postReply} disabled={busy || !replyDraft.trim()} className={goldButton}>
                        <span className="inline-flex items-center gap-2"><Send className="h-4 w-4" /> {t("groupDetail.reply")}</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="mt-4 rounded-xl border border-white/10 bg-[#0d0a02] p-4 text-sm text-white/50">
                    {user ? t("groupDetail.joinToReply") : t("groupDetail.signInToReply")}
                  </p>
                )}
              </div>
            ) : (
              /* ── Channel list + the open channel's threads ──────── */
              <div className="flex flex-col gap-4 md:flex-row">
                <div className="shrink-0 space-y-2 md:w-64">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-semibold text-white/70">{t("groupDetail.channels")}</p>
                    {forumCaps.can_manage_channels && (
                      <button aria-expanded={showChannelForm} type="button" onClick={() => setShowChannelForm(!showChannelForm)} className={ghostButton}>
                        <span className="inline-flex items-center gap-1"><Plus className="h-3.5 w-3.5" /> {t("groupDetail.newChannel")}</span>
                      </button>
                    )}
                  </div>
                  {showChannelForm && forumCaps.can_manage_channels && (
                    <div className="rounded-xl border border-[#e8c86a]/25 bg-[#0d0a02] p-3">
                      <input aria-label={t("groupDetail.channelName")} value={channelName} onChange={(e) => setChannelName(e.target.value)} maxLength={60}
                        placeholder={t("groupDetail.channelName")} className={goldInput} />
                      <input aria-label={t("groupDetail.channelDescPlaceholder")} value={channelDesc} onChange={(e) => setChannelDesc(e.target.value)} maxLength={500}
                        placeholder={t("groupDetail.channelDescPlaceholder")} className={`${goldInput} mt-2`} />
                      <select value={channelGateTier} onChange={(e) => setChannelGateTier(e.target.value)}
                        className={`${goldInput} mt-2`} aria-label={t("groupDetail.whoCanEnter")}>
                        <option value="">{t("groupDetail.openToEveryone")}</option>
                        {gateOptions.map((g) => (
                          <option key={g.id} value={g.id}>{t("groupDetail.membersOnlyOption", { name: g.name })}</option>
                        ))}
                      </select>
                      {gateOptions.length === 0 && (
                        <p className="mt-2 text-xs text-white/40">
                          {t("groupDetail.gateSetupNoteA")}<Link href="/memberships" className="text-[#e8c86a] hover:underline">{t("groupDetail.membershipsPage")}</Link>{t("groupDetail.gateSetupNoteB")}
                        </p>
                      )}
                      <div className="mt-2 flex justify-end">
                        <button type="button" onClick={createChannel} disabled={busy || !channelName.trim()} className={goldButton}>
                          {t("groupDetail.openChannel")}
                        </button>
                      </div>
                    </div>
                  )}
                  {channels.length === 0 && (
                    <p className="rounded-xl border border-white/10 bg-[#0d0a02] p-4 text-sm text-white/40">
                      {t("groupDetail.noChannelsYet")}
                      {forumCaps.can_manage_channels
                        ? t("groupDetail.openFirstChannelNote")
                        : t("groupDetail.checkBackNote")}
                    </p>
                  )}
                  {channels.map((c) => (
                    <div key={c.id} className={`flex w-full items-center gap-2 rounded-xl border p-3 text-left transition ${
                      c.id === channelId ? "border-[#e8c86a]/50 bg-[#e8c86a]/10" : "border-white/10 bg-[#0d0a02] hover:border-white/25"}`}>
                      <button type="button" onClick={() => openChannel(c.id)} className="flex min-w-0 flex-1 items-center gap-2">
                        <Hash className="h-4 w-4 shrink-0 text-[#e8c86a]" />
                        <span className="min-w-0">
                          <span className="block truncate font-semibold">{c.name}</span>
                          {c.description && <span className="block truncate text-xs text-white/40">{c.description}</span>}
                          {c.gate && (
                            <span className="mt-0.5 flex items-center gap-1 text-xs text-[#e8c86a]">
                              <Lock className="h-3 w-3" /> {c.gate.tier_name ? t("groupDetail.tierAndUp", { tier: c.gate.tier_name }) : t("groupDetail.membersOnly")}
                              {!c.gate.viewer_has_access && <span className="text-white/40">{t("groupDetail.lockedForYou")}</span>}
                            </span>
                          )}
                        </span>
                        <span className="ml-auto shrink-0 text-xs text-white/40">{t("groupDetail.threadsLine", { count: c.thread_count })}</span>
                      </button>
                      {forumCaps.can_manage_channels && (
                        <button aria-label={t("groupDetail.closeChannel")} type="button" onClick={() => closeChannel(c.id)} className="shrink-0 text-white/50 hover:text-red-400" title={t("groupDetail.closeChannel")}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div className="min-w-0 flex-1 space-y-3">
                  {knock ? (
                    /* ── The knock door (#19): what the room is, which
                       tier opens it, and the one-tap join/rejoin —
                       the existing fan-club door, linked. ──────── */
                    <div className="rounded-xl border border-[#e8c86a]/40 bg-[#0d0a02] p-5 text-center" data-testid="tier-gate-knock">
                      <Lock className="mx-auto h-6 w-6 text-[#e8c86a]" />
                      <h3 className="mt-2 text-lg font-bold">{knock.channel.name}</h3>
                      {knock.channel.description && <p className="mt-1 text-sm text-white/50">{knock.channel.description}</p>}
                      <p className="mx-auto mt-3 max-w-md text-sm text-white/80">{knock.message}</p>
                      <p className="mx-auto mt-2 max-w-md text-xs text-white/40">{knock.history_note}</p>
                      {knock.join_url ? (
                        <Link href={knock.join_url} className={`${goldButton} mt-4 inline-block`}>
                          {knock.viewer_status === "paused" ? t("groupDetail.resumeMembership") : knock.viewer_status === "lapsed" ? t("groupDetail.rejoinFanClub") : knock.viewer_status === "below_tier" ? t("groupDetail.upgradeMembership") : t("groupDetail.joinFanClub")}
                        </Link>
                      ) : (
                        <p className="mt-4 text-sm text-white/50">{t("groupDetail.askOwnerToJoin")}</p>
                      )}
                    </div>
                  ) : (<>
                  {!forumCaps.can_post && channels.length > 0 && (
                    <p className="rounded-xl border border-white/10 bg-[#0d0a02] p-3 text-sm text-white/50">
                      {user ? t("groupDetail.readingForumNote") : t("groupDetail.readingGuestNote")}
                    </p>
                  )}
                  {forumCaps.can_manage_channels && channelId && (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-[#0d0a02] p-3 text-sm">
                      <span className="inline-flex items-center gap-1 font-semibold text-white/70">
                        <Lock className="h-3.5 w-3.5 text-[#e8c86a]" /> {t("groupDetail.roomAccess")}
                      </span>
                      <select
                        value={channels.find((c) => c.id === channelId)?.min_fan_tier_id ?? ""}
                        onChange={(e) => void setChannelGate(e.target.value)}
                        disabled={busy}
                        className="rounded-lg border border-white/15 bg-black px-2 py-1.5 text-sm text-white"
                        aria-label={t("groupDetail.roomAccessLabel")}>
                        <option value="">{t("groupDetail.everyoneAdmitted")}</option>
                        {gateOptions.map((g) => (
                          <option key={g.id} value={g.id}>{t("groupDetail.fanMembersOption", { name: g.name })}</option>
                        ))}
                      </select>
                      {gateOptions.length === 0 && (
                        <span className="text-xs text-white/40">
                          {t("groupDetail.gateRoomNoteA")}<Link href="/memberships" className="text-[#e8c86a] hover:underline">{t("groupDetail.membershipsPage")}</Link>{t("groupDetail.gateRoomNoteB")}
                        </span>
                      )}
                    </div>
                  )}
                  {forumCaps.can_post && channelId && (
                    <div className="flex justify-end">
                      <button aria-expanded={showThreadForm} type="button" onClick={() => setShowThreadForm(!showThreadForm)} className={goldButton}>
                        <span className="inline-flex items-center gap-2"><Plus className="h-4 w-4" /> {t("groupDetail.startThread")}</span>
                      </button>
                    </div>
                  )}
                  {showThreadForm && forumCaps.can_post && channelId && (
                    <div className="rounded-xl border border-[#e8c86a]/25 bg-[#0d0a02] p-4">
                      <input aria-label={t("groupDetail.threadTitle")} value={threadTitle} onChange={(e) => setThreadTitle(e.target.value)} maxLength={120}
                        placeholder={t("groupDetail.threadTitle")} className={goldInput} />
                      <textarea aria-label={t("groupDetail.startConversation")} value={threadBody} onChange={(e) => setThreadBody(e.target.value)} rows={4} maxLength={5000}
                        placeholder={t("groupDetail.startConversation")} className={`${goldInput} mt-2`} />
                      <input aria-label={t("groupDetail.tagsPlaceholder")} value={threadTags} onChange={(e) => setThreadTags(e.target.value)}
                        placeholder={t("groupDetail.tagsPlaceholder")} className={`${goldInput} mt-2`} />
                      <div className="mt-2 flex justify-end">
                        <button type="button" onClick={createThread} disabled={busy || !threadTitle.trim() || !threadBody.trim()} className={goldButton}>
                          {t("groupDetail.postThread")}
                        </button>
                      </div>
                    </div>
                  )}
                  {threads.map((th) => (
                    <div key={th.id} className="rounded-xl border border-white/10 bg-[#0d0a02] p-4">
                      <div className="flex items-start justify-between gap-2">
                        <button type="button" onClick={() => openThreadView(th.id)} className="min-w-0 text-left">
                          <span className="flex flex-wrap items-center gap-2 font-semibold hover:text-[#e8c86a]">
                            {th.is_pinned && <Pin className="h-3.5 w-3.5 text-[#e8c86a]" />}
                            {th.title}
                            {th.is_locked && <Lock className="h-3.5 w-3.5 text-white/50" />}
                          </span>
                        </button>
                        <div className="flex shrink-0 items-center gap-2">
                          {/* Report dock (approved Moderation and
                              Takedown Rules) — hidden on your own threads. */}
                          {th.author_user_id !== user?.id && (
                            <ReportButton targetType="post" targetId={th.id} variant="icon" />
                          )}
                          {th.can_moderate && (
                            <>
                              <button type="button" onClick={() => moderateThread(th, { is_pinned: !th.is_pinned })} className="text-xs text-white/50 hover:text-[#e8c86a]">
                                {th.is_pinned ? t("groupDetail.unpin") : t("groupDetail.pin")}
                              </button>
                              <button type="button" onClick={() => moderateThread(th, { is_locked: !th.is_locked })} className="text-xs text-white/50 hover:text-[#e8c86a]">
                                {th.is_locked ? t("groupDetail.unlock") : t("groupDetail.lock")}
                              </button>
                            </>
                          )}
                          {th.can_delete && (
                            <button aria-label={t("groupDetail.deleteThread")} type="button" onClick={() => deleteThread(th.id)} className="text-white/40 hover:text-red-400" title={t("groupDetail.deleteThread")}>
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>
                      <p className="mt-1 text-xs text-white/40">
                        {th.author
                          ? <Link href={profileLink(th.author.slug)} className="text-[#e8c86a] hover:underline">{th.author.displayName}</Link>
                          : t("groupDetail.aMember")} · {timeAgo(th.last_reply_at ?? th.created_at)} ·{" "}
                        <span className="inline-flex items-center gap-1"><MessagesSquare className="h-3 w-3" /> {t("groupDetail.repliesLine", { count: th.reply_count })}</span>
                      </p>
                      {th.tags.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {th.tags.map((thag) => (
                            <span key={thag} className="rounded-full border border-[#e8c86a]/30 bg-[#e8c86a]/10 px-2 py-0.5 text-xs text-[#e8c86a]">#{thag}</span>
                          ))}
                        </div>
                      )}
                      <p className="mt-2 line-clamp-2 whitespace-pre-wrap text-sm text-white/70">{th.body}</p>
                    </div>
                  ))}
                  {channelId && threads.length === 0 && (
                    <p className="py-8 text-center text-white/40">
                      {t("groupDetail.noThreadsYet")}{forumCaps.can_post ? t("groupDetail.startFirstThreadNote") : ""}
                    </p>
                  )}
                  {!channelId && channels.length > 0 && (
                    <p className="py-8 text-center text-white/40">{t("groupDetail.pickChannel")}</p>
                  )}
                  </>)}
                </div>
              </div>
            )}
          </div>
        )}

        {tab === "members" && (
          <div className="mt-6">
            <div className="grid gap-3 sm:grid-cols-2">
              {members.map((m) => (
                <div key={m.user_id} className="flex items-center justify-between rounded-xl border border-white/10 bg-[#0d0a02] p-3">
                  <div className="flex items-center gap-3">
                    {m.profile?.avatarUrl && <img loading="lazy" src={m.profile.avatarUrl} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="h-9 w-9 rounded-full object-cover" />}
                    <div>
                      {m.profile
                        ? <Link href={profileLink(m.profile.slug)} className="font-semibold hover:text-[#e8c86a]">{m.profile.displayName}</Link>
                        : <span className="font-semibold text-white/70">{t("groupDetail.memberFallback")}</span>}
                      <p className="flex items-center gap-1 text-xs text-white/40">
                        {m.role === "owner" && <Crown className="h-3 w-3 text-[#e8c86a]" />}
                        {m.role}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    {isOwner && m.role !== "owner" && (
                      <button type="button" onClick={() => transferOwnership(m)} disabled={busy}
                        className="inline-flex items-center gap-1 text-xs text-[#e8c86a]/80 hover:text-[#e8c86a]" title={t("groupDetail.handOwnershipTitle")}>
                        <Crown className="h-3 w-3" /> Make owner
                      </button>
                    )}
                    {m.can_remove && (
                      <button type="button" onClick={() => removeMember(m.user_id)} data-min-stars="4"
                        className="text-xs text-white/40 hover:text-red-400" title={t("groupDetail.removeMember")}>
                        {t("groupDetail.remove")}
                      </button>
                    )}
                    {m.can_ban && (
                      <button type="button" onClick={() => banMember(m.user_id)} data-min-stars="4"
                        className="inline-flex items-center gap-1 text-xs text-white/40 hover:text-red-400" title={t("groupDetail.banTitle")}>
                        <Ban className="h-3 w-3" /> {t("groupDetail.ban")}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {canBan && (
              <div className="mt-6 rounded-xl border border-white/10 bg-[#0d0a02] p-4" data-min-stars="4">
                <p className="flex items-center gap-2 font-semibold text-white/80">
                  <Ban className="h-4 w-4 text-red-400" /> {t("groupDetail.bannedHeading")}
                </p>
                <p className="mt-1 text-xs text-white/40">
                  {t("groupDetail.bannedExplainer")}
                </p>
                {!bansLoaded ? (
                  <p className="mt-3 text-sm text-white/40">{t("groupDetail.loadingBannedList")}</p>
                ) : bans.length === 0 ? (
                  <p className="mt-3 text-sm text-white/40">{t("groupDetail.nobodyBanned")}</p>
                ) : (
                  <div className="mt-3 space-y-2">
                    {bans.map((b) => (
                      <div key={b.user_id} className="flex items-center justify-between gap-3 rounded-lg border border-white/10 p-3">
                        <div className="flex min-w-0 items-center gap-3">
                          {b.profile?.avatarUrl && <img loading="lazy" src={b.profile.avatarUrl} onError={(e) => { e.currentTarget.style.display = "none"; }} alt="" className="h-8 w-8 rounded-full object-cover" />}
                          <div className="min-w-0">
                            {b.profile
                              ? <Link href={profileLink(b.profile.slug)} className="font-semibold hover:text-[#e8c86a]">{b.profile.displayName}</Link>
                              : <span className="font-semibold text-white/70">{t("groupDetail.formerMember")}</span>}
                            <p className="truncate text-xs text-white/40">
                              {t("groupDetail.bannedLine", { when: timeAgo(b.created_at) })}
                              {b.banned_by_profile ? <>{t("groupDetail.bannedBySuffix", { name: b.banned_by_profile.displayName })}</> : null}
                              {b.reason ? <>{t("groupDetail.bannedReasonSuffix", { reason: b.reason })}</> : null}
                            </p>
                          </div>
                        </div>
                        <button type="button" onClick={() => unban(b.user_id)} data-min-stars="4"
                          className="shrink-0 text-xs text-white/40 hover:text-[#e8c86a]" title={t("groupDetail.unbanTitle")}>
                          {t("groupDetail.unban")}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {isOwner && (
              <div className="mt-6 rounded-xl border border-[#e8c86a]/25 bg-[#0d0a02] p-4" data-min-stars="5">
                <div className="flex items-center justify-between">
                  <p className="flex items-center gap-2 font-semibold text-[#e8c86a]">
                    <Megaphone className="h-4 w-4" /> {t("groupDetail.broadcastDm")} <span className="text-xs font-normal text-white/40">{t("groupDetail.powerToolNote")}</span>
                  </p>
                  <button aria-expanded={showBroadcast} type="button" onClick={() => setShowBroadcast(!showBroadcast)} className={ghostButton}>
                    {showBroadcast ? t("groupDetail.hide") : t("groupDetail.compose")}
                  </button>
                </div>
                {showBroadcast && (
                  <div className="mt-3">
                    <textarea aria-label={t("groupDetail.broadcastPlaceholder")} value={broadcast} onChange={(e) => setBroadcast(e.target.value)} rows={3} maxLength={2000}
                      placeholder={t("groupDetail.broadcastPlaceholder")} className={goldInput} />
                    <div className="mt-2 flex justify-end">
                      <button type="button" onClick={sendBroadcast} disabled={busy || !broadcast.trim()} className={goldButton}>
                        {busy ? t("groupDetail.sending") : t("groupDetail.broadcast")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {isMod && (
              <p className="mt-4 flex items-center gap-2 text-xs text-white/40" data-min-stars="4">
                <ShieldAlert className="h-3.5 w-3.5" /> {t("groupDetail.moderationNote")}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
