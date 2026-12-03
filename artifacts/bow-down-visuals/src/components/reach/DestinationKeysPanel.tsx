import { plainErrorText } from "../../lib/api-error";
import { useCallback, useEffect, useState } from "react";
import { KeyRound, Radio, Trash2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { reachApi, type SavedDestination } from "@/lib/reach-api";
import { apiJson } from "@/lib/social-api";
import { useTranslation } from "react-i18next";
import {
  liveStreamDestinations,
  savedDestinationsFromPayload,
  savedDestinationsOrEmpty,
  type LiveStreamDestination,
} from "@/lib/destination-keys";

/* ── Multistream destinations (Stack 9 #1) ──────────────────────────────
   Stream keys are WRITE-ONLY here: the form accepts a key, the list
   shows only that one is saved. The key is never read back — the API
   never returns it, so neither can this panel. Fan-out verdicts come
   from the stream's own destinations state, shown exactly as the
   server recorded them (live / error with its reason / pending). */

const PLATFORM_SUGGESTIONS = ["youtube", "twitch", "facebook", "tiktok", "kick", "x"];

interface StreamDtoLite {
  id: string;
  destinations?: LiveStreamDestination[];
}

export default function DestinationKeysPanel() {
  const { getAccessToken } = useAuth();
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const [saved, setSaved] = useState<SavedDestination[]>([]);
  const [liveStream, setLiveStream] = useState<StreamDtoLite | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [platform, setPlatform] = useState("youtube");
  const [ingestUrl, setIngestUrl] = useState("");
  const [streamKey, setStreamKey] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [d, status] = await Promise.all([
        reachApi.listDestinations(getAccessToken),
        apiJson<{ live_stream: StreamDtoLite | null }>(getAccessToken, "/api/live-streams/status").catch(() => ({ live_stream: null })),
      ]);
      const parsedDestinations = savedDestinationsFromPayload(d);
      setLiveStream(
        (status as { live_stream?: StreamDtoLite | null } | null)?.live_stream ?? null,
      );
      if (!parsedDestinations) {
        setSaved([]);
        setLoadError(t("wave9.destinationKeysPanel.loadError"));
        return;
      }
      setSaved(parsedDestinations);
      setLoadError(null);
    } catch {
      setLoadError(t("wave9.destinationKeysPanel.loadError"));
    }
  }, [getAccessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const savedDestinations = savedDestinationsOrEmpty(saved);
  const destinations = liveStreamDestinations(liveStream?.destinations).filter(
    (d) => d.platform !== "site",
  );

  return (
    <section className="mx-auto w-full max-w-5xl px-4 pb-10" data-testid="destination-keys-panel">
      <div className="rounded-2xl border border-white/10 bg-[#0d0d0d] p-5 text-white">
        <h2 className="flex items-center gap-2 text-lg font-black">
          <Radio className="h-5 w-5 text-[#e8c86a]" /> {t("wave9.destinationKeysPanel.heading")}
        </h2>
        <p className="mt-1 text-sm text-white/50">
          {t("wave9.destinationKeysPanel.blurb")}
        </p>
        {loadError && <p role="alert" className="mt-3 text-sm text-red-300">{loadError}</p>}

        {savedDestinations.length > 0 && (
          <ul className="mt-4 space-y-2">
            {savedDestinations.map((d) => {
              const live = destinations.find((x) => x.platform === d.platform);
              return (
                <li key={d.platform} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 px-3 py-2 text-sm">
                  <span className="min-w-0">
                    <b className="capitalize">{d.platform}</b>
                    <span className="block truncate text-xs text-white/50">{d.ingestUrl}</span>
                  </span>
                  <span className="flex items-center gap-3">
                    {/* Light-theme pill fix (W2-26): index.css carries NO
                        .light rung for bg-red-600 / bg-red-950, while
                        .text-white and .text-red-300 both remap to dark
                        ink — so the authored pairs collapsed in light
                        (dark ink on red / mid-red on near-black). The
                        light branches keep the meaning with ink the
                        remap tables don't touch: the live pill stays
                        solid red with arbitrary-hex white ink, and the
                        error pill becomes the house light error tint
                        (dark red ink on a pale red wash). Dark classes
                        are byte-identical to before. */}
                    {liveStream ? (
                      live ? (
                        <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${live.status === "live" ? (isLight ? "bg-red-600 text-[#FFFFFF]" : "bg-red-600 text-white") : live.status === "error" ? (isLight ? "bg-red-100 text-red-800" : "bg-red-950 text-red-300") : "bg-white/10 text-white/60"}`}>
                          {live.status}
                        </span>
                      ) : (
                        <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs text-white/60">{t("wave9.destinationKeysPanel.notInStream")}</span>
                      )
                    ) : (
                      <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs text-white/60">{t("wave9.destinationKeysPanel.keySaved")}</span>
                    )}
                    <button aria-label={t("wave9.destinationKeysPanel.removeKey")}
                      type="button"
                      title={t("wave9.destinationKeysPanel.removeKey")}
                      onClick={async () => {
                        await reachApi.deleteDestination(getAccessToken, d.platform).catch(() => undefined);
                        void load();
                      }}
                      className="text-white/50 transition hover:text-red-300"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </span>
                  {live?.status === "error" && live.error_reason && <p className="w-full text-xs text-red-300">{live.error_reason}</p>}
                </li>
              );
            })}
          </ul>
        )}

        {liveStream && destinations.some((d) => d.status === "error") && (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const v = await reachApi.runFanOut(getAccessToken, liveStream.id);
                setNote(v.verdicts.map((x) => `${x.platform}: ${x.status}${x.reason ? ` — ${x.reason}` : ""}`).join(" · ") || t("wave9.destinationKeysPanel.noDestinations"));
              } catch (e) {
                setNote(plainErrorText(e, t("wave9.destinationKeysPanel.fanOutFailed")));
              } finally {
                setBusy(false);
                void load();
              }
            }}
            className="mt-3 rounded-full bg-[#e8c86a] px-4 py-2 text-sm font-bold text-black transition hover:scale-[1.02] disabled:opacity-50"
          >
            {t("wave9.destinationKeysPanel.retryFanOut")}
          </button>
        )}

        <form
          className="mt-5 grid gap-3 md:grid-cols-[160px_1fr_1fr_auto]"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setNote(null);
            try {
              await reachApi.saveDestination(getAccessToken, platform.trim().toLowerCase(), ingestUrl.trim(), streamKey.trim());
              setStreamKey("");
              setIngestUrl("");
              setNote(t("wave9.destinationKeysPanel.savedNote", { platform }));
              void load();
            } catch (err) {
              setNote(plainErrorText(err, t("wave9.destinationKeysPanel.saveFailed")));
            } finally {
              setBusy(false);
            }
          }}
        >
          <input aria-label={t("wave9.destinationKeysPanel.platform")}
            list="bdv-destination-platforms"
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
            placeholder={t("wave9.destinationKeysPanel.platform")}
            className="rounded-lg border border-white/15 bg-black px-3 py-2 text-sm focus:border-[#e8c86a] focus:outline-none"
          />
          <datalist id="bdv-destination-platforms">
            {PLATFORM_SUGGESTIONS.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
          <input aria-label={t("wave9.destinationKeysPanel.rtmpUrl")}
            value={ingestUrl}
            onChange={(e) => setIngestUrl(e.target.value)}
            placeholder={t("wave9.destinationKeysPanel.rtmpUrl")}
            className="rounded-lg border border-white/15 bg-black px-3 py-2 text-sm focus:border-[#e8c86a] focus:outline-none"
          />
          <input aria-label={t("wave9.destinationKeysPanel.streamKey")}
            type="password"
            autoComplete="off"
            value={streamKey}
            onChange={(e) => setStreamKey(e.target.value)}
            placeholder={t("wave9.destinationKeysPanel.streamKey")}
            className="rounded-lg border border-white/15 bg-black px-3 py-2 text-sm focus:border-[#e8c86a] focus:outline-none"
          />
          <button type="submit" disabled={busy || !platform.trim() || !ingestUrl.trim() || !streamKey.trim()} className="inline-flex items-center gap-2 rounded-full bg-[#e8c86a] px-4 py-2 text-sm font-bold text-black transition enabled:hover:scale-[1.02] disabled:opacity-50">
            <KeyRound className="h-4 w-4" /> {t("wave9.destinationKeysPanel.saveKey")}
          </button>
        </form>
        {note && <p className="mt-3 text-sm text-white/60">{note}</p>}
        <p className="mt-3 text-xs text-white/50">
          {t("wave9.destinationKeysPanel.honestLimits")}
        </p>
      </div>
    </section>
  );
}
