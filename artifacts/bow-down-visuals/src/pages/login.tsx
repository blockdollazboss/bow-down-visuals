import { plainErrorText } from "../lib/api-error";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useAuth } from "@/contexts/AuthContext";
import { getSupabase } from "@/lib/supabase";
import { SocialSignInButtons, type SocialProvider } from "@/components/SocialSignInButtons";
import { QRLoginButton } from "@/components/QRLogin";
import { PasskeyLoginButton } from "@/components/Passkey";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2 } from "lucide-react";
import { Link } from "wouter";
import { usePageTitle } from "@/hooks/use-page-title";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useTranslation } from "react-i18next";
import { BowTestLogo } from "@/components/BowTestLogo";
import SpotlightPromo from "@/components/SpotlightPromo";
import { mediaUrl } from "@/lib/media-cdn";
import { postLoginPath } from "@/lib/auth-next";
import {
  RESEND_COOLDOWN_MS,
  cooldownSecondsLeft,
  isResendThrottleError,
  isUnconfirmedSignInError,
  resendConfirmationEmail,
} from "@/lib/resend-confirmation";
import { safeNextPath } from "@/lib/auth-next";
import ExtensionPromoBadge from "@/components/ExtensionPromoBadge";

export default function Login() {
  const { t } = useTranslation();
  // Theme-aware video: light theme gets the sign-in action video, dark gets the drone video
  const isLight = useIsLightTheme();
  const schema = z.object({
    email: z.string().email(t("auth.invalidEmail")),
    password: z.string().min(6, t("auth.passwordMinLength")),
  });
  usePageTitle(t("auth.pageTitle"), t("auth.pageDescription"));
  const { signIn, signInWithProvider, signInWithOtp, user, loading: authLoading } = useAuth();
  const [, setLocation] = useLocation();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [socialLoading, setSocialLoading] = useState<SocialProvider | null>(null);
  const [resetMode, setResetMode] = useState(false);
  const [resetEmail, setResetEmail] = useState("");
  const [resetLoading, setResetLoading] = useState(false);
  const [resetSent, setResetSent] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  /* Magic-link sign-in (EMAIL DOORS, Nov 13): the third toolbar mode,
   * shaped exactly like reset mode — the member enters their email, we
   * ask Supabase to send the sign-in link (the dashboard's Magic Link
   * template), and the mode swaps to a plain "check your email" state.
   * Send failures and Supabase rate-limit refusals surface verbatim in
   * magicError — never a silent spinner, never a fake success. */
  const [magicMode, setMagicMode] = useState(false);
  const [magicEmail, setMagicEmail] = useState("");
  const [magicLoading, setMagicLoading] = useState(false);
  const [magicSent, setMagicSent] = useState(false);
  const [magicError, setMagicError] = useState<string | null>(null);

  /* Resend confirmation email (payfix Fix 3): sign-in failing as
   * "Email not confirmed" used to strand users — the only recovery
   * was re-submitting /signup. `unconfirmedEmail` is set by that exact
   * failure; `resendOpen` is the always-discoverable path from the
   * login form. The send is gated by a sending flag + a cooldown so
   * one click fires exactly one Supabase resend. */
  const [unconfirmedEmail, setUnconfirmedEmail] = useState<string | null>(null);
  const [resendOpen, setResendOpen] = useState(false);
  const [resendSending, setResendSending] = useState(false);
  const [resendSent, setResendSent] = useState(false);
  const [resendError, setResendError] = useState<string | null>(null);
  const [resendCooldownUntil, setResendCooldownUntil] = useState(0);
  const [cooldownNow, setCooldownNow] = useState(() => Date.now());
  useEffect(() => {
    if (!resendCooldownUntil) return;
    setCooldownNow(Date.now());
    const id = window.setInterval(() => setCooldownNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [resendCooldownUntil]);
  const resendCooldownLeft = cooldownSecondsLeft(resendCooldownUntil, cooldownNow);
  const showResend = !resetMode && !magicMode && (unconfirmedEmail !== null || resendOpen);

  /* Session-expiry notice: the self-healing session guard lands here with
   * ?session=expired after clearing a dead session. Show a friendly banner
   * once, then clean the param so a refresh doesn't re-show it. */
  const [sessionExpired, setSessionExpired] = useState(false);
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("session") === "expired") {
        setSessionExpired(true);
        params.delete("session");
        const clean = window.location.pathname + (params.toString() ? `?${params.toString()}` : "");
        window.history.replaceState({}, "", clean);
      }
    } catch {
      /* ignore — notice is a nicety, never a blocker */
    }
  }, []);

  const form = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { email: "", password: "" },
  });

  /* Post-login destination: a valid ?next= (sent by the pre-save and
     unlock pages) wins; everyone else lands on the default. This also
     covers the QR/passkey buttons — they reload the page on success,
     and this effect is what fires once the session lands. */
  useEffect(() => {
    if (!authLoading && user) {
      setLocation(postLoginPath(window.location.search));
    }
  }, [authLoading, user, setLocation]);


  async function onSubmit(values: z.infer<typeof schema>) {
    setLoading(true);
    setError(null);
    setResendSent(false);
    setResendError(null);
    const { error } = await signIn(values.email, values.password);
    if (error) {
      setError(error);
      /* Surface the resend control exactly when the failure is an
       * unconfirmed email; any other failure clears a stale surface. */
      setUnconfirmedEmail(isUnconfirmedSignInError(error) ? values.email : null);
      setLoading(false);
    } else {
      setLocation(postLoginPath(window.location.search));
    }
  }

  /* One click = one resend. The sending flag blocks re-entry while the
   * call is in flight; after an attempt reaches the server (success OR
   * a Supabase throttle refusal) the cooldown disables the button, so
   * the endpoint can never be hammered from this control. */
  async function onResendConfirmation() {
    if (resendSending || resendCooldownLeft > 0) return;
    const email = (unconfirmedEmail ?? form.getValues("email")).trim();
    if (!email) {
      setResendError(t("auth.resendNeedsEmail", { defaultValue: "Enter your email above first, then resend." }));
      return;
    }
    setResendSending(true);
    setResendError(null);
    try {
      const { error } = await resendConfirmationEmail(getSupabase(), email, window.location.origin);
      if (error) {
        setResendError(error);
        if (isResendThrottleError(error)) {
          setResendCooldownUntil(Date.now() + RESEND_COOLDOWN_MS);
        }
      } else {
        setResendSent(true);
        setResendCooldownUntil(Date.now() + RESEND_COOLDOWN_MS);
      }
    } catch (err) {
      setResendError(plainErrorText(err, t("auth.somethingWentWrong")));
    } finally {
      setResendSending(false);
    }
  }

  async function onSocialSignIn(provider: SocialProvider) {
    setSocialLoading(provider);
    setError(null);
    /* On success the browser leaves for the provider's consent screen, so
     * this only resolves when something failed before the redirect. */
    const { error } = await signInWithProvider(provider);
    if (error) {
      setError(error);
      setSocialLoading(null);
    }
  }


  async function onResetSubmit(e: React.FormEvent) {
    e.preventDefault();
    const email = resetEmail.trim();
    if (!email) return;
    setResetLoading(true);
    setResetError(null);
    try {
      const client = getSupabase();
      const { error } = await client.auth.resetPasswordForEmail(email, {
        /* Land on our reset page so the user can actually set the new
         * password — without this the recovery link drops them on the site
         * root with no way to finish the reset. */
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) {
        setResetError(error.message);
      } else {
        setResetSent(true);
      }
    } catch (err) {
      setResetError(plainErrorText(err, t("auth.somethingWentWrong")));
    } finally {
      setResetLoading(false);
    }
  }

  async function onMagicSubmit(e: React.FormEvent) {
    e.preventDefault();
    const email = magicEmail.trim();
    if (!email) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setMagicError(t("auth.invalidEmail"));
      return;
    }
    setMagicLoading(true);
    setMagicError(null);
    try {
      const { error } = await signInWithOtp(email);
      if (error) {
        setMagicError(error);
      } else {
        setMagicSent(true);
      }
    } catch (err) {
      setMagicError(plainErrorText(err, t("auth.somethingWentWrong")));
    } finally {
      setMagicLoading(false);
    }
  }

  /* The "Sign up free" link carries a valid ?next= across, so a guest
   * bounced from a locked page who creates an account instead of
   * signing in still lands where they were headed — signup honors
   * the same return path from there (audit §4.2, signup parity). */
  const signupHref = (() => {
    if (typeof window === "undefined") return "/signup";
    const next = safeNextPath(window.location.search);
    return next ? `/signup?next=${encodeURIComponent(next)}` : "/signup";
  })();

  const bgVideoRef = useRef<HTMLVideoElement>(null);
  const scrubTarget = useRef<number | null>(null);
  const scrubRaf = useRef<number>(0);

  // Pro-grade mouse scrub: 1:1 tracking, frame-throttled so seeks never stutter.
  // Uses fastSeek() where available (built for scrubbing) with dense
  // keyframes in the source file for near-instant seeks.
  useEffect(() => {
    const tick = () => {
      const video = bgVideoRef.current;
      const target = scrubTarget.current;
      if (video && target !== null && video.duration && isFinite(video.duration) && video.readyState >= 2) {
        if (Math.abs(video.currentTime - target) > 0.02) {
          const v = video as HTMLVideoElement & { fastSeek?: (t: number) => void };
          if (typeof v.fastSeek === "function") v.fastSeek(target);
          else video.currentTime = target;
        }
      }
      scrubRaf.current = requestAnimationFrame(tick);
    };
    scrubRaf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(scrubRaf.current);
  }, []);

  const handleMouseScrub = (e: React.MouseEvent) => {
    const video = bgVideoRef.current;
    if (!video || !video.duration || !isFinite(video.duration)) return;
    const ratio = Math.min(Math.max(e.clientX / window.innerWidth, 0), 1);
    scrubTarget.current = ratio * video.duration;
  };

  return (
    <div className="min-h-screen flex flex-col relative overflow-hidden no-throne-bg"
      onMouseMove={handleMouseScrub}
    >
      {/* Session-expiry notice from the self-healing session guard */}
      {sessionExpired && (
        <div className="relative z-20 mx-auto mt-4 max-w-md px-4 animate-[fadeSlideIn_0.5s_ease-out_both]">
          <p className={`rounded-xl border px-4 py-3 text-center text-sm font-medium backdrop-blur-xl ${
            isLight
              ? "border-[#c9a84c]/50 bg-[#FDFBF5]/90 text-[#6b5320]"
              : "border-[#c9a84c]/40 bg-[#171208]/70 text-[#e8c86a]"
          }`}>
            Your session expired — please sign in again.
          </p>
        </div>
      )}
      {/* Drone video background — scrub through with your mouse, full brightness.
          Theme-aware: light gets the sign-in action video, dark gets the drone footage. */}
      <video
        ref={bgVideoRef}
        key={isLight ? "light" : "dark"}
        src={mediaUrl(isLight ? "videos/signin-light-action.mp4" : "videos/signin-drone-bg.mp4")}
        muted
        playsInline
        preload="metadata"
        disablePictureInPicture
        className="auth-video pointer-events-none absolute inset-0 h-full w-full object-cover"
      />
      {/* Spotlight Takeover promo — "this spot is for sale" over the video */}
      <SpotlightPromo />
      <ExtensionPromoBadge />
      {/* Stage: video breathing room */}
      <main className="flex-1 relative z-10" aria-hidden />

      {/* Bottom sign-in toolbar */}
      <footer className="auth-footer relative z-10 border-t border-[#c9a84c]/25 bg-[#171208]/65 backdrop-blur-xl px-4 py-3 animate-[fadeSlideIn_0.7s_ease-out_0.2s_both]">
        <div className="mx-auto max-w-4xl">
          {(error || form.formState.errors.email || form.formState.errors.password) && !resetMode && !magicMode && (
            <p className="mb-2 text-center text-xs text-destructive">
              {error || form.formState.errors.email?.message || form.formState.errors.password?.message}
            </p>
          )}
          {showResend && (
            <div
              data-testid="resend-confirmation-panel"
              className={`mb-2 rounded-xl border px-4 py-3 text-center backdrop-blur-xl ${
                isLight
                  ? "border-[#c9a84c]/50 bg-[#FDFBF5]/90"
                  : "border-[#c9a84c]/40 bg-[#171208]/70"
              }`}
            >
              <p className={`text-xs font-medium ${isLight ? "text-[#6b5320]" : "text-[#e8c86a]"}`}>
                {unconfirmedEmail
                  ? t("auth.resendUnconfirmedTitle", { defaultValue: "Your email isn't confirmed yet." })
                  : t("auth.resendPrompt", { defaultValue: "Didn't get the confirmation email?" })}
              </p>
              {resendSent && (
                <p data-testid="resend-confirmation-sent" className={`mt-1 text-xs ${isLight ? "text-[#6B5B36]" : "text-white/70"}`}>
                  {t("auth.resendSent", { defaultValue: "Confirmation email sent — check your inbox and tap the link to finish signing up." })}
                </p>
              )}
              {resendError && <p className="mt-1 text-xs text-destructive">{resendError}</p>}
              <Button
                data-testid="btn-resend-confirmation"
                type="button"
                onClick={onResendConfirmation}
                disabled={resendSending || resendCooldownLeft > 0}
                className="mt-2 h-9 px-4 text-xs font-semibold bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black hover:brightness-110 disabled:opacity-60"
              >
                {resendSending ? (
                  <><Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> {t("auth.resendSending", { defaultValue: "Sending…" })}</>
                ) : resendCooldownLeft > 0 ? (
                  t("auth.resendCooldown", { seconds: resendCooldownLeft, defaultValue: "Resend again in {{seconds}}s" })
                ) : resendSent ? (
                  t("auth.resendAgain", { defaultValue: "Resend again" })
                ) : (
                  t("auth.resendConfirmation", { defaultValue: "Resend confirmation email" })
                )}
              </Button>
            </div>
          )}
          {resetMode ? (
            resetSent ? (
              <div className="flex items-center justify-center gap-3 text-sm">
                <p className="text-white/80">{t("auth.resetLinkSent")}</p>
                <button
                  type="button"
                  onClick={() => { setResetMode(false); setResetSent(false); setResetEmail(""); }}
                  className="text-[#c9a84c] hover:underline font-medium py-2"
                >
                  {t("auth.backToSignIn")}
                </button>
              </div>
            ) : (
              <form onSubmit={onResetSubmit} className="flex items-center justify-center gap-2 flex-wrap">
                <Input
                  data-testid="input-reset-email"
                  type="email"
                  aria-label={t("auth.email")}
                  placeholder={t("auth.emailPlaceholder")}
                  className={`h-11 w-full sm:w-56 text-sm focus:border-[#c9a84c]/60 ${isLight ? "bg-[#FDFBF5] border-[#c9a84c]/40 text-[#2A2118] placeholder:text-[#8a6d2f]/50" : "bg-white/5 border-white/10 text-white placeholder:text-white/50"}`}
                  value={resetEmail}
                  onChange={(e) => { setResetEmail(e.target.value); if (resetError) setResetError(null); }}
                />
                {resetError && <span className="text-xs text-destructive">{resetError}</span>}
                <Button data-testid="btn-reset-password" type="submit" className="h-11 w-full sm:w-auto text-sm font-semibold bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black hover:brightness-110" disabled={resetLoading}>
                  {resetLoading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> {t("auth.sending")}</> : t("auth.sendResetLink")}
                </Button>
                <button type="button" onClick={() => setResetMode(false)} className="text-xs text-white/50 hover:text-white hover:underline font-medium py-2">
                  {t("auth.backToSignIn")}
                </button>
              </form>
            )
          ) : magicMode ? (
            magicSent ? (
              <div className="flex items-center justify-center gap-3 text-sm flex-wrap">
                <p data-testid="magic-link-sent" className="text-white/80">
                  {t("auth.magicLinkSent", { email: magicEmail.trim(), defaultValue: "Sign-in link sent — check {{email}} and tap the link to sign in." })}
                </p>
                <button
                  type="button"
                  onClick={() => { setMagicMode(false); setMagicSent(false); setMagicEmail(""); setMagicError(null); }}
                  className="text-[#c9a84c] hover:underline font-medium py-2"
                >
                  {t("auth.backToSignIn")}
                </button>
              </div>
            ) : (
              <form onSubmit={onMagicSubmit} className="flex items-center justify-center gap-2 flex-wrap">
                <Input
                  data-testid="input-magic-email"
                  type="email"
                  aria-label={t("auth.email")}
                  placeholder={t("auth.emailPlaceholder")}
                  className={`h-11 w-full sm:w-56 text-sm focus:border-[#c9a84c]/60 ${isLight ? "bg-[#FDFBF5] border-[#c9a84c]/40 text-[#2A2118] placeholder:text-[#8a6d2f]/50" : "bg-white/5 border-white/10 text-white placeholder:text-white/50"}`}
                  value={magicEmail}
                  onChange={(e) => { setMagicEmail(e.target.value); if (magicError) setMagicError(null); }}
                />
                {magicError && <span className="text-xs text-destructive">{magicError}</span>}
                <Button data-testid="btn-magic-link" type="submit" className="h-11 w-full sm:w-auto text-sm font-semibold bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black hover:brightness-110" disabled={magicLoading}>
                  {magicLoading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> {t("auth.sending")}</> : t("auth.magicLink", { defaultValue: "Email me a sign-in link" })}
                </Button>
                <button type="button" onClick={() => { setMagicMode(false); setMagicError(null); }} className="text-xs text-white/50 hover:text-white hover:underline font-medium py-2">
                  {t("auth.backToSignIn")}
                </button>
              </form>
            )
          ) : (
            <>
              <form onSubmit={form.handleSubmit(onSubmit)} className="flex items-center justify-center gap-2 md:gap-3 flex-wrap md:flex-nowrap">
                {/* Click-to-bow shark: big, hanging over the toolbar into the video */}
                <div className="relative h-11 w-28 shrink-0">
                  <div className="absolute -top-20 left-1/2 -translate-x-1/2 scale-125">
                    <BowTestLogo />
                  </div>
                </div>
                <SocialSignInButtons
                  onSignIn={onSocialSignIn}
                  loadingProvider={socialLoading}
                  mode="signin"
                />
                <QRLoginButton onSuccess={() => window.location.reload()} />
                <PasskeyLoginButton onSuccess={() => window.location.reload()} />
                <div className="hidden sm:block w-px h-8 bg-white/10" aria-hidden />
                <Input
                  data-testid="input-email"
                  type="email"
                  aria-label={t("auth.email")}
                  placeholder={t("auth.email")}
                  autoComplete="email"
                  className={`h-11 w-full sm:w-32 md:w-40 text-sm focus:border-[#c9a84c]/60 shrink-0 ${isLight ? "bg-[#FDFBF5] border-[#c9a84c]/40 text-[#2A2118] placeholder:text-[#8a6d2f]/50" : "bg-white/5 border-white/10 text-white placeholder:text-white/50"}`}
                  {...form.register("email")}
                />
                <Input
                  data-testid="input-password"
                  type="password"
                  aria-label={t("auth.password")}
                  placeholder={t("auth.password")}
                  autoComplete="current-password"
                  className={`h-11 w-full sm:w-32 md:w-40 text-sm focus:border-[#c9a84c]/60 shrink-0 ${isLight ? "bg-[#FDFBF5] border-[#c9a84c]/40 text-[#2A2118] placeholder:text-[#8a6d2f]/50" : "bg-white/5 border-white/10 text-white placeholder:text-white/50"}`}
                  {...form.register("password")}
                />
                <Button data-testid="btn-login" type="submit" className="h-11 w-full sm:w-auto px-6 text-sm font-semibold bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black hover:brightness-110 shadow-[0_0_24px_rgba(201,168,76,0.35)] whitespace-nowrap shrink-0" disabled={loading}>
                  {loading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> {t("auth.signingIn")}</> : t("auth.signInButton")}
                </Button>
              </form>
              <div className="mt-2 flex items-center justify-center gap-3 text-xs text-white/45">
                <button
                  type="button"
                  onClick={() => { setResetMode(true); setResetEmail(form.getValues("email")); }}
                  className="text-[#c9a84c]/80 hover:text-[#c9a84c] hover:underline font-medium py-2 -my-1"
                >
                  {t("auth.forgotPassword")}
                </button>
                <span aria-hidden className="text-white/20">·</span>
                <button
                  type="button"
                  data-testid="link-resend-confirmation"
                  onClick={() => setResendOpen(true)}
                  className="text-[#c9a84c]/80 hover:text-[#c9a84c] hover:underline font-medium py-2 -my-1"
                >
                  {t("auth.resendConfirmation", { defaultValue: "Resend confirmation email" })}
                </button>
                <span aria-hidden className="text-white/20">·</span>
                <button
                  type="button"
                  data-testid="link-magic-link"
                  onClick={() => { setMagicMode(true); setMagicEmail(form.getValues("email")); setMagicError(null); }}
                  className="text-[#c9a84c]/80 hover:text-[#c9a84c] hover:underline font-medium py-2 -my-1"
                >
                  {t("auth.magicLink", { defaultValue: "Email me a sign-in link" })}
                </button>
                <span aria-hidden className="text-white/20">·</span>
                <span>
                  {t("auth.noAccount")}{" "}
                  <Link href={signupHref} className="text-[#c9a84c] hover:underline font-medium inline-flex items-center py-2 -my-1">
                    {t("auth.signUpFree")}
                  </Link>
                </span>
              </div>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}
