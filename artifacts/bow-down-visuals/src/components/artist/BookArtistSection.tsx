import { plainErrorText } from "../../lib/api-error";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "wouter";
import { CalendarPlus, ShieldCheck, Loader2, ScrollText } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { EmbeddedSessionCheckout, hasStripePublishableKey } from "@/components/checkout/EmbeddedCheckout";
import type { CreatorProfile } from "@/lib/artist-profiles";
import {
  createPerformanceBooking,
  fetchMyPerformanceBookings,
  respondToPerformanceBooking,
  fundPerformanceBooking,
  confirmSandboxPerformanceFunding,
  performanceBookingStep,
  bookingNextActions,
  bookingMoney,
  BOOKING_LIMITS,
  BOOKING_STATUS_LABEL,
  ESCROW_STATUS_LABEL,
  type PerformanceBookingDto,
} from "@/lib/performance-bookings";

/* ─── Book the Artist (#158) — profile section ─────────────────────────
   The promoter-facing door of Paid Bookings, docked on the artist's
   profile (the profile IS the storefront): a signed-in visitor books
   this artist for a show — date, venue facts, fee — and the deal then
   walks the escrow steps right here: the artist accepts, the promoter
   funds the escrow, the artist marks the show complete, the promoter
   releases the fee. The plain-words terms the server generated ride
   every card, so both sides read the deal in plain English.
   Money is real dollars via Stripe escrow — never Visual Bucs.
   Styling rides the profile's --ap-* tokens, so the section exists
   as a designed surface in the light AND dark profile palettes. */

const inputStyle: React.CSSProperties = {
  backgroundColor: "var(--ap-surface)",
  borderColor: "var(--ap-border)",
  color: "var(--ap-text)",
  borderRadius: "var(--ap-radius)",
};
const labelCls = "block text-xs font-semibold uppercase tracking-wide opacity-70";
const inputCls = "mt-1 w-full border px-3 py-2 text-sm outline-none";

export default function BookArtistSection({ profile }: { profile: CreatorProfile }) {
  const { user, getAccessToken } = useAuth();
  const { t } = useTranslation();
  const [bookings, setBookings] = useState<PerformanceBookingDto[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sandboxSessions, setSandboxSessions] = useState<Record<string, string>>({});
  /* Embedded escrow funding per booking: the payment form mounts in
     the booking card (owner law 2026-10-26: never leave the site);
     the hosted page is only the fallback. */
  const [fundSecrets, setFundSecrets] = useState<Record<string, string>>({});
  const isOwner = !!user && user.id === profile.user_id;

  const refresh = useCallback(async () => {
    if (!user) return;
    try {
      const all = await fetchMyPerformanceBookings(getAccessToken);
      setBookings(all.filter((b) => b.profileId === profile.id));
      setLoadFailed(false);
    } catch {
      /* Empty-lie fix: a failed load is NOT "no bookings" — keep the
         current state (null on first load, the loaded list on a failed
         refresh) and raise the honest failed state below. Escrow
         bookings must never be hidden behind the empty copy. */
      setLoadFailed(true);
    }
  }, [user, getAccessToken, profile.id]);

  useEffect(() => { void refresh(); }, [refresh]);

  /* Form state (promoter side). */
  const [form, setForm] = useState({
    promoterName: "", eventTitle: "", eventDate: "", venueName: "",
    venueAddress: "", venueCity: "", fee: "", performance: "",
    setLengthMin: "", productionNotes: "", cancellationTerms: "", notes: "",
  });
  const [submitting, setSubmitting] = useState(false);
  const set = (k: keyof typeof form) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null); setNotice(null);
    const feeCents = Math.round(Number(form.fee) * 100);
    if (!Number.isFinite(feeCents) || feeCents < 100) {
      setError(t("bookArtist.set_a_fee_of_at_least_1"));
      return;
    }
    if (!form.eventDate) {
      setError(t("bookArtist.pick_the_show_date_and_time"));
      return;
    }
    setSubmitting(true);
    try {
      const booking = await createPerformanceBooking(getAccessToken, {
        profileId: profile.id,
        promoterName: form.promoterName.trim(),
        eventTitle: form.eventTitle.trim(),
        eventDate: new Date(form.eventDate).toISOString(),
        venueName: form.venueName.trim(),
        venueAddress: form.venueAddress.trim(),
        venueCity: form.venueCity.trim(),
        feeCents,
        terms: {
          performance: form.performance.trim(),
          setLengthMin: form.setLengthMin ? Number(form.setLengthMin) : null,
          productionNotes: form.productionNotes.trim() || null,
          cancellationTerms: form.cancellationTerms.trim() || null,
        },
        notes: form.notes.trim() || undefined,
      });
      setBookings((list) => [booking, ...(list ?? [])]);
      setNotice(`Booking sent to ${profile.display_name}. They answer right here — the fee only moves when you fund the escrow after they accept.`);
      setForm({
        promoterName: "", eventTitle: "", eventDate: "", venueName: "",
        venueAddress: "", venueCity: "", fee: "", performance: "",
        setLengthMin: "", productionNotes: "", cancellationTerms: "", notes: "",
      });
    } catch (err) {
      setError(plainErrorText(err, t("bookArtist.could_not_send_that_booking")));
    } finally {
      setSubmitting(false);
    }
  };

  const act = async (booking: PerformanceBookingDto, actionId: string) => {
    setError(null); setNotice(null);
    setBusyId(booking.id);
    try {
      if (actionId === "accept" || actionId === "decline") {
        const fresh = await respondToPerformanceBooking(
          getAccessToken, booking.id, actionId as "accept" | "decline",
        );
        setBookings((list) => (list ?? []).map((b) => (b.id === fresh.id ? fresh : b)));
      } else if (actionId === "fund") {
        const r = await fundPerformanceBooking(
          getAccessToken, booking.id, hasStripePublishableKey() ? "embedded" : undefined,
        );
        if (!r.sandbox && r.clientSecret) {
          setFundSecrets((s) => ({ ...s, [booking.id]: r.clientSecret! }));
          setNotice(t("bookArtist.finish_funding_the_escrow_right_here_in"));
          return;
        }
        if (!r.sandbox && r.checkoutUrl) {
          window.location.href = r.checkoutUrl;
          return;
        }
        setSandboxSessions((s) => ({ ...s, [booking.id]: r.sessionId }));
        setNotice(t("bookArtist.sandbox_mode_no_real_money_moved_confirm"));
        void refresh();
      } else if (actionId === "complete" || actionId === "release" || actionId === "cancel") {
        const fresh = await performanceBookingStep(
          getAccessToken, booking.id, actionId as "complete" | "release" | "cancel",
        );
        setBookings((list) => (list ?? []).map((b) => (b.id === fresh.id ? fresh : b)));
        if (actionId === "release") {
          setNotice(`Fee released: ${profile.display_name} receives ${bookingMoney(fresh.feePreview.netCents)}; the platform fee is ${bookingMoney(fresh.feePreview.feeCents)}.`);
        }
      }
    } catch (err) {
      setError(plainErrorText(err, t("bookArtist.that_step_didn_t_go_through")));
    } finally {
      setBusyId(null);
    }
  };

  const confirmSandbox = async (booking: PerformanceBookingDto) => {
    const sessionId = sandboxSessions[booking.id];
    if (!sessionId) return;
    setBusyId(booking.id); setError(null);
    try {
      await confirmSandboxPerformanceFunding(getAccessToken, booking.id, sessionId);
      setSandboxSessions((s) => { const next = { ...s }; delete next[booking.id]; return next; });
      void refresh();
    } catch (err) {
      setError(plainErrorText(err, t("bookArtist.could_not_confirm_the_funding")));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section aria-label={`Book ${profile.display_name} for a show`} className="px-4 py-8">
      <div
        className="mx-auto max-w-3xl border p-5 sm:p-6"
        style={{ borderColor: "var(--ap-border)", backgroundColor: "var(--ap-card)", borderRadius: "var(--ap-radius)" }}
      >
        <h2 className="flex items-center gap-2 text-xl font-bold" style={{ fontFamily: "var(--ap-heading-font)" }}>
          <CalendarPlus className="h-5 w-5" style={{ color: "var(--ap-accent)" }} />
          {t("worldCatalogLibrary.booksPrefixBook")} {profile.display_name} {t("bookArtist.for_a_show")}
        </h2>
        <p className="mt-1 flex items-start gap-1.5 text-sm" style={{ color: "var(--ap-muted)" }}>
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" style={{ color: "var(--ap-accent)" }} />
          <span>
            {t("bookArtist.promoters_and_venues_name_the_date_the")} {profile.display_name} {t("bookArtist.only_after_the_show_bow_down_visuals_keeps")}
          </span>
        </p>

        {error && (
          <p role="alert" className="mt-3 border border-red-500/50 bg-red-500/10 px-3 py-2 text-sm text-red-600 dark:text-red-300">
            {error}
          </p>
        )}
        {notice && (
          <p className="mt-3 border px-3 py-2 text-sm" style={{ borderColor: "var(--ap-accent)", color: "var(--ap-text)" }}>
            {notice}
          </p>
        )}

        {!user && (
          <p className="mt-4 text-sm" style={{ color: "var(--ap-muted)" }}>
            <Link href="/login" className="font-semibold underline underline-offset-4">{t("home.signIn")}</Link>{" "}
            to book {profile.display_name} — it takes a minute, and no money moves until they accept.
          </p>
        )}

        {user && !isOwner && (
          <form onSubmit={submit} className="mt-5 grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls} htmlFor="pb-promoter">{t("bookArtist.who_is_booking")}</label>
              <input id="pb-promoter" required value={form.promoterName} onChange={set("promoterName")} placeholder={t("bookArtist.venue_company_or_your_name")} className={inputCls} style={inputStyle} maxLength={BOOKING_LIMITS.promoterName} />
            </div>
            <div>
              <label className={labelCls} htmlFor="pb-title">{t("worldStageBooking.titleLabel")}</label>
              <input id="pb-title" required value={form.eventTitle} onChange={set("eventTitle")} placeholder={t("bookArtist.harbor_nights_live")} className={inputCls} style={inputStyle} maxLength={BOOKING_LIMITS.eventTitle} />
            </div>
            <div>
              <label className={labelCls} htmlFor="pb-date">{t("bookArtist.show_date_time")}</label>
              <input id="pb-date" required type="datetime-local" value={form.eventDate} onChange={set("eventDate")} className={inputCls} style={inputStyle} />
            </div>
            <div>
              <label className={labelCls} htmlFor="pb-fee">Fee (USD)</label>
              <input id="pb-fee" required inputMode="decimal" value={form.fee} onChange={set("fee")} placeholder="250.00" className={inputCls} style={inputStyle} />
            </div>
            <div>
              <label className={labelCls} htmlFor="pb-venue">{t("tour.venueLabel")}</label>
              <input id="pb-venue" required value={form.venueName} onChange={set("venueName")} placeholder={t("bookArtist.the_harbor_room")} className={inputCls} style={inputStyle} maxLength={BOOKING_LIMITS.venueName} />
            </div>
            <div>
              <label className={labelCls} htmlFor="pb-city">{t("tour.cityLabel")}</label>
              <input id="pb-city" required value={form.venueCity} onChange={set("venueCity")} placeholder={t("bookArtist.norfolk")} className={inputCls} style={inputStyle} maxLength={BOOKING_LIMITS.venueCity} />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls} htmlFor="pb-address">{t("bookArtist.venue_address")}</label>
              <input id="pb-address" required value={form.venueAddress} onChange={set("venueAddress")} placeholder={t("bookArtist.12_pier_street")} className={inputCls} style={inputStyle} maxLength={BOOKING_LIMITS.venueAddress} />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls} htmlFor="pb-performance">{t("bookArtist.the_performance")}</label>
              <input id="pb-performance" required value={form.performance} onChange={set("performance")} placeholder={t("bookArtist.a_45_minute_headline_set")} className={inputCls} style={inputStyle} maxLength={BOOKING_LIMITS.performance} />
            </div>
            <div>
              <label className={labelCls} htmlFor="pb-set">Set length (minutes, optional)</label>
              <input id="pb-set" inputMode="numeric" value={form.setLengthMin} onChange={set("setLengthMin")} placeholder="45" className={inputCls} style={inputStyle} />
            </div>
            <div>
              <label className={labelCls} htmlFor="pb-production">Sound / lights / setup (optional)</label>
              <input id="pb-production" value={form.productionNotes} onChange={set("productionNotes")} placeholder={t("bookArtist.the_venue_provides_sound_and_lights")} className={inputCls} style={inputStyle} maxLength={BOOKING_LIMITS.productionNotes} />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls} htmlFor="pb-cancel">Cancellation terms (optional)</label>
              <input id="pb-cancel" value={form.cancellationTerms} onChange={set("cancellationTerms")} placeholder={t("bookArtist.leave_blank_for_a_full_refund_if_the_show")} className={inputCls} style={inputStyle} maxLength={BOOKING_LIMITS.cancellationTerms} />
            </div>
            <div className="sm:col-span-2">
              <label className={labelCls} htmlFor="pb-notes">Anything else (optional)</label>
              <textarea id="pb-notes" value={form.notes} onChange={set("notes")} rows={2} className={inputCls} style={inputStyle} maxLength={BOOKING_LIMITS.notes} />
            </div>
            <div className="sm:col-span-2">
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-bold transition hover:scale-[1.02] disabled:opacity-60"
                style={{ backgroundColor: "var(--ap-primary)", color: "var(--ap-onart-text)", borderRadius: "var(--ap-radius)" }}
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarPlus className="h-4 w-4" />}
                Send this booking to {profile.display_name}
              </button>
            </div>
          </form>
        )}

        {user && bookings === null && !loadFailed && (
          <p className="mt-4 flex items-center gap-2 text-sm" style={{ color: "var(--ap-muted)" }}>
            <Loader2 className="h-4 w-4 animate-spin" /> {t("bookArtist.loading_bookings")}
          </p>
        )}
        {user && loadFailed && (
          <div className="mt-4 border border-red-500/50 bg-red-500/10 px-3 py-2" data-testid="book-artist-load-error"
            style={{ borderRadius: "var(--ap-radius)" }}>
            <p role="alert" className="text-sm text-red-600 dark:text-red-300">{t("bookArtist.loadError")}</p>
            <button type="button" onClick={() => void refresh()}
              className="mt-2 border px-3 py-1.5 text-sm font-semibold transition hover:scale-[1.02]"
              style={{ borderColor: "var(--ap-accent)", color: "var(--ap-text)", borderRadius: "var(--ap-radius)" }}>
              {t("bookArtist.retry")}
            </button>
          </div>
        )}
        {user && bookings !== null && bookings.length === 0 && !loadFailed && (
          <p className="mt-4 text-sm" style={{ color: "var(--ap-muted)" }}>
            {isOwner
              ? t("bookArtist.no_show_bookings_yet_when_a_promoter_books")
              : t("bookArtist.you_haven_t_booked_this_artist_yet_your")}
          </p>
        )}
        {user && bookings !== null && bookings.length > 0 && (
          <div className="mt-5 grid gap-3">
            {bookings.map((b) => (
              <article
                key={b.id}
                className="border p-4"
                style={{ borderColor: "var(--ap-border)", backgroundColor: "var(--ap-surface)", borderRadius: "var(--ap-radius)" }}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-bold">{b.eventTitle}</h3>
                  <span className="text-sm font-semibold">{bookingMoney(b.feeCents)}</span>
                </div>
                <p className="mt-1 text-sm" style={{ color: "var(--ap-muted)" }}>
                  {new Date(b.eventDate).toLocaleString()} · {b.venueName}, {b.venueCity} ·{" "}
                  {b.role === "artist" ? `Booked by ${b.promoterName}` : `Artist: ${b.artistName}`}
                </p>
                <p className="mt-1 text-sm">
                  <span className="font-semibold">{BOOKING_STATUS_LABEL[b.status]}</span>
                  <span style={{ color: "var(--ap-muted)" }}> · Escrow: {ESCROW_STATUS_LABEL[b.escrowStatus]}</span>
                </p>
                {b.status === "paid" && (
                  <p className="mt-1 text-sm" style={{ color: "var(--ap-muted)" }}>
                    {b.artistName} received {bookingMoney(b.artistPayoutCents ?? b.feePreview.netCents)} ·
                    platform fee {bookingMoney(b.platformFeeCents ?? b.feePreview.feeCents)}.
                  </p>
                )}
                <details className="mt-2">
                  <summary className="flex cursor-pointer items-center gap-1.5 text-sm font-semibold">
                    <ScrollText className="h-4 w-4" style={{ color: "var(--ap-accent)" }} />
                    {t("bookArtist.the_deal_in_plain_words")}
                  </summary>
                  <p className="mt-2 whitespace-pre-line text-sm" style={{ color: "var(--ap-muted)" }}>
                    {b.plainWords}
                  </p>
                </details>
                <div className="mt-3 flex flex-wrap gap-2">
                  {bookingNextActions(b).map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      disabled={busyId === b.id}
                      onClick={() => void act(b, a.id)}
                      className="border px-3 py-1.5 text-sm font-semibold transition hover:scale-[1.02] disabled:opacity-60"
                      style={{ borderColor: "var(--ap-accent)", color: "var(--ap-text)", borderRadius: "var(--ap-radius)" }}
                    >
                      {busyId === b.id ? "Working…" : a.label}
                    </button>
                  ))}
                  {sandboxSessions[b.id] && (
                    <button
                      type="button"
                      disabled={busyId === b.id}
                      onClick={() => void confirmSandbox(b)}
                      className="px-3 py-1.5 text-sm font-bold disabled:opacity-60"
                      style={{ backgroundColor: "var(--ap-primary)", color: "var(--ap-onart-text)", borderRadius: "var(--ap-radius)" }}
                    >
                      {t("bookArtist.confirm_sandbox_funding")}
                    </button>
                  )}
                  {fundSecrets[b.id] && (
                    <div className="mt-3 space-y-2" data-testid="performance-booking-embedded-checkout">
                      <EmbeddedSessionCheckout clientSecret={fundSecrets[b.id]!} />
                      <button
                        type="button"
                        onClick={() => setFundSecrets((s) => { const next = { ...s }; delete next[b.id]; return next; })}
                        className="text-xs opacity-60 hover:opacity-100"
                      >
                        {t("worldSponsorPress.spFundClose")}
                      </button>
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
