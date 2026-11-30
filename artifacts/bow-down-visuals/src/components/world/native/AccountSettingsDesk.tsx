import { apiErrorMessage, plainErrorText } from "../../../lib/api-error";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { useTranslation } from "react-i18next";
import {
  Loader2, Mail, Bell, BellRing, BellOff, Volume2, Play, Coins, Newspaper,
  EyeOff, Eye, MessageCircle, KeyRound, Webhook, Archive, Download, Check,
  Copy, Trash2, AlertTriangle, RotateCcw, CalendarRange, MessageSquareHeart,
  Flame, Sparkles, Scissors, ImagePlus, X, Pause, History, BookOpen,
  CheckCircle2, ShieldCheck, Unlink, Save, Eraser,
} from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { PasskeyManager } from "@/components/Passkey";
import { getSupabase } from "@/lib/supabase";
import { apiFetch } from "@/lib/social-api";
import {
  NativeCard, NativeLoadingState,
} from "@/components/world/native";
import {
  fetchPushConfig, fetchPushPreferences, hasPushSubscription, pushSupport,
  subscribeToPush, unsubscribeFromPush, updatePushPreferences,
  type PushCategory, type PushDeps, type PushPreferenceMap,
} from "@/lib/push-client";
import {
  signatureSounds, playSignatureSound, type SoundPrefs,
} from "@/lib/signature-sounds";
import {
  getContentWarningPreferences, setContentWarningPreferences,
} from "@/lib/social-api";
import {
  CONTENT_WARNING_LABELS, CONTENT_WARNING_DISPLAY_NAMES, type ContentWarningLabel,
} from "@/lib/content-warnings";
import {
  SUPPORTED_CURRENCIES, currencyForLocale, readCurrencyPreference,
  writeCurrencyPreference, type CurrencyPreference,
} from "@/lib/currency-display";
import { formatVaultBytes, vaultPhaseOf, type VaultJobView } from "@/lib/vault-view";
import {
  SOUND_PREFS_PATH, FEEDBACK_PREFS_PATH, VIRAL_SPIKE_PREFS_PATH,
  MONTH_WRAPPED_PREFS_PATH, GROUP_DIGEST_PREFS_PATH,
  SECOND_LIFE_PREFS_PATH, SECOND_LIFE_REVIVALS_PATH,
  DISCORD_STATUS_PATH, DISCORD_WEBHOOK_PATH,
  DISCORD_ROLES_LINK_PATH, DISCORD_ROLES_LINK_START_PATH,
  DISCORD_ROLES_LINK_CONFIRM_PATH, DISCORD_ROLES_MAPPINGS_PATH,
  discordRoleMappingPath,
  API_KEYS_PATH, API_WEBHOOKS_PATH, VAULT_PATH,
  apiKeyPath, apiWebhookPath, webhookDeliveriesPath,
  secondLifeDecisionPath, vaultJobPath,
  SOUND_KIND_ROWS, SOUND_PREFS_ALL_ON, pickSoundPrefs,
  GROUP_DIGEST_DEFAULTS, pickGroupDigestPrefs, enabledOf,
  PUSH_CATEGORY_ROWS, normalizeDiscordStatus,
  normalizeDiscordRoleLink, normalizeDiscordRoleMappings,
  buildDiscordLinkStartPayload, buildDiscordLinkConfirmPayload,
  buildDiscordRoleMappingPayload, discordSyncLabelKey,
  type DiscordRoleLink, type DiscordRoleMappings,
  API_SCOPE_LABELS, WEBHOOK_EVENT_LABELS,
  activeKeyCountOf, activeKeyLimitOf, normalizeApiKeysLoad,
  normalizeWebhooks, normalizeDeliveries,
  pickSecondLifePrefs, normalizeRevivals,
  type GroupDigestPrefs, type DiscordStatus, type ApiKeysLoad,
  type WebhookPublic, type WebhookDelivery, type Revival,
} from "@/lib/world/account-settings";

/* ─── Account settings — the rest (STACK-50 world-settings) ────────────
   The World's home for the Settings page remainder (census item 10),
   stacked at the My Studio board directly under the Account Desk:
   every card the first account slice never covered, riding the 2D
   card's own rails with the card's own behavior — the change-email
   door exactly as join23 built it (Supabase updateUser, pending
   state off user.new_email), the push master + category switches on
   the push-client seam, the signature-sound board writing through
   the same engine gate, the single-switch automated-behavior cards
   (feedback prompts, viral spike, Month Wrapped), Second Life's
   watch + revival queue, the currency display store, the group
   digest board, content warnings, the Discord webhook, the Discord
   membership role sync beside it (W2-12), developer
   API keys + API webhooks (secrets shown exactly once, as on the
   page), and the Vault's package-and-poll job. Every rail here is
   free; failed loads are error states with a retry — never a fake
   "everything on" — and failed saves revert, like the page's cards. */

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
  failText?: (status: number) => string,
): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: { "Content-Type": "application/json", ...(await authHeaders()) },
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & {
    error?: string; message?: string;
  };
  if (!res.ok) throw new Error(apiErrorMessage(data, failText ? failText(res.status) : `Request failed (${res.status})`));
  return data as T;
}

const chipBtn = (isLight: boolean) =>
  `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition bdv-touch-target disabled:opacity-50 ${
    isLight
      ? "border-[#7A5A12]/30 text-[#6B5B36] hover:text-[#2a1e07]"
      : "border-white/15 text-white/75 hover:text-white"
  }`;
const goldBtn =
  "inline-flex items-center gap-1.5 rounded-full bg-[#d4af37] px-3.5 py-1.5 text-xs font-bold text-black transition hover:scale-105 disabled:opacity-50 disabled:hover:scale-100 bdv-touch-target";
const inputCls = (isLight: boolean) =>
  `w-full rounded-xl border px-3 py-2 text-sm outline-none transition focus:border-[#d4af37] bdv-touch-target ${
    isLight
      ? "border-[#C9A84C]/40 bg-white/60 text-[#2a1e07] placeholder:text-[#6B5B36]/60"
      : "border-white/10 bg-white/5 text-white placeholder:text-white/35"
  }`;
const noteCls = (isLight: boolean) =>
  `text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`;

/* The desk switch — the Account Desk's own switch pattern
   (bdv-touch-switch, role=switch), shared by every board below. */
function DeskSwitch({
  isLight, on, disabled, label, onToggle, testid, saving,
}: {
  isLight: boolean;
  on: boolean;
  disabled?: boolean;
  label: string;
  onToggle: (next: boolean) => void;
  testid?: string;
  saving?: boolean;
}) {
  return (
    <span className="relative inline-flex shrink-0">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        disabled={disabled}
        onClick={() => onToggle(!on)}
        data-testid={testid}
        className={`bdv-touch-switch relative h-6 w-11 rounded-full transition ${
          on ? "bg-[#d4af37]" : isLight ? "bg-[#C9A84C]/30" : "bg-white/15"
        }`}
      >
        <span
          className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? "left-[22px]" : "left-0.5"}`}
        />
      </button>
      {saving && <Loader2 className="absolute -right-5 top-1 h-4 w-4 animate-spin text-[#d4af37]" />}
    </span>
  );
}

function SwitchRow({
  isLight, label, blurb, children,
}: {
  isLight: boolean;
  label: string;
  blurb?: string;
  children: ReactNode;
}) {
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  return (
    <div className="flex items-center gap-3 py-1">
      <div className="min-w-0 flex-1">
        <p className={`text-sm font-bold ${strong}`}>{label}</p>
        {blurb ? <p className={`text-xs ${muted}`}>{blurb}</p> : null}
      </div>
      {children}
    </div>
  );
}

function LoadErrorRow({
  isLight, message, retryLabel, onRetry, testid,
}: {
  isLight: boolean;
  message: string;
  retryLabel: string;
  onRetry: () => void;
  testid: string;
}) {
  return (
    <div
      className="flex flex-wrap items-center gap-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-3 py-2.5 text-sm text-red-300"
      data-testid={testid}
    >
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1">{message}</span>
      <button
        type="button"
        onClick={onRetry}
        className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold bdv-touch-target ${
          isLight ? "border-[#7A5A12]/30 text-[#6B5B36]" : "border-white/15 text-white/80 hover:bg-white/5"
        }`}
      >
        <RotateCcw className="h-3.5 w-3.5" /> {retryLabel}
      </button>
    </div>
  );
}

function SectionShell({
  isLight, icon, title, subtitle, testid, children,
}: {
  isLight: boolean;
  icon: ReactNode;
  title: string;
  subtitle?: string;
  testid: string;
  children: ReactNode;
}) {
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";
  return (
    <div data-testid={testid}>
      <NativeCard isLight={isLight}>
        <div className="mb-2 flex items-center gap-2.5">
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
            isLight ? "border-[#C9A84C]/40 bg-white/60 text-[#92600a]" : "border-[#d4af37]/30 bg-[#d4af37]/10 text-[#e8c86a]"
          }`}>
            {icon}
          </span>
          <div className="min-w-0">
            <p className={`text-sm font-black ${strong}`}>{title}</p>
            {subtitle ? <p className={`text-xs ${muted}`}>{subtitle}</p> : null}
          </div>
        </div>
        {children}
      </NativeCard>
    </div>
  );
}

/* ═══ Account email — the join23 door, behavior for behavior ════════ */

function EmailSection({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const { user, profile } = useAuth();
  const [newEmail, setNewEmail] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  if (!user) return null;

  const currentEmail = user.email ?? profile?.email ?? "";
  /* A change already awaiting confirmation (this save, or one started
   * on another device) — Supabase parks it on the user as new_email. */
  const pendingEmail = sentTo ?? user.new_email ?? null;
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  async function onSave(e: React.FormEvent) {
    e.preventDefault();
    const email = newEmail.trim();
    if (!email) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setError(t("auth.invalidEmail"));
      return;
    }
    if (email.toLowerCase() === currentEmail.toLowerCase()) {
      setError(t("settings.emailSameAsCurrent", { defaultValue: "That's the email already on this account — enter a different one." }));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const { error } = await getSupabase().auth.updateUser({ email });
      if (error) {
        setError(error.message);
      } else {
        setSentTo(email);
        setNewEmail("");
      }
    } catch (err) {
      setError(plainErrorText(err, t("auth.somethingWentWrong")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionShell
      isLight={isLight}
      icon={<Mail className="h-4 w-4" />}
      title={t("settings.emailTitle", { defaultValue: "Account email" })}
      subtitle={t("settings.emailDescription", { defaultValue: "The email you sign in with — and where your account emails go." })}
      testid="world-settings-email"
    >
      <p className={`text-[10px] font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
        {t("settings.emailCurrentLabel", { defaultValue: "Current email" })}
      </p>
      <p data-testid="world-settings-email-current" className={`mt-0.5 text-sm font-bold ${strong}`}>
        {currentEmail}
      </p>
      {pendingEmail ? (
        <div
          data-testid="world-settings-email-pending"
          className={`mt-3 rounded-xl border px-3 py-2.5 ${isLight ? "border-[#C9A84C]/50 bg-white/60" : "border-[#c9a84c]/40 bg-white/5"}`}
        >
          <p className={`text-sm font-bold ${isLight ? "text-[#6b5320]" : "text-[#e8c86a]"}`}>
            {t("settings.emailPendingTitle", { defaultValue: "Check your new inbox" })}
          </p>
          <p className={`mt-1 text-xs ${muted}`}>
            {t("settings.emailPendingBody", { email: pendingEmail, defaultValue: "We sent a confirmation email to {{email}}. Tap the link in it to finish the change — until then, you keep signing in with your current email." })}
          </p>
        </div>
      ) : (
        <form onSubmit={onSave} className="mt-3 flex flex-wrap gap-2">
          <input
            data-testid="world-settings-email-input"
            type="email"
            aria-label={t("settings.emailNewPlaceholder", { defaultValue: "New email address" })}
            placeholder={t("settings.emailNewPlaceholder", { defaultValue: "New email address" })}
            value={newEmail}
            onChange={(e) => { setNewEmail(e.target.value); if (error) setError(null); }}
            disabled={saving}
            className={`${inputCls(isLight)} sm:w-64`}
          />
          <button
            data-testid="world-settings-email-save"
            type="submit"
            disabled={saving}
            className={goldBtn}
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            {saving
              ? t("settings.emailSending", { defaultValue: "Sending…" })
              : t("settings.emailSaveButton", { defaultValue: "Change email" })}
          </button>
        </form>
      )}
      {error && (
        <p data-testid="world-settings-email-error" className="mt-2 text-sm font-semibold text-red-400">
          {error}
        </p>
      )}
    </SectionShell>
  );
}

/* ═══ Device notifications — the push card on the push-client seam ══ */

type PushMasterState =
  | "loading" | "signed-out" | "unsupported" | "denied"
  | "not-configured" | "off" | "on" | "working" | "error";

function PushSection({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const { user, getAccessToken } = useAuth();
  const [master, setMaster] = useState<PushMasterState>("loading");
  const [prefs, setPrefs] = useState<PushPreferenceMap | null>(null);
  const [prefsError, setPrefsError] = useState(false);
  const [saving, setSaving] = useState<PushCategory | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const deps: PushDeps = {
    fetchJson: async (path, init) => {
      const res = await apiFetch(getAccessToken, path, init);
      return { status: res.status, json: await res.json().catch(() => null) };
    },
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!user) {
        if (!cancelled) setMaster("signed-out");
        return;
      }
      const support = pushSupport();
      if (support !== "ready") {
        if (!cancelled) setMaster(support === "denied" ? "denied" : "unsupported");
        return;
      }
      const config = await fetchPushConfig(deps).catch(() => ({ configured: false, publicKey: null }));
      if (cancelled) return;
      if (!config.configured) {
        setMaster("not-configured");
        return;
      }
      const subscribed = await hasPushSubscription().catch(() => false);
      if (!cancelled) setMaster(subscribed ? "on" : "off");
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, retryNonce]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        const loaded = await fetchPushPreferences(deps);
        if (!cancelled) {
          setPrefs(loaded);
          setPrefsError(false);
        }
      } catch {
        if (!cancelled) setPrefsError(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, retryNonce]);

  async function toggleMaster(next: boolean) {
    setMaster("working");
    try {
      if (next) {
        const outcome = await subscribeToPush(deps);
        setMaster(
          outcome === "subscribed"
            ? "on"
            : outcome === "denied"
              ? "denied"
              : outcome === "not_configured"
                ? "not-configured"
                : "unsupported",
        );
      } else {
        await unsubscribeFromPush(deps);
        setMaster("off");
      }
    } catch {
      setMaster("error");
    }
  }

  async function toggleCategory(key: PushCategory, next: boolean) {
    if (!prefs) return;
    setSaving(key);
    const previous = prefs;
    setPrefs({ ...prefs, [key]: next });
    try {
      setPrefs(await updatePushPreferences(deps, { [key]: next }));
    } catch {
      setPrefs(previous);
    } finally {
      setSaving(null);
    }
  }

  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";

  return (
    <SectionShell
      isLight={isLight}
      icon={<BellRing className="h-4 w-4" />}
      title={t("settings.pushTitle", { defaultValue: "Device notifications" })}
      subtitle={t("settings.pushDescription", { defaultValue: "Real pings on your phone and computer — not just the bell. You choose what earns a ping." })}
      testid="world-settings-push"
    >
      <SwitchRow
        isLight={isLight}
        label={t("settings.pushThisDevice", { defaultValue: "Ping this device" })}
      >
        {master === "loading" || master === "working" ? (
          <Loader2 className="h-5 w-5 animate-spin text-[#d4af37]" />
        ) : master === "on" || master === "off" ? (
          <DeskSwitch
            isLight={isLight}
            on={master === "on"}
            label={t("settings.pushThisDevice", { defaultValue: "Ping this device" })}
            onToggle={(next) => void toggleMaster(next)}
            testid="world-settings-push-master"
          />
        ) : (
          <span className={`text-xs ${muted}`} data-testid="world-settings-push-state">
            {master === "signed-out" && t("settings.pushSignedOut", { defaultValue: "Sign in to turn on device pings." })}
            {master === "unsupported" && t("settings.pushUnsupported", { defaultValue: "This browser can't receive device pings." })}
            {master === "denied" && t("settings.pushDenied", { defaultValue: "Notifications are blocked in your browser settings." })}
            {master === "not-configured" && t("settings.pushNotConfigured", { defaultValue: "Device pings aren't switched on for the site yet — the bell still catches everything." })}
            {master === "error" && t("settings.pushError", { defaultValue: "Something went wrong — try again." })}
          </span>
        )}
      </SwitchRow>

      <div className={`mt-2 border-t pt-2 ${isLight ? "border-[#C9A84C]/25" : "border-white/10"}`}>
        {prefsError ? (
          <button
            type="button"
            onClick={() => setRetryNonce((n) => n + 1)}
            className={`inline-flex items-center gap-1.5 text-xs font-semibold ${isLight ? "text-[#92600a]" : "text-amber-300"}`}
            data-testid="world-settings-push-prefs-error"
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            {t("settings.pushPrefsError", { defaultValue: "Your alert choices couldn't load — tap to retry." })}
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        ) : prefs === null ? (
          <Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" />
        ) : (
          PUSH_CATEGORY_ROWS.map((row) => (
            <SwitchRow
              key={row.key}
              isLight={isLight}
              label={t(`settings.pushCategory.${row.key}`, { defaultValue: row.label })}
              blurb={row.description}
            >
              <DeskSwitch
                isLight={isLight}
                on={prefs[row.key]}
                disabled={saving === row.key}
                saving={saving === row.key}
                label={row.label}
                onToggle={(next) => void toggleCategory(row.key, next)}
                testid={`world-settings-push-cat-${row.key}`}
              />
            </SwitchRow>
          ))
        )}
        <p className={`mt-1 text-xs ${muted}`}>
          {t("settings.pushPrefsNote", { defaultValue: "These choices apply on every device. Turning one off silences the ping — the bell still keeps the record." })}
        </p>
      </div>
    </SectionShell>
  );
}

/* ═══ Signature sounds — the sound board, through the engine gate ═══ */

function SoundSection({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const failText = (status: number) => t("worldRemainder.taiRequestFailed", { status });
  const authHeaders = useAuthHeaders();
  const { user } = useAuth();
  const [prefs, setPrefs] = useState<SoundPrefs | null>(null);
  const [saving, setSaving] = useState<keyof SoundPrefs | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [noteFailed, setNoteFailed] = useState(false);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoadError(false);
      try {
        const d = await apiJson<Partial<SoundPrefs>>(authHeaders, SOUND_PREFS_PATH, undefined, failText);
        if (cancelled) return;
        const next = pickSoundPrefs(d, SOUND_PREFS_ALL_ON);
        setPrefs(next);
        signatureSounds.setPrefs(next);
      } catch {
        if (!cancelled) setLoadError(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, retryNonce]);

  async function toggle(key: keyof SoundPrefs, nextValue: boolean) {
    if (!prefs || saving) return;
    const prev = prefs[key];
    const optimistic = { ...prefs, [key]: nextValue };
    setPrefs(optimistic);
    signatureSounds.setPrefs(optimistic);
    setSaving(key);
    setNote(null);
    try {
      const d = await apiJson<Partial<SoundPrefs>>(authHeaders, SOUND_PREFS_PATH, {
        method: "PATCH", body: { [key]: nextValue },
      }, failText);
      const saved = pickSoundPrefs(d, optimistic);
      setPrefs(saved);
      signatureSounds.setPrefs(saved);
      setNote(t("settings.sounds.saved"));
      setNoteFailed(false);
    } catch {
      setPrefs({ ...prefs, [key]: prev }); // revert on failure
      signatureSounds.setPrefs({ ...prefs, [key]: prev });
      setNote(t("settings.sounds.saveFailed"));
      setNoteFailed(true);
    } finally {
      setSaving(null);
    }
  }

  const masterOn = prefs?.master_enabled ?? true;
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";

  return (
    <SectionShell
      isLight={isLight}
      icon={<Volume2 className="h-4 w-4" />}
      title={t("settings.sounds.title")}
      subtitle={t("settings.sounds.subtitle")}
      testid="world-settings-sounds"
    >
      {loadError ? (
        <LoadErrorRow
          isLight={isLight}
          message={t("settings.sounds.loadError")}
          retryLabel={t("settings.sounds.retry")}
          onRetry={() => setRetryNonce((n) => n + 1)}
          testid="world-settings-sounds-error"
        />
      ) : (
        <>
          <SwitchRow
            isLight={isLight}
            label={t("settings.sounds.master.title")}
            blurb={t("settings.sounds.master.desc")}
          >
            <DeskSwitch
              isLight={isLight}
              on={prefs ? prefs.master_enabled : true}
              disabled={!prefs || saving !== null}
              label={t("settings.sounds.master.title")}
              onToggle={(v) => void toggle("master_enabled", v)}
              testid="world-settings-sounds-master"
            />
          </SwitchRow>
          <div className={masterOn ? "" : "opacity-50"}>
            {SOUND_KIND_ROWS.map((row) => (
              <SwitchRow
                key={row.key}
                isLight={isLight}
                label={t(`settings.sounds.${row.i18n}.title`)}
                blurb={t(`settings.sounds.${row.i18n}.desc`)}
              >
                <button
                  type="button"
                  onClick={() => playSignatureSound(row.testKind)}
                  aria-label={t("settings.sounds.test")}
                  className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border bdv-touch-target ${
                    isLight ? "border-[#7A5A12]/30 text-[#6B5B36]" : "border-white/15 text-white/60 hover:bg-white/5 hover:text-white"
                  }`}
                  data-testid={`world-settings-sounds-test-${row.i18n}`}
                >
                  <Play className="h-3.5 w-3.5" />
                </button>
                <DeskSwitch
                  isLight={isLight}
                  on={prefs ? prefs[row.key] : true}
                  disabled={!prefs || saving !== null || !masterOn}
                  label={t(`settings.sounds.${row.i18n}.title`)}
                  onToggle={(v) => void toggle(row.key, v)}
                  testid={`world-settings-sounds-${row.i18n}`}
                />
              </SwitchRow>
            ))}
          </div>
          <p className={`mt-1 text-xs ${muted}`}>{t("settings.sounds.deviceNote")}</p>
          {note && (
            <p className={`mt-1 ${noteFailed ? "text-xs font-semibold text-red-400" : noteCls(isLight)}`} data-testid="world-settings-sounds-note">
              {note}
            </p>
          )}
        </>
      )}
    </SectionShell>
  );
}

/* ═══ One-switch cards — feedback prompts / viral spike / wrapped ═══ */

function EnabledToggleSection({
  isLight, path, testid, icon, title, subtitle, toggleTitle, toggleDesc,
  savedText, saveFailedText, loadErrorText, retryText,
}: {
  isLight: boolean;
  path: string;
  testid: string;
  icon: ReactNode;
  title: string;
  subtitle: string;
  toggleTitle: string;
  toggleDesc: string;
  savedText: string;
  saveFailedText: string;
  loadErrorText: string;
  retryText: string;
}) {
  const { t } = useTranslation();
  const failText = (status: number) => t("worldRemainder.taiRequestFailed", { status });
  const authHeaders = useAuthHeaders();
  const { user } = useAuth();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [noteFailed, setNoteFailed] = useState(false);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoadError(false);
      try {
        const d = await apiJson<{ enabled?: boolean }>(authHeaders, path, undefined, failText);
        if (!cancelled) setEnabled(enabledOf(d));
      } catch {
        if (!cancelled) setLoadError(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, path, retryNonce]);

  async function toggle(nextValue: boolean) {
    if (enabled === null || saving) return;
    const prev = enabled;
    setEnabled(nextValue);
    setSaving(true);
    setNote(null);
    try {
      const d = await apiJson<{ enabled?: boolean }>(authHeaders, path, {
        method: "PATCH", body: { enabled: nextValue },
      }, failText);
      setEnabled(d.enabled ?? nextValue);
      setNote(savedText);
      setNoteFailed(false);
    } catch {
      setEnabled(prev); // revert on failure
      setNote(saveFailedText);
      setNoteFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <SectionShell isLight={isLight} icon={icon} title={title} subtitle={subtitle} testid={testid}>
      {loadError ? (
        <LoadErrorRow
          isLight={isLight}
          message={loadErrorText}
          retryLabel={retryText}
          onRetry={() => setRetryNonce((n) => n + 1)}
          testid={`${testid}-error`}
        />
      ) : (
        <>
          <SwitchRow isLight={isLight} label={toggleTitle} blurb={toggleDesc}>
            <DeskSwitch
              isLight={isLight}
              on={enabled ?? true}
              disabled={enabled === null || saving}
              saving={saving}
              label={toggleTitle}
              onToggle={(v) => void toggle(v)}
              testid={`${testid}-switch`}
            />
          </SwitchRow>
          {note && (
            <p className={`mt-1 ${noteFailed ? "text-xs font-semibold text-red-400" : noteCls(isLight)}`} data-testid={`${testid}-note`}>
              {note}
            </p>
          )}
        </>
      )}
    </SectionShell>
  );
}

/* ═══ Second Life — catalog watch + the revival queue ═══════════════ */

function SecondLifeSection({ isLight }: { isLight: boolean }) {
  const { t, i18n } = useTranslation();
  const failText = (status: number) => t("worldRemainder.taiRequestFailed", { status });
  const authHeaders = useAuthHeaders();
  const { user } = useAuth();
  const [prefs, setPrefs] = useState<{ watch_enabled: boolean } | null>(null);
  const [revivals, setRevivals] = useState<Revival[] | null>(null);
  const [approvedIds, setApprovedIds] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [deciding, setDeciding] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [noteFailed, setNoteFailed] = useState(false);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoadError(false);
      try {
        const [p, q] = await Promise.all([
          apiJson<Partial<{ watch_enabled: boolean }>>(authHeaders, SECOND_LIFE_PREFS_PATH, undefined, failText),
          apiJson<unknown>(authHeaders, SECOND_LIFE_REVIVALS_PATH, undefined, failText),
        ]);
        if (cancelled) return;
        setPrefs(pickSecondLifePrefs(p));
        setRevivals(normalizeRevivals(q));
      } catch {
        if (!cancelled) setLoadError(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, retryNonce]);

  async function toggleWatch(nextValue: boolean) {
    if (!prefs || saving) return;
    const prev = prefs.watch_enabled;
    setPrefs({ watch_enabled: nextValue }); // optimistic
    setSaving(true);
    setNote(null);
    try {
      const d = await apiJson<Partial<{ watch_enabled: boolean }>>(authHeaders, SECOND_LIFE_PREFS_PATH, {
        method: "PATCH", body: { watch_enabled: nextValue },
      }, failText);
      setPrefs(pickSecondLifePrefs({ watch_enabled: d.watch_enabled ?? nextValue }));
      setNote(t("settings.secondLife.saved"));
      setNoteFailed(false);
    } catch {
      setPrefs({ watch_enabled: prev }); // revert on failure
      setNote(t("settings.secondLife.saveFailed"));
      setNoteFailed(true);
    } finally {
      setSaving(false);
    }
  }

  async function decide(revival: Revival, status: "approved" | "dismissed") {
    if (deciding) return;
    setDeciding(revival.id);
    setNote(null);
    try {
      await apiJson(authHeaders, secondLifeDecisionPath(revival.id), {
        method: "POST", body: { status },
      }, failText);
      if (status === "approved") {
        /* The plan unlocks in place: its Create links render under
           the proposal. Publishing stays the creator's act in Create. */
        setApprovedIds((s) => new Set(s).add(revival.id));
        setNote(t("settings.secondLife.approved"));
      } else {
        setRevivals((rows) => (rows ?? []).filter((r) => r.id !== revival.id));
        setNote(t("settings.secondLife.dismissed"));
      }
      setNoteFailed(false);
    } catch {
      setNote(t("settings.secondLife.decisionFailed"));
      setNoteFailed(true);
    } finally {
      setDeciding(null);
    }
  }

  const watchOn = prefs?.watch_enabled ?? true;
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  return (
    <SectionShell
      isLight={isLight}
      icon={<Sparkles className="h-4 w-4" />}
      title={t("settings.secondLife.title")}
      subtitle={t("settings.secondLife.subtitle")}
      testid="world-settings-second-life"
    >
      {loadError ? (
        <LoadErrorRow
          isLight={isLight}
          message={t("settings.secondLife.loadError")}
          retryLabel={t("settings.secondLife.retry")}
          onRetry={() => setRetryNonce((n) => n + 1)}
          testid="world-settings-second-life-error"
        />
      ) : (
        <>
          <SwitchRow
            isLight={isLight}
            label={t("settings.secondLife.watch.title")}
            blurb={t("settings.secondLife.watch.desc")}
          >
            <DeskSwitch
              isLight={isLight}
              on={watchOn}
              disabled={!prefs || saving}
              label={t("settings.secondLife.watch.title")}
              onToggle={(v) => void toggleWatch(v)}
              testid="world-settings-second-life-watch"
            />
          </SwitchRow>
          <div className={watchOn ? "" : "opacity-50"}>
            <p className={`mt-2 text-sm font-bold ${strong}`}>{t("settings.secondLife.queueTitle")}</p>
            {revivals === null ? (
              <p className={`mt-1 text-xs ${muted}`}>{t("settings.secondLife.queueLoading")}</p>
            ) : revivals.length === 0 ? (
              <p className={`mt-1 text-xs leading-relaxed ${muted}`}>{t("settings.secondLife.queueEmpty")}</p>
            ) : (
              <div>
                {revivals.map((r) => {
                  const approved = approvedIds.has(r.id);
                  return (
                    <div key={r.id} className={`border-t py-2.5 ${isLight ? "border-[#C9A84C]/25" : "border-white/[0.06]"}`} data-testid="world-settings-second-life-revival">
                      <p className={`text-sm font-bold ${strong}`}>
                        {t(r.kind === "video" ? "settings.secondLife.spikingVideo" : "settings.secondLife.spikingTrack")}
                      </p>
                      <p className={`mt-0.5 text-xs leading-relaxed ${muted}`}>
                        {t("settings.secondLife.spikeNumbers", {
                          current: r.currentPlays.toLocaleString(i18n.language),
                          baseline: r.baselineDaily.toLocaleString(i18n.language),
                        })}
                      </p>
                      {approved ? (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {r.plan.steps.map((step) => (
                            <Link
                              key={step.action}
                              href={step.createLink}
                              className={goldBtn}
                            >
                              {step.action === "recut_short" ? (
                                <Scissors className="h-3.5 w-3.5" />
                              ) : (
                                <ImagePlus className="h-3.5 w-3.5" />
                              )}
                              {t(step.action === "recut_short" ? "settings.secondLife.recut" : "settings.secondLife.freshCover")}
                            </Link>
                          ))}
                        </div>
                      ) : (
                        <div className="mt-2 flex gap-2">
                          <button
                            type="button"
                            disabled={deciding !== null}
                            onClick={() => void decide(r, "approved")}
                            className={goldBtn}
                            data-testid="world-settings-second-life-approve"
                          >
                            <Check className="h-3.5 w-3.5" /> {t("settings.secondLife.approve")}
                          </button>
                          <button
                            type="button"
                            disabled={deciding !== null}
                            onClick={() => void decide(r, "dismissed")}
                            className={chipBtn(isLight)}
                            data-testid="world-settings-second-life-dismiss"
                          >
                            <X className="h-3.5 w-3.5" /> {t("settings.secondLife.dismiss")}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            <p className={`mt-2 text-xs leading-relaxed ${muted}`}>{t("settings.secondLife.neverAutoPost")}</p>
          </div>
          {note && (
            <p className={`mt-1 ${noteFailed ? "text-xs font-semibold text-red-400" : noteCls(isLight)}`} data-testid="world-settings-second-life-note">
              {note}
            </p>
          )}
        </>
      )}
    </SectionShell>
  );
}

/* ═══ Price display currency — the device display store ═════════════ */

function CurrencySection({ isLight }: { isLight: boolean }) {
  const { t, i18n } = useTranslation();
  const [pref, setPref] = useState<CurrencyPreference>(() => readCurrencyPreference());
  const autoCurrency = currencyForLocale(i18n.language || "en");
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";

  function choose(next: CurrencyPreference) {
    setPref(next);
    writeCurrencyPreference(next);
  }

  const options: { value: CurrencyPreference; label: string }[] = [
    { value: "auto", label: `${t("currencyDisplay.autoOption")} (${autoCurrency})` },
    ...SUPPORTED_CURRENCIES.map((code) => ({
      value: code as CurrencyPreference,
      label: code === "USD" ? t("currencyDisplay.usdOnlyOption") : code,
    })),
  ];

  return (
    <SectionShell
      isLight={isLight}
      icon={<Coins className="h-4 w-4" />}
      title={t("currencyDisplay.settingsTitle")}
      subtitle={t("currencyDisplay.settingsDesc")}
      testid="world-settings-currency"
    >
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("currencyDisplay.settingsTitle")} data-testid="world-settings-currency-options">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={pref === o.value}
            onClick={() => choose(o.value)}
            data-testid={`world-settings-currency-${o.value}`}
            className={`${chipBtn(isLight)} ${pref === o.value ? "border-[#d4af37] bg-[#d4af37]/15" : ""}`}
          >
            {o.label}
          </button>
        ))}
      </div>
      <p className={`mt-2 text-xs leading-relaxed ${muted}`}>
        {t("currencyDisplay.approxNote")} {t("currencyDisplay.vbNote")} {t("currencyDisplay.ratesNote")}
      </p>
    </SectionShell>
  );
}

/* ═══ Group digest — master, frequency, email opt-in ════════════════ */

function GroupDigestSection({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const failText = (status: number) => t("worldRemainder.taiRequestFailed", { status });
  const authHeaders = useAuthHeaders();
  const { user } = useAuth();
  const [prefs, setPrefs] = useState<GroupDigestPrefs | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [noteFailed, setNoteFailed] = useState(false);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoadError(false);
      try {
        const d = await apiJson<Partial<GroupDigestPrefs>>(authHeaders, GROUP_DIGEST_PREFS_PATH, undefined, failText);
        if (!cancelled) setPrefs(pickGroupDigestPrefs(d, GROUP_DIGEST_DEFAULTS));
      } catch {
        if (!cancelled) setLoadError(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, retryNonce]);

  async function save(patch: Partial<GroupDigestPrefs>) {
    if (!prefs || saving) return;
    const prev = prefs;
    const optimistic = { ...prefs, ...patch };
    setPrefs(optimistic);
    setSaving(true);
    setNote(null);
    try {
      const d = await apiJson<Partial<GroupDigestPrefs>>(authHeaders, GROUP_DIGEST_PREFS_PATH, {
        method: "PATCH", body: patch,
      }, failText);
      setPrefs(pickGroupDigestPrefs(d, optimistic));
      setNote(t("settings.groupDigest.saved"));
      setNoteFailed(false);
    } catch {
      setPrefs(prev); // revert on failure
      setNote(t("settings.groupDigest.saveFailed"));
      setNoteFailed(true);
    } finally {
      setSaving(false);
    }
  }

  const enabled = prefs?.enabled ?? true;
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";

  return (
    <SectionShell
      isLight={isLight}
      icon={<Newspaper className="h-4 w-4" />}
      title={t("settings.groupDigest.title")}
      subtitle={t("settings.groupDigest.subtitle")}
      testid="world-settings-group-digest"
    >
      {loadError ? (
        <LoadErrorRow
          isLight={isLight}
          message={t("settings.groupDigest.loadError")}
          retryLabel={t("settings.groupDigest.retry")}
          onRetry={() => setRetryNonce((n) => n + 1)}
          testid="world-settings-group-digest-error"
        />
      ) : (
        <>
          <SwitchRow
            isLight={isLight}
            label={t("settings.groupDigest.master.title")}
            blurb={t("settings.groupDigest.master.desc")}
          >
            <DeskSwitch
              isLight={isLight}
              on={prefs ? prefs.enabled : true}
              disabled={!prefs || saving}
              label={t("settings.groupDigest.master.title")}
              onToggle={(v) => void save({ enabled: v })}
              testid="world-settings-group-digest-master"
            />
          </SwitchRow>
          <div className={enabled ? "" : "opacity-50"}>
            <SwitchRow
              isLight={isLight}
              label={t("settings.groupDigest.frequency.title")}
              blurb={t("settings.groupDigest.frequency.desc")}
            >
              <div className={`flex shrink-0 overflow-hidden rounded-lg border ${isLight ? "border-[#7A5A12]/30" : "border-white/15"}`} role="group" aria-label={t("settings.groupDigest.frequency.title")}>
                {(["daily", "weekly"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    disabled={!prefs || saving || !enabled}
                    onClick={() => void save({ frequency: f })}
                    aria-pressed={prefs?.frequency === f}
                    data-testid={`world-settings-group-digest-freq-${f}`}
                    className={`px-3 py-1.5 text-xs font-bold transition bdv-touch-target ${
                      prefs?.frequency === f
                        ? "bg-[#d4af37] text-black"
                        : isLight ? "text-[#6B5B36] hover:bg-white/40" : "text-white/60 hover:bg-white/5"
                    }`}
                  >
                    {t(`settings.groupDigest.frequency.${f}`)}
                  </button>
                ))}
              </div>
            </SwitchRow>
            <SwitchRow
              isLight={isLight}
              label={t("settings.groupDigest.email.title")}
              blurb={t("settings.groupDigest.email.desc")}
            >
              <DeskSwitch
                isLight={isLight}
                on={prefs ? prefs.email_enabled : false}
                disabled={!prefs || saving || !enabled}
                label={t("settings.groupDigest.email.title")}
                onToggle={(v) => void save({ email_enabled: v })}
                testid="world-settings-group-digest-email"
              />
            </SwitchRow>
          </div>
          <p className={`mt-1 text-xs leading-relaxed ${muted}`}>{t("settings.groupDigest.note")}</p>
          {note && (
            <p className={`mt-1 ${noteFailed ? "text-xs font-semibold text-red-400" : noteCls(isLight)}`} data-testid="world-settings-group-digest-note">
              {note}
            </p>
          )}
        </>
      )}
    </SectionShell>
  );
}

/* ═══ Content warnings — the viewer's own shield ════════════════════ */

function ContentWarningSection({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const { user, getAccessToken } = useAuth();
  const [hidden, setHidden] = useState<ContentWarningLabel[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [saving, setSaving] = useState<ContentWarningLabel | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [noteFailed, setNoteFailed] = useState(false);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoadError(false);
      try {
        const labels = await getContentWarningPreferences(getAccessToken);
        if (!cancelled) setHidden(labels);
      } catch {
        if (!cancelled) setLoadError(true);
      }
    })();
    return () => { cancelled = true; };
  }, [user, getAccessToken, retryNonce]);

  async function toggle(label: ContentWarningLabel, next: boolean) {
    if (!hidden || saving) return;
    const prev = hidden;
    const nextList = next ? [...hidden, label] : hidden.filter((l) => l !== label);
    setHidden(nextList);
    setSaving(label);
    setNote(null);
    try {
      const saved = await setContentWarningPreferences(getAccessToken, nextList);
      setHidden(saved);
      setNote(t("settings.contentWarnings.saved", { defaultValue: "Content warning settings saved" }));
      setNoteFailed(false);
    } catch {
      setHidden(prev);
      setNote(t("settings.contentWarnings.saveFailed", { defaultValue: "Couldn't save that — try again" }));
      setNoteFailed(true);
    } finally {
      setSaving(null);
    }
  }

  if (!user) return null;

  return (
    <SectionShell
      isLight={isLight}
      icon={<EyeOff className="h-4 w-4" />}
      title={t("settings.contentWarnings.title", { defaultValue: "Content warnings" })}
      subtitle={t("settings.contentWarnings.subtitle", {
        defaultValue: "Creators label their own posts. Labelled media stays covered until you tap to reveal it — or hide a label from your feeds completely, for you only.",
      })}
      testid="world-settings-content-warnings"
    >
      {loadError ? (
        <LoadErrorRow
          isLight={isLight}
          message={t("settings.contentWarnings.loadError", { defaultValue: "Couldn't load your content warning settings." })}
          retryLabel={t("settings.contentWarnings.retry", { defaultValue: "Retry" })}
          onRetry={() => setRetryNonce((n) => n + 1)}
          testid="world-settings-content-warnings-error"
        />
      ) : (
        <>
          {CONTENT_WARNING_LABELS.map((label) => (
            <SwitchRow
              key={label}
              isLight={isLight}
              label={CONTENT_WARNING_DISPLAY_NAMES[label]}
              blurb={t("settings.contentWarnings.hideDesc", {
                defaultValue: "Always hide posts with this label from my feeds — no cover, no reveal.",
              })}
            >
              <DeskSwitch
                isLight={isLight}
                on={hidden ? hidden.includes(label) : false}
                disabled={!hidden || saving !== null}
                saving={saving === label}
                label={`Always hide: ${CONTENT_WARNING_DISPLAY_NAMES[label]}`}
                onToggle={(v) => void toggle(label, v)}
                testid={`world-settings-content-warnings-${label}`}
              />
            </SwitchRow>
          ))}
          {note && (
            <p className={`mt-1 ${noteFailed ? "text-xs font-semibold text-red-400" : noteCls(isLight)}`} data-testid="world-settings-content-warnings-note">
              {note}
            </p>
          )}
        </>
      )}
    </SectionShell>
  );
}

/* ═══ Discord role sync — the DiscordRoleSyncSettings card (W2-12) ══
   Docked beside the Discord webhook section below, on the card's
   own /api/discord-roles rails (see the seam): link by Discord user
   ID + the one-time code the bot DMs, and the creator tier→role
   mappings. The card's honesty rules ride along: 503 is "isn't
   switched on yet", a failed first load is its own error state with
   a retry (never a fake "not linked"), a later failed refresh never
   blanks a loaded board, the bot-not-connected note shows plainly,
   a refused DM is told plainly (dm_sent false), and the linked
   state shows the LAST SYNC status the server recorded — never a
   claimed success. All free; no charge rides any of these rails. */

function DiscordRoleSyncSection({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const authHeaders = useAuthHeaders();
  const [link, setLink] = useState<DiscordRoleLink | null>(null);
  const [mappings, setMappings] = useState<DiscordRoleMappings | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const loadedRef = useRef(false);
  const [discordId, setDiscordId] = useState("");
  const [code, setCode] = useState("");
  const [dmFailed, setDmFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [roleDrafts, setRoleDrafts] = useState<Record<string, string>>({});
  const [savingTier, setSavingTier] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [noteFailed, setNoteFailed] = useState(false);
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  async function load() {
    try {
      const headers = await authHeaders();
      const [linkRes, mapRes] = await Promise.all([
        fetch(DISCORD_ROLES_LINK_PATH, { headers }),
        fetch(DISCORD_ROLES_MAPPINGS_PATH, { headers }),
      ]);
      if (linkRes.status === 503 || mapRes.status === 503) {
        setUnavailable(true);
        setLoadError(false);
        return;
      }
      if (!linkRes.ok || !mapRes.ok) throw new Error("load failed");
      const parsedLink = normalizeDiscordRoleLink(await linkRes.json());
      const parsedMappings = normalizeDiscordRoleMappings(await mapRes.json());
      if (!parsedLink || !parsedMappings) throw new Error("load failed");
      setLink(parsedLink);
      setMappings(parsedMappings);
      setRoleDrafts(Object.fromEntries(parsedMappings.tiers.map((tier) => [tier.tierId, tier.discordRoleId ?? ""])));
      loadedRef.current = true;
      setLoadError(false);
      setUnavailable(false);
    } catch {
      if (!loadedRef.current) setLoadError(true);
    }
  }

  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function startLink(idOverride?: string) {
    const targetId = (idOverride ?? discordId).trim();
    if (!targetId || busy) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(DISCORD_ROLES_LINK_START_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(buildDiscordLinkStartPayload(targetId)),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & { message?: string };
      if (res.status === 503 && data?.error === "not_connected") {
        await load();
        setNote(typeof data.message === "string" && data.message ? data.message : t("discordRoles.syncNotConnected"));
        setNoteFailed(true);
        return;
      }
      if (!res.ok) throw new Error(apiErrorMessage(data, t("discordRoles.startLinkFailed")));
      setDmFailed(data.dm_sent === false);
      setNote(t("discordRoles.linkStartedToast"));
      setNoteFailed(false);
      await load();
    } catch (e) {
      setNote(plainErrorText(e, t("discordRoles.startLinkFailed")));
      setNoteFailed(true);
    } finally {
      setBusy(false);
    }
  }

  async function confirmLink() {
    if (!code.trim() || busy) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(DISCORD_ROLES_LINK_CONFIRM_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(buildDiscordLinkConfirmPayload(code)),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("discordRoles.confirmCodeFailed")));
      setCode("");
      setDmFailed(false);
      setNote(t("discordRoles.linkedToast"));
      setNoteFailed(false);
      await load();
    } catch (e) {
      setNote(plainErrorText(e, t("discordRoles.confirmCodeFailed")));
      setNoteFailed(true);
    } finally {
      setBusy(false);
    }
  }

  async function unlink() {
    setBusy(true);
    setNote(null);
    try {
      const res = await fetch(DISCORD_ROLES_LINK_PATH, {
        method: "DELETE",
        headers: await authHeaders(),
      });
      if (!res.ok) throw new Error("unlink failed");
      setNote(t("discordRoles.unlinkedToast"));
      setNoteFailed(false);
      await load();
    } catch {
      setNote(t("discordRoles.unlinkFailed"));
      setNoteFailed(true);
    } finally {
      setBusy(false);
    }
  }

  async function saveMapping(tierId: string, roleDraft: string | null) {
    setSavingTier(tierId);
    setNote(null);
    try {
      const payload = buildDiscordRoleMappingPayload(roleDraft);
      const res = await fetch(discordRoleMappingPath(tierId), {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new Error(apiErrorMessage(data, t("discordRoles.saveRoleFailed")));
      setNote(payload.discord_role_id ? t("discordRoles.savedToast") : t("discordRoles.clearedToast"));
      setNoteFailed(false);
      await load();
    } catch (e) {
      setNote(plainErrorText(e, t("discordRoles.saveRoleFailed")));
      setNoteFailed(true);
    } finally {
      setSavingTier(null);
    }
  }

  return (
    <SectionShell
      isLight={isLight}
      icon={<ShieldCheck className="h-4 w-4" />}
      title={t("discordRoles.title")}
      subtitle={t("discordRoles.subtitle")}
      testid="world-settings-discord-roles"
    >
      {unavailable ? (
        <p className={`flex items-start gap-2 text-sm ${strong}`} data-testid="world-settings-discord-roles-unavailable">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <span>{t("discordRoles.unavailableBody")}</span>
        </p>
      ) : loadError ? (
        <div data-testid="world-settings-discord-roles-error">
          <p className={`text-sm ${strong}`}>{t("discordRoles.loadErrorBody")}</p>
          <button type="button" onClick={() => void load()} className={`${goldBtn} mt-2`}>
            <RotateCcw className="h-3.5 w-3.5" /> {t("discordRoles.retry")}
          </button>
        </div>
      ) : !link || !mappings ? (
        <NativeLoadingState isLight={isLight} />
      ) : (
        <div className="space-y-4">
          {(!link.botConnected || !mappings.botConnected) && (
            <p
              className={`flex items-start gap-2 rounded-xl border px-3 py-2.5 text-sm ${
                isLight ? "border-amber-500/40 bg-amber-400/10 text-[#6b5320]" : "border-amber-500/40 bg-amber-500/10 text-amber-100"
              }`}
              data-testid="world-settings-discord-roles-not-connected"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{t("discordRoles.notConnectedBody")}</span>
            </p>
          )}

          <div>
            <p className={`text-sm font-bold ${strong}`}>{t("discordRoles.linkTitle")}</p>
            {link.state === "linked" ? (
              <div className="mt-1.5 space-y-2" data-testid="world-settings-discord-roles-linked">
                <p className={`text-sm ${muted}`}>{t("discordRoles.linkedBody")}</p>
                <p className={`text-sm ${strong}`}>
                  Discord: <strong>{link.discordUsername ?? link.discordUserId}</strong>
                  {" · "}
                  {t("discordRoles.syncLabel")}: <strong>{t(discordSyncLabelKey(link.lastSyncStatus))}</strong>
                </p>
                {link.lastSyncStatus === "failed" && link.lastSyncError ? (
                  <p className={`text-xs ${muted}`}>{link.lastSyncError}</p>
                ) : null}
                <button type="button" className={chipBtn(isLight)} onClick={() => void unlink()} disabled={busy} data-testid="world-settings-discord-roles-unlink">
                  <Unlink className="h-3.5 w-3.5" /> {t("discordRoles.unlink")}
                </button>
              </div>
            ) : link.state === "pending" ? (
              <div className="mt-1.5 space-y-2" data-testid="world-settings-discord-roles-pending">
                <p className={`text-sm ${muted}`}>{t("discordRoles.pendingBody")}</p>
                {dmFailed ? <p className="text-sm text-amber-400">{t("discordRoles.dmFailedBody")}</p> : null}
                <label className={`block text-sm font-semibold ${strong}`}>{t("discordRoles.codeLabel")}</label>
                <div className="flex flex-wrap gap-2">
                  <input
                    aria-label={t("discordRoles.codeLabel")}
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="ABCD2345"
                    className={`${inputCls(isLight)} max-w-[200px]`}
                    data-testid="world-settings-discord-roles-code"
                  />
                  <button type="button" className={goldBtn} onClick={() => void confirmLink()} disabled={busy || !code.trim()} data-testid="world-settings-discord-roles-confirm">
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    {t("discordRoles.confirmLink")}
                  </button>
                </div>
                <button
                  type="button"
                  className={chipBtn(isLight)}
                  onClick={() => void startLink(link.discordUserId ?? undefined)}
                  disabled={busy || !link.discordUserId}
                >
                  {t("discordRoles.resendCode")}
                </button>
              </div>
            ) : (
              <div className="mt-1.5 space-y-2" data-testid="world-settings-discord-roles-form">
                <p className={`text-sm ${muted}`}>{t("discordRoles.linkBody")}</p>
                <label className={`block text-sm font-semibold ${strong}`}>{t("discordRoles.discordUserIdLabel")}</label>
                <div className="flex flex-wrap gap-2">
                  <input
                    aria-label={t("discordRoles.discordUserIdLabel")}
                    value={discordId}
                    onChange={(e) => setDiscordId(e.target.value)}
                    placeholder="123456789012345678"
                    className={`${inputCls(isLight)} max-w-[260px]`}
                    data-testid="world-settings-discord-roles-user-id"
                  />
                  <button
                    type="button"
                    className={goldBtn}
                    onClick={() => void startLink()}
                    disabled={busy || !discordId.trim() || !link.botConnected}
                    data-testid="world-settings-discord-roles-start"
                  >
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                    {t("discordRoles.startLink")}
                  </button>
                </div>
                <p className={`text-xs ${muted}`}>{t("discordRoles.discordUserIdHint")}</p>
              </div>
            )}
          </div>

          <div className={`border-t pt-3 ${isLight ? "border-[#C9A84C]/25" : "border-white/10"}`}>
            <p className={`text-sm font-bold ${strong}`}>{t("discordRoles.mappingsTitle")}</p>
            <p className={`mt-1 text-sm ${muted}`}>{t("discordRoles.mappingsBody")}</p>
            {!mappings.guildId ? (
              <p className="mt-1.5 text-sm text-amber-400">{t("discordRoles.guildMissing")}</p>
            ) : null}
            {mappings.tiers.length === 0 ? (
              <p className={`mt-1.5 text-sm ${muted}`}>{t("discordRoles.noTiers")}</p>
            ) : (
              <ul className="mt-2 space-y-2" data-testid="world-settings-discord-roles-mappings">
                {mappings.tiers.map((tier) => (
                  <li key={tier.tierId} className="flex flex-wrap items-center gap-2">
                    <span className={`min-w-[120px] text-sm font-semibold ${strong}`}>{tier.tierName}</span>
                    <input
                      aria-label={t("discordRoles.roleIdLabel")}
                      value={roleDrafts[tier.tierId] ?? ""}
                      onChange={(e) => setRoleDrafts((d) => ({ ...d, [tier.tierId]: e.target.value }))}
                      placeholder={t("discordRoles.roleIdPlaceholder")}
                      className={`${inputCls(isLight)} max-w-[240px]`}
                    />
                    <button
                      type="button"
                      className={goldBtn}
                      onClick={() => void saveMapping(tier.tierId, roleDrafts[tier.tierId] ?? "")}
                      disabled={savingTier === tier.tierId || !mappings.guildId}
                      data-testid="world-settings-discord-roles-save"
                    >
                      {savingTier === tier.tierId ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                      {t("discordRoles.save")}
                    </button>
                    {tier.discordRoleId ? (
                      <button
                        type="button"
                        className={chipBtn(isLight)}
                        onClick={() => void saveMapping(tier.tierId, null)}
                        disabled={savingTier === tier.tierId}
                      >
                        <Eraser className="h-3.5 w-3.5" /> {t("discordRoles.clear")}
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {note && (
        <p className={`mt-2 ${noteFailed ? "text-xs font-semibold text-red-400" : noteCls(isLight)}`} data-testid="world-settings-discord-roles-note">
          {note}
        </p>
      )}
    </SectionShell>
  );
}

/* ═══ Discord webhook — the URL is a secret, never shown back ═══════ */

function DiscordSection({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const authHeaders = useAuthHeaders();
  const [status, setStatus] = useState<DiscordStatus | null>(null);
  const [url, setUrl] = useState("");
  const [showUrl, setShowUrl] = useState(false);
  const [channelName, setChannelName] = useState("");
  const [mentionEveryone, setMentionEveryone] = useState(false);
  const [saving, setSaving] = useState(false);
  /* A failed status load is NOT "not configured" — failures before
     any successful load get their own error state with a retry;
     once a status has loaded, a later failed refresh must NOT blank
     the loaded settings into the error state. (The card's own rule.) */
  const [loadError, setLoadError] = useState(false);
  /* 503 discord_not_ready is an honest "isn't switched on yet". */
  const [unavailable, setUnavailable] = useState(false);
  const statusLoadedRef = useRef(false);
  const [note, setNote] = useState<string | null>(null);
  const [noteFailed, setNoteFailed] = useState(false);
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  async function load() {
    try {
      const res = await fetch(DISCORD_STATUS_PATH, { headers: await authHeaders() });
      if (res.status === 503) {
        setUnavailable(true);
        setLoadError(false);
        return;
      }
      if (!res.ok) throw new Error("load failed");
      const s = normalizeDiscordStatus(await res.json());
      if (!s) throw new Error("load failed");
      setStatus(s);
      setChannelName(s.channel_name ?? "");
      setMentionEveryone(s.mention_everyone);
      statusLoadedRef.current = true;
      setLoadError(false);
      setUnavailable(false);
    } catch {
      if (!statusLoadedRef.current) setLoadError(true);
    }
  }

  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleSave() {
    if (!url.trim() && !status?.configured) {
      setNote(t("discordLive.pasteUrlHint"));
      setNoteFailed(true);
      return;
    }
    setSaving(true);
    setNote(null);
    try {
      const body: Record<string, unknown> = { mention_everyone: mentionEveryone };
      if (url.trim()) body.webhook_url = url.trim();
      if (channelName.trim()) body.channel_name = channelName.trim();
      const res = await fetch(DISCORD_WEBHOOK_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(apiErrorMessage(data, t("discordLive.saveFailedShort")));
      setNote(t("discordLive.connectedNote"));
      setNoteFailed(false);
      setUrl("");
      await load();
    } catch (e) {
      setNote(plainErrorText(e, t("discordLive.saveFailed")));
      setNoteFailed(true);
    } finally {
      setSaving(false);
    }
  }

  async function handleRemove() {
    setNote(null);
    const res = await fetch(DISCORD_WEBHOOK_PATH, {
      method: "DELETE",
      headers: await authHeaders(),
    }).catch(() => null);
    if (res?.ok) {
      setNote(t("discordLive.disconnectedNote"));
      setNoteFailed(false);
      await load();
    } else {
      /* A failed disconnect must not vanish silently — the
         still-connected state is not a choice. (The card's rule.) */
      setNote(t("discordLive.disconnectFailed"));
      setNoteFailed(true);
    }
  }

  return (
    <SectionShell
      isLight={isLight}
      icon={<MessageCircle className="h-4 w-4" />}
      title={t("discordLive.title")}
      testid="world-settings-discord"
    >
      {status?.configured && (
        <p className={`mb-2 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold ${
          isLight ? "border-emerald-600/40 bg-emerald-500/10 text-emerald-700" : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
        }`} data-testid="world-settings-discord-connected">
          <CheckCircle2 className="h-3.5 w-3.5" /> {t("discordLive.connectedBadge")}
        </p>
      )}
      <p className={`text-xs leading-relaxed ${muted}`}>
        {t("discordLive.descBefore")} <span className={`font-semibold ${strong}`}>{t("discordLive.liveNow")}</span> {t("discordLive.descAfter")}
      </p>

      {unavailable ? (
        <p className={`mt-3 rounded-xl border px-3 py-2.5 text-sm ${isLight ? "border-amber-500/40 bg-amber-400/10 text-[#6b5320]" : "border-amber-400/25 bg-amber-400/[0.05] text-amber-100/80"}`} data-testid="world-settings-discord-unavailable">
          {t("discordLive.unavailable")}
        </p>
      ) : loadError ? (
        <div className="mt-3" data-testid="world-settings-discord-error">
          <p className={`text-sm font-bold ${strong}`}>{t("discordLive.loadErrorTitle")}</p>
          <p className={`mt-1 text-xs ${muted}`}>
            {t("discordLive.loadErrorBody")}
          </p>
          <button type="button" onClick={() => void load()} className={`${goldBtn} mt-2`}>
            <RotateCcw className="h-3.5 w-3.5" /> {t("discordRoles.retry")}
          </button>
        </div>
      ) : (
        <>
          {status && !status.crypto_ready && (
            <p className={`mt-3 rounded-lg border px-3 py-2 text-xs ${isLight ? "border-amber-500/40 bg-amber-400/10 text-[#6b5320]" : "border-amber-400/20 bg-amber-400/10 text-amber-300/90"}`}>
              {t("discordLive.cryptoNotReady")}
            </p>
          )}
          <div className="mt-3 space-y-3">
            <label className="block">
              <span className={`text-[10px] font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
                {status?.configured ? t("discordLive.webhookLabelReplace") : t("discordLive.webhookLabel")}
              </span>
              <div className="relative mt-1.5">
                <input
                  type={showUrl ? "text" : "password"}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://discord.com/api/webhooks/…"
                  autoComplete="off"
                  spellCheck={false}
                  className={`${inputCls(isLight)} pr-11 font-mono`}
                  data-testid="world-settings-discord-url"
                />
                <button
                  type="button"
                  onClick={() => setShowUrl((v) => !v)}
                  className={`absolute right-3 top-1/2 -translate-y-1/2 ${muted}`}
                  aria-label={showUrl ? t("discordLive.hideUrlAria") : t("discordLive.showUrlAria")}
                  aria-pressed={showUrl}
                >
                  {showUrl ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className={`text-[10px] font-black uppercase tracking-[0.14em] ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>
                  {t("discordLive.channelLabel")}
                </span>
                <input
                  value={channelName}
                  onChange={(e) => setChannelName(e.target.value)}
                  placeholder={t("discordLive.channelPlaceholder")}
                  className={`${inputCls(isLight)} mt-1.5`}
                  data-testid="world-settings-discord-channel"
                />
              </label>
              <div className="flex items-end gap-2.5 pb-1">
                <DeskSwitch
                  isLight={isLight}
                  on={mentionEveryone}
                  label={t("discordLive.everyoneLabel")}
                  onToggle={(v) => setMentionEveryone(v)}
                  testid="world-settings-discord-everyone"
                />
                {mentionEveryone ? <Bell className="h-4 w-4 text-amber-300" /> : <BellOff className={`h-4 w-4 ${muted}`} />}
                <span className={`text-sm ${strong}`}>
                  {t("discordLive.everyoneBefore")} <span className="font-mono font-bold">@everyone</span> {t("discordLive.everyoneAfter")}
                </span>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving || (status != null && !status.crypto_ready)}
                className={goldBtn}
                data-testid="world-settings-discord-save"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
                {status?.configured ? t("discordLive.saveChanges") : t("discordLive.connect")}
              </button>
              {status?.configured && (
                <button
                  type="button"
                  onClick={() => void handleRemove()}
                  className={`${chipBtn(isLight)} border-red-400/50 font-black text-red-400`}
                  data-testid="world-settings-discord-remove"
                >
                  <Trash2 className="h-3.5 w-3.5" /> {t("discordLive.disconnect")}
                </button>
              )}
            </div>
          </div>
        </>
      )}
      {note && (
        <p className={`mt-2 ${noteFailed ? "text-xs font-semibold text-red-400" : noteCls(isLight)}`} data-testid="world-settings-discord-note">
          {note}
        </p>
      )}
    </SectionShell>
  );
}

/* ═══ Developer — API keys (plaintext shown exactly once) ═══════════ */

/* Stack-50 wave 4 (C4-13): the desk consumes the SAME developerApi keys
   as the 2D DeveloperApiSettings panel — one key set, both surfaces. */
const DEV_SCOPE_LABEL_KEYS: Record<string, string> = {
  "profile:read": "developerApi.scopeProfileRead",
  "content:read": "developerApi.scopeContentRead",
  "earnings:read": "developerApi.scopeEarningsRead",
  "generate:bio": "developerApi.scopeGenerateBio",
};
const DEV_EVENT_LABEL_KEYS: Record<string, string> = {
  "new-sale": "developerApi.eventNewSale",
  "new-follower": "developerApi.eventNewFollower",
  "new-member": "developerApi.eventNewMember",
};

function DeveloperSection({ isLight }: { isLight: boolean }) {
  const { t, i18n } = useTranslation();
  const authHeaders = useAuthHeaders();
  const { getAccessToken } = useAuth();
  const [load, setLoad] = useState<ApiKeysLoad | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const loadedRef = useRef(false);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>(["profile:read"]);
  const [creating, setCreating] = useState(false);
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [noteFailed, setNoteFailed] = useState(false);
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  async function loadKeys() {
    try {
      const res = await fetch(API_KEYS_PATH, { headers: await authHeaders() });
      if (res.status === 503) {
        setUnavailable(true);
        setLoadError(false);
        return;
      }
      if (!res.ok) throw new Error("load failed");
      const parsed = normalizeApiKeysLoad(await res.json());
      if (!parsed) throw new Error("load failed");
      setLoad(parsed);
      loadedRef.current = true;
      setLoadError(false);
      setUnavailable(false);
    } catch {
      if (!loadedRef.current) setLoadError(true);
    }
  }

  useEffect(() => { void loadKeys(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function createKey() {
    if (!name.trim() || picked.length === 0 || creating) return;
    setCreating(true);
    setNote(null);
    try {
      const res = await fetch(API_KEYS_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeaders()) },
        body: JSON.stringify({ name: name.trim(), scopes: picked }),
      });
      const data = (await res.json().catch(() => ({}))) as { plaintext?: string; message?: string };
      /* The cap refusal (409 api_key_limit_reached) carries the server's
         own plain words — surface THOSE, never a generic failure. */
      if (!res.ok) throw new Error(apiErrorMessage(data, "create failed"));
      setFreshKey(data.plaintext ?? null);
      setCopied(false);
      setName("");
      await loadKeys();
    } catch (err) {
      setNote(t("developerApi.deskNoteCreateFailed", { error: plainErrorText(err, t("developerApi.tryAgainDesc")) }));
      setNoteFailed(true);
    } finally {
      setCreating(false);
    }
  }

  async function revoke(id: string) {
    setRevoking(id);
    setNote(null);
    try {
      const res = await fetch(apiKeyPath(id), { method: "DELETE", headers: await authHeaders() });
      if (!res.ok) throw new Error("revoke failed");
      setNote(t("developerApi.deskNoteRevoked"));
      setNoteFailed(false);
      await loadKeys();
    } catch {
      setNote(t("developerApi.deskNoteRevokeFailed"));
      setNoteFailed(true);
    } finally {
      setRevoking(null);
    }
  }

  const activeKeyCount = load ? activeKeyCountOf(load) : 0;
  const activeKeyLimit = load ? activeKeyLimitOf(load) : 10;
  const atKeyCap = load !== null && activeKeyCount >= activeKeyLimit;

  return (
    <SectionShell
      isLight={isLight}
      icon={<KeyRound className="h-4 w-4" />}
      title={t("developerApi.title")}
      subtitle={t("developerApi.subtitle")}
      testid="world-settings-developer"
    >
      {unavailable ? (
        <p className={`flex items-center gap-2 text-sm ${strong}`} data-testid="world-settings-developer-unavailable">
          <AlertTriangle className="h-4 w-4 text-amber-400" />
          {t("developerApi.keysUnavailable")}
        </p>
      ) : loadError ? (
        <div className="flex flex-wrap items-center gap-3 text-sm" data-testid="world-settings-developer-error">
          <AlertTriangle className="h-4 w-4 text-red-400" />
          <span className={strong}>{t("developerApi.keysLoadError")}</span>
          <button type="button" onClick={() => void loadKeys()} className={`font-semibold underline ${strong}`}>{t("common.retry")}</button>
        </div>
      ) : load === null ? (
        <NativeLoadingState isLight={isLight} message={t("developerApi.loadingKeys")} />
      ) : (
        <div className="space-y-5">
          {freshKey && (
            <div className={`rounded-xl border p-3 ${isLight ? "border-amber-500/50 bg-amber-400/10" : "border-amber-400/50 bg-amber-400/10"}`} data-testid="world-settings-developer-fresh">
              <p className="text-sm font-bold text-amber-500">{t("developerApi.copyKeyNow")}</p>
              <p className={`mt-1 text-xs ${muted}`}>{t("developerApi.keyHashNote")}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className={`break-all rounded-lg px-3 py-2 text-xs ${isLight ? "bg-black/10 text-[#6b5320]" : "bg-black/60 text-amber-200"}`}>{freshKey}</code>
                <button
                  type="button"
                  onClick={() => { void navigator.clipboard.writeText(freshKey).then(() => setCopied(true)); }}
                  className={chipBtn(isLight)}
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? t("developerApi.copied") : t("common.copy")}
                </button>
                <button type="button" onClick={() => setFreshKey(null)} className={`text-xs font-semibold underline ${strong}`}>{t("developerApi.doneHideIt")}</button>
              </div>
            </div>
          )}

          <div>
            <p className={`text-sm font-bold ${strong}`}>{t("developerApi.createKeyTitle")}</p>
            <p className={`mt-1 text-xs ${muted}`}>
              {t("developerApi.activeKeysLine", { count: activeKeyCount, limit: activeKeyLimit })}
              {atKeyCap ? t("developerApi.atCapSuffix") : t("developerApi.underCapSuffix")}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <input
                aria-label={t("developerApi.keyNamePlaceholder")}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("developerApi.keyNamePlaceholder")}
                maxLength={60}
                className={`${inputCls(isLight)} sm:w-64`}
                data-testid="world-settings-developer-name"
              />
              <button
                type="button"
                onClick={() => void createKey()}
                disabled={!name.trim() || picked.length === 0 || creating}
                className={goldBtn}
                data-testid="world-settings-developer-create"
              >
                {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
                {t("developerApi.createKeyButton")}
              </button>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {load.availableScopes.map((s) => (
                <label key={s} className={`flex cursor-pointer items-center gap-2 text-sm ${strong}`}>
                  <input
                    type="checkbox"
                    checked={picked.includes(s)}
                    onChange={(e) => setPicked((p) => (e.target.checked ? [...p, s] : p.filter((x) => x !== s)))}
                    className="h-4 w-4 shrink-0 accent-amber-500"
                    data-testid={`world-settings-developer-scope-${s}`}
                  />
                  <span>{DEV_SCOPE_LABEL_KEYS[s] ? t(DEV_SCOPE_LABEL_KEYS[s]) : (API_SCOPE_LABELS[s] ?? s)}</span>
                  <code className={`text-[11px] ${muted}`}>{s}</code>
                </label>
              ))}
            </div>
          </div>

          <div>
            <p className={`text-sm font-bold ${strong}`}>{t("developerApi.yourKeys")}</p>
            {load.keys.length === 0 ? (
              <p className={`mt-1 text-xs ${muted}`}>{t("developerApi.noKeysYet")}</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {load.keys.map((k) => (
                  <li key={k.id} className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3 py-2.5 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-black/30"}`}>
                    <div className="min-w-0">
                      <p className={`truncate text-sm font-semibold ${strong}`}>{k.name} <code className={`ml-1 text-[11px] ${muted}`}>{k.keyPrefix}…</code></p>
                      <p className={`text-[11px] ${muted}`}>
                        {k.scopes.join(", ")} · {t("developerApi.metaCreated", { date: new Date(k.createdAt).toLocaleDateString(i18n.language) })}
                        {k.lastUsedAt ? ` · ${t("developerApi.metaLastUsed", { date: new Date(k.lastUsedAt).toLocaleDateString(i18n.language) })}` : ` · ${t("developerApi.metaNeverUsed")}`}
                        {k.revokedAt ? ` · ${t("developerApi.metaRevoked")}` : ""}
                      </p>
                    </div>
                    {!k.revokedAt && (
                      <button
                        type="button"
                        onClick={() => void revoke(k.id)}
                        disabled={revoking === k.id}
                        className={`${chipBtn(isLight)} border-red-400/50 font-black text-red-400`}
                        data-testid="world-settings-developer-revoke"
                      >
                        {revoking === k.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                        {t("developerApi.revoke")}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className={`rounded-xl border p-3 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-black/30"}`}>
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-[#d4af37]" />
              <p className={`text-sm font-bold ${strong}`}>{t("developerApi.docsTitle")}</p>
            </div>
            <div className={`mt-2 space-y-2 text-xs leading-relaxed ${muted}`}>
              <p>{t("developerApi.docsBasePathLabel")} <code>/api/v1</code> {t("developerApi.docsAuthLabel")} <code>Authorization: Bearer bdv_live_…</code></p>
              <p><code>GET /api/v1/me</code> (profile:read) {t("developerApi.docsEndpointMe")}<br />
                 <code>GET /api/v1/content</code> (content:read) {t("developerApi.docsEndpointContent")}<br />
                 <code>GET /api/v1/balance</code> (earnings:read) {t("developerApi.docsEndpointBalance")}<br />
                 <code>POST /api/v1/generate/bio</code> (generate:bio) {t("developerApi.docsBioBodyLabel")} {"{ niche, personality[], achievements?[], cta?, handle? }"}. {t("developerApi.docsBioCostStart")} <strong>{t("developerApi.docsBioCostAmount")}</strong> {t("developerApi.docsBioCostRest")} <code>Idempotency-Key</code> {t("developerApi.docsBioCostTail")}</p>
              <p>{t("developerApi.docsErrorsLead")} <code>{"{ error, message }"}</code>{t("developerApi.docsErrorsRest")}</p>
              <p><strong>{t("developerApi.docsNotInV1Label")}</strong> {t("developerApi.docsNotInV1")}</p>
            </div>
          </div>

          <DeveloperWebhooks isLight={isLight} getAccessToken={getAccessToken} />
        </div>
      )}
      {note && (
        <p className={`mt-2 ${noteFailed ? "text-xs font-semibold text-red-400" : noteCls(isLight)}`} data-testid="world-settings-developer-note">
          {note}
        </p>
      )}
    </SectionShell>
  );
}

/* ─── API webhooks — docked inside the Developer section, as on the
       page: register an https endpoint, a signing secret shown
       exactly once, pause/resume, delete, delivery history. Loads
       independently: unavailable says so plainly instead of taking
       the keys UI down with it. ─────────────────────────────────────── */

function DeveloperWebhooks({
  isLight, getAccessToken,
}: {
  isLight: boolean;
  getAccessToken: () => Promise<string | null>;
}) {
  const { t, i18n } = useTranslation();
  const [hooks, setHooks] = useState<WebhookPublic[] | null>(null);
  const [eventTypes, setEventTypes] = useState<string[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [url, setUrl] = useState("");
  const [pickedEvents, setPickedEvents] = useState<string[]>(["new-sale"]);
  const [creatingHook, setCreatingHook] = useState(false);
  const [freshSecret, setFreshSecret] = useState<string | null>(null);
  const [secretCopied, setSecretCopied] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[] | null>(null);
  const [deliveriesFailed, setDeliveriesFailed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  async function authHeadersLocal(): Promise<Record<string, string>> {
    const token = await getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  async function loadHooks() {
    try {
      const res = await fetch(API_WEBHOOKS_PATH, { headers: await authHeadersLocal() });
      if (!res.ok) throw new Error("load failed");
      const parsed = normalizeWebhooks(await res.json());
      if (!parsed) throw new Error("load failed");
      setHooks(parsed.webhooks);
      setEventTypes(parsed.eventTypes);
      setUnavailable(false);
    } catch {
      setUnavailable(true);
    }
  }

  useEffect(() => { void loadHooks(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function createHook() {
    if (!url.trim() || pickedEvents.length === 0 || creatingHook) return;
    setCreatingHook(true);
    setNote(null);
    try {
      const res = await fetch(API_WEBHOOKS_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await authHeadersLocal()) },
        body: JSON.stringify({ url: url.trim(), events: pickedEvents }),
      });
      const data = (await res.json().catch(() => ({}))) as { secret?: string; message?: string };
      if (!res.ok) throw new Error(apiErrorMessage(data, "create failed"));
      setFreshSecret(data.secret ?? null);
      setSecretCopied(false);
      setUrl("");
      await loadHooks();
    } catch (err) {
      setNote(t("developerApi.deskNoteWebhookCreateFailed", { error: plainErrorText(err, t("developerApi.tryAgainDesc")) }));
    } finally {
      setCreatingHook(false);
    }
  }

  async function setStatus(id: string, status: "paused" | "active") {
    setBusyId(id);
    setNote(null);
    try {
      const res = await fetch(apiWebhookPath(id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(await authHeadersLocal()) },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error("update failed");
      await loadHooks();
    } catch {
      setNote(t("developerApi.deskNoteWebhookUpdateFailed"));
    } finally {
      setBusyId(null);
    }
  }

  async function removeHook(id: string) {
    setBusyId(id);
    setNote(null);
    try {
      const res = await fetch(apiWebhookPath(id), { method: "DELETE", headers: await authHeadersLocal() });
      if (!res.ok) throw new Error("delete failed");
      if (historyFor === id) setHistoryFor(null);
      await loadHooks();
    } catch {
      setNote(t("developerApi.deskNoteWebhookDeleteFailed"));
    } finally {
      setBusyId(null);
    }
  }

  async function loadDeliveries(id: string) {
    setDeliveries(null);
    setDeliveriesFailed(false);
    try {
      const res = await fetch(webhookDeliveriesPath(id), { headers: await authHeadersLocal() });
      if (!res.ok) throw new Error("history failed");
      const parsed = normalizeDeliveries(await res.json());
      if (!parsed) throw new Error("history failed");
      setDeliveries(parsed);
    } catch {
      /* A failed history read is NOT "no deliveries" — the page's
         empty-lie fix, carried over. */
      setDeliveriesFailed(true);
    }
  }

  async function toggleHistory(id: string) {
    if (historyFor === id) {
      setHistoryFor(null);
      return;
    }
    setHistoryFor(id);
    await loadDeliveries(id);
  }

  return (
    <div className={`border-t pt-4 ${isLight ? "border-[#C9A84C]/25" : "border-white/10"}`}>
      <div className="flex items-center gap-2">
        <Webhook className="h-4 w-4 text-[#d4af37]" />
        <p className={`text-sm font-bold ${strong}`}>{t("developerApi.webhooksTitle")}</p>
      </div>
      <p className={`mt-1 text-xs leading-relaxed ${muted}`}>
        {t("developerApi.webhooksBlurb")}
      </p>

      {unavailable ? (
        <p className={`mt-3 flex items-center gap-2 text-sm ${strong}`} data-testid="world-settings-webhooks-unavailable">
          <AlertTriangle className="h-4 w-4 text-amber-400" />
          {t("developerApi.webhooksUnavailable")}
        </p>
      ) : hooks === null ? (
        <div className="mt-3 flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" /> <span className={muted}>{t("developerApi.loading")}</span></div>
      ) : (
        <div className="mt-4 space-y-5">
          {freshSecret && (
            <div className="rounded-xl border border-amber-400/50 bg-amber-400/10 p-3" data-testid="world-settings-webhooks-fresh">
              <p className="text-sm font-bold text-amber-500">{t("developerApi.copySecretNow")}</p>
              <p className={`mt-1 text-xs ${muted}`}>{t("developerApi.secretHashNote")}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className={`break-all rounded-lg px-3 py-2 text-xs ${isLight ? "bg-black/10 text-[#6b5320]" : "bg-black/60 text-amber-200"}`}>{freshSecret}</code>
                <button
                  type="button"
                  onClick={() => { void navigator.clipboard.writeText(freshSecret).then(() => setSecretCopied(true)); }}
                  className={chipBtn(isLight)}
                >
                  {secretCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {secretCopied ? t("developerApi.copied") : t("common.copy")}
                </button>
                <button type="button" onClick={() => setFreshSecret(null)} className={`text-xs font-semibold underline ${strong}`}>{t("developerApi.doneHideIt")}</button>
              </div>
            </div>
          )}

          <div>
            <p className={`text-sm font-bold ${strong}`}>{t("developerApi.registerEndpoint")}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <input
                aria-label={t("developerApi.webhookUrlAria")}
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder={t("developerApi.webhookUrlPlaceholder")}
                maxLength={2048}
                className={`${inputCls(isLight)} sm:max-w-md`}
                data-testid="world-settings-webhooks-url"
              />
              <button
                type="button"
                onClick={() => void createHook()}
                disabled={!url.trim() || pickedEvents.length === 0 || creatingHook}
                className={goldBtn}
                data-testid="world-settings-webhooks-create"
              >
                {creatingHook ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Webhook className="h-3.5 w-3.5" />}
                {t("developerApi.addWebhook")}
              </button>
            </div>
            <p className={`mt-1 text-[11px] ${muted}`}>{t("developerApi.httpsOnlyNote")}</p>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {eventTypes.map((ev) => (
                <label key={ev} className={`flex cursor-pointer items-center gap-2 text-sm ${strong}`}>
                  <input
                    type="checkbox"
                    checked={pickedEvents.includes(ev)}
                    onChange={(e) => setPickedEvents((p) => (e.target.checked ? [...p, ev] : p.filter((x) => x !== ev)))}
                    className="h-4 w-4 shrink-0 accent-amber-500"
                  />
                  <span>{DEV_EVENT_LABEL_KEYS[ev] ? t(DEV_EVENT_LABEL_KEYS[ev]) : (WEBHOOK_EVENT_LABELS[ev] ?? ev)}</span>
                  <code className={`text-[11px] ${muted}`}>{ev}</code>
                </label>
              ))}
            </div>
          </div>

          <div>
            <p className={`text-sm font-bold ${strong}`}>{t("developerApi.yourEndpoints")}</p>
            {hooks.length === 0 ? (
              <p className={`mt-1 text-xs ${muted}`}>{t("developerApi.noEndpointsYet")}</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {hooks.map((h) => (
                  <li key={h.id} className={`rounded-xl border px-3 py-2.5 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-black/30"}`}>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className={`truncate text-sm font-semibold ${strong}`}>{h.url}</p>
                        <p className={`text-[11px] ${muted}`}>
                          {h.events.join(", ")} · {t("developerApi.endpointSecretLabel")} {h.secretPrefix}… · {t("developerApi.metaCreated", { date: new Date(h.createdAt).toLocaleDateString(i18n.language) })}
                          {" · "}<strong>{h.status}</strong>
                          {h.consecutiveFailures > 0 ? ` · ${t(h.consecutiveFailures === 1 ? "developerApi.failedDeliveryOne" : "developerApi.failedDeliveriesMany", { count: h.consecutiveFailures })}` : ""}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void toggleHistory(h.id)}
                          className={chipBtn(isLight)}
                          data-testid="world-settings-webhooks-history"
                        >
                          <History className="h-3.5 w-3.5" /> {t("developerApi.deliveries")}
                        </button>
                        {h.status === "active" ? (
                          <button
                            type="button"
                            onClick={() => void setStatus(h.id, "paused")}
                            disabled={busyId === h.id}
                            className={chipBtn(isLight)}
                          >
                            <Pause className="h-3.5 w-3.5" /> {t("developerApi.pause")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void setStatus(h.id, "active")}
                            disabled={busyId === h.id}
                            className={chipBtn(isLight)}
                          >
                            <Play className="h-3.5 w-3.5" /> {h.status === "disabled" ? t("developerApi.reenable") : t("developerApi.resume")}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void removeHook(h.id)}
                          disabled={busyId === h.id}
                          className={`${chipBtn(isLight)} border-red-400/50 font-black text-red-400`}
                        >
                          {busyId === h.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                          {t("common.delete")}
                        </button>
                      </div>
                    </div>
                    {historyFor === h.id && (
                      <div className={`mt-3 border-t pt-2 ${isLight ? "border-[#C9A84C]/25" : "border-white/10"}`}>
                        {deliveriesFailed ? (
                          <p className="flex flex-wrap items-center gap-2 text-xs text-red-400" data-testid="world-settings-webhooks-deliveries-error">
                            {t("webhookDeliveries.loadError")}
                            <button type="button" onClick={() => void loadDeliveries(h.id)} className={chipBtn(isLight)}>
                              {t("webhookDeliveries.retry")}
                            </button>
                          </p>
                        ) : deliveries === null ? (
                          <p className={`flex items-center gap-2 text-xs ${muted}`}><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("developerApi.loadingDeliveries")}</p>
                        ) : deliveries.length === 0 ? (
                          <p className={`text-xs ${muted}`}>{t("developerApi.noDeliveriesYet")}</p>
                        ) : (
                          <ul className="space-y-1">
                            {deliveries.map((d) => (
                              <li key={d.id} className={`text-[11px] ${muted}`}>
                                {new Date(d.createdAt).toLocaleString(i18n.language)} · {d.eventType} · {t("developerApi.attemptWord")} {d.attempt} ·{" "}
                                <strong>{d.status}</strong>
                                {d.responseStatus ? ` (HTTP ${d.responseStatus})` : ""}
                                {d.error ? ` · ${d.error}` : ""} · {t("developerApi.eventWord")} {d.eventId.slice(0, 8)}…
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className={`rounded-xl border p-3 ${isLight ? "border-[#C9A84C]/40 bg-white/50" : "border-white/10 bg-black/30"}`}>
            <p className={`text-sm font-bold ${strong}`}>{t("developerApi.verifyTitle")}</p>
            <div className={`mt-2 space-y-2 text-xs leading-relaxed ${muted}`}>
              <p>{t("developerApi.verifyIntro")} <code>X-BDV-Event-Id</code> {t("developerApi.verifyDedupe")} <code>X-BDV-Timestamp</code>, {t("developerApi.verifyAnd")} <code>X-BDV-Signature: t=&lt;timestamp&gt;,v1=&lt;signature&gt;</code>. {t("developerApi.verifyBodyLead")} <code>{"{ id, type, createdAt, data }"}</code>{t("developerApi.verifyAmounts")}</p>
              <p>{t("developerApi.verifyStepsLead")} <code>key = SHA-256(secret)</code> {t("developerApi.verifyStepsMid1")} <code>HMAC-SHA256(key, timestamp + "." + rawBody)</code> {t("developerApi.verifyStepsMid2")} <code>v1</code>{t("developerApi.verifyStepsEnd")}</p>
            </div>
          </div>
        </div>
      )}
      {note && (
        <p className="mt-2 text-xs font-semibold text-red-400" data-testid="world-settings-webhooks-note">
          {note}
        </p>
      )}
    </div>
  );
}

/* ═══ The Vault — package the everything archive, poll, download ════ */

const VAULT_POLL_MS = 3000;

function VaultSection({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  const { getAccessToken } = useAuth();
  const [view, setView] = useState<VaultJobView | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const phase = vaultPhaseOf(view);
  const muted = isLight ? "text-[#6B5B36]" : "text-white/50";
  const strong = isLight ? "text-[#2a1e07]" : "text-white";

  async function authedFetch(path: string, init?: RequestInit): Promise<Response> {
    const token = await getAccessToken();
    return fetch(path, {
      ...init,
      headers: {
        ...(init?.headers ?? {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  }

  function stopPolling() {
    if (timer.current) {
      clearInterval(timer.current);
      timer.current = null;
    }
  }

  async function pollOnce(jobId: string) {
    try {
      const res = await authedFetch(vaultJobPath(jobId));
      if (!res.ok) throw new Error();
      const next = (await res.json()) as VaultJobView;
      setView(next);
      if (next.state === "done" || next.state === "failed") stopPolling();
    } catch {
      // A single failed poll is not a failed Vault — the next tick retries.
    }
  }

  function startPolling(jobId: string) {
    stopPolling();
    timer.current = setInterval(() => {
      void pollOnce(jobId);
    }, VAULT_POLL_MS);
  }

  useEffect(() => stopPolling, []);

  async function startVault() {
    if (starting || phase === "working") return;
    setStarting(true);
    setError(null);
    try {
      const res = await authedFetch(VAULT_PATH, { method: "POST" });
      if (!res.ok) throw new Error();
      const next = (await res.json()) as VaultJobView;
      setView(next);
      if (next.state === "queued" || next.state === "active") startPolling(next.jobId);
    } catch {
      setError(t("settings.vaultError"));
    } finally {
      setStarting(false);
    }
  }

  return (
    <SectionShell
      isLight={isLight}
      icon={<Archive className="h-4 w-4" />}
      title={t("settings.vaultTitle")}
      subtitle={t("settings.vaultDescription")}
      testid="world-settings-vault"
    >
      {phase === "idle" || phase === "failed" ? (
        <button
          type="button"
          onClick={() => { void startVault(); }}
          disabled={starting}
          className={goldBtn}
          data-testid="world-settings-vault-start"
        >
          {starting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Archive className="h-3.5 w-3.5" />}
          {phase === "failed" ? t("settings.vaultRetry") : t("settings.vaultStart")}
        </button>
      ) : null}

      {phase === "working" && view ? (
        <div data-testid="world-settings-vault-working">
          <div className={`flex items-center gap-2 text-sm font-semibold ${strong}`}>
            <Loader2 className="h-4 w-4 animate-spin text-[#d4af37]" />
            <span>{view.stage}</span>
          </div>
          <div
            className={`mt-3 h-2 w-full overflow-hidden rounded-full ${isLight ? "bg-black/10" : "bg-white/10"}`}
            role="progressbar"
            aria-valuenow={view.progress}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="h-full rounded-full bg-[#d4af37] transition-all duration-500"
              style={{ width: `${Math.max(0, Math.min(100, view.progress))}%` }}
            />
          </div>
        </div>
      ) : null}

      {phase === "ready" && view?.result ? (
        <div className="space-y-3" data-testid="world-settings-vault-ready">
          <p className={`text-sm ${muted}`}>
            {t("settings.vaultReady", {
              files: view.result.fileCount,
              size: formatVaultBytes(view.result.sizeBytes),
            })}
            {view.result.skippedCount > 0
              ? ` ${t("settings.vaultSkipped", { count: view.result.skippedCount })}`
              : ""}
          </p>
          {view.downloadUrl ? (
            <a href={view.downloadUrl} className={goldBtn} data-testid="world-settings-vault-download">
              <Download className="h-3.5 w-3.5" />
              {t("settings.vaultDownload")}
            </a>
          ) : (
            <p className={`text-sm ${muted}`}>{t("settings.vaultLinkPending")}</p>
          )}
        </div>
      ) : null}

      {phase === "failed" && view?.error ? (
        <p className="mt-3 text-sm text-red-400">{view.error}</p>
      ) : null}
      {error ? <p className="mt-3 text-sm text-red-400" data-testid="world-settings-vault-error">{error}</p> : null}
    </SectionShell>
  );
}

/* ═══ The desk — every remaining Settings card, in the page's order ═ */

export function AccountSettingsDesk({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3" data-testid="world-account-settings-desk">
      <EmailSection isLight={isLight} />
      {/* W9-B10 — the Passkey Manager, mounted whole beside the
          change-email door (its 2D docking is the Settings page):
          list, register, delete. */}
      <div data-testid="world-settings-passkeys">
        <PasskeyManager />
      </div>
      <SoundSection isLight={isLight} />
      <PushSection isLight={isLight} />
      <EnabledToggleSection
        isLight={isLight}
        path={MONTH_WRAPPED_PREFS_PATH}
        testid="world-settings-month-wrapped"
        icon={<CalendarRange className="h-4 w-4" />}
        title={t("monthWrapped.settingsTitle", { defaultValue: "Your Month, Wrapped" })}
        subtitle={t("monthWrapped.settingsSubtitle", { defaultValue: "A monthly recap of your real plays, sales and new fans, waiting in Analytics." })}
        toggleTitle={t("monthWrapped.toggleTitle", { defaultValue: "Make my monthly Wrapped" })}
        toggleDesc={t("monthWrapped.toggleDesc", {
          defaultValue: "On: one recap per month is made from your real numbers and docked in Analytics — it shares only when you tap Share. Off: no recap is made at all.",
        })}
        savedText={t("monthWrapped.saved", { defaultValue: "Wrapped preference saved." })}
        saveFailedText={t("monthWrapped.saveFailed", { defaultValue: "Couldn't save — try again." })}
        loadErrorText={t("monthWrapped.loadError", { defaultValue: "Couldn't load your Wrapped preference." })}
        retryText={t("monthWrapped.retry", { defaultValue: "Retry" })}
      />
      <CurrencySection isLight={isLight} />
      <EnabledToggleSection
        isLight={isLight}
        path={VIRAL_SPIKE_PREFS_PATH}
        testid="world-settings-viral-spike"
        icon={<Flame className="h-4 w-4" />}
        title={t("settings.viralSpike.title")}
        subtitle={t("settings.viralSpike.subtitle")}
        toggleTitle={t("settings.viralSpike.toggleTitle")}
        toggleDesc={t("settings.viralSpike.toggleDesc")}
        savedText={t("settings.viralSpike.saved")}
        saveFailedText={t("settings.viralSpike.saveFailed")}
        loadErrorText={t("settings.viralSpike.loadError")}
        retryText={t("settings.viralSpike.retry")}
      />
      <SecondLifeSection isLight={isLight} />
      <EnabledToggleSection
        isLight={isLight}
        path={FEEDBACK_PREFS_PATH}
        testid="world-settings-feedback"
        icon={<MessageSquareHeart className="h-4 w-4" />}
        title={t("settings.feedbackPrompts.title")}
        subtitle={t("settings.feedbackPrompts.subtitle")}
        toggleTitle={t("settings.feedbackPrompts.toggleTitle")}
        toggleDesc={t("settings.feedbackPrompts.toggleDesc")}
        savedText={t("settings.feedbackPrompts.saved")}
        saveFailedText={t("settings.feedbackPrompts.saveFailed")}
        loadErrorText={t("settings.feedbackPrompts.loadError")}
        retryText={t("settings.feedbackPrompts.retry")}
      />
      <GroupDigestSection isLight={isLight} />
      <ContentWarningSection isLight={isLight} />
      <DiscordSection isLight={isLight} />
      <DiscordRoleSyncSection isLight={isLight} />
      <DeveloperSection isLight={isLight} />
      <VaultSection isLight={isLight} />
    </div>
  );
}
