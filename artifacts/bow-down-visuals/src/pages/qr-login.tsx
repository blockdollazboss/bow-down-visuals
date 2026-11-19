import { apiErrorMessage } from "../lib/api-error";
import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { CheckCircle, XCircle, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { usePageTitle } from "@/hooks/use-page-title";

/* Mobile page opened by scanning a QR login code.
   Logged-in user confirms to sign in the desktop session. */
export default function QRLoginApprove() {
  usePageTitle("QR Sign-In", "Sign in to Bow Down Visuals by scanning a QR code from a signed-in device.");
  const [, setLocation] = useLocation();
  const { user, getAccessToken } = useAuth();
  const [token, setToken] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "confirm" | "approving" | "done" | "error">("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get("token");
    if (!t) {
      setError("No token in QR code");
      setStatus("error");
      return;
    }
    setToken(t);
    setStatus("confirm");
  }, []);

  const approve = async () => {
    if (!token || !user) return;
    setStatus("approving");
    try {
      // Send the real Supabase JWT. The server verifies it and derives the
      // user id from the verified token — the user id is never trusted
      // from the client.
      const jwt = await getAccessToken();
      if (!jwt) {
        setError("Session expired — please log in again");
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
        setError(apiErrorMessage(data, "Approval failed"));
        setStatus("error");
      }
    } catch {
      setError("Network error");
      setStatus("error");
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-6">
      <div className="max-w-sm w-full text-center rounded-3xl border bg-card p-8 shadow-xl">
        {!user ? (
          <>
            <XCircle className="h-12 w-12 text-destructive mx-auto mb-4" />
            <h1 className="text-xl font-bold mb-2">Please Sign In First</h1>
            <p className="text-muted-foreground mb-6 text-sm">
              You need to be logged in on this device to approve the QR sign-in.
            </p>
            <Button onClick={() => setLocation("/login")} className="w-full">
              Go to Sign In
            </Button>
          </>
        ) : status === "loading" ? (
          <Loader2 className="h-8 w-8 animate-spin mx-auto text-primary" />
        ) : status === "confirm" ? (
          <>
            <h1 className="text-xl font-bold mb-2">Approve Sign-In?</h1>
            <p className="text-muted-foreground mb-6 text-sm">
              A device is requesting to sign in to your Bow Down Visuals account. Approve only if this was you.
            </p>
            <div className="flex gap-3">
              <Button variant="outline" onClick={() => setLocation("/")} className="flex-1">
                Deny
              </Button>
              <Button onClick={approve} className="flex-1">
                Approve
              </Button>
            </div>
          </>
        ) : status === "approving" ? (
          <Loader2 className="h-8 w-8 animate-spin mx-auto text-primary" />
        ) : status === "done" ? (
          <>
            <CheckCircle className="h-12 w-12 text-green-500 mx-auto mb-4" />
            <h1 className="text-xl font-bold mb-2">Approved!</h1>
            <p className="text-muted-foreground mb-6 text-sm">Your other device is now signing in.</p>
            {/* Without a door this success state is a dead end — the
                phone that scanned the code has nowhere to go next. */}
            <Button onClick={() => setLocation("/dashboard")} className="w-full" data-testid="qr-login-continue-door">
              Continue to Bow Down Visuals
            </Button>
          </>
        ) : (
          <>
            <XCircle className="h-12 w-12 text-destructive mx-auto mb-4" />
            <h1 className="text-xl font-bold mb-2">Something Went Wrong</h1>
            <p className="text-muted-foreground mb-6 text-sm">{error}</p>
            {/* Mirror the signed-out state above: a retry plus the
                sign-in door, so a failed scan never strands the user. */}
            <div className="flex gap-3">
              <Button variant="outline" onClick={() => window.location.reload()} className="flex-1" data-testid="qr-login-retry-door">
                Try Again
              </Button>
              <Button onClick={() => setLocation("/login")} className="flex-1" data-testid="qr-login-signin-door">
                Back to Sign In
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
