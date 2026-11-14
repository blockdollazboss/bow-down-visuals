import { plainErrorText } from "../lib/api-error";
import { createContext, useContext, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { User, SupabaseClient } from "@supabase/supabase-js";
import { supabase, getSupabase } from "@/lib/supabase";
import { spendableCredits, balanceComposition, type BalanceComposition } from "@/lib/balance";
import { installSessionGuard, registerSessionHooks } from "@/lib/session-guard";
import {
  signInWithSupabase,
  settleWithin,
  SIGN_IN_ATTEMPT_TIMEOUT_MS,
} from "@/lib/auth-signin";

interface Profile {
  id: string;
  email: string;
  display_name: string | null;
  plan: string;
  /** Plan tier 1–6. Tier N caps Creator Level at N stars. Defaults to 1. */
  plan_tier: number;
  /** The DISPLAYED balance: spendable total (credits column + live bonus
   *  pool), folded in fetchProfile — see the charge-integrity note there.
   *  Every consumer of profile.credits is showing or quoting "my balance",
   *  so this is the number they must all share. */
  credits: number;
  /** Raw profiles.credits column, kept for surfaces that need the split. */
  credits_base?: number;
  bonus_credits?: number | null;
  bonus_credits_expires_at?: string | null;
  /** The permanent/temporary split of the displayed total (Lane V-bucs),
   *  composed in fetchProfile from the raw columns BEFORE the fold, so
   *  balance surfaces can name the temporary part and its expiry without
   *  re-deriving it. Mirrors the server's creditBalanceComposition. */
  balance_composition?: BalanceComposition;
  created_at: string;
}

interface AuthContextValue {
  user: User | null;
  profile: Profile | null;
  supabase: SupabaseClient | null;
  loading: boolean;
  signUp: (email: string, password: string, displayName: string) => Promise<{ error: string | null }>;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signInWithGoogle: () => Promise<{ error: string | null }>;
  signInWithProvider: (
    provider: "google" | "apple" | "facebook",
  ) => Promise<{ error: string | null }>;
  signInWithOtp: (email: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  getAccessToken: () => Promise<string | null>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/* ─── Zombie-session guard ────────────────────────────────────────────────
   A Supabase session can die server-side (revoked sign-out elsewhere, pruned
   session) while localStorage still holds a token that looks valid. Without
   this guard the app kept showing the user as signed in while every
   authenticated API call failed ("Failed to load projects", etc.).
   getAccessToken validates with the server at most once a minute; a dead
   token triggers one refresh attempt, then a clean sign-out. */

let lastServerCheck = 0;
const SERVER_CHECK_TTL_MS = 60_000;

/** Guards handleSessionDeath so concurrent 401s only redirect once. */
let sessionDeathFired = false;

/** Removes the Supabase auth-token keys from localStorage. */
function clearSupabaseStorage() {
  const supabaseUrl = String(import.meta.env.VITE_SUPABASE_URL || "").replace(/\/$/, "");
  try {
    const projectRef = new URL(supabaseUrl).hostname.split(".")[0];
    localStorage.removeItem(`sb-${projectRef}-auth-token`);
  } catch {
    try {
      Object.keys(localStorage)
        .filter((key) => key.startsWith("sb-") && key.endsWith("-auth-token"))
        .forEach((key) => localStorage.removeItem(key));
    } catch {
      /* storage unavailable — session already cleared server-side above */
    }
  }
}

/** True when the JWT is expired or unparseable (30s clock-skew grace). */
function isJwtExpired(token: string): boolean {
  try {
    const payload = JSON.parse(
      atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))
    );
    const exp = typeof payload.exp === "number" ? payload.exp : 0;
    return exp * 1000 <= Date.now() + 30_000;
  } catch {
    return true;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  /* Mirror of `user` for the session guard: the guard must know whether
   * anyone is signed in BEFORE it treats a 401 as a dead session —
   * anonymous visitors get 401s on public pages and must never be
   * bounced to /login for them. */
  const userRef = useRef<User | null>(null);
  useEffect(() => { userRef.current = user; }, [user]);

  /* Session-death path (NOT user-initiated sign-out): the server rejected the
   * token and a refresh didn't revive it. Clear everything and land on /login
   * with a friendly "session expired" notice — never a silent zombie state.
   * Idempotent: concurrent 401s across tabs/requests only redirect once. */
  const handleSessionDeath = useCallback(async () => {
    if (sessionDeathFired) return;
    sessionDeathFired = true;

    try {
      await getSupabase().auth.signOut();
    } catch {
      /* session already dead server-side — continue with local cleanup */
    }
    clearSupabaseStorage();
    lastServerCheck = 0;
    setUser(null);
    setProfile(null);

    /* Deliberately NO /__staging_logout here (stack800 lane 4).
       Session death is involuntary and can be a false positive — one
       failed token refresh during a network blip is enough — and the
       gate pass is a SEPARATE, longer-lived credential. Clearing it
       from this path turned every spurious death into a full gate
       lockout: the redirect below landed on the gate form instead of
       /login, and the user lost BOTH sessions to one hiccup (the
       Gate #4 "gate dropped my session mid-run" reports). Only the
       deliberate signOut() drops the gate pass. */

    /* Full navigation (not pushState): guarantees every in-memory cache,
     * poller, and stale closure is torn down with the dead session. */
    window.location.href = "/login?session=expired";
  }, []);

  useEffect(() => {
    /* Global 401/403 self-healing for every same-origin /api/* fetch call:
     * one refresh attempt + single retry, then a clean session-death
     * redirect instead of a zombie signed-in state. */
    installSessionGuard();
    registerSessionHooks({
      getClient: () => supabase,
      onSessionDead: () => { void handleSessionDeath(); },
      isSignedIn: () => userRef.current !== null,
    });

    if (!supabase) {
      console.error(
        "[AuthContext] Supabase client is null. " +
        "Ensure VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY are set in Replit Secrets."
      );
      setLoading(false);
      return () => { registerSessionHooks(null); };
    }

    const client = supabase;

    async function bootstrap() {
      try {
        /* Never leave the app on an infinite spinner: if the session or
         * profile fetch hangs (flaky network, stalled request), time out and
         * treat the visitor as signed out — ProtectedRoute then sends them to
         * /login instead of hanging on a dead loading screen. */
        const timeout = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("auth bootstrap timeout")), 15000),
        );
        const work = (async () => {
          const { data: { session } } = await client.auth.getSession();
          setUser(session?.user ?? null);
          if (session?.user) await fetchProfile(client, session.user.id);
        })();
        await Promise.race([work, timeout]);
      } catch (err) {
        console.error("[AuthContext] Failed to get session", err);
      } finally {
        setLoading(false);
      }
    }

    bootstrap();

    const { data: { subscription } } = client.auth.onAuthStateChange(
      async (_event, session) => {
        setUser(session?.user ?? null);
        if (session?.user) {
          await fetchProfile(client, session.user.id);
        } else {
          setProfile(null);
        }
      }
    );

    return () => {
      subscription.unsubscribe();
      registerSessionHooks(null);
    };
  }, [handleSessionDeath]);

  async function fetchProfile(client: SupabaseClient, userId: string) {
    const { data } = await client
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .single();
    if (data) {
      /* Admins always display at the highest tier, regardless of the
       * stored plan value. The admin check is server-side (ADMIN_EMAILS). */
      try {
        const { data: { session } } = await client.auth.getSession();
        if (session?.access_token) {
          const res = await fetch("/api/admin/status", {
            headers: { Authorization: `Bearer ${session.access_token}` },
          });
          if (res.ok) {
            const { isAdmin } = await res.json();
            if (isAdmin) {
              data.plan = "studio";
              // Auto-sync owner's personal data from production to staging
              // (staging only — production is the source of truth)
              if (typeof window !== "undefined" && window.location.hostname.includes("staging")) {
                try {
                  const prodRes = await fetch("https://bowdownvisuals.com/api/admin/export-my-artists", {
                    headers: { Authorization: `Bearer ${session.access_token}` },
                  });
                  if (prodRes.ok) {
                    const { vaults } = await prodRes.json();
                    if (vaults && vaults.length > 0) {
                      await fetch("/api/admin/import-artists", {
                        method: "POST",
                        headers: {
                          "Content-Type": "application/json",
                          Authorization: `Bearer ${session.access_token}`,
                        },
                        body: JSON.stringify({ vaults }),
                      });
                    }
                  }
                } catch {
                  /* Non-fatal: sync failure shouldn't block login */
                }
              }
            }
          }
        }
      } catch {
        /* Non-fatal: fall back to the stored plan value. */
      }
      /* Charge integrity (Stack400 Lane 4): the server charges against
       * credits + live bonus and spends the bonus pool FIRST, so the
       * displayed balance must be that same spendable total. Showing the
       * raw credits column let a real, ledgered charge leave every
       * balance readout unmoved (Pass 4: −100 row, balance unchanged).
       * Fold once, here, so the header, sidebar, panels, /credit-history
       * and the spend-confirm dialog's "After" all reconcile with the
       * ledger by construction. */
      data.credits_base = data.credits;
      /* Lane V-bucs: compose the permanent/temporary split from the RAW
       * columns before the fold — after it, `credits` is the total and
       * the split would have to be reverse-engineered. */
      data.balance_composition = balanceComposition(data);
      data.credits = spendableCredits(data);
    }
    setProfile(data ?? null);
  }

  async function refreshProfile() {
    if (!user) return;
    const client = getSupabase();
    await fetchProfile(client, user.id);
  }

  const getAccessToken = useCallback(async (): Promise<string | null> => {
    try {
      const client = getSupabase();
      const { data: { session } } = await client.auth.getSession();
      if (!session?.access_token) return null;

      /* Fast path: recently validated, unexpired token — no network call. */
      if (!isJwtExpired(session.access_token) && Date.now() - lastServerCheck < SERVER_CHECK_TTL_MS) {
        return session.access_token;
      }

      /* Slow path (at most once a minute): validate with the server. This
       * catches sessions that look fine locally but are dead server-side
       * (revoked sign-out, pruned session) — the "zombie session" that used
       * to leave users staring at "Failed to load" errors while appearing
       * signed in. */
      const { data: { user }, error } = await client.auth.getUser();
      if (!error && user) {
        lastServerCheck = Date.now();
        const { data: { session: fresh } } = await client.auth.getSession();
        return fresh?.access_token ?? session.access_token;
      }

      /* Server rejected the token — try one refresh (covers expired tokens). */
      const { data: refreshed, error: refreshError } = await client.auth.refreshSession();
      if (!refreshError && refreshed.session?.access_token) {
        lastServerCheck = Date.now();
        return refreshed.session.access_token;
      }

      /* Dead session: clear it and bounce to /login with an expiry notice
       * instead of leaving a broken signed-in-looking state. */
      await handleSessionDeath();
      return null;
    } catch {
      return null;
    }
  }, [handleSessionDeath]);

  async function signUp(email: string, password: string, displayName: string) {
    const client = getSupabase();
    const { error } = await client.auth.signUp({
      email,
      password,
      options: {
        data: { display_name: displayName },
        // After email verification, land somewhere useful instead of the site root.
        emailRedirectTo: `${window.location.origin}/choose-artist`,
      },
    });
    return { error: error?.message ?? null };
  }

  async function signIn(email: string, password: string) {
    try {
      const client = getSupabase();
      /* Bounded + once-retried (lib/auth-signin): a stalled sign-in
       * request used to hold this promise — and the login button's
       * "Signing in…" — open indefinitely, then surface the raw
       * "Failed to fetch" as if it were an account problem
       * (Gate #4). Credential decisions pass through verbatim. */
      const outcome = await signInWithSupabase(client, email, password);
      if (!outcome.ok) {
        return { error: outcome.error };
      }

      if (outcome.user) {
        setUser(outcome.user);
        /* The profile fetch rides along, but it may not hold the
         * sign-in hostage: bounded by the same settle window, and a
         * timeout is not a sign-in failure — onAuthStateChange /
         * refreshProfile lands the profile when it can. */
        await settleWithin(
          fetchProfile(client, outcome.user.id),
          SIGN_IN_ATTEMPT_TIMEOUT_MS,
        ).catch(() => undefined);
      }

      return { error: null };
    } catch (err) {
      return { error: plainErrorText(err, "Login failed") };
    }
  }

  /* Generic social OAuth via Supabase. On success the browser redirects
   * to the provider, so this only returns when something goes wrong
   * before the redirect. */
  async function signInWithProvider(
    provider: "google" | "apple" | "facebook",
  ) {
    const pretty = provider[0].toUpperCase() + provider.slice(1);
    try {
      const client = getSupabase();
      const { error } = await client.auth.signInWithOAuth({
        provider,
        options: { redirectTo: `${window.location.origin}/choose-artist` },
      });
      return { error: error?.message ?? null };
    } catch (err) {
      return { error: err instanceof Error ? err.message : `${pretty} sign-in failed` };
    }
  }

  /* Google OAuth via Supabase. Kept for backwards compatibility. */
  async function signInWithGoogle() {
    return signInWithProvider("google");
  }

  /* Magic-link sign-in (EMAIL DOORS, Nov 13): Supabase emails a one-tap
   * sign-in link (the dashboard's Magic Link template). No session is
   * created here — it lands when the member taps the link and the
   * redirect below brings them back signed in, so this only reports
   * whether the email went out. Supabase's own refusal (bad address,
   * send rate limit) passes through verbatim, like every other rail. */
  async function signInWithOtp(email: string) {
    try {
      const client = getSupabase();
      const { error } = await client.auth.signInWithOtp({
        email,
        options: {
          /* The same landing the sign-up and social doors use; the
           * app's own routing takes a fresh session from there
           * (existing members skip straight past artist choice). */
          emailRedirectTo: `${window.location.origin}/choose-artist`,
        },
      });
      return { error: error?.message ?? null };
    } catch (err) {
      return { error: plainErrorText(err, "Could not send the sign-in link") };
    }
  }

  async function signOut() {
    /* Revoke the session server-side FIRST. Clearing localStorage alone
     * leaves the refresh token valid until it expires — a signed-out
     * session could still be revived. */
    try {
      await getSupabase().auth.signOut();
    } catch {
      /* fall through to the manual storage cleanup below */
    }

    clearSupabaseStorage();

    setUser(null);
    setProfile(null);

    /* Staging gate: signing out of the app also drops the staging pass
       cookie, so the password is asked again on the next visit. Nobody
       but the owner should see the staging site. Best-effort — this
       endpoint only exists where the gate is deployed. */
    try {
      await fetch("/__staging_logout", { credentials: "same-origin" });
    } catch {
      /* ignore — no staging gate here */
    }

    window.history.pushState({}, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
  }


  /* One-time trial credits: covers email + social signups. The endpoint is
   * idempotent; localStorage gates the call so it only fires until the first
   * success (or confirmed already-claimed). The gate key is PER ACCOUNT:
   * the old shared key meant a second account signing in on the same
   * browser never claimed its trial at all (Pass 0, Oct 24 2026 — the
   * test's second account sat at the 300 starter while the first got
   * 1,300). The server's trial_credits_claimed flag is the real guard.
   * Best-effort — it must never break sign-in. */
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        if (localStorage.getItem(`bdv_trial_claimed:${user.id}`) === "1") return;
      } catch {
        return;
      }
      const token = await getAccessToken();
      if (cancelled || !token) return;
      try {
        const res = await fetch("/api/credits/claim-trial", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok || cancelled) return;
        try {
          localStorage.setItem(`bdv_trial_claimed:${user.id}`, "1");
        } catch { /* noop */ }
        // Show the new balance immediately.
        await refreshProfile();
      } catch { /* noop */ }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  /* Referral attribution (?ref=): App.tsx captures the code into
   * localStorage at landing; this effect binds it the moment a real
   * session exists — which, with email confirmation on, is only AFTER
   * the user clicks the confirmation link and signs in. (The old flow
   * fired the apply from the signup form with no session and deleted
   * the code first, so referred signups never bound — Pass 0,
   * Oct 24 2026.) The stored code is removed ONLY when the server has
   * adjudicated it: 200 applied, or 400/404 (already used, own code,
   * invalid) — retrying those can never succeed. A network failure or
   * 401 leaves the code in place for the next session. Server-side,
   * /api/referrals/apply is one-per-user, so a repeat call is a safe
   * 400, never a double grant. Best-effort — it must never break
   * sign-in. */
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      let code: string | null = null;
      try {
        code = localStorage.getItem("bdv_referral_code");
      } catch {
        return;
      }
      if (!code) return;
      const token = await getAccessToken();
      if (cancelled || !token) return;
      try {
        const res = await fetch("/api/referrals/apply", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ code }),
        });
        if (cancelled) return;
        if (res.ok) {
          try {
            localStorage.removeItem("bdv_referral_code");
          } catch { /* noop */ }
          // Show the welcome grant in the balance immediately.
          await refreshProfile();
        } else if (res.status === 400 || res.status === 404) {
          // Adjudicated: already referred, own code, or invalid code.
          try {
            localStorage.removeItem("bdv_referral_code");
          } catch { /* noop */ }
        }
        // Anything else (401, 5xx): keep the code for the next session.
      } catch { /* network failure — keep the code for the next session */ }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  return (
    <AuthContext.Provider value={{ user, profile, supabase, loading, signUp, signIn, signInWithGoogle, signInWithProvider, signInWithOtp, signOut, refreshProfile, getAccessToken }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
