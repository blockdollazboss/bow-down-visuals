import { apiErrorMessage, plainErrorText } from "../../lib/api-error";
import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, CheckCircle2, Flag, Loader2, ShieldAlert, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";

/* ─── Sample Clearance Lane (Stack-200 N2) ───────────────────────────
   Docked panels — NO standalone page:
   - SampleClearancePanel lives inside each song card on /songs:
     declare samples on your own track, see plain-words risk flags,
     get cleared-loop offers from the Beats Marketplace.
   - SampleClearanceShipCheck lives inside the release card on
     /distribute, next to the release checklist: the flags standing
     between this release and shipping, with the acknowledgement the
     submit gate asks for.

   Honesty: clearance is the creator's own statement — the UI always
   labels it "declared by you — not verified", never "verified".
   Declaring and acknowledging are free; nothing here charges. */

export interface DeclarationWire {
  id: string;
  songId: string;
  sourceDescription: string;
  useKind: string;
  clearanceStatus: string;
  clearanceLabel: string;
  recognizable: boolean;
  riskAcknowledged: boolean;
  flag: { level: "none" | "caution" | "high"; headline: string; reason: string; creatorStated: boolean };
  needsAcknowledgement: boolean;
}

interface AlternativeOffer {
  beatId: string;
  title: string;
  genre: string;
  bpm: number | null;
  musicalKey: string | null;
  href: string;
  matchBasis: string[];
  clearanceNote: string;
}

type TokenGetter = () => Promise<string | null>;
type AuthFetch = (path: string, init?: RequestInit) => Promise<Response>;

const USE_KIND_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "loop", label: "wave9.sampleClearance.useLoop" },
  { value: "interpolation", label: "wave9.sampleClearance.useInterpolation" },
  { value: "one_shot", label: "wave9.sampleClearance.useOneShot" },
  { value: "replay", label: "wave9.sampleClearance.useReplay" },
  { value: "other", label: "wave9.sampleClearance.useOther" },
];

const CLEARANCE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "licensed", label: "wave9.sampleClearance.clearLicensed" },
  { value: "public_domain_or_original", label: "wave9.sampleClearance.clearPublicDomain" },
  { value: "not_cleared", label: "wave9.sampleClearance.clearNotCleared" },
  { value: "unsure", label: "wave9.sampleClearance.clearUnsure" },
];

function flagClasses(level: string, isLight: boolean): string {
  if (level === "high")
    return isLight ? "border-red-700/40 bg-red-50" : "border-red-500/40 bg-red-950/40";
  if (level === "caution")
    return isLight ? "border-amber-600/40 bg-amber-50" : "border-amber-500/40 bg-amber-950/30";
  return isLight ? "border-emerald-700/30 bg-emerald-50" : "border-emerald-500/30 bg-emerald-950/30";
}

function FlagBlock({ d, isLight }: { d: DeclarationWire; isLight: boolean }) {
  const Icon = d.flag.level === "none" ? CheckCircle2 : d.flag.level === "high" ? ShieldAlert : AlertTriangle;
  return (
    <div className={`rounded-xl border p-3 ${flagClasses(d.flag.level, isLight)}`}>
      <p className="flex items-start gap-2 text-sm font-semibold">
        <Icon className="mt-0.5 h-4 w-4 shrink-0" />
        <span>{d.flag.headline}</span>
      </p>
      <p className="mt-1 text-xs leading-relaxed opacity-80">{d.flag.reason}</p>
      <p className="mt-1 text-[11px] uppercase tracking-wider opacity-60">{d.clearanceLabel}</p>
    </div>
  );
}

export function SampleClearancePanel({
  songId,
  getAccessToken,
  isLight,
}: {
  songId: string;
  getAccessToken: TokenGetter;
  isLight: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  const [declarations, setDeclarations] = useState<DeclarationWire[]>([]);
  const [offers, setOffers] = useState<AlternativeOffer[]>([]);
  const [declLoadFailed, setDeclLoadFailed] = useState(false);
  const [offersLoadFailed, setOffersLoadFailed] = useState(false);
  const [offersBasis, setOffersBasis] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [source, setSource] = useState("");
  const [useKind, setUseKind] = useState("loop");
  const [clearanceStatus, setClearanceStatus] = useState("unsure");
  const [recognizable, setRecognizable] = useState(true);

  const authFetch = useCallback(
    async (path: string, init?: RequestInit): Promise<Response> => {
      const token = await getAccessToken();
      return fetch(path, {
        ...init,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init?.headers ?? {}) },
      });
    },
    [getAccessToken],
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [dRes, aRes] = await Promise.all([
        authFetch(`/api/sample-clearance/songs/${songId}/declarations`),
        authFetch(`/api/sample-clearance/songs/${songId}/alternatives`),
      ]);
      /* Per-leg truth: a failed leg renders its error state, never its
         empty copy ("No samples declared" / "the marketplace is empty"). */
      if (dRes.ok) {
        const data = (await dRes.json()) as { declarations?: DeclarationWire[] };
        setDeclarations(data.declarations ?? []);
        setDeclLoadFailed(false);
      } else {
        setDeclLoadFailed(true);
      }
      if (aRes.ok) {
        const data = (await aRes.json()) as { offers?: AlternativeOffer[]; basedOn?: string };
        setOffers(data.offers ?? []);
        setOffersBasis(data.basedOn ?? "");
        setOffersLoadFailed(false);
      } else {
        setOffersLoadFailed(true);
      }
    } catch {
      setDeclLoadFailed(true);
      setOffersLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, [authFetch, songId]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  async function declare() {
    if (busy || source.trim().length < 3) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await authFetch(`/api/sample-clearance/songs/${songId}/declarations`, {
        method: "POST",
        body: JSON.stringify({ sourceDescription: source.trim(), useKind, clearanceStatus, recognizable }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, t("wave9.sampleClearance.saveFailed")));
      setSource("");
      setNote({ ok: true, text: t("wave9.sampleClearance.declaredNote") });
      await load();
    } catch (err) {
      setNote({ ok: false, text: plainErrorText(err, t("wave9.sampleClearance.saveFailed")) });
    } finally {
      setBusy(false);
    }
  }

  async function acknowledge(id: string) {
    setBusy(true);
    try {
      await authFetch(`/api/sample-clearance/declarations/${id}/acknowledge`, { method: "POST" });
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setBusy(true);
    try {
      await authFetch(`/api/sample-clearance/declarations/${id}`, { method: "DELETE" });
      await load();
    } finally {
      setBusy(false);
    }
  }

  const flagged = declarations.filter((d) => d.flag.level !== "none");

  const inputClass = `w-full rounded-xl border px-3 py-2 text-sm outline-none ${
    isLight ? "border-[#C9A84C]/40 bg-white/70 text-[#2A2118] focus:border-[#C9A84C]" : "border-white/10 bg-black/40 text-white focus:border-white/25"
  }`;

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-white/50 hover:text-primary transition-colors"
        aria-expanded={open}
      >
        <Flag className="h-3.5 w-3.5" />
        {t("wave9.sampleClearance.samplesToggle", { declared: declarations.length > 0 ? t("wave9.sampleClearance.samplesDeclaredCount", { count: declarations.length }) : "" })}
      </button>

      {open && (
        <div className={`mt-2 rounded-xl border p-3 space-y-3 ${isLight ? "border-[#C9A84C]/40 bg-[#FCF7EA]" : "border-white/10 bg-black/30"}`}>
          <p className="text-xs leading-relaxed opacity-70">
            {t("wave9.sampleClearance.introBefore")}<strong>{t("wave9.sampleClearance.introEmphasis")}</strong>{t("wave9.sampleClearance.introAfter")}
          </p>

          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin opacity-50" />
          ) : declLoadFailed ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-xs text-red-300/90">{t("wave9.sampleClearance.declLoadFailed")}</p>
              <button
                type="button"
                onClick={() => void load()}
                className="text-xs font-semibold text-primary hover:underline"
                data-testid="btn-retry-declarations"
              >
                {t("wave9.sampleClearance.tryAgain")}
              </button>
            </div>
          ) : declarations.length === 0 ? (
            <p className="text-xs opacity-60">{t("wave9.sampleClearance.noSamples")}</p>
          ) : (
            <div className="space-y-2">
              {declarations.map((d) => (
                <div key={d.id} className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-semibold">“{d.sourceDescription}”</p>
                    <button aria-label={t("wave9.sampleClearance.removeDeclaration")}
                      type="button"
                      onClick={() => void remove(d.id)}
                      disabled={busy}
                      className="shrink-0 opacity-50 hover:opacity-100 transition-opacity"
                      title={t("wave9.sampleClearance.removeDeclaration")}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <FlagBlock d={d} isLight={isLight} />
                  {d.needsAcknowledgement && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void acknowledge(d.id)} className="rounded-xl">
                      {t("wave9.sampleClearance.readFlag")}
                    </Button>
                  )}
                  {d.riskAcknowledged && d.flag.level !== "none" && (
                    <p className="text-[11px] opacity-60">{t("wave9.sampleClearance.acknowledgedNote")}</p>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="space-y-2 border-t border-white/10 pt-3">
            <p className="text-xs font-bold uppercase tracking-wider opacity-70">{t("wave9.sampleClearance.declareHeading")}</p>
            <input aria-label={t("wave9.sampleClearance.sourceQuestion")}
              value={source}
              onChange={(e) => setSource(e.target.value)}
              placeholder={t("wave9.sampleClearance.sourceQuestion")}
              className={inputClass}
              maxLength={500}
            />
            <select aria-label={t("wave9.sampleClearance.useKindLabel")} value={useKind} onChange={(e) => setUseKind(e.target.value)} className={inputClass}>
              {USE_KIND_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{t(o.label)}</option>
              ))}
            </select>
            <select aria-label={t("wave9.sampleClearance.clearanceLabel")} value={clearanceStatus} onChange={(e) => setClearanceStatus(e.target.value)} className={inputClass}>
              {CLEARANCE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{t(o.label)}</option>
              ))}
            </select>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={recognizable} onChange={(e) => setRecognizable(e.target.checked)} />
              {t("wave9.sampleClearance.recognizableLabel")}
            </label>
            <Button size="sm" onClick={() => void declare()} disabled={busy || source.trim().length < 3} className="rounded-xl">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} {t("wave9.sampleClearance.declareButton")}
            </Button>
            {note && <p className={`text-xs ${note.ok ? "text-emerald-400" : "text-red-400"}`}>{note.text}</p>}
          </div>

          {flagged.length > 0 && (
            <div className="space-y-2 border-t border-white/10 pt-3">
              <p className="text-xs font-bold uppercase tracking-wider opacity-70">{t("wave9.sampleClearance.alternativesHeading")}</p>
              {offersBasis && <p className="text-[11px] opacity-60">{offersBasis}</p>}
              {offersLoadFailed ? (
                <div className="flex flex-wrap items-center gap-3">
                  <p className="text-xs text-red-300/90">{t("wave9.sampleClearance.offersLoadFailed")}</p>
                  <button
                    type="button"
                    onClick={() => void load()}
                    className="text-xs font-semibold text-primary hover:underline"
                    data-testid="btn-retry-offers"
                  >
                    {t("wave9.sampleClearance.tryAgain")}
                  </button>
                </div>
              ) : offers.length === 0 ? (
                <p className="text-xs opacity-60">{t("wave9.sampleClearance.noOffers")}</p>
              ) : (
                offers.map((o) => (
                  <div key={o.beatId} className={`rounded-xl border p-2.5 ${isLight ? "border-[#C9A84C]/30 bg-white/60" : "border-white/10 bg-black/40"}`}>
                    <p className="text-sm font-semibold">
                      {o.title} <span className="text-xs font-normal opacity-60">· {o.genre}{o.bpm ? ` · ${o.bpm} BPM` : ""}{o.musicalKey ? ` · ${o.musicalKey}` : ""}</span>
                    </p>
                    <p className="text-[11px] opacity-60">{o.matchBasis.join(" · ")}</p>
                    <p className="mt-0.5 text-[11px] opacity-60">{o.clearanceNote}</p>
                    <Link href={o.href} className="text-xs font-semibold text-primary hover:underline">{t("wave9.sampleClearance.hearIt")}</Link>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function SampleClearanceShipCheck({
  releaseId,
  songId,
  authFetch,
  isLight,
}: {
  releaseId: string;
  songId: string | null;
  authFetch: AuthFetch;
  isLight: boolean;
}) {
  const [state, setState] = useState<{ blocking: DeclarationWire[]; warnings: DeclarationWire[]; unavailable: boolean } | null>(null);
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await authFetch(`/api/sample-clearance/releases/${releaseId}/pre-ship`);
      if (!res.ok) return;
      const data = (await res.json()) as { blocking?: DeclarationWire[]; warnings?: DeclarationWire[]; checkUnavailable?: boolean };
      setState({ blocking: data.blocking ?? [], warnings: data.warnings ?? [], unavailable: Boolean(data.checkUnavailable) });
    } catch {
      /* the panel simply doesn't render until the check answers */
    }
  }, [authFetch, releaseId]);

  useEffect(() => {
    if (songId) void load();
  }, [songId, load]);

  if (!songId || !state) return null;
  if (state.blocking.length === 0 && state.warnings.length === 0 && !state.unavailable) {
    return (
      <p className="mt-3 flex items-center gap-2 text-xs opacity-70">
        <CheckCircle2 className="h-4 w-4 text-emerald-400" /> {t("wave9.sampleClearance.shipCheckClear")}
      </p>
    );
  }

  async function acknowledge(id: string) {
    setBusy(true);
    try {
      await authFetch(`/api/sample-clearance/declarations/${id}/acknowledge`, { method: "POST" });
      await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 space-y-2">
      <p className="text-xs font-bold uppercase tracking-wider opacity-70">{t("wave9.sampleClearance.shipCheckTitle")}</p>
      {state.unavailable && (
        <p className="text-xs opacity-60">{t("wave9.sampleClearance.shipCheckUnavailable")}</p>
      )}
      {state.blocking.map((d) => (
        <div key={d.id} className="space-y-1.5">
          <FlagBlock d={d} isLight={isLight} />
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void acknowledge(d.id)} className="rounded-xl">
            {t("wave9.sampleClearance.readFlag")}
          </Button>
        </div>
      ))}
      {state.warnings.map((d) => (
        <FlagBlock key={d.id} d={d} isLight={isLight} />
      ))}
      {state.blocking.length > 0 && (
        <p className="text-xs text-amber-400">{t("wave9.sampleClearance.shippingPauses")}</p>
      )}
    </div>
  );
}
