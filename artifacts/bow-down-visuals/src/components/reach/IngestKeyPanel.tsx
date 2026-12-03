import { plainErrorText } from "../../lib/api-error";
import { useCallback, useEffect, useState } from "react";
import { Ban, Check, Copy, EyeOff, KeyRound, RefreshCw } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson } from "@/lib/social-api";
import { useTranslation } from "react-i18next";

/* ── RTMP ingest key (migration 0194) ───────────────────────────────────
   The mirror of DestinationKeysPanel: destinations are keys OUT, this
   is the creator's personal key IN — an external encoder (OBS,
   VirtualDJ, Serato, djay…) pushes RTMP to it and becomes the Go Live
   source. The owner has to paste the key into their program, so the
   create/regenerate responses return it — behind the owner's session
   only, and only ONCE: the server stores just a one-way hash, so an
   existing key can never be shown again (the panel says so plainly
   and points at regenerate). The status payload the panel loads on
   mount never carries it. */

export interface IngestKeyDto {
  enabled: boolean;
  ingest_url: string | null;
  has_key: boolean;
  key_hint: string | null;
  stream_title: string | null;
  revoked: boolean;
}

interface IngestStatusResponse {
  ingest: IngestKeyDto;
}

interface IngestKeyResponse extends IngestStatusResponse {
  /* The plain key — present ONLY in the response that mints it
     (create / regenerate). Null when the key already existed:
     hash-only storage means it can't be shown a second time. */
  stream_key: string | null;
  code?: string;
}

export default function IngestKeyPanel() {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [ingest, setIngest] = useState<IngestKeyDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  /* Set when the owner asks to see an existing key: it exists, but
     hash-only storage means it can never be displayed again. */
  const [keyNotReshown, setKeyNotReshown] = useState(false);
  const [title, setTitle] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmingRegen, setConfirmingRegen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiJson<IngestStatusResponse>(getAccessToken, "/api/live-streams/ingest-key");
      setIngest(res.ingest);
      setTitle(res.ingest.stream_title ?? "");
      setLoadError(null);
    } catch {
      setLoadError(t("wave9.ingestKeyPanel.loadFailed"));
    }
  }, [getAccessToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = useCallback(
    async (action: string, fn: () => Promise<void>) => {
      setBusy(action);
      setNote(null);
      try {
        await fn();
      } catch (err) {
        setNote(plainErrorText(err, t("wave9.ingestKeyPanel.genericFailed")));
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  const reveal = () =>
    run("reveal", async () => {
      const res = await apiJson<IngestKeyResponse>(getAccessToken, "/api/live-streams/ingest-key/reveal", {
        method: "POST",
      });
      setIngest(res.ingest);
      if (res.stream_key) {
        // This response minted the key — the one and only display.
        setRevealedKey(res.stream_key);
        setKeyNotReshown(false);
      } else {
        setKeyNotReshown(true);
      }
    });

  const regenerate = () =>
    run("regenerate", async () => {
      const res = await apiJson<IngestKeyResponse>(getAccessToken, "/api/live-streams/ingest-key/regenerate", {
        method: "POST",
      });
      setIngest(res.ingest);
      setRevealedKey(res.stream_key);
      setKeyNotReshown(false);
      setConfirmingRegen(false);
      setNote(t("wave9.ingestKeyPanel.newKeyNote"));
    });

  const revoke = () =>
    run("revoke", async () => {
      const res = await apiJson<IngestStatusResponse>(getAccessToken, "/api/live-streams/ingest-key/revoke", {
        method: "POST",
      });
      setIngest(res.ingest);
      setRevealedKey(null);
      setKeyNotReshown(false);
      setConfirmingRegen(false);
      setNote(t("wave9.ingestKeyPanel.revokedNote"));
    });

  const saveTitle = () =>
    run("title", async () => {
      const res = await apiJson<IngestStatusResponse>(getAccessToken, "/api/live-streams/ingest-key", {
        method: "PATCH",
        body: JSON.stringify({ stream_title: title.trim() ? title.trim() : null }),
      });
      setIngest(res.ingest);
      setNote(t("wave9.ingestKeyPanel.savedNote"));
    });

  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied((c) => (c === label ? null : c)), 2000);
    } catch {
      setNote(t("wave9.ingestKeyPanel.copyFailed"));
    }
  };

  return (
    <section className="mx-auto w-full max-w-5xl px-4 pb-10" data-testid="ingest-key-panel">
      <div className="rounded-2xl border border-white/10 bg-[#0d0d0d] p-5 text-white">
        <h2 className="flex items-center gap-2 text-lg font-black">
          <KeyRound className="h-5 w-5 text-[#e8c86a]" /> {t("wave9.ingestKeyPanel.title")}
        </h2>
        {(!ingest || ingest.enabled) && (
          <>
            <p className="mt-1 text-sm text-white/50">
              {t("wave9.ingestKeyPanel.blurb1")}
            </p>
            <p className="mt-2 text-sm text-white/50">
              {t("wave9.ingestKeyPanel.blurb2")}
            </p>
          </>
        )}

        {loadError && <p role="alert" className="mt-3 text-sm text-red-300">{loadError}</p>}
        {note && <p className="mt-3 text-sm text-[#e8c86a]">{note}</p>}

        {ingest && !ingest.enabled && (
          <p className="mt-4 rounded-xl border border-white/10 px-3 py-2 text-sm text-white/60">
            {t("wave9.ingestKeyPanel.notOpenNote")}
          </p>
        )}

        {ingest && ingest.enabled && (
          <div className="mt-4 space-y-4">
            <div>
              <label className="text-xs font-bold uppercase tracking-wide text-white/50">{t("wave9.ingestKeyPanel.serverUrlLabel")}</label>
              {ingest.ingest_url ? (
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 truncate rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-sm">{ingest.ingest_url}</code>
                  <button
                    type="button"
                    onClick={() => void copy("url", ingest.ingest_url!)}
                    className="inline-flex items-center gap-1 rounded-xl border border-white/15 px-3 py-2 text-sm font-semibold transition hover:border-[#e8c86a]/60"
                  >
                    {copied === "url" ? <Check className="h-4 w-4 text-emerald-300" /> : <Copy className="h-4 w-4" />} {t("wave9.ingestKeyPanel.copy")}
                  </button>
                </div>
              ) : (
                <p className="mt-1 text-sm text-white/50">
                  {t("wave9.ingestKeyPanel.serverNotPublished")}
                </p>
              )}
            </div>

            <div>
              <label className="text-xs font-bold uppercase tracking-wide text-white/50">{t("wave9.ingestKeyPanel.streamKeyLabel")}</label>
              {revealedKey ? (
                <>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded-xl border border-[#e8c86a]/40 bg-black/40 px-3 py-2 text-sm">{revealedKey}</code>
                    <button
                      type="button"
                      onClick={() => void copy("key", revealedKey)}
                      className="inline-flex items-center gap-1 rounded-xl border border-white/15 px-3 py-2 text-sm font-semibold transition hover:border-[#e8c86a]/60"
                    >
                      {copied === "key" ? <Check className="h-4 w-4 text-emerald-300" /> : <Copy className="h-4 w-4" />} {t("wave9.ingestKeyPanel.copy")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRevealedKey(null)}
                      className="inline-flex items-center gap-1 rounded-xl border border-white/15 px-3 py-2 text-sm font-semibold transition hover:border-white/40"
                    >
                      <EyeOff className="h-4 w-4" /> {t("wave9.ingestKeyPanel.hide")}
                    </button>
                  </div>
                  <p className="mt-1 text-xs font-semibold text-[#e8c86a]">
                    {t("wave9.ingestKeyPanel.copyOnceNote")}
                  </p>
                </>
              ) : (
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <span className="flex-1 rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-sm text-white/50">
                    {ingest.has_key
                      ? t("wave9.ingestKeyPanel.keyHintLabel", { hint: ingest.key_hint ?? "" })
                      : ingest.revoked
                        ? t("wave9.ingestKeyPanel.lastKeyRevoked")
                        : t("wave9.ingestKeyPanel.noKeyYet")}
                  </span>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void reveal()}
                    className="rounded-xl bg-[#e8c86a] px-4 py-2 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-40"
                  >
                    {busy === "reveal" ? t("wave9.ingestKeyPanel.working") : ingest.has_key ? t("wave9.ingestKeyPanel.showMyKey") : t("wave9.ingestKeyPanel.createMyKey")}
                  </button>
                </div>
              )}
              {keyNotReshown && !revealedKey && (
                <p className="mt-1 text-xs text-white/50">
                  {t("wave9.ingestKeyPanel.keyNotReshown")}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {confirmingRegen ? (
                <>
                  <span className="text-sm text-red-200">
                    {t("wave9.ingestKeyPanel.oldKeyDies")}
                  </span>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void regenerate()}
                    className="rounded-xl bg-red-600 px-4 py-2 text-sm font-bold text-white transition hover:brightness-110 disabled:opacity-40"
                  >
                    {busy === "regenerate" ? t("wave9.ingestKeyPanel.working") : t("wave9.ingestKeyPanel.yesNewKey")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingRegen(false)}
                    className="rounded-xl border border-white/15 px-4 py-2 text-sm font-semibold transition hover:border-white/40"
                  >
                    {t("wave9.ingestKeyPanel.keepMyKey")}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy !== null || !ingest.has_key}
                  onClick={() => setConfirmingRegen(true)}
                  className="inline-flex items-center gap-1 rounded-xl border border-white/15 px-4 py-2 text-sm font-semibold transition hover:border-[#e8c86a]/60 disabled:opacity-40"
                >
                  <RefreshCw className="h-4 w-4" /> {t("wave9.ingestKeyPanel.regenerateKey")}
                </button>
              )}
              <button
                type="button"
                disabled={busy !== null || !ingest.has_key}
                onClick={() => void revoke()}
                className="inline-flex items-center gap-1 rounded-xl border border-white/15 px-4 py-2 text-sm font-semibold text-red-200 transition hover:border-red-400/60 disabled:opacity-40"
              >
                <Ban className="h-4 w-4" /> {t("wave9.ingestKeyPanel.revokeKey")}
              </button>
            </div>

            <div>
              <label className="text-xs font-bold uppercase tracking-wide text-white/50">
                {t("wave9.ingestKeyPanel.titleLabel")}
              </label>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <input aria-label={t("wave9.ingestKeyPanel.titleLabel")}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={120}
                  placeholder={t("wave9.ingestKeyPanel.titlePlaceholder")}
                  className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-sm text-white placeholder:text-white/50 focus:border-[#e8c86a]/60 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={busy !== null || !ingest.has_key}
                  onClick={() => void saveTitle()}
                  className="rounded-xl border border-white/15 px-4 py-2 text-sm font-semibold transition hover:border-[#e8c86a]/60 disabled:opacity-40"
                >
                  {busy === "title" ? t("wave9.ingestKeyPanel.saving") : t("wave9.ingestKeyPanel.saveTitle")}
                </button>
              </div>
              <p className="mt-1 text-xs text-white/50">
                {t("wave9.ingestKeyPanel.emptyTitleNote")}
              </p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
