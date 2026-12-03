import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, FileSearch, Loader2, ShieldCheck } from "lucide-react";
import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { deskInputCls, useDeskAuthHeaders } from "@/components/world/native/CreateDeskLeaf";
import { parsePanelPayloadFor, type PanelPayload } from "@/lib/world/panel-payload";
import {
  CONTRACTS_ANALYZE_PATH,
  CONTRACT_ANALYSIS_COST_VB,
  CONTRACT_ANALYSIS_FEATURE,
  CONTRACT_DESK_STATION_ID,
  CONTRACT_TYPE_OPTIONS,
  MIN_CONTRACT_CHARS,
  analyzeReady,
  buildAnalyzeBody,
  contractRiskStrings,
  contractSeverityStrings,
  parseContractAnalysis,
  riskLevelLabel,
  severityLabel,
  type ContractAnalysisResult,
} from "@/lib/world/contract-analyzer";

/* The 2D page's own catalog keys (contracts.type.*, locales) —
   byte-identical to the seam's option labels; the seam table
   stays as the fallback behind this key-map. */
const CONTRACT_TYPE_LABEL_KEYS: Record<string, string> = {
  "record-deal": "contracts.type.record-deal",
  "brand-deal": "contracts.type.brand-deal",
  "sync-license": "contracts.type.sync-license",
  management: "contracts.type.management",
  publishing: "contracts.type.publishing",
  distribution: "contracts.type.distribution",
  other: "contracts.type.other",
};

/* ─── Contract Analyzer, in-world (stack1100 world parity) ─────────
   The deal-check from pages/contracts.tsx, docked at the Promote
   Desk where deals are chased: paste a record deal, brand deal,
   sync license or management agreement and get the risk score,
   red flags, key terms, negotiation tips and missing protections
   — on the page's own rail and terms (POST /api/contracts/
   analyze, 300 Bucs through the credit confirmation, charge-
   before-generate with the rail's auto-refund on failure).
   The framing law stands exactly as the page states it: this is
   an AI reading, not legal advice — the rail's disclaimer prints
   with every result. Members only; the desk around it pitches
   guests. The generator docked below hands its drafts up to this
   desk through the panel-payload channel (W2-09) — the form
   prefills in-world, in its own type family, ready to read. */

const goldBtn =
  "inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3.5 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50 disabled:hover:scale-100 bdv-touch-target";

export function ContractAnalyzer({
  isLight,
  panelPayload,
}: {
  isLight: boolean;
  /** The panel-swap payload addressed to this room (W2-09): the
   *  Contract Generator below hands its draft up through it.
   *  Optional — hosts without the channel mount the desk blank,
   *  exactly as a plain open always has. */
  panelPayload?: PanelPayload | null;
}) {
  const { t, i18n } = useTranslation();
  const authHeaders = useDeskAuthHeaders();
  const { confirmedFetch } = useConfirmedApi();
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  const [contractText, setContractText] = useState("");
  const [contractType, setContractType] = useState<string>("record-deal");
  const [context, setContext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outOfCredits, setOutOfCredits] = useState(false);
  const [result, setResult] = useState<ContractAnalysisResult | null>(null);

  const chars = contractText.trim().length;

  /* Panel payload (W2-09): the Contract Generator's "Analyze my
     draft" hands the draft UP to this desk through the World's
     open-station/payload channel — the generator sits directly
     below the analyzer in this same room, so the handoff is a
     payload addressed to this station, not a trip to the 2D
     page. Parsed defensively for THIS station only; applied
     whenever a NEW payload object arrives (the desk is already
     mounted when the handoff fires, so this is change-driven,
     not mount-only). A known type family rides along; an
     unknown one leaves the desk's own type untouched. Applying
     a draft clears any earlier reading — the form now holds a
     different contract — and scrolls the desk into view, since
     the walker is standing at the generator below it. */
  const rootRef = useRef<HTMLDivElement | null>(null);
  const appliedPayloadRef = useRef<PanelPayload | null>(null);
  useEffect(() => {
    if (!panelPayload || appliedPayloadRef.current === panelPayload) return;
    const payload = parsePanelPayloadFor(CONTRACT_DESK_STATION_ID, panelPayload);
    if (!payload || payload.kind !== "contract-draft") return;
    appliedPayloadRef.current = panelPayload;
    setContractText(payload.draft);
    if (CONTRACT_TYPE_OPTIONS.some((o) => o.key === payload.contractType)) {
      setContractType(payload.contractType);
    }
    setResult(null);
    setError(null);
    setOutOfCredits(false);
    rootRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [panelPayload]);

  async function analyze() {
    if (!analyzeReady(contractText, contractType) || busy) return;
    setBusy(true);
    setError(null);
    setOutOfCredits(false);
    setResult(null);
    try {
      const res = await confirmedFetch(CONTRACTS_ANALYZE_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        overrideCost: CONTRACT_ANALYSIS_COST_VB,
        overrideFeature: CONTRACT_ANALYSIS_FEATURE,
        body: JSON.stringify(buildAnalyzeBody(contractText, contractType, context)),
      });
      if (!res) return; // declined the confirmation — nothing charged
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.status === 402) {
        setOutOfCredits(true);
        return;
      }
      if (!res.ok) {
        setError(apiErrorMessage(data, t("worldTeamLegal.contractErrorStatus")));
        return;
      }
      const parsed = parseContractAnalysis(data);
      if (!parsed) {
        setError(t("worldTeamLegal.contractErrorShape"));
        return;
      }
      setResult(parsed);
    } catch (err) {
      setError(plainErrorText(err, t("worldTeamLegal.contractError")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div ref={rootRef} data-testid="world-contract-analyzer" className="space-y-3">
      <p className={`inline-flex items-center gap-2 text-xs font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
        <FileSearch className="h-4 w-4" /> {t("worldTeamLegal.contractTitle")}
      </p>
      <p className={`text-sm ${muted}`}>
        {t("worldTeamLegal.contractIntro", { cost: CONTRACT_ANALYSIS_COST_VB })}
      </p>

      <select
        className={deskInputCls(isLight)}
        value={contractType}
        onChange={(e) => setContractType(e.target.value)}
        aria-label={t("worldTeamLegal.contractTypeAria")}
      >
        {CONTRACT_TYPE_OPTIONS.map((opt) => (
          <option key={opt.key} value={opt.key}>
            {t(CONTRACT_TYPE_LABEL_KEYS[opt.key] ?? "contracts.type.other")}
          </option>
        ))}
      </select>
      <textarea
        className={deskInputCls(isLight)}
        placeholder={t("worldTeamLegal.contractTextPlaceholder")}
        rows={6}
        value={contractText}
        onChange={(e) => setContractText(e.target.value)}
        aria-label={t("worldTeamLegal.contractTextAria")}
      />
      <p className={`text-xs ${muted}`}>
        {t("worldTeamLegal.contractChars", { count: chars.toLocaleString(i18n.language) })}
        {chars < MIN_CONTRACT_CHARS
          ? t("worldTeamLegal.contractCharsShort", { min: MIN_CONTRACT_CHARS })
          : t("worldTeamLegal.contractCharsReady")}
      </p>
      <input
        className={deskInputCls(isLight)}
        placeholder={t("worldTeamLegal.contractContextPlaceholder")}
        value={context}
        onChange={(e) => setContext(e.target.value)}
        aria-label={t("worldTeamLegal.contractContextAria")}
      />

      {outOfCredits ? (
        <p className={`text-xs font-semibold ${strong}`}>
          {t("worldTeamLegal.contractOutOfCredits", { cost: CONTRACT_ANALYSIS_COST_VB })}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className={`text-xs ${isLight ? "text-[#8a2f1b]" : "text-red-300"}`}>{error}</p>
      ) : null}

      <button
        type="button"
        data-testid="world-contract-analyze"
        className={goldBtn}
        disabled={!analyzeReady(contractText, contractType) || busy}
        onClick={() => void analyze()}
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSearch className="h-3.5 w-3.5" />}
        {t("worldTeamLegal.contractButton", { cost: CONTRACT_ANALYSIS_COST_VB })}
      </button>

      {result ? (
        <div
          data-testid="world-contract-result"
          className={`space-y-2 rounded-xl border p-3 ${
            isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-white/5"
          }`}
        >
          <p className={`inline-flex items-center gap-2 text-base font-black ${strong}`}>
            <ShieldCheck className="h-4 w-4 text-[#d4af37]" />
            {t("worldTeamLegal.contractRiskLine", {
              score: result.analysis.riskScore,
              level: riskLevelLabel(result.analysis.riskLevel, contractRiskStrings(t)),
            })}
          </p>
          <p className={`text-sm ${strong}`}>{result.analysis.summary}</p>

          {result.analysis.redFlags.length > 0 ? (
            <div className="space-y-1.5">
              <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>{t("worldTeamLegal.contractRedFlags")}</p>
              {result.analysis.redFlags.map((f, i) => (
                <div key={i} className={`rounded-lg border px-2.5 py-2 ${isLight ? "border-[#C9A84C]/30" : "border-white/10"}`}>
                  <p className={`inline-flex items-center gap-1.5 text-xs font-bold ${strong}`}>
                    <AlertTriangle className="h-3.5 w-3.5 text-[#d4af37]" />
                    {f.title} · {severityLabel(f.severity, contractSeverityStrings(t))}
                  </p>
                  <p className={`mt-0.5 text-xs ${muted}`}>{f.explanation}</p>
                  {f.clause ? <p className={`mt-0.5 text-xs italic ${muted}`}>“{f.clause}”</p> : null}
                </div>
              ))}
            </div>
          ) : null}

          {result.analysis.keyTerms.length > 0 ? (
            <div className="space-y-1">
              <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>{t("worldTeamLegal.contractKeyTerms")}</p>
              {result.analysis.keyTerms.map((term, i) => (
                <p key={i} className={`text-xs ${muted}`}>
                  <span className={`font-bold ${strong}`}>{term.term}:</span> {term.value} ({term.assessment})
                </p>
              ))}
            </div>
          ) : null}

          {result.analysis.negotiationTips.length > 0 ? (
            <div className="space-y-1">
              <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>{t("worldTeamLegal.contractNegotiate")}</p>
              {result.analysis.negotiationTips.map((tip, i) => (
                <p key={i} className={`text-xs ${muted}`}>
                  · {tip}
                </p>
              ))}
            </div>
          ) : null}

          {result.analysis.missingProtections.length > 0 ? (
            <div className="space-y-1">
              <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>{t("worldTeamLegal.contractMissing")}</p>
              {result.analysis.missingProtections.map((m, i) => (
                <p key={i} className={`text-xs ${muted}`}>
                  · {m}
                </p>
              ))}
            </div>
          ) : null}

          {result.analysis.favorableTerms.length > 0 ? (
            <div className="space-y-1">
              <p className={`text-xs font-black uppercase tracking-[0.12em] ${muted}`}>{t("worldTeamLegal.contractFavorable")}</p>
              {result.analysis.favorableTerms.map((f, i) => (
                <p key={i} className={`text-xs ${muted}`}>
                  · {f}
                </p>
              ))}
            </div>
          ) : null}

          {result.disclaimer ? <p className={`text-xs italic ${muted}`}>{result.disclaimer}</p> : null}
          <p className={`text-xs ${muted}`}>
            {t("worldTeamLegal.contractAdviceTail")}
          </p>
        </div>
      ) : null}
    </div>
  );
}
