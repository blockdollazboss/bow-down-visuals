/* app-downloads.ts — the ONE place the download facts and install
 * step lists for BOTH download pages (/app and /download) live.
 *
 * Every version, size and checksum below was read from the artifact
 * itself — never from release titles or memory:
 *
 * ANDROID APK — served from GitHub Releases, the codebase's established
 * pattern for the app binary (pages/download.tsx links the same asset).
 * The asset at `android.url` is the signed build of Oct 13, 2026:
 *   - its AndroidManifest.xml reports versionName "1.0", versionCode 1,
 *     package com.bowdownvisuals.app;
 *   - the file is 73,726,268 bytes;
 *   - its SHA-256 (892c7322…) matches the digest the GitHub API reports
 *     for the release asset, byte for byte.
 * A NEWER signed build is banked at
 * ~/workspace/android-build/apk-out/app-release-20261020.apk
 * (Oct 20, 2026; same versionName "1.0"; 224,929,717 bytes; SHA-256
 * c41056f21bc8882b7a6ca0235679d023b700255a349c885dafc071751dfd3e9c),
 * but it is NOT the file the URL serves yet: uploads.github.com rejects
 * the stored GitHub API credential (401 Bad credentials, probed
 * 2026-10-24), so the upload has to happen through an authenticated
 * GitHub session. When it lands, flip `android.url`, `android.sizeBytes`
 * and `android.sha256` here — this config is the only place the /app
 * page reads them from, and app-downloads.test.ts pins the shapes.
 *
 * CHROME EXTENSION — served same-origin from public/, like the rest of
 * the site's static files. public/bow-down-visuals-extension-v2.zip is
 * byte-identical to the banked v2.0.2 zip (md5
 * 2462054bf45c8391fdf75ef9a5d7f478, verified 2026-10-24); the
 * manifest.json inside it reports version "2.0.2"; 84,903 bytes;
 * SHA-256 9887f56a… computed from the file itself.
 *
 * iPHONE / iPAD / DESKTOP — no binary exists and none is promised: the
 * site is an installable web app (public/manifest.json — standalone
 * display, maskable icons — plus the production service worker
 * registered in main.tsx), so those cards give the real install steps.
 */

interface AppDownload {
  /** Where the button points. Cross-origin release asset or same-origin path. */
  url: string;
  /** Version exactly as the artifact's own metadata reports it. */
  version: string;
  /** Exact byte size of the served file. */
  sizeBytes: number;
  /** File name the visitor's browser saves. */
  fileName: string;
  /** SHA-256 of the served file, hex — for the verify-it-yourself line. */
  sha256: string;
}

export const APP_DOWNLOADS: { android: AppDownload; extension: AppDownload } = {
  android: {
    url: "https://github.com/blockdollazboss/bow-down-visuals/releases/download/v1.0.1-android/bow-down-visuals.apk",
    version: "1.0",
    sizeBytes: 73726268,
    fileName: "bow-down-visuals.apk",
    sha256: "892c73225d6729f0a5551be329c6c552e28ad0eef8762767ccb2111501923d01",
  },
  extension: {
    url: "/bow-down-visuals-extension-v2.zip",
    version: "2.0.2",
    sizeBytes: 84903,
    fileName: "bow-down-visuals-extension-v2.zip",
    sha256: "9887f56a8f3628448a994febbd7cc0892c83bc9ecf187131610a0a04cf26a504",
  },
};

/** Human size for a byte count: "70.3 MB", "83 KB", "512 B". */
export function formatDownloadSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/* ─── Install step lists — single-sourced (Stack-50 census, item 15).
   /app (the app's public home) and /download (the members' download
   desk) each carried their own copy of the Android, extension and
   iPhone steps, word-for-word identical — a standing drift hazard on
   the install moment. The lists live here now, next to the download
   facts above; both pages render from this one source. Edit a step
   HERE and both pages change together. ─── */

export interface InstallStep {
  title: string;
  body: string;
}

export const APK_STEPS: InstallStep[] = [
  { title: "Download the APK", body: "Hit the gold Download button. It's the full Bow Down Visuals studio, packaged for Android." },
  { title: "Allow unknown apps", body: "When prompted, allow your browser to install unknown apps. This is standard for sideloading — the APK is signed by us." },
  { title: "Tap to install", body: "Open the downloaded file and tap Install. The Bow Down Visuals icon appears on your home screen." },
  { title: "Sign in", body: "Open the app and sign in with your Bow Down Visuals account — your credits, bonuses and projects carry over." },
];

export const EXT_STEPS: InstallStep[] = [
  { title: "Download the zip", body: "Hit the Download button for the extension. It's a tiny file (under 100KB)." },
  { title: "Unzip it", body: "Extract the zip — you'll get a folder called bow-down-visuals-extension-v2." },
  { title: "Open chrome://extensions", body: "Type chrome://extensions in your address bar and hit Enter." },
  { title: "Turn on Developer mode", body: "Top-right corner toggle, then click “Load unpacked” and select the unzipped folder." },
  { title: "Pin it", body: "Click the puzzle-piece icon in Chrome's toolbar and pin Thy Cheat Code." },
];

export const IOS_STEPS: InstallStep[] = [
  { title: "Open in Safari", body: "Visit bowdownvisuals.com in Safari on your iPhone or iPad (it must be Safari, not Chrome)." },
  { title: "Tap the Share button", body: "Tap the Share icon at the bottom of the screen (the square with an arrow pointing up)." },
  { title: "Add to Home Screen", body: "Scroll down in the share sheet and tap “Add to Home Screen”, then tap Add." },
  { title: "Open from your home screen", body: "The Bow Down Visuals icon appears alongside your apps — tap it to launch the full studio, full-screen." },
  { title: "Sign in", body: "Sign in with your Bow Down Visuals account — your credits, bonuses and projects carry over." },
];

export const DESKTOP_STEPS: InstallStep[] = [
  { title: "Open in Chrome or Edge", body: "Visit bowdownvisuals.com in Chrome or Edge on Windows, Mac or Linux. On a Mac, Safari works too — see step 3." },
  { title: "Hit Install", body: "Click the install icon at the right end of the address bar. No icon? Open the browser menu and choose the Install option for Thy Cheat Code (in Edge it's under Apps → “Install this site as an app”)." },
  { title: "Safari on Mac", body: "In Safari, choose File → Add to Dock instead — same result: the app lands in your Dock." },
  { title: "Launch it like any app", body: "Bow Down Visuals opens in its own window from your Start menu, Dock or Applications folder — no browser bar, no tabs." },
  { title: "Sign in", body: "Sign in with your Bow Down Visuals account — your credits, bonuses and projects carry over." },
];

export const CHROME_STEPS: InstallStep[] = [
  { title: "Open in Chrome", body: "Visit bowdownvisuals.com in Chrome on your Android phone." },
  { title: "Tap the menu", body: "Tap the three-dot menu (⋮) in the top-right corner of Chrome." },
  { title: "Install app", body: "Tap “Install app” (or “Add to Home Screen”), then tap Install on the confirmation." },
  { title: "Open from your home screen", body: "The Bow Down Visuals icon appears alongside your apps — tap it to launch the full studio, full-screen, no browser bar." },
  { title: "Sign in", body: "Sign in with your Bow Down Visuals account — your credits, bonuses and projects carry over." },
];
