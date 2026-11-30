import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { MarketingBadge } from "@/components/MarketingBadge";
import { LuxReveal } from "@/components/LuxReveal";
import { JsonLd } from "@/components/seo/json-ld";
import { usePageTitle } from "@/hooks/use-page-title";
import { useIsLightTheme } from "@/hooks/use-is-light-theme";
import { markExtensionDownloaded } from "@/lib/extension-promo";
import { markAndroidDownloaded, isAndroidDevice } from "@/lib/android-promo";
import { markIOSInstalled, isIOSDevice } from "@/lib/ios-promo";
import { markChromeInstalled, isChromeMobile } from "@/lib/chrome-promo";
import { APK_STEPS, EXT_STEPS, IOS_STEPS, CHROME_STEPS } from "@/lib/app-downloads";
import {
  Smartphone, Puzzle, Download as DownloadIcon, Check, ShieldCheck,
  Zap, BellRing, MessageCircle, Share, Globe,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { SocialProofBand } from "@/components/SocialProofBand";

/* ─── Unified download page: Android app + Chrome extension ───
   Install step lists are single-sourced in lib/app-downloads
   (Stack-50 census, item 15) — this page and /app render the same
   lists from there so the two can never drift apart. */

const FAQS = [
  { q: "download.is_the_android_app_free", a: "download.yes_the_app_itself_is_free_ai_features" },
  { q: "download.is_sideloading_safe", a: "download.the_apk_is_built_by_us_from_the_same_code" },
  { q: "download.do_i_need_an_account", a: "download.yes_both_the_app_and_the_extension_sign_in" },
  { q: "download.will_it_be_on_the_play_store", a: "download.eventually_sideloading_gets_it_in_your" },
  { q: "download.what_about_iphone", a: "download.no_app_store_download_needed_open" },
  { q: "download.can_i_install_it_from_chrome", a: "download.yes_open_bowdownvisuals_com_in_chrome_on" },
];

export default function Download() {
  const isLight = useIsLightTheme();
  const { t } = useTranslation();
  usePageTitle(t("download.metaTitle"), t("download.download_bow_down_visuals_for_android_and"));
  const onAndroid = typeof navigator !== "undefined" && isAndroidDevice();
  const onIOS = typeof navigator !== "undefined" && isIOSDevice();
  const onChromeMobile = typeof navigator !== "undefined" && isChromeMobile();

  return (
    <div className="min-h-screen bg-black text-white">
      <JsonLd data={{
        "@context": "https://schema.org",
        "@type": "WebPage",
        name: t("download.metaTitle"),
        url: "https://bowdownvisuals.com/download",
      }} />
      <div className="mx-auto max-w-4xl px-6 py-16">
        <LuxReveal>
          <div className="text-center mb-12">
            <MarketingBadge variant="kicker">{t("download.get_bow_down_visuals_everywhere")}</MarketingBadge>
            <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">{t("download.take_the_studio")}{" "}<span className={isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}>{t("download.with_you")}</span>
            </h1>
            <p className="mt-4 text-white/50 max-w-xl mx-auto">{t("download.the_full_ai_content_studio_as_an")}</p>
          </div>
        </LuxReveal>

        {/* Live social proof — real platform numbers */}
        <SocialProofBand variant="compact" className={isLight ? "mb-10 rounded-2xl border border-primary/25 bg-[#C9A84C]/[0.08]" : "mb-10 rounded-2xl border border-primary/15 bg-black/40"} />

        <div className="grid gap-6 md:grid-cols-2">
          {/* Android app card */}
          <LuxReveal>
            <div className={`rounded-2xl border p-8 ${onAndroid ? "border-[#e8c86a]/60 shadow-[0_0_40px_rgba(201,168,76,0.25)]" : isLight ? "border-[#C9A84C]/40" : "border-white/10"} ${isLight ? "bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3] text-[#2A1E07] shadow-[0_10px_30px_rgba(122,90,18,0.12)]" : "bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#c9a84c]/40 bg-[#c9a84c]/10 mb-6">
                <Smartphone className={`h-7 w-7 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />
              </div>
              <h2 className="text-2xl font-bold mb-2">{t("download.android_app")}</h2>
              <p className={`text-sm mb-6 ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("download.every_studio_tool_songs_videos_t")}</p>
              <ul className={`space-y-2 mb-8 text-sm ${isLight ? "text-[#4A3B1E]" : "text-white/70"}`}>
                <li className="flex items-center gap-2"><Check className={`h-4 w-4 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("download.full_studio_optimized_for_touch")}</li>
                <li className="flex items-center gap-2"><Check className={`h-4 w-4 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("download.daily_bonus_hourly_crate_on_the")}</li>
                <li className="flex items-center gap-2"><Check className={`h-4 w-4 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("download.same_account_same_credits")}</li>
              </ul>
              <a href="https://github.com/blockdollazboss/bow-down-visuals/releases/download/v1.0.1-android/bow-down-visuals.apk" download onClick={markAndroidDownloaded}>
                <Button className="w-full bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black hover:brightness-110 text-base py-6">
                  <DownloadIcon className="h-5 w-5 mr-2" />{t("download.download_apk")}</Button>
              </a>
              {onAndroid && (
                <p className={`mt-3 text-center text-xs ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>{t("download.you_re_on_android_this_one_s_for")}</p>
              )}
            </div>
          </LuxReveal>

          {/* Extension card */}
          <LuxReveal>
            <div className={`rounded-2xl border p-8 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3] text-[#2A1E07] shadow-[0_10px_30px_rgba(122,90,18,0.12)]" : "border-white/10 bg-white/[0.03]"}`}>
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#c9a84c]/40 bg-[#c9a84c]/10 mb-6">
                <Puzzle className={`h-7 w-7 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />
              </div>
              <h2 className="text-2xl font-bold mb-2">{t("download.chrome_extension")}</h2>
              <p className={`text-sm mb-6 ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("download.thy_cheat_code_in_your_browser_t")}</p>
              <ul className={`space-y-2 mb-8 text-sm ${isLight ? "text-[#4A3B1E]" : "text-white/70"}`}>
                <li className="flex items-center gap-2"><MessageCircle className={`h-4 w-4 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("download.ai_chat_on_any_page")}</li>
                <li className="flex items-center gap-2"><Zap className={`h-4 w-4 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("download.right_click_ai_actions")}</li>
                <li className="flex items-center gap-2"><BellRing className={`h-4 w-4 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("download.never_miss_free_credits")}</li>
              </ul>
              <a href="/bow-down-visuals-extension-v2.zip" download onClick={markExtensionDownloaded}>
                <Button variant="outline" className={`w-full text-base py-6 ${isLight ? "border-[#C9A84C]/50 bg-[#C9A84C]/10 text-[#2A1E07] hover:bg-[#C9A84C]/20" : "border-white/15 hover:bg-white/5"}`}>
                  <DownloadIcon className="h-5 w-5 mr-2" />{t("download.download_extension")}</Button>
              </a>
              <Link href="/extension" className={`mt-3 block text-center text-xs ${isLight ? "text-[#8A7A56] hover:text-[#2A1E07]" : "text-white/40 hover:text-white/70"}`}>{t("download.learn_more_about_the_extension")}</Link>
            </div>
          </LuxReveal>

          {/* iPhone / iPad card */}
          <LuxReveal>
            <div className={`rounded-2xl border p-8 ${onIOS ? "border-[#e8c86a]/60 shadow-[0_0_40px_rgba(201,168,76,0.25)]" : isLight ? "border-[#C9A84C]/40" : "border-white/10"} ${isLight ? "bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3] text-[#2A1E07] shadow-[0_10px_30px_rgba(122,90,18,0.12)]" : "bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#c9a84c]/40 bg-[#c9a84c]/10 mb-6">
                <Share className={`h-7 w-7 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />
              </div>
              <h2 className="text-2xl font-bold mb-2">{t("appPage.iosTitle")}</h2>
              <p className={`text-sm mb-6 ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("appPage.iosBody")}</p>
              <ul className={`space-y-2 mb-8 text-sm ${isLight ? "text-[#4A3B1E]" : "text-white/70"}`}>
                <li className="flex items-center gap-2"><Check className={`h-4 w-4 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("appPage.iosPoint1")}</li>
                <li className="flex items-center gap-2"><Check className={`h-4 w-4 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("appPage.androidPoint2")}</li>
                <li className="flex items-center gap-2"><Check className={`h-4 w-4 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("download.same_account_same_credits_2")}</li>
              </ul>
              <Button
                className="w-full bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black hover:brightness-110 text-base py-6"
                onClick={() => {
                  markIOSInstalled();
                  document.getElementById("ios-install-steps")?.scrollIntoView({ behavior: "smooth" });
                }}
              >
                <Share className="h-5 w-5 mr-2" />{t("appPage.showMeHow")}
              </Button>
              {onIOS && (
                <p className={`mt-3 text-center text-xs ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>{t("download.you_re_on_ios_this_one_s_for_you")}</p>
              )}
            </div>
          </LuxReveal>

          {/* Chrome web app card */}
          <LuxReveal>
            <div className={`rounded-2xl border p-8 ${onChromeMobile ? "border-[#e8c86a]/60 shadow-[0_0_40px_rgba(201,168,76,0.25)]" : isLight ? "border-[#C9A84C]/40" : "border-white/10"} ${isLight ? "bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3] text-[#2A1E07] shadow-[0_10px_30px_rgba(122,90,18,0.12)]" : "bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#c9a84c]/40 bg-[#c9a84c]/10 mb-6">
                <Globe className={`h-7 w-7 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />
              </div>
              <h2 className="text-2xl font-bold mb-2">{t("download.chrome_web_app")}</h2>
              <p className={`text-sm mb-6 ${isLight ? "text-[#6B5B36]" : "text-white/50"}`}>{t("download.install_the_studio_straight_from_chrome_no")}</p>
              <ul className={`space-y-2 mb-8 text-sm ${isLight ? "text-[#4A3B1E]" : "text-white/70"}`}>
                <li className="flex items-center gap-2"><Check className={`h-4 w-4 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("appPage.iosPoint1")}</li>
                <li className="flex items-center gap-2"><Check className={`h-4 w-4 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("download.always_up_to_date_no_manual_updates")}</li>
                <li className="flex items-center gap-2"><Check className={`h-4 w-4 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("download.same_account_same_credits_2")}</li>
              </ul>
              <Button
                className="w-full bg-gradient-to-b from-[#e8c86a] to-[#b08d3e] text-black hover:brightness-110 text-base py-6"
                onClick={() => {
                  markChromeInstalled();
                  document.getElementById("chrome-install-steps")?.scrollIntoView({ behavior: "smooth" });
                }}
              >
                <Globe className="h-5 w-5 mr-2" />{t("appPage.showMeHow")}
              </Button>
              {onChromeMobile && (
                <p className={`mt-3 text-center text-xs ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>{t("download.you_re_on_chrome_this_one_s_for_you")}</p>
              )}
            </div>
          </LuxReveal>
        </div>

        {/* Install guides */}
        <div id="ios-install-steps" className={`mt-16 grid gap-8 md:grid-cols-2 rounded-3xl border p-6 md:p-8 ${isLight ? "border-[#C9A84C]/40 bg-gradient-to-b from-[#FCF7EA] to-[#F4E7C3]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
          <div>
            <h3 className="flex items-center gap-2 text-lg font-bold mb-4">
              <ShieldCheck className={`h-5 w-5 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("download.installing_the_apk")}</h3>
            <ol className="space-y-4">
              {APK_STEPS.map((s, i) => (
                <li key={i} className="flex gap-3">
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#c9a84c]/15 text-xs font-bold ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>{i + 1}</span>
                  <div>
                    <p className="text-sm font-semibold">{s.title}</p>
                    <p className="text-xs text-white/45 mt-0.5">{s.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <div>
            <h3 className="flex items-center gap-2 text-lg font-bold mb-4">
              <ShieldCheck className={`h-5 w-5 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("download.installing_the_extension")}</h3>
            <ol className="space-y-4">
              {EXT_STEPS.map((s, i) => (
                <li key={i} className="flex gap-3">
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#c9a84c]/15 text-xs font-bold ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>{i + 1}</span>
                  <div>
                    <p className="text-sm font-semibold">{s.title}</p>
                    <p className="text-xs text-white/45 mt-0.5">{s.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <div>
            <h3 className="flex items-center gap-2 text-lg font-bold mb-4">
              <Share className={`h-5 w-5 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("appPage.iosStepsTitle")}</h3>
            <ol className="space-y-4">
              {IOS_STEPS.map((s, i) => (
                <li key={i} className="flex gap-3">
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#c9a84c]/15 text-xs font-bold ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>{i + 1}</span>
                  <div>
                    <p className="text-sm font-semibold">{s.title}</p>
                    <p className="text-xs text-white/45 mt-0.5">{s.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <div id="chrome-install-steps">
            <h3 className="flex items-center gap-2 text-lg font-bold mb-4">
              <Globe className={`h-5 w-5 ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`} />{t("download.installing_from_chrome")}</h3>
            <ol className="space-y-4">
              {CHROME_STEPS.map((s, i) => (
                <li key={i} className="flex gap-3">
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#c9a84c]/15 text-xs font-bold ${isLight ? "text-[#7A5A12]" : "text-[#e8c86a]"}`}>{i + 1}</span>
                  <div>
                    <p className="text-sm font-semibold">{s.title}</p>
                    <p className="text-xs text-white/45 mt-0.5">{s.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>

        {/* FAQs */}
        <div className="mt-16">
          <h3 className="text-lg font-bold mb-6 text-center">{t("download.questions")}</h3>
          <div className="space-y-3 max-w-2xl mx-auto">
            {FAQS.map((f, i) => (
              <div key={i} className={`rounded-xl border p-5 ${isLight ? "border-[#C9A84C]/35 bg-[#FBF6E9] text-[#2A1E07]" : "border-primary/25 bg-gradient-to-b from-[#14100a] to-[#0d0a04]"}`}>
                <p className="text-sm font-semibold mb-1">{t(f.q)}</p>
                <p className="text-xs text-white/45">{t(f.a)}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
