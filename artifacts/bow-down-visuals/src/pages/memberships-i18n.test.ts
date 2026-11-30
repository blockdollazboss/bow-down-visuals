import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./memberships.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["memberships"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("memberships i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (167 keys)", () => { expect(nsKeys.length).toBe(167); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["accessEndedUnpaid", "accessPauses", "accessSleepsNowAndComes", "andYourPaidPeriodWill", "annual", "annualDiscountFansPayYearly", "cancelFailed", "cancelYourMembershipMembershipIt", "confirmPause", "couldnTCancelThatMembership", "couldnTLoadRecoveryList", "couldnTLoadThisFan", "couldnTLoadYourMemberships", "couldnTPauseThatMembership", "couldnTResumeThatMembership", "couldnTStartCheckout", "couldnTStartPaymentUpdate", "couldnTStartTrial", "enterYourNewCardBelow", "expired", "fanClub", "fansJoinYourClubAt", "findCreatorsToJoin", "finishPayingRightHereYour", "free", "giftItRecipientSUser", "giftReceived", "giftSent", "giftSentTheyReMember", "giftThisTier", "gifted", "giftedToYou", "headsUpPaymentRecoveryEmails", "itComesBackOn", "joinNow", "joinThisFanClub", "last", "launchYourFanClubWith", "left", "left2", "letMembersPause13", "memberPauseOff", "memberSince", "memberStatus", "memberTierFilter", "membersCanPause13", "membership", "membershipCanceledYouReOut", "membershipPausedRestEasyYour", "membershipReactivatedYouReBack", "n090RailSCap", "n7DayFreeTrial", "noChargeDuringTrial", "nobodyIsPastDueRight", "nothingChargesWhileYouRest", "of", "offer7DayFreeTrial", "orResumeRightNowAnd", "pastDueInGrace", "pause", "pauseFailed", "pauseYourMembershipMembershipFor", "pausedFanIsResting", "pausedRestingNotChurned", "pausedYourAccessIsAsleep", "paymentConfirmedYourMembershipIs", "paymentFailed", "paymentFailed2", "paymentRecovery", "recoveryEmailsSent", "restFor", "restInsteadOfCancellingAccess", "resume", "resumeFailed", "resumeNow", "resumes", "save", "shareThatLinkAnywhere", "somethingWentWrongTryAgain", "start7DayFreeTrial", "testMode", "theseMembersArePastDue", "trialEnds", "trialing", "unknownTier", "unlessPaymentSucceedsBeforeThen", "upTo99999Month", "updateCardRenew", "updateFailed", "updateYourCardToKeep", "vsMonthly", "weCouldnTConfirmThat", "welcomeBackYourMembershipMembership", "yet", "youReInYourMembership", "youReNotMemberOf", "your7DayFreeTrial", "yourAccessPausesOn", "yourLastPaymentDidnT", "yourMemberships", "yrSave"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["accessEndedUnpaid", "accessPauses", "accessSleepsNowAndComes", "andYourPaidPeriodWill", "annual", "annualDiscountFansPayYearly", "cancelFailed", "cancelYourMembershipMembershipIt", "confirmPause", "couldnTCancelThatMembership", "couldnTLoadRecoveryList", "couldnTLoadThisFan", "couldnTLoadYourMemberships", "couldnTPauseThatMembership", "couldnTResumeThatMembership", "couldnTStartCheckout", "couldnTStartPaymentUpdate", "couldnTStartTrial", "enterYourNewCardBelow", "expired", "fanClub", "fansJoinYourClubAt", "findCreatorsToJoin", "finishPayingRightHereYour", "free", "giftItRecipientSUser", "giftReceived", "giftSent", "giftSentTheyReMember", "giftThisTier", "gifted", "giftedToYou", "headsUpPaymentRecoveryEmails", "itComesBackOn", "joinNow", "joinThisFanClub", "last", "launchYourFanClubWith", "left", "left2", "letMembersPause13", "memberPauseOff", "memberSince", "memberStatus", "memberTierFilter", "membersCanPause13", "membership", "membershipCanceledYouReOut", "membershipPausedRestEasyYour", "membershipReactivatedYouReBack", "n090RailSCap", "n7DayFreeTrial", "noChargeDuringTrial", "nobodyIsPastDueRight", "nothingChargesWhileYouRest", "of", "offer7DayFreeTrial", "orResumeRightNowAnd", "pastDueInGrace", "pause", "pauseFailed", "pauseYourMembershipMembershipFor", "pausedFanIsResting", "pausedRestingNotChurned", "pausedYourAccessIsAsleep", "paymentConfirmedYourMembershipIs", "paymentFailed", "paymentFailed2", "paymentRecovery", "recoveryEmailsSent", "restFor", "restInsteadOfCancellingAccess", "resume", "resumeFailed", "resumeNow", "resumes", "save", "shareThatLinkAnywhere", "somethingWentWrongTryAgain", "start7DayFreeTrial", "testMode", "theseMembersArePastDue", "trialEnds", "trialing", "unknownTier", "unlessPaymentSucceedsBeforeThen", "upTo99999Month", "updateCardRenew", "updateFailed", "updateYourCardToKeep", "vsMonthly", "weCouldnTConfirmThat", "welcomeBackYourMembershipMembership", "yet", "youReInYourMembership", "youReNotMemberOf", "your7DayFreeTrial", "yourAccessPausesOn", "yourLastPaymentDidnT", "yourMemberships", "yrSave"]) expect(SRC.includes(`memberships.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("You're not a member of any fan club yet. When you join a membership from a creator's profile, it shows up here \u2014 with your tier, your start date, and a cancel button that's always yours to press.")).toBe(false);
    expect(SRC.includes("Nobody is past due right now. When a member's payment fails, they show up here with the chase status \u2014 and the recovery emails start, if you've switched that automation on in your email list.")).toBe(false);
    expect(SRC.includes("Your 7-day free trial is on \u2014 no charge today. Join with a paid plan before it ends to keep your seat.")).toBe(false);
    expect(SRC.includes("Finish paying right here \u2014 your membership activates the moment the payment lands.")).toBe(false);
    expect(SRC.includes("Enter your new card below \u2014 your seat comes back the moment the payment lands.")).toBe(false);
    expect(SRC.includes("Launch your fan club with paid membership tiers, member perks, and tracking.")).toBe(false);
  });
});
