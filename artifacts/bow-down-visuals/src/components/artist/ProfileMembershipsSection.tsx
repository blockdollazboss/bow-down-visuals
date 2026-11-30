import { plainErrorText } from "../../lib/api-error";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Gem, AlertTriangle, RotateCcw, Check } from "lucide-react";
import {
  fetchPublicMemberships,
  membershipsViewState,
  activeTiers,
  membershipPriceLabel,
  membershipAnnualLabel,
  type PublicMembershipsDto,
  type MembershipTierDto,
  type MembershipsLoadStatus,
} from "@/lib/profile-website";
import { fetchMyProfile } from "@/lib/artist-profiles";
import { useAuth } from "@/contexts/AuthContext";
import { apiJson } from "@/lib/social-api";
import {
  EmbeddedSessionCheckout,
  hasStripePublishableKey,
} from "@/components/checkout/EmbeddedCheckout";
import { useTranslation } from "react-i18next";

/* ─── Memberships — public profile section ────────────────────────────────
   The creator's fan membership tiers, sold right on the profile under
   the Store (GET /memberships/public/:creatorUserId). Join runs the
   real checkout for exactly the price shown: a free tier activates on
   the spot; a paid tier mounts the embedded checkout right here on the
   profile (never-leave-the-site law) and completion returns to
   /memberships, whose verify-on-return activates the seat. The hosted
   payment page remains only as the fallback when the embedded form
   can't mount on this device. Guests are asked to sign in first. No
   tiers hides the block for visitors; the owner gets the set-up
   invitation; a failed load is an honest error. */

type BillingPeriod = "monthly" | "annual";

export default function ProfileMembershipsSection({
  creatorUserId,
  title,
}: {
  creatorUserId: string;
  title?: string;
}) {
  const { t } = useTranslation();
  const titleText = title ?? t("profileMembershipsSection.memberships");
  const { user, getAccessToken } = useAuth();
  const [data, setData] = useState<PublicMembershipsDto | null>(null);
  const [status, setStatus] = useState<MembershipsLoadStatus>("loading");
  const [isOwner, setIsOwner] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [period, setPeriod] = useState<BillingPeriod>("monthly");
  const [busyTier, setBusyTier] = useState<string | null>(null);
  const [joined, setJoined] = useState<Set<string>>(new Set());
  const [joinError, setJoinError] = useState<string | null>(null);
  /* The in-flight embedded join: the server answered a clientSecret
     instead of a hosted URL, so the payment form mounts right here. */
  const [embedded, setEmbedded] = useState<{ tierName: string; clientSecret: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    (async () => {
      try {
        const d = await fetchPublicMemberships(creatorUserId);
        if (!cancelled) {
          setData(d);
          setStatus("ready");
        }
      } catch {
        if (!cancelled) setStatus("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [creatorUserId, retryNonce]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const mine = await fetchMyProfile();
        if (!cancelled) setIsOwner(!!mine && mine.user_id === creatorUserId);
      } catch {
        if (!cancelled) setIsOwner(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [creatorUserId]);

  const tiers = data ? activeTiers(data.tiers) : [];
  const view = membershipsViewState({ status, tiers: data?.tiers ?? [], isOwner });
  if (view === "loading" || view === "hidden") return null;

  const anyAnnual = tiers.some((t) => membershipAnnualLabel(t) !== null);

  const join = async (tier: MembershipTierDto) => {
    setBusyTier(tier.id);
    setJoinError(null);
    setEmbedded(null);
    try {
      const usePeriod: BillingPeriod =
        period === "annual" && membershipAnnualLabel(tier) !== null ? "annual" : "monthly";
      const res = await apiJson<{ free?: boolean; url?: string | null; clientSecret?: string | null }>(
        getAccessToken,
        "/api/memberships/checkout",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tierId: tier.id,
            billingPeriod: usePeriod,
            /* Ask for the embedded presentation when this device can
               mount it (publishable key configured) — the server
               answers a clientSecret instead of a hosted URL and the
               fan pays right here on the profile. */
            ...(hasStripePublishableKey() ? { uiMode: "embedded" } : {}),
          }),
        },
      );
      if (res.free) {
        setJoined((prev) => new Set(prev).add(tier.id));
      } else if (res.clientSecret && hasStripePublishableKey()) {
        /* Embedded: mount the payment form in this section. The seat
           activates when the return to /memberships verifies the
           session — exactly as after a hosted payment. */
        setEmbedded({ tierName: tier.name, clientSecret: res.clientSecret });
      } else if (res.url) {
        /* Fallback rail only: the embedded form can't mount here. */
        window.location.assign(res.url);
      } else {
        setJoinError(t("profileMembershipsSection.checkout_didn_t_start_try_again_in_a_moment"));
      }
    } catch (err) {
      setJoinError(plainErrorText(err, t("profileMembershipsSection.couldn_t_start_checkout_try_again")));
    } finally {
      setBusyTier(null);
    }
  };

  return (
    <section className="ap-section" style={{ padding: "var(--ap-pad)" }} data-testid="profile-memberships">
      <div className="mb-3 flex items-center gap-2">
        <Gem className="h-5 w-5" style={{ color: "var(--ap-primary)" }} />
        <h2
          className="text-xl font-bold tracking-wide sm:text-2xl"
          style={{ fontFamily: "var(--ap-heading-font)", color: "var(--ap-text)" }}
        >
          {titleText}
        </h2>
        {view === "tiers" && anyAnnual && (
          <div
            className="ml-auto flex overflow-hidden rounded-full text-[11px] font-bold"
            style={{ border: "1px solid var(--ap-border)" }}
          >
            {(["monthly", "annual"] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPeriod(p)}
                className="px-3 py-1 capitalize transition"
                style={
                  period === p
                    ? { backgroundColor: "var(--ap-primary)", color: "#000" }
                    : { color: "var(--ap-muted)" }
                }
              >
                {p}
              </button>
            ))}
          </div>
        )}
      </div>

      {view === "error" && (
        <div
          className="flex flex-col items-center gap-2 rounded-xl px-4 py-6 text-center"
          style={{ border: "1px solid var(--ap-border)", backgroundColor: "var(--ap-card)" }}
        >
          <AlertTriangle className="h-6 w-6" style={{ color: "var(--ap-primary)" }} />
          <p className="text-sm" style={{ color: "var(--ap-text)" }}>
            {t("profileMembershipsSection.memberships_couldn_t_load_right_now")}
          </p>
          <button
            type="button"
            onClick={() => setRetryNonce((n) => n + 1)}
            className="mt-1 inline-flex items-center gap-2 rounded-full px-5 py-2 text-xs font-bold text-black transition hover:scale-105"
            style={{ backgroundColor: "var(--ap-primary)" }}
          >
            <RotateCcw className="h-3.5 w-3.5" /> {t("shop.retryLoad")}
          </button>
        </div>
      )}

      {view === "owner-empty" && (
        <div
          className="flex flex-col items-center gap-2 rounded-xl px-4 py-6 text-center"
          style={{ border: "1px dashed var(--ap-primary)", backgroundColor: "var(--ap-card)" }}
        >
          <Gem className="h-6 w-6" style={{ color: "var(--ap-primary)" }} />
          <p className="text-sm font-semibold" style={{ color: "var(--ap-text)" }}>
            {t("profileMembershipsSection.no_memberships_yet")}
          </p>
          <p className="max-w-sm text-xs" style={{ color: "var(--ap-muted)" }}>
            {t("profileMembershipsSection.give_your_biggest_fans_a_home_set_a_monthly")}
          </p>
          <Link
            href="/memberships"
            className="mt-1 inline-flex items-center gap-2 rounded-full px-5 py-2 text-xs font-bold text-black transition hover:scale-105"
            style={{ backgroundColor: "var(--ap-primary)" }}
          >
            {t("profileMembershipsSection.set_up_memberships")}
          </Link>
        </div>
      )}

      {view === "tiers" && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {tiers.map((tier) => {
              const annual = membershipAnnualLabel(tier);
              const isJoined = joined.has(tier.id);
              return (
                <div
                  key={tier.id}
                  className="flex flex-col rounded-xl px-5 py-5"
                  style={{ border: "1px solid var(--ap-border)", backgroundColor: "var(--ap-card)" }}
                  data-testid="membership-tier"
                >
                  <div
                    className="text-base font-bold"
                    style={{ color: "var(--ap-text)", fontFamily: "var(--ap-heading-font)" }}
                  >
                    {tier.name}
                  </div>
                  <div className="mt-1 text-2xl font-black" style={{ color: "var(--ap-primary)" }}>
                    {period === "annual" && annual
                      ? `$${tier.annualPriceDollars}`
                      : tier.priceCents > 0
                        ? `$${tier.priceDollars}`
                        : "Free"}
                    {tier.priceCents > 0 && (
                      <span className="ml-1 text-xs font-semibold" style={{ color: "var(--ap-muted)" }}>
                        / {period === "annual" && annual ? "year" : "month"}
                      </span>
                    )}
                  </div>
                  {annual && period === "monthly" && (
                    <div className="mt-0.5 text-[11px] font-semibold" style={{ color: "var(--ap-muted)" }}>
                      {annual}
                    </div>
                  )}
                  {period === "annual" && annual && (
                    <div className="mt-0.5 text-[11px] font-semibold" style={{ color: "var(--ap-muted)" }}>
                      {t("common.save")} {tier.annualDiscountPct}% vs monthly
                    </div>
                  )}
                  {tier.trialEnabled && (
                    <div className="mt-0.5 text-[11px] font-semibold" style={{ color: "var(--ap-muted)" }}>
                      {t("profileMembershipsSection.free_trial_available")}
                    </div>
                  )}
                  {tier.description && (
                    <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--ap-muted)" }}>
                      {tier.description}
                    </p>
                  )}
                  {tier.perks.length > 0 && (
                    <ul className="mt-3 flex-1 space-y-1.5">
                      {tier.perks.map((perk, i) => (
                        <li key={i} className="flex items-start gap-2 text-xs" style={{ color: "var(--ap-text)" }}>
                          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: "var(--ap-primary)" }} />
                          {perk}
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="mt-4">
                    {isOwner ? (
                      <p className="text-center text-[11px] font-semibold" style={{ color: "var(--ap-muted)" }}>
                        {t("profileMembershipsSection.your_tier_fans_join_right_here")}
                      </p>
                    ) : isJoined ? (
                      <p
                        className="rounded-full px-4 py-2 text-center text-xs font-bold"
                        style={{ border: "1px solid var(--ap-primary)", color: "var(--ap-primary)" }}
                      >
                        {t("profileMembershipsSection.you_re_in_welcome_to")} {tier.name}
                      </p>
                    ) : !user ? (
                      <Link
                        href="/login"
                        className="block rounded-full px-4 py-2 text-center text-xs font-bold text-black transition hover:scale-[1.02]"
                        style={{ backgroundColor: "var(--ap-primary)" }}
                      >
                        {t("profileMembershipsSection.sign_in_to_join")}
                      </Link>
                    ) : (
                      <button
                        type="button"
                        disabled={busyTier === tier.id}
                        onClick={() => void join(tier)}
                        className="w-full rounded-full px-4 py-2 text-xs font-bold text-black transition hover:scale-[1.02] disabled:opacity-50"
                        style={{ backgroundColor: "var(--ap-primary)" }}
                      >
                        {busyTier === tier.id ? t("profileMembershipsSection.starting_checkout") : `Join — ${membershipPriceLabel(tier)}`}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {embedded && (
            <div className="mt-4" data-testid="profile-memberships-embedded-checkout">
              <div className="mb-2 flex items-center justify-between">
                <p className="text-xs font-bold" style={{ color: "var(--ap-text)" }}>
                  {t("profileMembershipsSection.finish_joining")} {embedded.tierName} — pay right here, you never leave this page.
                </p>
                <button
                  type="button"
                  onClick={() => setEmbedded(null)}
                  className="text-[11px] font-semibold underline"
                  style={{ color: "var(--ap-muted)" }}
                >
                  {t("common.close")}
                </button>
              </div>
              <EmbeddedSessionCheckout clientSecret={embedded.clientSecret} />
            </div>
          )}
          {joinError && (
            <p className="mt-3 text-center text-xs font-semibold text-red-400">{joinError}</p>
          )}
          {data?.testMode && (
            <p className="mt-3 text-center text-[11px]" style={{ color: "var(--ap-muted)" }}>
              {t("profileMembershipsSection.payments_are_in_test_mode_no_real_charge")}
            </p>
          )}
        </>
      )}
    </section>
  );
}
