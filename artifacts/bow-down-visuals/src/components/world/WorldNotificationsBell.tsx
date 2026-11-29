import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { Bell, CheckCheck, Sparkles, UserPlus, Music2, Megaphone, Flame, Users, MessageSquare } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import {
  NOTIFICATIONS_PATH, NOTIFICATIONS_READ_PATH, normalizeNotifications,
  markReadBody, notificationTarget, prepareNotificationNavigation, unreadBadge,
  type WorldNotification,
} from "@/lib/world/notifications";
import { createArrivalTracker, playSignatureSound } from "@/lib/signature-sounds";
import { useTranslation } from "react-i18next";

/* ─── The World chrome bell (stack-100 item 78) ────────────────────
   A member standing in the palace was deaf to follows, tips, group
   joins, forum replies and DM requests. This bell rides the exact
   rail the 2D header bell rides — GET /api/discovery/notifications
   and POST /api/discovery/notifications/read — polls on the same
   60s cadence, and navigates IN-WORLD where the target lives
   in-world (groups → the Community Hall groups desk, opened on
   that group; messages → the Post Office). Anything else opens
   IN-APP (stack800 lane 6): the website page, in this same tab via
   the app's own router, labelled as such — never a new browser tab
   out of the World. Members only — the rail is requireAuth, and a
   guest has no inbox to be deaf to, so guests see no dead bell. */

function kindIcon(kind: string) {
  if (kind === "follow") return <UserPlus className="h-4 w-4 shrink-0 text-[#d4af37]" />;
  if (kind === "release") return <Music2 className="h-4 w-4 shrink-0 text-[#d4af37]" />;
  if (kind === "mention") return <Megaphone className="h-4 w-4 shrink-0 text-[#d4af37]" />;
  if (kind === "trending") return <Flame className="h-4 w-4 shrink-0 text-[#d4af37]" />;
  if (kind.startsWith("group") || kind === "forum_reply") return <Users className="h-4 w-4 shrink-0 text-[#d4af37]" />;
  if (kind.startsWith("dm") || kind === "message") return <MessageSquare className="h-4 w-4 shrink-0 text-[#d4af37]" />;
  return <Sparkles className="h-4 w-4 shrink-0 text-[#d4af37]" />;
}

function timeAgo(iso: string, translate: (key: string, opts?: Record<string, unknown>) => string): string {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const s = Math.max(1, Math.floor((Date.now() - t) / 1000));
  if (s < 60) return translate("wave9.worldNotificationsBell.timeAgoSeconds", { count: s });
  if (s < 3600) return translate("wave9.worldNotificationsBell.timeAgoMinutes", { count: Math.floor(s / 60) });
  if (s < 86400) return translate("wave9.worldNotificationsBell.timeAgoHours", { count: Math.floor(s / 3600) });
  return translate("wave9.worldNotificationsBell.timeAgoDays", { count: Math.floor(s / 86400) });
}

export function WorldNotificationsBell({
  isLight,
  onOpenStation,
}: {
  isLight: boolean;
  /** Open a palace station's panel in-world (the world page's own opener). */
  onOpenStation: (stationId: string) => void;
}) {
  const { user, getAccessToken } = useAuth();
  const { t: translate } = useTranslation();
  const [, setLocation] = useLocation();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<WorldNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  /* Signature sounds (UPGRADES 183): the World rides the site's one
     engine and the same account switches — a new arrival on a later
     poll sounds its role; the first load seeds silently. */
  const arrivalTrackerRef = useRef(createArrivalTracker());

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const token = await getAccessToken().catch(() => null);
      if (!token) return;
      const r = await fetch(NOTIFICATIONS_PATH, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) { setLoadError(true); return; }
      const parsed = normalizeNotifications(await r.json().catch(() => null));
      setLoadError(false);
      setItems(parsed.items);
      setUnread(parsed.unread);
      const arrivalRole = arrivalTrackerRef.current.observe(parsed.items);
      if (arrivalRole) playSignatureSound(arrivalRole);
    } catch {
      setLoadError(true);
    }
  }, [user, getAccessToken]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open ]);

  const markRead = useCallback(async (ids?: string[]) => {
    try {
      const token = await getAccessToken().catch(() => null);
      if (!token) return;
      await fetch(NOTIFICATIONS_READ_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(markReadBody(ids)),
      });
    } catch {
      /* the next poll re-reads the truth from the rail */
    }
  }, [getAccessToken]);

  const markAllRead = async () => {
    setItems((prev) => prev.map((i) => ({ ...i, is_read: true })));
    setUnread(0);
    await markRead();
  };

  const openItem = async (item: WorldNotification) => {
    if (!item.is_read) {
      setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, is_read: true } : i)));
      setUnread((u) => Math.max(0, u - 1));
      void markRead([item.id]);
    }
    const target = notificationTarget(item.link);
    const stationId = prepareNotificationNavigation(target, window.sessionStorage);
    if (stationId) {
      setOpen(false);
      onOpenStation(stationId);
      return;
    }
    if (target.kind === "website") {
      /* stack800 lane 6: in-app, same tab — the target is always a
         same-site path (notificationTarget only ever returns one),
         so the app's own router carries the walker there and no
         new tab ever spawns out of the World. */
      setOpen(false);
      setLocation(target.href);
    }
  };

  if (!user) return null;
  const badge = unreadBadge(unread);
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  return (
    <div ref={wrapRef} className="relative" data-testid="world-notifications">
      <button
        type="button"
        data-testid="world-notifications-bell"
        aria-label={unread > 0 ? translate("wave9.worldNotificationsBell.notificationsUnread", { count: unread }) : translate("wave9.worldNotificationsBell.title")}
        aria-expanded={open}
        onClick={() => { setOpen((o) => !o); if (!open) void load(); }}
        className={`bdv-touch-target relative inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-bold transition ${
          isLight ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]" : "border-white/15 text-white/75 hover:text-white"
        }`}
      >
        <Bell className="h-4 w-4" />
        <span className="hidden sm:inline">{translate("wave9.worldNotificationsBell.inbox")}</span>
        {badge && (
          <span data-testid="world-notifications-badge" className="absolute -right-1 -top-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#d4af37] px-1 text-[11px] font-black text-black">
            {badge}
          </span>
        )}
      </button>

      {open && (
        <div
          data-testid="world-notifications-panel"
          className={`absolute right-0 top-[calc(100%+8px)] z-50 w-[min(92vw,380px)] overflow-hidden rounded-2xl border shadow-2xl ${
            isLight ? "border-[#C9A84C]/50 bg-[#FBF6E9]" : "border-[#d4af37]/25 bg-[#0b0a08]"
          }`}
        >
          <div className={`flex items-center gap-2 border-b px-4 py-3 ${isLight ? "border-[#C9A84C]/40" : "border-white/10"}`}>
            <p className={`text-sm font-black ${strong}`}>{translate("wave9.worldNotificationsBell.title")}</p>
            {unread > 0 && (
              <button type="button" data-testid="world-notifications-mark-all" onClick={() => void markAllRead()} className={`ml-auto inline-flex items-center gap-1.5 text-xs font-bold bdv-touch-target ${muted} hover:opacity-80`}>
                <CheckCheck className="h-4 w-4 text-[#d4af37]" /> {translate("wave9.worldNotificationsBell.markAllRead")}
              </button>
            )}
          </div>
          <div className="max-h-[60vh] overflow-y-auto">
            {loadError ? (
              <p data-testid="world-notifications-error" className={`px-4 py-4 text-sm ${muted}`}>
                {translate("wave9.worldNotificationsBell.loadError")}
              </p>
            ) : items.length === 0 ? (
              <p data-testid="world-notifications-empty" className={`px-4 py-4 text-sm ${muted}`}>
                {translate("wave9.worldNotificationsBell.empty")}
              </p>
            ) : (
              items.map((item) => {
                const target = notificationTarget(item.link);
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`world-notification-${item.id}`}
                    onClick={() => void openItem(item)}
                    className={`flex w-full items-start gap-2.5 px-4 py-3 text-left transition ${
                      isLight ? "hover:bg-[#C9A84C]/10" : "hover:bg-white/5"
                    } ${item.is_read ? "opacity-70" : ""}`}
                  >
                    {kindIcon(item.kind)}
                    <span className="min-w-0 flex-1">
                      <span className={`block text-sm font-semibold leading-snug ${strong}`}>
                        {!item.is_read && <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-[#d4af37] align-middle" aria-label={translate("wave9.worldNotificationsBell.unreadAria")} />}
                        {item.title}
                      </span>
                      {item.body && <span className={`mt-0.5 block truncate text-xs ${muted}`}>{item.body}</span>}
                      <span className={`mt-0.5 block text-[11px] font-semibold ${muted}`}>
                        {timeAgo(item.created_at, translate)}
                        {target.kind === "group" && translate("wave9.worldNotificationsBell.opensGroup")}
                        {target.kind === "station" && translate("wave9.worldNotificationsBell.opensPostOffice")}
                        {target.kind === "website" && translate("wave9.worldNotificationsBell.opensWebsite")}
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
