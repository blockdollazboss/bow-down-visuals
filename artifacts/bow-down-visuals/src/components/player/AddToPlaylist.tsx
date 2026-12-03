import { useEffect, useState } from "react";
import { X, ListMusic, Plus, Check, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useModalA11y } from "@/hooks/use-modal-a11y";
import {
  fetchMyPlaylists, createPlaylist, addItemToPlaylist,
  type MediaKind, type MyPlaylist,
} from "@/lib/streaming";
import { useTranslation } from "react-i18next";

/* ─── Add-to-playlist modal (Worker 2) ───
   Lets a signed-in viewer save any audio/video upload to one of their
   playlists or a brand-new one. Best-effort: the playlist API contract is
   proposed to Worker 1 (see lib/streaming.ts); when the endpoints aren't
   live yet the modal says so instead of failing silently. */

export function AddToPlaylist({
  kind, id, title, open, onClose,
}: {
  kind: MediaKind;
  id: string;
  title: string;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialogRef = useModalA11y<HTMLDivElement>(open, onClose);
  const { user, getAccessToken } = useAuth();
  const [playlists, setPlaylists] = useState<MyPlaylist[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [addedId, setAddedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setAddedId(null);
    setError(null);
    setPlaylists(null);
    (async () => {
      if (!user) return;
      setLoading(true);
      try {
        const token = await getAccessToken();
        if (!token) return;
        const list = await fetchMyPlaylists({ Authorization: `Bearer ${token}` });
        setPlaylists(list);
      } finally {
        setLoading(false);
      }
    })();
  }, [open, user, getAccessToken]);

  if (!open) return null;

  async function authed() {
    const token = await getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : null;
  }

  async function handleAdd(pl: MyPlaylist) {
    const headers = await authed();
    if (!headers) return;
    setError(null);
    const ok = await addItemToPlaylist(pl.id, kind, id, headers);
    if (ok) {
      setAddedId(pl.id);
      setTimeout(onClose, 900);
    } else {
      setError(t("addToPlaylist.couldn_t_add_it_the_playlist_api_isn_t_live"));
    }
  }

  async function handleCreate() {
    const title = newTitle.trim();
    if (!title || creating) return;
    const headers = await authed();
    if (!headers) return;
    setCreating(true);
    setError(null);
    try {
      const pl = await createPlaylist(title, headers);
      if (!pl) {
        setError(t("addToPlaylist.couldn_t_create_that_playlist_the_playlist"));
        return;
      }
      setPlaylists((ps) => (ps ? [pl, ...ps] : [pl]));
      setNewTitle("");
      await handleAdd(pl);
    } finally {
      setCreating(false);
    }
  }

  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-[80] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label={t("worldAudioDesk.addToPlaylistBtn")}>
      <div className="absolute inset-0 bg-black/70" onClick={onClose} />
      <div className="relative w-full max-w-sm rounded-2xl bg-[#14110b] border border-[#e8c86a]/30 shadow-[0_20px_60px_rgba(0,0,0,.8)] p-5">
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-base font-bold text-[#e8c86a]">{t("addToPlaylist.save_to_playlist")}</h2>
          <button onClick={onClose} className="text-white/50 hover:text-white" aria-label={t("common.close")}>
            <X className="h-5 w-5" />
          </button>
        </div>
        <p className="text-xs text-white/50 mb-4 truncate">"{title}{t("addToPlaylist.file_it_where_it_belongs")}</p>

        {!user ? (
          <p className="text-sm text-white/50 rounded-xl bg-white/5 border border-white/10 px-4 py-4 text-center">
            {t("addToPlaylist.sign_in_to_build_playlists_your_cheat_code")}
          </p>
        ) : loading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-[#e8c86a]" />
          </div>
        ) : playlists === null ? (
          <p className="text-sm text-white/50 rounded-xl border border-dashed border-white/15 px-4 py-6 text-center">
            {t("addToPlaylist.playlists_are_still_wiring_up_behind_the")}
          </p>
        ) : (
          <>
            <div className="flex gap-2 mb-4">
              <input aria-label={t("worldAudioDesk.newPlaylistPlaceholder")}
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") handleCreate(); }}
                placeholder={t("worldAudioDesk.newPlaylistPlaceholder")}
                maxLength={80}
                className="flex-1 rounded-xl bg-white/5 border border-white/10 px-3 py-2 text-sm text-white placeholder:text-white/50 focus:outline-none focus:border-[#e8c86a]/60"
              />
              <button
                onClick={handleCreate}
                disabled={creating || !newTitle.trim()}
                className="rounded-xl bg-[#e8c86a] text-black px-3 py-2 text-sm font-bold disabled:opacity-40 hover:bg-[#f5d67e] flex items-center gap-1"
              >
                {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} {t("common.new")}
              </button>
            </div>
            <div className="max-h-64 overflow-y-auto space-y-1.5">
              {playlists.length === 0 ? (
                <p className="text-sm text-white/50 text-center py-4">
                  {t("addToPlaylist.no_playlists_yet_name_one_above_and_claim_it")}
                </p>
              ) : (
                playlists.map((pl) => (
                  <button
                    key={pl.id}
                    onClick={() => handleAdd(pl)}
                    className="w-full flex items-center gap-3 rounded-xl px-3 py-2.5 hover:bg-white/5 border border-transparent hover:border-white/10 transition-colors text-left"
                  >
                    {pl.cover_url ? (
                      <img loading="lazy" src={pl.cover_url} alt="" className="h-10 w-10 rounded-lg object-cover" />
                    ) : (
                      <div className="h-10 w-10 rounded-lg bg-[#e8c86a]/10 flex items-center justify-center">
                        <ListMusic className="h-5 w-5 text-[#e8c86a]/60" />
                      </div>
                    )}
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm text-white/85 truncate">{pl.title}</span>
                      {pl.item_count != null && (
                        <span className="block text-xs text-white/50">{pl.item_count} {t("addToPlaylist.items")}</span>
                      )}
                    </span>
                    {addedId === pl.id && <Check className="h-5 w-5 text-emerald-400" />}
                  </button>
                ))
              )}
            </div>
          </>
        )}
        {error && <p role="alert" className="mt-3 text-xs text-red-400">{error}</p>}
      </div>
    </div>
  );
}
