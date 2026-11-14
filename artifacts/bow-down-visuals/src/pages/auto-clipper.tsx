import { useTranslation } from "react-i18next";
import { AutoClipperFlow } from "@/components/auto-clipper/AutoClipperFlow";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { usePageTitle } from "@/hooks/use-page-title";

/* ─── Auto-Clipper — the unified clipper page (step 4) ───────────────
   One front door in CREATE over the rails banked in steps 1–3 + 5:
   give it a stream (a creator / Twitch link, a YouTube link, an
   upload, or your own Bow Down broadcasts), confirm the found
   source, scan it in the background, pick / trim / find moments,
   cut + finish them, and take the finished clips out through
   Download / Post to Shorts / Open in Visual Vibes.

   The whole flow lives in components/auto-clipper/AutoClipperFlow
   so the World's AutoClipperDesk renders the SAME flow — same
   rails, same prices, same honest labels — never a drifting copy.
   This page is the shell: title + the flow on the house ground. */
export default function AutoClipperPage() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  usePageTitle(t("autoClipper.pageTitle"), t("autoClipper.pageDescription"));

  return (
    <div className={`min-h-screen ${isLight ? "bg-[#FAF7F0] text-[#2a1e07]" : "bg-black text-white"}`}>
      <div className="mx-auto max-w-5xl px-5 py-10 md:px-8">
        <AutoClipperFlow variant="page" isLight={isLight} />
      </div>
    </div>
  );
}
