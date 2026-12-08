import { apiErrorMessage } from "../lib/api-error";
import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { CheckCircle, XCircle, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { usePageTitle } from "@/hooks/use-page-title";
import { useTranslation } from "react-i18next";

/* Mobile page opened by scanning a QR login code.
   Logged-in user confirms to sign in the desktop session. */
export default function QRLoginApprove() {
  const { t } = useTranslation();
  usePageTitle(t("qrLogin.qr_sign_in"), t("qrLogin.sign_in_to_bow_down_visuals_by_scanning_a"));
  const [, setLocation] = useLocation();
  const { user, getAccessToken } = useAuth();
  const [token, setToken] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "confirm" | "approving" | "done" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  /* Stack 2 (hole-hunt k): the requesting device's info, fetched from
     the authenticated requester endpoint — approving blind was the
     hole. Display-only: any failure just leaves the plain prompt. */
  const [requester, setRequester] = useState<{
    device: string;
    ipAddress: string | null;
    requestedAt: string | null;
  } | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tokenParam = params.get("token");
    if (!tokenParam) {
      setError(t("qrLogin.no_token_in_qr_code"));
      setStatus("error");
      return;
    }
    setToken(tokenParam);
    setStatus("confirm");
  }, []);

  useEffect(() => {
    if (!token || !user || status !== "confirm") return;
    let cancelled = false;
    (async () => {
      try {
        const jwt = await getAccessToken();
        if (!jwt) return;
        const res = await fetch(`/api/auth/qr-token/${encodeURIComponent(token)}/requester`, {
          headers: { Authorization: `Bearer ${jwt}` },
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && data && typeof data.device === "string") {
          setRequester({
            device: data.device,
            ipAddress: typeof data.ipAddress === "string" ? data.ipAddress : null,
            requestedAt: typeof data.requestedAt === "string" ? data.requestedAt : null,
          });
        }
      } catch {
        /* The device info is an aid to the decision, never a blocker. */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, user, status, getAccessToken]);

  const approve = async () => {
    if (!token || !user) return;
    setStatus("approving");
    try {
      // Send the real Supabase JWT. The server verifies it and derives the
      // user id from the verified token — the user id is never trusted
      // from the client.
      const jwt = await getAccessToken();
      if (!jwt) {
        setError(t("qrLogin.session_expired_please_log_in_again"));
        setStatus("error");
        return;
      }
      const res = await fetch("/api/auth/qr-approve", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${jwt}`,
        },
        body: JSON.stringify({ token }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setStatus("done");
      } else {
        setError(apiErrorMessage(data, t("qrLogin.approval_failed")));
        setStatus("error");
      }
    } catch {
      setError(t("qrLogin.network_error"));
      setStatus("error");
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-6">
      <div className="max-w-sm w-full text-center rounded-3xl border bg-card p-8 shadow-xl">
        {!user ? (
          <>
            <XCircle className="h-12 w-12 text-destructive mx-auto mb-4" />
            <h2 className="text-xl font-bold mb-2">{t("qrLogin.please_sign_in_first")}</h2>
            <p className="text-muted-foreground mb-6 text-sm">
              {t("qrLogin.you_need_to_be_logged_in_on_this_device_to")}
            </p>
            <Button onClick={() => setLocation("/login")} className="w-full">
              {t("signup.goToSignIn")}
            </Button>
          </>
        ) : status === "loading" ? (
          <Loader2 className="h-8 w-8 animate-spin mx-auto text-primary" />
        ) : status === "confirm" ? (
          <>
            <h1 className="text-xl font-bold mb-2">{t("qrLogin.approve_sign_in")}</h1>
            <p className="text-muted-foreground mb-6 text-sm">
              {t("qrLogin.a_device_is_requesting_to_sign_in_to_your")}
            </p>
            {requester ? (
              <div
                className="mb-6 rounded-xl border bg-muted/40 p-4 text-left text-sm space-y-1"
                data-testid="qr-login-requester-info"
              >
                <p>
                  <span className="text-muted-foreground">{t("qrLogin.requesting_device")}: </span>
                  {requester.device}
                </p>
                {requester.ipAddress ? (
                  <p>
                    <span className="text-muted-foreground">{t("qrLogin.ip_address")}: </span>
                    {requester.ipAddress}
                  </p>
                ) : null}
                {requester.requestedAt ? (
                  <p>
                    <span className="text-muted-foreground">{t("qrLogin.requested_at")}: </span>
                    {new Date(requester.requestedAt).toLocaleString()}
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className="flex gap-3">
              <Button variant="outline" onClick={() => setLocation("/")} className="flex-1">
                {t("qrLogin.deny")}
              </Button>
              <Button onClick={approve} className="flex-1">
                {t("community.approve")}
              </Button>
            </div>
          </>
        ) : status === "approving" ? (
          <Loader2 className="h-8 w-8 animate-spin mx-auto text-primary" />
        ) : status === "done" ? (
          <>
            <CheckCircle className="h-12 w-12 text-green-500 mx-auto mb-4" />
            <h2 className="text-xl font-bold mb-2">{t("qrLogin.approved_2")}</h2>
            <p className="text-muted-foreground mb-6 text-sm">{t("qrLogin.your_other_device_is_now_signing_in")}</p>
            {/* Without a door this success state is a dead end — the
                phone that scanned the code has nowhere to go next. */}
            <Button onClick={() => setLocation("/dashboard")} className="w-full" data-testid="qr-login-continue-door">
              {t("qrLogin.continue_to_bow_down_visuals")}
            </Button>
          </>
        ) : (
          <>
            <XCircle className="h-12 w-12 text-destructive mx-auto mb-4" />
            <h2 className="text-xl font-bold mb-2">{t("qrLogin.something_went_wrong")}</h2>
            <p className="text-muted-foreground mb-6 text-sm">{error}</p>
            {/* Mirror the signed-out state above: a retry plus the
                sign-in door, so a failed scan never strands the user. */}
            <div className="flex gap-3">
              <Button variant="outline" onClick={() => window.location.reload()} className="flex-1" data-testid="qr-login-retry-door">
                {t("common.tryAgain")}
              </Button>
              <Button onClick={() => setLocation("/login")} className="flex-1" data-testid="qr-login-signin-door">
                {t("auth.backToSignIn")}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
