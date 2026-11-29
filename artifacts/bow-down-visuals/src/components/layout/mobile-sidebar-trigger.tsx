import { Menu } from "lucide-react";
import { useSidebar } from "@/components/ui/sidebar";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { useTranslation } from "react-i18next";

/**
 * Floating "open navigation" button for mobile. The desktop sidebar has its
 * own collapse/expand button, but on mobile the sidebar is a drawer with no
 * visible trigger once closed — this thumb-reachable button (bottom-left,
 * clear of the bottom-right AI chat widget) opens it. Hidden on md+.
 * Must render inside a SidebarProvider.
 * Always visible on mobile (z-index above all overlays) — the user must
 * never be left without a way to open navigation.
 */
export function MobileSidebarTrigger() {
  const { t } = useTranslation();
  const isLight = useIsLightTheme();
  const { toggleSidebar } = useSidebar();
  return (
    <button
      type="button"
      onClick={toggleSidebar}
      title={t("mobileSidebarTrigger.open_navigation")}
      aria-label={t("mobileSidebarTrigger.open_navigation")}
      data-testid="btn-open-sidebar-mobile"
      className={`fixed bottom-24 left-5 z-[9999] flex h-12 w-12 items-center justify-center rounded-full md:hidden
        border border-primary/40 ${isLight ? "bg-[#FBF6E9]/95" : "bg-[#171208]/85"} text-primary backdrop-blur
        shadow-[0_0_20px_rgba(218,165,32,0.35)]
        transition-all duration-200 hover:bg-primary hover:text-black active:scale-95`}
    >
      <Menu className="h-5 w-5" />
    </button>
  );
}
