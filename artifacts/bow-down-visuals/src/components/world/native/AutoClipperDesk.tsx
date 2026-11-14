import { useTranslation } from "react-i18next";
import { AutoClipperFlow } from "@/components/auto-clipper/AutoClipperFlow";
import { NativeCard } from "@/components/world/native/NativeCard";

/* ─── Auto-Clipper, in-world ──────────────────────────────────────────
   The My Studio board's native Auto-Clipper desk: the SAME flow the
   /auto-clipper page renders (components/auto-clipper/AutoClipperFlow)
   — source picker, found-source confirmation, the durable scan with
   its real stages, the moments list with Quick Find, cut + finish,
   and the finished clips with their three doors — on the same rails
   at the same registry prices, with the same honest labels. Parity
   is structural here, not a promise: there is one flow component
   and both surfaces render it.

   Members only, like the board itself: the My Studio board never
   renders for a guest, and every rail is requireAuth server-side. */
export function AutoClipperDesk({ isLight }: { isLight: boolean }) {
  const { t } = useTranslation();
  return (
    <div data-testid="world-auto-clipper-desk-wrap">
      <NativeCard isLight={isLight} title={t("autoClipper.deskTitle")}>
        <AutoClipperFlow variant="desk" isLight={isLight} />
      </NativeCard>
    </div>
  );
}
