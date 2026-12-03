import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, Mail } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { getSupabase } from "@/lib/supabase";
import { plainErrorText } from "@/lib/api-error";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";

/* ─── Account email (EMAIL DOORS, Nov 13) ────────────────────────────────
   The change-email door. Settings carried no email control at all, so
   the (delivered-proven) change-email confirmation template could never
   fire for a real member. The save calls supabase.auth.updateUser
   ({ email }) — the reset-password page's proven pattern — and Supabase
   sends the confirmation to the NEW address; the account email only
   actually changes when the member taps that link, so after a save the
   card sits in an honest pending state naming the new address, and the
   current email stays on show until then. Same-as-current, bad format,
   and update refusals all answer in plain words in place. */
export function AccountEmailSettings() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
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
    <section
      className={`rounded-2xl border p-5 md:p-6 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}
      data-testid="account-email-settings"
    >
      <div className="flex items-center gap-3">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-primary/30 bg-primary/10">
          <Mail className="h-4 w-4 text-primary" />
        </span>
        <div>
          <h2 className={`text-lg font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>
            {t("settings.emailTitle", { defaultValue: "Account email" })}
          </h2>
          <p className={`text-xs ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
            {t("settings.emailDescription", { defaultValue: "The email you sign in with — and where your account emails go." })}
          </p>
        </div>
      </div>

      <div className="mt-5">
        <p className={`text-xs font-semibold uppercase tracking-wider ${isLight ? "text-[#8a6d2f]" : "text-white/50"}`}>
          {t("settings.emailCurrentLabel", { defaultValue: "Current email" })}
        </p>
        <p data-testid="account-email-current" className={`mt-1 text-sm font-semibold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>
          {currentEmail}
        </p>
      </div>

      {pendingEmail ? (
        <div
          data-testid="account-email-pending"
          className={`mt-5 rounded-xl border px-4 py-3 ${isLight ? "border-[#C9A84C]/50 bg-[#FDFBF5]/80" : "border-[#c9a84c]/40 bg-white/5"}`}
        >
          <p className={`text-sm font-bold ${isLight ? "text-[#6b5320]" : "text-[#e8c86a]"}`}>
            {t("settings.emailPendingTitle", { defaultValue: "Check your new inbox" })}
          </p>
          <p className={`mt-1 text-xs ${isLight ? "text-[#6B5B36]" : "text-white/60"}`}>
            {t("settings.emailPendingBody", { email: pendingEmail, defaultValue: "We sent a confirmation email to {{email}}. Tap the link in it to finish the change — until then, you keep signing in with your current email." })}
          </p>
        </div>
      ) : (
        <form onSubmit={onSave} className="mt-5 flex flex-wrap gap-2">
          <input
            data-testid="input-new-email"
            type="email"
            aria-label={t("settings.emailNewPlaceholder", { defaultValue: "New email address" })}
            placeholder={t("settings.emailNewPlaceholder", { defaultValue: "New email address" })}
            value={newEmail}
            onChange={(e) => { setNewEmail(e.target.value); if (error) setError(null); }}
            disabled={saving}
            className={`w-full sm:w-64 rounded-xl border px-3 py-2.5 text-sm outline-none ${
              isLight
                ? "border-[#C9A84C]/50 bg-[#FCF7EA] text-[#2A1E07] placeholder:text-[#8a6d2f]/50 focus:border-[#C9A84C]"
                : "border-white/15 bg-black/50 text-white placeholder:text-white/50 focus:border-primary/50"
            }`}
          />
          <button
            data-testid="btn-change-email"
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] px-4 py-2.5 text-sm font-semibold text-black transition hover:brightness-110 disabled:opacity-60"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {saving
              ? t("settings.emailSending", { defaultValue: "Sending…" })
              : t("settings.emailSaveButton", { defaultValue: "Change email" })}
          </button>
        </form>
      )}

      {error && (
        <p role="alert" data-testid="account-email-error" className={`mt-3 text-sm ${isLight ? "text-red-700" : "text-red-400"}`}>
          {error}
        </p>
      )}
    </section>
  );
}
