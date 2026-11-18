import { useEffect, useState } from "react";
import { parseStripeModeConfig, STRIPE_MODE_CONFIG_PATH, type StripeMode } from "@/lib/stripe-mode";

/* ─── useStripeMode — the server-reported Stripe mode (W2-34) ────────
   Reads GET /api/payments/config once on mount (the public-config
   channel, push/config pattern). Null means "not known": still
   loading, server unconfigured, or the fetch failed. Callers gate
   test-mode copy on shouldShowTestModeNote(mode), which is
   fail-safe: null still renders the honest test-mode note (the site
   is in test mode until launch), and only an affirmative
   server-reported "live" hides it. */
export function useStripeMode(): StripeMode | null {
  const [mode, setMode] = useState<StripeMode | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(STRIPE_MODE_CONFIG_PATH);
        if (!res.ok) return;
        const data: unknown = await res.json().catch(() => null);
        if (!cancelled) setMode(parseStripeModeConfig(data));
      } catch {
        /* transport failure — mode stays null (unknown; the gate's
           fail-safe default still shows the test-mode note) */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return mode;
}
