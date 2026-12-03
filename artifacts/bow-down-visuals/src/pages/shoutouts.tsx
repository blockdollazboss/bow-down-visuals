import { apiErrorMessage, plainErrorText } from "../lib/api-error";
import { uploadClipDirect } from "../lib/clip-upload";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { usePageTitle } from "@/hooks/use-page-title";
import { useEffect, useRef, useState } from "react";
import {
  Video, Loader2, Sparkles, Settings2, Inbox, BarChart3, CheckCircle2,
  X, Clock, BadgeDollarSign, AlertTriangle, Megaphone, Send, Wand2, Upload,
  RotateCcw,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useConfirmedApi } from "@/hooks/use-confirmed-api";
import { OutOfCredits } from "@/components/OutOfCredits";
import { EmbeddedSessionCheckout, hasStripePublishableKey } from "@/components/checkout/EmbeddedCheckout";
import { useTranslation } from "react-i18next";
import { SectionBoundary } from "@/components/SectionBoundary";
import { useStripeMode } from "@/hooks/use-stripe-mode";
import { shouldShowTestModeNote } from "@/lib/stripe-mode";

/* ─── Fan Shoutouts ─────────────────────────────────────────────────────────
   Creators sell personalized video shoutouts to fans.
   Honesty contract: setup + request tracking are real, and payments
   are real too — a priced request is paid through secure checkout on
   this page (test mode until launch), settles exactly once, and only
   a confirmed payment is ever reported as paid. The UI says so
   plainly everywhere. */

interface Creator {
  id: string;
  displayName: string;
  priceDollars: number;
  turnaroundDays: number;
  guidelines: string;
}

interface Settings {
  id: string;
  displayName: string;
  priceDollars: number;
  priceCents: number;
  turnaroundDays: number;
  guidelines: string;
  accepting: boolean;
}

interface ShoutoutRequest {
  id: string;
  fanName: string;
  fanEmail: string;
  occasion: string;
  message: string;
  status: string;
  priceDollars: number;
  priceCents: number;
  deliveryUrl: string;
  createdAt: string;
  deliveredAt: string | null;
}

interface Revenue {
  total: number;
  pendingPayment: number;
  accepted: number;
  inProgress: number;
  delivered: number;
  declined: number;
  grossDollars: number;
  netDollars: number;
  platformFeePct: number;
}

const STATUS_LABEL_KEYS: Record<string, string> = {
  pending_payment: "shoutouts.statusAwaitingPayment",
  accepted: "shoutouts.statusAccepted",
  in_progress: "shoutouts.statusRecording",
  delivered: "shoutouts.statusDelivered",
  declined: "shoutouts.statusDeclined",
};

const STATUS_CLASS: Record<string, string> = {
  pending_payment: "text-amber-300 border-amber-500/40 bg-amber-500/10",
  accepted: "text-sky-300 border-sky-500/40 bg-sky-500/10",
  in_progress: "text-violet-300 border-violet-500/40 bg-violet-500/10",
  delivered: "text-emerald-300 border-emerald-500/40 bg-emerald-500/10",
  declined: "text-white/50 border-white/15 bg-white/5",
};

const OCCASIONS = ["Birthday", "Anniversary", "Graduation", "Hype-up / motivation", "Wedding", "New baby", "Just because"];

function money(d: number): string {
  return `$${d.toFixed(2)}`;
}

const inputCls = "w-full bg-black border border-white/10 rounded-lg px-3 py-2 text-sm text-white placeholder:text-white/50 focus:border-yellow-500/50 focus:outline-none";
const labelCls = "block text-xs font-semibold text-white/50 uppercase tracking-wide mb-1.5";

export default function Shoutouts() {
  /* W3 A-02: the paymentsNotice banner ("Payments are live (test
     mode) — …") rides the server-reported mode (W2-34 pattern:
     useStripeMode → GET /api/payments/config). Only a
     server-reported LIVE mode hides it; test mode — and any
     unknown/unreachable answer — keeps it (fail-safe). */
  const showTestModeNote = shouldShowTestModeNote(useStripeMode());
  usePageTitle("Shoutouts", "Sell personalized video shoutouts to fans — set your price and manage requests in one place.");
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  const { user, getAccessToken } = useAuth();
  const { confirmedFetch } = useConfirmedApi();
  const [tab, setTab] = useState<"request" | "creator">("request");

  /* ── Fan side ── */
  const [creators, setCreators] = useState<Creator[]>([]);
  const [creatorsLoading, setCreatorsLoading] = useState(true);
  /* Creator-browse load failures are NOT "no creators yet" — they get
     their own error state with a retry, scoped to the browse list.
     creatorsLoadedRef guards the gate: once creators have loaded
     successfully, a later failed reload (e.g. the refresh after saving
     settings) must NOT blank the creators already on screen. */
  const [creatorsLoadError, setCreatorsLoadError] = useState(false);
  const creatorsLoadedRef = useRef(false);
  const [selected, setSelected] = useState<Creator | null>(null);
  const [fanName, setFanName] = useState("");
  const [fanEmail, setFanEmail] = useState("");
  const [occasion, setOccasion] = useState(OCCASIONS[0]!);
  const [customOccasion, setCustomOccasion] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  /* Embedded checkout: a priced request's payment form mounts here
     instead of sending the fan off-site. */
  const [paySecret, setPaySecret] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState("");
  const [outOfCredits, setOutOfCredits] = useState(false);

  /* ── Creator side ── */
  const [settings, setSettings] = useState<Settings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [price, setPrice] = useState("25");
  const [turnaround, setTurnaround] = useState("7");
  const [guidelines, setGuidelines] = useState("");
  const [accepting, setAccepting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [requests, setRequests] = useState<ShoutoutRequest[]>([]);
  const [reqLoading, setReqLoading] = useState(false);
  /* Creator-tab load failures are NOT empty requests / zero revenue —
     each source (settings / requests / revenue) carries its own error
     state with a retry in its own panel (see the section loaders
     below). creatorLoadError + creatorLoadedRef remain only for the
     TOTAL failure: all three sources down before anything ever
     loaded. Once the tab has loaded successfully, a later failed
     reload (status-filter change, the refresh after responding to a
     request) must NOT blank the data already on screen. */
  const [creatorLoadError, setCreatorLoadError] = useState(false);
  const creatorLoadedRef = useRef(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [revenue, setRevenue] = useState<Revenue | null>(null);
  const [deliveryUrls, setDeliveryUrls] = useState<Record<string, string>>({});
  const [acting, setActing] = useState("");
  const [uploading, setUploading] = useState<Record<string, boolean>>({});
  const [uploadError, setUploadError] = useState<Record<string, string>>({});

  async function fetchCreators() {
    setCreatorsLoading(true);
    setCreatorsLoadError(false);
    try {
      const res = await fetch("/api/shoutouts/creators");
      if (!res.ok) throw new Error("load failed");
      const j = await res.json();
      setCreators(j.creators ?? []);
      creatorsLoadedRef.current = true;
    } catch {
      if (!creatorsLoadedRef.current) setCreatorsLoadError(true);
    } finally {
      setCreatorsLoading(false);
    }
  }

  /* Per-source creator-tab states (dashboard pattern): settings,
     requests and revenue settle independently — one failing shows its
     own error in its own panel while the others render. A source that
     has loaded once keeps its data on a later failed reload (the
     per-source loaded refs guard that, like creatorLoadedRef did for
     the whole tab). creatorLoadError — the full-tab card — is now
     reserved for all three failing before anything ever loaded. */
  const [settingsError, setSettingsError] = useState(false);
  const [requestsError, setRequestsError] = useState(false);
  const [revenueError, setRevenueError] = useState(false);
  const settingsLoadedRef = useRef(false);
  const requestsLoadedRef = useRef(false);
  const revenueLoadedRef = useRef(false);

  async function fetchSettingsSection(): Promise<boolean> {
    try {
      const sRes = await fetch("/api/shoutouts/settings");
      if (!sRes.ok) throw new Error("load failed");
      const s = await sRes.json();
      setSettings(s.settings ?? null);
      if (s.settings) {
        setDisplayName(s.settings.displayName);
        setPrice(String(s.settings.priceDollars));
        setTurnaround(String(s.settings.turnaroundDays));
        setGuidelines(s.settings.guidelines);
        setAccepting(s.settings.accepting);
      }
      settingsLoadedRef.current = true;
      setSettingsError(false);
      return true;
    } catch {
      if (!settingsLoadedRef.current) setSettingsError(true);
      return false;
    }
  }

  async function fetchRequestsSection(): Promise<boolean> {
    try {
      const rRes = await fetch(`/api/shoutouts/requests${statusFilter ? `?status=${statusFilter}` : ""}`);
      if (!rRes.ok) throw new Error("load failed");
      const r = await rRes.json();
      setRequests(r.requests ?? []);
      requestsLoadedRef.current = true;
      setRequestsError(false);
      return true;
    } catch {
      if (!requestsLoadedRef.current) setRequestsError(true);
      return false;
    }
  }

  async function fetchRevenueSection(): Promise<boolean> {
    try {
      const vRes = await fetch("/api/shoutouts/revenue");
      if (!vRes.ok) throw new Error("load failed");
      const v = await vRes.json();
      setRevenue(v);
      revenueLoadedRef.current = true;
      setRevenueError(false);
      return true;
    } catch {
      if (!revenueLoadedRef.current) setRevenueError(true);
      return false;
    }
  }

  async function fetchCreatorData() {
    if (!user) return;
    setSettingsLoading(true);
    setReqLoading(true);
    setCreatorLoadError(false);
    const [sOk, rOk, vOk] = await Promise.all([
      fetchSettingsSection(),
      fetchRequestsSection(),
      fetchRevenueSection(),
    ]);
    if (sOk || rOk || vOk) creatorLoadedRef.current = true;
    if (!sOk && !rOk && !vOk && !creatorLoadedRef.current) setCreatorLoadError(true);
    setSettingsLoading(false);
    setReqLoading(false);
  }

  useEffect(() => { fetchCreators(); }, []);
  useEffect(() => { if (tab === "creator") fetchCreatorData(); }, [tab, statusFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Back from Checkout (0142): verify the payment once; a paid session
     flips the request to accepted server-side. */
  const [paidConfirmed, setPaidConfirmed] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const requestId = params.get("request");
    const sessionId = params.get("session_id");
    if (!requestId || !sessionId) return;
    void (async () => {
      try {
        const res = await fetch(`/api/shoutouts/requests/${requestId}/checkout/verify`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId }),
        });
        const j = await res.json().catch(() => null);
        if (res.ok && j?.paid) setPaidConfirmed(true);
      } catch {
        /* the creator still sees the request; payment state re-verifies on any later visit */
      }
    })();
  }, []);

  async function submitRequest() {
    if (!selected) return;
    setError("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/shoutouts/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          creatorId: selected.id,
          fanName,
          fanEmail,
          occasion: occasion === "Custom…" ? customOccasion : occasion,
          message,
        }),
      });
      const j = await res.json();
      if (!res.ok) {
        setError(apiErrorMessage(j, t("shoutouts.errorSubmitFailed")));
        return;
      }
      /* Priced requests go straight to checkout (0142): the fan pays
         now and the request lands as accepted on return. Embedded
         first (owner law 2026-10-26: never leave the site): when this
         device can mount the payment form, the server answers a
         clientSecret and the fan pays right here; the hosted page is
         only the fallback. If checkout can't start (payments
         unconfigured), the request still stands — the panel below
         explains the manual path. */
      if (j.paymentsLive && j.request?.id && (j.request?.priceCents ?? 0) > 0) {
        try {
          const co = await fetch(`/api/shoutouts/requests/${j.request.id}/checkout`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ uiMode: hasStripePublishableKey() ? "embedded" : undefined }),
          });
          const coJson = await co.json().catch(() => null);
          if (co.ok && typeof coJson?.clientSecret === "string" && coJson.clientSecret) {
            setPaySecret(coJson.clientSecret as string);
            return;
          }
          if (co.ok && coJson?.checkoutUrl) {
            window.location.href = coJson.checkoutUrl as string;
            return;
          }
        } catch {
          /* fall through to the recorded panel */
        }
      }
      setSubmitted(true);
    } catch {
      setError(t("shoutouts.errorNetwork"));
    } finally {
      setSubmitting(false);
    }
  }

  async function polishMessage() {
    if (!user) {
      setAiError(t("shoutouts.errorSignInAi"));
      return;
    }
    setAiError("");
    setAiBusy(true);
    try {
      /* A4-13: paid call (100 VB, flat registry rail) — rides the
         CreditConfirm dialog via confirmedFetch. */
      const res = await confirmedFetch("/api/shoutouts/ai-message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          occasion: occasion === "Custom…" ? customOccasion : occasion,
          notes: message,
          creatorName: selected?.displayName ?? "",
        }),
      });
      if (!res) return; // user cancelled the credit confirmation
      const j = await res.json();
      if (res.status === 402) {
        setOutOfCredits(true);
        return;
      }
      if (!res.ok) {
        setAiError(apiErrorMessage(j, t("shoutouts.errorPolishFailed")));
        return;
      }
      setMessage(j.message);
    } catch {
      setAiError(t("shoutouts.errorNetwork"));
    } finally {
      setAiBusy(false);
    }
  }

  async function saveSettings() {
    setSaving(true);
    try {
      const res = await fetch("/api/shoutouts/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName,
          priceDollars: Math.max(0, Math.min(999.99, Number(price) || 0)),
          turnaroundDays: Math.max(1, Math.min(90, parseInt(turnaround) || 7)),
          guidelines,
          accepting,
        }),
      });
      const j = await res.json();
      if (res.ok) {
        setSettings(j.settings);
        fetchCreators();
      }
    } finally {
      setSaving(false);
    }
  }

  async function updateRequest(id: string, status: string) {
    setActing(id + status);
    try {
      const res = await fetch(`/api/shoutouts/requests/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, deliveryUrl: deliveryUrls[id] ?? "" }),
      });
      if (res.ok) fetchCreatorData();
    } finally {
      setActing("");
    }
  }

  /* Upload the finished shoutout video through the backend into the
     self-healing generated-clips bucket (free — no credits). The backend
     persists the stable storage ref and re-signs it on read, so the
     creator's dashboard always plays. After a successful upload the URL is
     attached; if the request is already in progress it's marked delivered
     in the same step. */
  async function uploadDeliveryVideo(id: string, currentStatus: string, file: File) {
    if (file.size > 80 * 1024 * 1024) {
      setUploadError((e) => ({ ...e, [id]: t("shoutouts.errorUploadTooLarge", { defaultValue: "That video is over 80 MB — trim it or pick a smaller file." }) }));
      return;
    }
    setUploading((u) => ({ ...u, [id]: true }));
    setUploadError((e) => ({ ...e, [id]: "" }));
    try {
      const token = await getAccessToken();
      if (!token) throw new Error(t("shoutouts.errorUploadSignIn"));
      const upData = await uploadClipDirect(file, token);
      const stored = upData.ref;
      const res = await fetch(`/api/shoutouts/requests/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: currentStatus === "in_progress" ? "delivered" : currentStatus,
          deliveryUrl: stored,
        }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(apiErrorMessage(j, `Could not attach the video (${res.status})`));
      }
      setDeliveryUrls((d) => ({ ...d, [id]: "" }));
      fetchCreatorData();
    } catch (err) {
      setUploadError((e) => ({ ...e, [id]: plainErrorText(err, t("shoutouts.errorUploadFailed")) }));
    } finally {
      setUploading((u) => ({ ...u, [id]: false }));
    }
  }

  const tabs = [
    { key: "request" as const, labelKey: "shoutouts.tabRequest", icon: Megaphone },
    { key: "creator" as const, labelKey: "shoutouts.tabCreator", icon: Settings2 },
  ];

  /* One creator source's failure note, rendered inside its own panel. */
  const sectionErrorNote = (retry: () => void) => (
    <div className="rounded-xl border border-red-500/30 bg-red-500/[0.06] px-4 py-3 text-sm text-red-200">
      Couldn't load this section.
      <button
        type="button"
        onClick={retry}
        className="ml-3 inline-flex items-center gap-1.5 font-bold text-red-100 hover:text-white"
      >
        <RotateCcw className="h-3.5 w-3.5" /> Try again
      </button>
    </div>
  );

  return (
    <div className={`min-h-screen ${isLight ? "text-[#2A1E07]" : "bg-black text-white"}`}>
      <main className="max-w-6xl mx-auto px-5 md:px-8 py-10">
        <div className="flex items-center gap-3 mb-2">
          <Video className="w-7 h-7 text-[#C9A84C]" />
          <h1 className="text-3xl md:text-4xl font-black tracking-tight">{t("shoutouts.pageTitle")}</h1>
        </div>
        <p className="text-white/50 mb-3 max-w-2xl">
          {t("shoutouts.pageDescription")}
        </p>
        {showTestModeNote && (
        <SectionBoundary name="shoutouts-payments-notice">
          <div className="flex items-start gap-2 mb-8 p-3 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] text-sm text-amber-200/90">
            <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
            <span>{t("shoutouts.paymentsNotice")}</span>
          </div>
        </SectionBoundary>
        )}

        <div className="flex gap-2 mb-8">
          {tabs.map((tb) => (
            <button key={tb.key} onClick={() => setTab(tb.key)}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold border transition-colors ${
                tab === tb.key
                  ? "bg-[#C9A84C]/15 border-yellow-500/40 text-yellow-200"
                  : "border-white/10 text-white/50 hover:text-white hover:border-white/20"
              }`}>
              <tb.icon className="w-4 h-4" /> {t(tb.labelKey)}
            </button>
          ))}
        </div>

        {tab === "request" && (
          <SectionBoundary key="request" name="shoutouts-tab-request">
            {paidConfirmed && (
              <SectionBoundary name="shoutouts-paid-confirmed">
                <div className="max-w-xl mx-auto text-center py-10 mb-6 rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.05] p-8">
                  <CheckCircle2 className="w-12 h-12 mx-auto mb-4 text-emerald-400" />
                  <h2 className="text-xl font-bold mb-2">{t("shoutouts.paidTitle")}</h2>
                  <p className="text-white/50 text-sm">{t("shoutouts.paidDesc")}</p>
                </div>
              </SectionBoundary>
            )}
            {creatorsLoading ? (
              <div className="flex justify-center py-16"><Loader2 className="w-8 h-8 animate-spin text-[#C9A84C]" /></div>
            ) : creatorsLoadError ? (
              <div className={`rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
                <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
                <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>Couldn't load creators.</p>
                <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
                  Something went wrong on our end — the creators are out there, this page just couldn't reach them.
                </p>
                <button
                  type="button"
                  onClick={() => fetchCreators()}
                  className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
                >
                  <RotateCcw className="h-4 w-4" /> Try again
                </button>
              </div>
            ) : creators.length === 0 ? (
              <div className="text-center py-16 text-white/50">
                <Megaphone className="w-10 h-10 mx-auto mb-3 opacity-40" />
                {t("shoutouts.noCreators")}
              </div>
            ) : !selected ? (
              <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-4">
                {creators.map((c) => (
                  <SectionBoundary key={c.id} name="shoutouts-creator-card" variant="compact">
                  <button onClick={() => { setSelected(c); setSubmitted(false); setError(""); }}
                    className={`text-left rounded-2xl border p-5 hover:border-yellow-500/40 transition-colors ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                    <h3 className="font-bold text-lg">{c.displayName}</h3>
                    <p className="text-[#E3C566] font-bold mt-1">{money(c.priceDollars)} <span className="text-white/50 text-xs font-normal">{t("shoutouts.perShoutout")}</span></p>
                    <p className="text-xs text-white/50 mt-1 flex items-center gap-1"><Clock className="w-3 h-3" /> {t("shoutouts.turnaroundDays", { days: c.turnaroundDays })}</p>
                    {c.guidelines && <p className="text-xs text-white/50 mt-2 line-clamp-2">{c.guidelines}</p>}
                    <span className="inline-flex items-center gap-1 mt-3 text-sm text-[#E3C566] font-semibold">{t("shoutouts.requestButton")} <Send className="w-3.5 h-3.5" /></span>
                  </button>
                  </SectionBoundary>
                ))}
              </div>
            ) : paySecret ? (
              <SectionBoundary name="shoutouts-checkout">
              <div className="max-w-xl mx-auto rounded-2xl border border-[#C9A84C]/40 bg-[#14100a] p-6" data-testid="shoutouts-embedded-checkout">
                <h2 className="text-xl font-bold mb-2">Your request is in — finish paying right here</h2>
                <p className="text-white/50 text-sm mb-4">
                  {selected.displayName} gets your shoutout request the moment this payment lands — it confirms on this page, no new tab, no leaving the site. If you close this form instead, the request stays saved as unpaid and the creator can still arrange it with you.
                </p>
                <EmbeddedSessionCheckout clientSecret={paySecret} />
                <button onClick={() => { setPaySecret(null); setSelected(null); setFanName(""); setFanEmail(""); setMessage(""); }}
                  className="mt-4 px-5 py-2 rounded-lg border border-white/15 text-sm hover:border-yellow-500/40">
                  {t("shoutouts.requestAnother")}
                </button>
              </div>
              </SectionBoundary>
            ) : submitted ? (
              <SectionBoundary name="shoutouts-submitted">
              <div className="max-w-xl mx-auto text-center py-12 rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.05] p-8">
                <CheckCircle2 className="w-12 h-12 mx-auto mb-4 text-emerald-400" />
                <h2 className="text-xl font-bold mb-2">{t("shoutouts.requestSentTitle", { name: selected.displayName })}</h2>
                <p className="text-white/50 text-sm mb-6">
                  {t("shoutouts.requestSentDesc", { price: money(selected.priceDollars) })}
                </p>
                <button onClick={() => { setSelected(null); setFanName(""); setFanEmail(""); setMessage(""); }}
                  className="px-5 py-2 rounded-lg border border-white/15 text-sm hover:border-yellow-500/40">
                  {t("shoutouts.requestAnother")}
                </button>
              </div>
              </SectionBoundary>
            ) : (
              <SectionBoundary name="shoutouts-request-form">
              <div className={`max-w-xl mx-auto rounded-2xl border p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                <button onClick={() => setSelected(null)} className="text-xs text-white/50 hover:text-white mb-4">{t("shoutouts.allCreators")}</button>
                <h2 className="text-xl font-bold mb-1">{t("shoutouts.shoutoutFrom", { name: selected.displayName })}</h2>
                <p className="text-sm text-white/50 mb-6">{t("shoutouts.priceTurnaround", { price: money(selected.priceDollars), days: selected.turnaroundDays })}</p>
                {selected.guidelines && (
                  <div className={`mb-5 p-3 rounded-xl border text-xs text-white/60 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
                    <span className="font-semibold text-white/80">{t("shoutouts.creatorGuidelines")} </span>{selected.guidelines}
                  </div>
                )}
                <div className="space-y-4">
                  <div>
                    <label className={labelCls}>{t("shoutouts.yourNameLabel")}</label>
                    <input aria-label={t("shoutouts.yourNameLabel")} value={fanName} onChange={(e) => setFanName(e.target.value)} placeholder={t("shoutouts.yourNamePlaceholder")} className={inputCls} />
                  </div>
                  <div>
                    <label className={labelCls}>{t("shoutouts.emailLabel")}</label>
                    <input aria-label={t("shoutouts.emailLabel")} value={fanEmail} onChange={(e) => setFanEmail(e.target.value)} placeholder={t("shoutouts.emailPlaceholder")} className={inputCls} />
                  </div>
                  <div>
                    <label className={labelCls}>{t("shoutouts.occasionLabel")}</label>
                    <select aria-label={t("shoutouts.occasionLabel")} value={occasion} onChange={(e) => setOccasion(e.target.value)} className={`${inputCls} bg-black`}>
                      {OCCASIONS.map((o) => <option key={o}>{o}</option>)}
                      <option>Custom…</option>
                    </select>
                    {occasion === "Custom…" && (
                      <input aria-label={t("shoutouts.customOccasionPlaceholder")} value={customOccasion} onChange={(e) => setCustomOccasion(e.target.value)} placeholder={t("shoutouts.customOccasionPlaceholder")} className={`${inputCls} mt-2`} />
                    )}
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className={`${labelCls} !mb-0`}>{t("shoutouts.messageLabel")}</label>
                      <button onClick={polishMessage} disabled={aiBusy}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E3C566] border border-yellow-500/30 rounded-lg px-2.5 py-1 hover:bg-[#C9A84C]/10 disabled:opacity-50">
                        {aiBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Wand2 className="w-3 h-3" />}
                        {t("shoutouts.aiPolishButton")}
                      </button>
                    </div>
                    <textarea aria-label={t("shoutouts.messageLabel")} value={message} onChange={(e) => setMessage(e.target.value)} rows={4}
                      placeholder={t("shoutouts.messagePlaceholder")}
                      className={inputCls} />
                    {aiError && <p className="text-xs text-red-400 mt-1">{aiError}</p>}
                    {outOfCredits && <div className="mt-2"><OutOfCredits /></div>}
                  </div>
                  {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
                  <button onClick={submitRequest} disabled={submitting || !fanName.trim() || !message.trim()}
                    className={`w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl font-bold disabled:cursor-not-allowed ${(!fanName.trim() || !message.trim()) && !submitting ? (isLight ? "border border-[#C9A84C]/60 bg-[#EFE3C2] text-[#7A5A12] shadow-none" : "border border-primary/30 bg-primary/20 text-primary/70 shadow-none") : "bg-[#C9A84C] text-black hover:bg-[#DDBB62]"}`}>
                    {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    {t("shoutouts.submitRequestButton", { price: money(selected.priceDollars) })}
                  </button>
                  <p className="text-[11px] text-white/50 text-center">{t("shoutouts.noChargeNote")}</p>
                </div>
              </div>
              </SectionBoundary>
            )}
          </SectionBoundary>
        )}

        {tab === "creator" && (
          <SectionBoundary key="creator" name="shoutouts-tab-creator">
            {!user ? (
              <div className="text-center py-16 text-white/50">
                <Settings2 className="w-10 h-10 mx-auto mb-3 opacity-40" />
                {t("shoutouts.creatorSignInPrompt")}
              </div>
            ) : settingsLoading ? (
              <div className="flex justify-center py-16"><Loader2 className="w-8 h-8 animate-spin text-[#C9A84C]" /></div>
            ) : creatorLoadError ? (
              <div className={`rounded-2xl border p-10 text-center ${isLight ? "border-[#C9A84C]/50 bg-[#F7ECD2]" : "border-primary/25 bg-zinc-950"}`}>
                <AlertTriangle className="mx-auto h-10 w-10 text-primary" />
                <p className={`mt-3 font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>Couldn't load your creator tab.</p>
                <p className={`mt-1 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
                  Something went wrong on our end — your settings, requests and revenue are safe, this page just couldn't load them.
                </p>
                <button
                  type="button"
                  onClick={() => fetchCreatorData()}
                  className="mt-4 inline-flex items-center gap-2 rounded-full bg-primary px-6 py-2.5 font-bold text-black hover:brightness-110"
                >
                  <RotateCcw className="h-4 w-4" /> Try again
                </button>
              </div>
            ) : (
              <div className="grid lg:grid-cols-3 gap-6">
                <SectionBoundary name="shoutouts-settings">
                <div className={`rounded-2xl border p-5 h-fit ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                  <h2 className="font-bold mb-4 flex items-center gap-2"><Settings2 className="w-4 h-4 text-[#C9A84C]" /> {t("shoutouts.yourShoutoutPage")}</h2>
                  {settingsError ? sectionErrorNote(() => void fetchSettingsSection()) : (
                  <div className="space-y-4">
                    <div>
                      <label className={labelCls}>{t("shoutouts.displayNameLabel")}</label>
                      <input aria-label={t("shoutouts.displayNameLabel")} value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={t("shoutouts.displayNamePlaceholder")} className={inputCls} />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className={labelCls}>{t("shoutouts.priceLabel")}</label>
                        <input aria-label={t("shoutouts.priceLabel")} value={price} onChange={(e) => setPrice(e.target.value)} type="number" min="0" max="999.99" step="0.01" className={inputCls} />
                      </div>
                      <div>
                        <label className={labelCls}>{t("shoutouts.turnaroundLabel")}</label>
                        <input aria-label={t("shoutouts.turnaroundLabel")} value={turnaround} onChange={(e) => setTurnaround(e.target.value)} type="number" min="1" max="90" className={inputCls} />
                      </div>
                    </div>
                    <div>
                      <label className={labelCls}>{t("shoutouts.guidelinesLabel")}</label>
                      <textarea aria-label={t("shoutouts.guidelinesLabel")} value={guidelines} onChange={(e) => setGuidelines(e.target.value)} rows={3}
                        placeholder={t("shoutouts.guidelinesPlaceholder")} className={inputCls} />
                    </div>
                    <label className="flex items-center gap-2 text-sm cursor-pointer">
                      <input type="checkbox" checked={accepting} onChange={(e) => setAccepting(e.target.checked)}
                        className="w-4 h-4 accent-yellow-500" />
                      <span className="text-white/70">{t("shoutouts.acceptingLabel")}</span>
                    </label>
                    <button onClick={saveSettings} disabled={saving || !displayName.trim()}
                      className={`w-full px-5 py-2.5 rounded-xl font-bold disabled:cursor-not-allowed ${!displayName.trim() && !saving ? (isLight ? "border border-[#C9A84C]/60 bg-[#EFE3C2] text-[#7A5A12] shadow-none" : "border border-primary/30 bg-primary/20 text-primary/70 shadow-none") : "bg-[#C9A84C] text-black hover:bg-[#DDBB62]"}`}>
                      {saving ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : t("shoutouts.saveButton")}
                    </button>
                    <p className="text-[11px] text-white/50">{t("shoutouts.setupFeeNote", { fee: revenue?.platformFeePct ?? 5 })}</p>
                  </div>
                  )}
                </div>
                </SectionBoundary>

                <div className="lg:col-span-2 space-y-6">
                  <SectionBoundary name="shoutouts-revenue">
                  <div className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                    <h2 className="font-bold mb-4 flex items-center gap-2"><BarChart3 className="w-4 h-4 text-[#C9A84C]" /> {t("shoutouts.revenueTitle")}</h2>
                    {revenueError ? sectionErrorNote(() => void fetchRevenueSection()) : revenue ? (
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                        {[
                          { labelKey: "shoutouts.statRequests", value: String(revenue.total), icon: Inbox },
                          { labelKey: "shoutouts.statDelivered", value: String(revenue.delivered), icon: CheckCircle2 },
                          { labelKey: "shoutouts.statGross", value: money(revenue.grossDollars), icon: BadgeDollarSign },
                          { labelKey: "shoutouts.statYouKeep", value: money(revenue.netDollars), icon: Sparkles },
                        ].map((st) => (
                          <div key={st.labelKey} className={`rounded-xl border p-3 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
                            <st.icon className="w-4 h-4 text-[#C9A84C] mb-1" />
                            <p className="text-xl font-black">{st.value}</p>
                            <p className="text-[11px] text-white/50">{t(st.labelKey)}</p>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-sm text-white/50">{t("shoutouts.noDataYet")}</p>
                    )}
                    <p className="text-[11px] text-white/50 mt-3">{t("shoutouts.revenueDisclaimer")}</p>
                  </div>
                  </SectionBoundary>

                  <SectionBoundary name="shoutouts-requests">
                  <div className={`rounded-2xl border p-5 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                    <div className="flex items-center justify-between mb-4">
                      <h2 className="font-bold flex items-center gap-2"><Inbox className="w-4 h-4 text-[#C9A84C]" /> {t("shoutouts.incomingRequests")}</h2>
                      <select aria-label="Filter by status" value={statusFilter} onChange={(e) => { setStatusFilter(e.target.value); }}
                        className="bg-black border border-white/10 rounded-lg px-3 py-1.5 text-sm text-white/80">
                        <option value="">{t("shoutouts.allStatuses")}</option>
                        {Object.entries(STATUS_LABEL_KEYS).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
                      </select>
                    </div>
                    {reqLoading ? (
                      <div className="flex justify-center py-8"><Loader2 className="w-6 h-6 animate-spin text-[#C9A84C]" /></div>
                    ) : requestsError ? sectionErrorNote(() => void fetchRequestsSection()) : requests.length === 0 ? (
                      <p className="text-sm text-white/50 py-6 text-center">{t("shoutouts.noRequests")}</p>
                    ) : (
                      <div className="space-y-3">
                        {requests.map((r) => (
                          <SectionBoundary key={r.id} name="shoutouts-request-row" variant="compact">
                          <div className={`rounded-xl border p-4 ${isLight ? "border-[#C9A84C]/30 bg-[#F7ECD2]/70" : "border-white/10 bg-black/40"}`}>
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <p className="font-semibold">{r.fanName} <span className="text-white/50 font-normal text-sm">· {r.occasion}</span></p>
                                <p className="text-sm text-white/60 mt-1">“{r.message}”</p>
                                <p className="text-[11px] text-white/50 mt-1">{money(r.priceDollars)} · {new Date(r.createdAt).toLocaleDateString()}</p>
                                {r.deliveryUrl && (
                                  <a href={r.deliveryUrl} target="_blank" rel="noreferrer" className="text-xs text-[#E3C566] underline mt-1 inline-block">{t("shoutouts.viewDeliveredVideo")}</a>
                                )}
                              </div>
                              <span className={`shrink-0 text-[11px] font-semibold border rounded-full px-2.5 py-1 ${STATUS_CLASS[r.status] ?? ""}`}>
                                {t(STATUS_LABEL_KEYS[r.status] ?? r.status)}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 mt-3">
                              {r.status === "pending_payment" && (
                                <button onClick={() => updateRequest(r.id, "accepted")} disabled={!!acting}
                                  className="px-3 py-1.5 rounded-lg bg-[#C9A84C]/15 border border-yellow-500/40 text-yellow-200 text-xs font-bold hover:bg-[#C9A84C]/25">{t("shoutouts.acceptButton")}</button>
                              )}
                              {r.status === "accepted" && (
                                <button onClick={() => updateRequest(r.id, "in_progress")} disabled={!!acting}
                                  className="px-3 py-1.5 rounded-lg bg-violet-500/15 border border-violet-500/40 text-violet-200 text-xs font-bold hover:bg-violet-500/25">{t("shoutouts.startRecordingButton")}</button>
                              )}
                              {r.status === "in_progress" && (
                                <>
                                  <label className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 text-xs font-bold hover:bg-emerald-500/25 cursor-pointer ${uploading[r.id] ? "opacity-50 pointer-events-none" : ""}`}>
                                    {uploading[r.id] ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                                    {uploading[r.id] ? t("shoutouts.uploadingLabel") : t("shoutouts.uploadAndDeliverButton")}
                                    <input type="file" accept="video/*" className="hidden"
                                      onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadDeliveryVideo(r.id, r.status, f); e.target.value = ""; }} />
                                  </label>
                                  <input aria-label={t("shoutouts.pasteUrlPlaceholder")} value={deliveryUrls[r.id] ?? ""} onChange={(e) => setDeliveryUrls({ ...deliveryUrls, [r.id]: e.target.value })}
                                    placeholder={t("shoutouts.pasteUrlPlaceholder")} className="flex-1 min-w-[180px] bg-black border border-white/10 rounded-lg px-3 py-1.5 text-xs placeholder:text-white/50" />
                                  <button onClick={() => updateRequest(r.id, "delivered")} disabled={!!acting}
                                    className="px-3 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 text-xs font-bold hover:bg-emerald-500/25">{t("shoutouts.markDeliveredButton")}</button>
                                </>
                              )}
                              {uploadError[r.id] && (
                                <p className="w-full text-xs text-red-400">{uploadError[r.id]}</p>
                              )}
                              {r.status !== "delivered" && r.status !== "declined" && (
                                <button onClick={() => updateRequest(r.id, "declined")} disabled={!!acting}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-white/15 text-white/50 text-xs hover:border-red-500/40 hover:text-red-300">
                                  <X className="w-3 h-3" /> {t("shoutouts.declineButton")}
                                </button>
                              )}
                            </div>
                          </div>
                          </SectionBoundary>
                        ))}
                      </div>
                    )}
                  </div>
                  </SectionBoundary>
                </div>
              </div>
            )}
          </SectionBoundary>
        )}
      </main>

    </div>
  );
}
