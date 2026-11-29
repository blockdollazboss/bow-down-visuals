import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const SRC = read("./copyright.tsx");
const LOCALES = ["en", "ar", "de", "es", "fr", "hi", "it", "ja", "ko", "pt"] as const;
function flatten(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (obj && typeof obj === "object") for (const [k, v] of Object.entries(obj as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  else if (typeof obj === "string") out[prefix] = obj;
  return out;
}
const CATS: Record<string, Record<string, string>> = {};
for (const loc of LOCALES) { const cat = JSON.parse(read(`../locales/${loc}.json`)) as Record<string, unknown>; let node: unknown = cat; for (const p of ["copyright"]) node = (node as Record<string, unknown>)?.[p]; CATS[loc] = flatten(node ?? {}); }

describe("copyright i18n", () => {
  const en = CATS.en!;
  const nsKeys = Object.keys(en);
  it("en carries the full namespace (128 keys)", () => { expect(nsKeys.length).toBe(128); });
  it("every catalog same key set, non-empty", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(CATS[loc]!).sort(), loc).toEqual(nsKeys.sort());
      for (const k of nsKeys) expect(CATS[loc]![k], `${loc}: ${k}`).not.toBe("");
    }
  });
  it("new keys are English-verbatim UNREVIEWED in every catalog", () => {
    for (const k of ["added", "applicationTypeClaimant", "askAnythingAboutCopyrightRegistration", "bowDownVisualsIsNot", "canIRegisterAIAssisted", "copied", "copyChecklist", "copyrightFILINGDRAFTBowDown", "copyrightFilingChecklistUntitled", "copyrightFilingDraftTxt", "copyrightGov", "copyrightGovEco", "costTiming", "couldnTGetAnswerTry", "createsPublicRecordOfYour", "descriptionOFWORK", "descriptionOFWORKAIDrafted", "draftFailedTryAgain", "draftingYourFiling", "eGMP3ForRecording", "enterAuthorClaimantInfoListed", "fileAnotherReport", "fileTakedownReport", "filingNOTES", "filingOnlineAtCopyrightGov", "filingYourReport", "generateMyFilingDraft", "giveWorkTitleFirstThat", "goToCopyrightGovEco", "howLongDoesItTake", "howMuchDoesRegistrationCost", "humanCreatorSAISystems", "iHaveGoodFaithBelief", "itOurAIDraftsYour", "labelPublisherOrCompanyYou", "legalNameOfCopyrightOwner", "linksToInfringingContent", "linksToYourOriginalWork", "n65StandardApplicationOr45", "nameWorkAndHowIt", "oneLinkPerLinePages", "oneLinkPerLineWhere", "oneSongOrOneVideo", "onlyHumanAuthorshipIsRegistrable", "organizationCompanyOptional", "pasteAIDraftedDescriptionOf", "payFilingFeeOnlineAnd", "reference", "regenerateDraft", "registerBEFOREInfringementHappensAnd", "reportCopyrightInfringement", "reportFiledThankYou", "reportsAreReviewedByPerson", "seeAIFilingNotesAbove", "seeAIFilingNotesFor", "signInToAskQuestions", "singleVsGroupRegistrationWhich", "someoneUsingYourWorkWithout", "standardApplication65OnlineOr", "standardProcessingTypicallyRuns1", "thatInformationInThisReport", "underPenaltyOfPerjury", "untitled", "uploadYourDepositCopyVideo", "visualBucPerAnswerPowered", "visualBucPerDraftPowered", "whatHappened", "whatIfSomeoneStealsMy", "whatRegistrationDoes", "whereReviewTeamCanReach", "whyItMattersForMoney", "writeShortDescriptionOfWork", "youOwnCopyrightMomentYou", "youOwnYourMusicSecond", "yourEmail", "yourFullName", "yourReportIsInReview", "yourTitle"]) { for (const loc of LOCALES) expect(CATS[loc]![k], `${loc}: ${k}`).toBe(en[k]); }
  });
  it("every new key is referenced in this file", () => {
    for (const k of ["added", "applicationTypeClaimant", "askAnythingAboutCopyrightRegistration", "bowDownVisualsIsNot", "canIRegisterAIAssisted", "copied", "copyChecklist", "copyrightFILINGDRAFTBowDown", "copyrightFilingChecklistUntitled", "copyrightFilingDraftTxt", "copyrightGov", "copyrightGovEco", "costTiming", "couldnTGetAnswerTry", "createsPublicRecordOfYour", "descriptionOFWORK", "descriptionOFWORKAIDrafted", "draftFailedTryAgain", "draftingYourFiling", "eGMP3ForRecording", "enterAuthorClaimantInfoListed", "fileAnotherReport", "fileTakedownReport", "filingNOTES", "filingOnlineAtCopyrightGov", "filingYourReport", "generateMyFilingDraft", "giveWorkTitleFirstThat", "goToCopyrightGovEco", "howLongDoesItTake", "howMuchDoesRegistrationCost", "humanCreatorSAISystems", "iHaveGoodFaithBelief", "itOurAIDraftsYour", "labelPublisherOrCompanyYou", "legalNameOfCopyrightOwner", "linksToInfringingContent", "linksToYourOriginalWork", "n65StandardApplicationOr45", "nameWorkAndHowIt", "oneLinkPerLinePages", "oneLinkPerLineWhere", "oneSongOrOneVideo", "onlyHumanAuthorshipIsRegistrable", "organizationCompanyOptional", "pasteAIDraftedDescriptionOf", "payFilingFeeOnlineAnd", "reference", "regenerateDraft", "registerBEFOREInfringementHappensAnd", "reportCopyrightInfringement", "reportFiledThankYou", "reportsAreReviewedByPerson", "seeAIFilingNotesAbove", "seeAIFilingNotesFor", "signInToAskQuestions", "singleVsGroupRegistrationWhich", "someoneUsingYourWorkWithout", "standardApplication65OnlineOr", "standardProcessingTypicallyRuns1", "thatInformationInThisReport", "underPenaltyOfPerjury", "untitled", "uploadYourDepositCopyVideo", "visualBucPerAnswerPowered", "visualBucPerDraftPowered", "whatHappened", "whatIfSomeoneStealsMy", "whatRegistrationDoes", "whereReviewTeamCanReach", "whyItMattersForMoney", "writeShortDescriptionOfWork", "youOwnCopyrightMomentYou", "youOwnYourMusicSecond", "yourEmail", "yourFullName", "yourReportIsInReview", "yourTitle"]) expect(SRC.includes(`copyright.${k}`), k).toBe(true);
  });
  it("imports useTranslation", () => { expect(SRC.includes("useTranslation")).toBe(true); });
  it("keyed literals are gone from the source", () => {
    expect(SRC.includes("You own the copyright the moment you create the work \u2014 registration doesn't create the right. But you generally can't sue in federal court until the Copyright Office acts on your application, and registering BEFORE the infringement happens preserves your eligibility for statutory damages and attorney's fees. Register early.")).toBe(false);
    expect(SRC.includes("Filing online at copyright.gov: $65 for the Standard Application (one work, or a group of works sharing the same author, owner, and release date) or $45 for the Single Application (one work, one author who is also the sole claimant). Fees change \u2014 confirm at copyright.gov before you file.")).toBe(false);
    expect(SRC.includes("Only human authorship is registrable. For AI-assisted works, the Copyright Office requires you to disclaim the AI-generated portions (March 2023 guidance) \u2014 an AI system cannot be listed as an author. Describe what YOU created in the application.")).toBe(false);
    expect(SRC.includes("One song or one video by one author: the $45 Single Application. An album or EP from the same author/owner released together: one $65 Standard Application can cover the group. The AI filing draft above recommends the right one for your facts.")).toBe(false);
    expect(SRC.includes("Bow Down Visuals is not a law firm and this page is not legal advice. Copyright law has edge cases \u2014 for disputes, transfers, or anything high-stakes, consult an intellectual property attorney.")).toBe(false);
    expect(SRC.includes("Standard processing typically runs 1\u20134 months. If you need it faster (for example, an infringement deadline), Special Handling expedites to about 5 business days but costs roughly $800+ extra.")).toBe(false);
  });
});
