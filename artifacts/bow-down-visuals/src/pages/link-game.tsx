import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { CheckCircle2, Gamepad2, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { usePageTitle } from "@/hooks/use-page-title";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { apiFetch } from "@/lib/social-api";

/* ─── Link Crownfall Run (Stack D, Nov 16) ─────────────────────────────
   The short-path page the game names on its link screen: the player
   opens bowdownvisuals.com/link-game signed in as themselves and
   types the short code the game is showing. The redemption
   (POST /api/game/link-redeem) creates the install's credentials
   server-side; the game collects them by polling — no password is
   ever typed into the game, and nothing about the install's token
   ever renders here. Signed-out visitors never reach this page:
   the route is ProtectedRoute inside the shell, so the gate sends
   them to sign-in with the return-to this page (the access law's
   default-deny — /link-game is a locked route in the matrix).
   Refusals answer in place with the honest reason the server
   returned (unknown / expired / used), never a silent failure. */
export default function LinkGame() {
  const { t } = useTranslation();
  usePageTitle(t("gameLink.pageTitle"), t("gameLink.pageDescription"));
  const isLight = useIsLightTheme();
  const { getAccessToken } = useAuth();
  const [code, setCode] = useState("");
  const [linking, setLinking] = useState(false);
  const [linked, setLinked] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onLink(e: React.FormEvent) {
    e.preventDefault();
    const entered = code.trim().toUpperCase();
    if (!entered) {
      setError(t("gameLink.errorEmpty"));
      return;
    }
    setLinking(true);
    setError(null);
    try {
      const res = await apiFetch(getAccessToken, "/api/game/link-redeem", {
        method: "POST",
        body: JSON.stringify({ code: entered }),
      });
      if (res.ok) {
        setLinked(true);
        setCode("");
        return;
      }
      const data = (await res.json().catch(() => null)) as { code?: string } | null;
      if (data?.code === "CODE_UNKNOWN") setError(t("gameLink.errorUnknown"));
      else if (data?.code === "CODE_EXPIRED") setError(t("gameLink.errorExpired"));
      else if (data?.code === "CODE_USED") setError(t("gameLink.errorUsed"));
      else setError(t("gameLink.errorGeneric"));
    } catch {
      setError(t("gameLink.errorGeneric"));
    } finally {
      setLinking(false);
    }
  }

  return (
    <div className="min-h-screen bg-black text-white">
      <div className="mx-auto max-w-2xl px-5 py-10 md:px-8">
        <div className="mb-4 inline-flex items-center gap-1.5 rounded-full border border-[#d4a017]/40 bg-[#d4a017]/10 px-3 py-1 text-xs font-black uppercase tracking-widest text-[#fbbf24]">
          <Gamepad2 className="h-3.5 w-3.5" />
          {t("gameLink.kicker")}
        </div>
        <h1 className="text-4xl font-black tracking-tight md:text-5xl">{t("gameLink.title")}</h1>
        <p className="mt-3 max-w-xl text-sm text-white/55">{t("gameLink.subtitle")}</p>

        <section
          className={`mt-8 rounded-2xl border p-5 md:p-6 ${
            isLight
              ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]"
              : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"
          }`}
          data-testid="link-game-card"
        >
          {linked ? (
            <div data-testid="link-game-success">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-primary/30 bg-primary/10">
                  <CheckCircle2 className="h-5 w-5 text-primary" />
                </span>
                <h2 className={`text-xl font-bold ${isLight ? "text-[#2A1E07]" : "text-white"}`}>
                  {t("gameLink.successTitle")}
                </h2>
              </div>
              <p className={`mt-4 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/60"}`}>
                {t("gameLink.successBody")}
              </p>
              <button
                type="button"
                onClick={() => setLinked(false)}
                className="mt-6 inline-flex items-center rounded-full border border-[#d4a017]/40 bg-[#d4a017]/10 px-4 py-2 text-sm font-semibold text-[#fbbf24] transition hover:bg-[#d4a017]/20"
              >
                {t("gameLink.linkAnother")}
              </button>
            </div>
          ) : (
            <form onSubmit={onLink}>
              <label
                htmlFor="game-link-code"
                className={`text-xs font-semibold uppercase tracking-wider ${isLight ? "text-[#8a6d2f]" : "text-white/50"}`}
              >
                {t("gameLink.codeLabel")}
              </label>
              <input
                id="game-link-code"
                data-testid="link-game-code-input"
                value={code}
                onChange={(e) => setCode(e.target.value.toUpperCase())}
                placeholder={t("gameLink.codePlaceholder")}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={16}
                className={`mt-2 w-full rounded-xl border px-4 py-3 text-center text-2xl font-black uppercase tracking-[0.3em] outline-none transition focus:border-[#d4a017] ${
                  isLight
                    ? "border-[#C9A84C]/50 bg-white/70 text-[#2A1E07] placeholder:text-[#8a6d2f]/50"
                    : "border-white/15 bg-black/40 text-white placeholder:text-white/50"
                }`}
              />
              {error ? (
                <p role="alert" data-testid="link-game-error" className="mt-3 text-sm font-semibold text-red-400">
                  {error}
                </p>
              ) : null}
              <button
                type="submit"
                disabled={linking}
                data-testid="link-game-submit"
                className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-b from-[#f4de85] via-[#d4af37] to-[#a37e22] px-4 py-3 text-sm font-black uppercase tracking-wider text-[#171106] transition disabled:opacity-60"
              >
                {linking ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    {t("gameLink.linkingButton")}
                  </>
                ) : (
                  t("gameLink.linkButton")
                )}
              </button>
            </form>
          )}
        </section>

        <p className={`mt-6 text-sm ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>
          {t("gameLink.settingsNote")}{" "}
          <Link href="/settings" className="font-semibold text-[#fbbf24] underline-offset-2 hover:underline">
            {t("gameLink.settingsLink")}
          </Link>
        </p>
      </div>
    </div>
  );
}
