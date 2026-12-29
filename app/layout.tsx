import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { themePreference } from "./experience/theme-preference";
import { Bricolage_Grotesque, Geist, Noto_Sans_Kannada } from "next/font/google";
import localFont from "next/font/local";
import "./styles.css";
import "./nexus.css";
import { UpdateWatcher } from "./experience/update-watcher";
import { OfflineCopies } from "./experience/offline-copies";
import { OpenAhead } from "./experience/open-ahead";

// Two families (28 Dec): Geist for everything that is read, Bricolage Grotesque for headlines and big figures. Noto Sans Kannada is fetched only
// for Kannada letters. All downloaded at build time and served from this app.
const geist = Geist({ subsets: ["latin"], display: "swap", variable: "--font-geist" });
// The headline font comes in two files. The first holds the letters, figures and marks English headings use (app/fonts, cut by Google Fonts from the
// same font, SIL Open Font License beside it) and is loaded at once. The full file, a third larger, is only fetched for a heading with any other
// letter, such as an accent in a name. Same shapes, sizes and weights in both. The narrow widths are left out of both: no heading uses them.
const displayBasic = localFont({ src: "./fonts/bricolage-grotesque-basic.woff2", weight: "200 800", display: "swap", variable: "--font-bricolage-basic", adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+20-7E, U+A0, U+B7, U+2013-2014, U+2018-2019, U+201C-201D, U+2026" }] });
const display = Bricolage_Grotesque({ subsets: ["latin"], axes: ["opsz"], display: "swap", variable: "--font-bricolage", preload: false });
const kannada = Noto_Sans_Kannada({ subsets: ["kannada"], weight: ["400", "500", "600", "700"], display: "swap", variable: "--font-noto-kannada", preload: false });

export const metadata: Metadata = {
  // Each page names itself; tabs, history and screen readers then read "Notices · College OS" (tests/page-titles.test.ts).
  title: { template: "%s · College OS", default: "College OS" }, description: "Classes, attendance, marks, buses and notices of your college.",
  icons: { icon: [{ url: "/icons/ink/icon.svg", type: "image/svg+xml" }, { url: "/icons/ink/favicon-32.png", sizes: "32x32", type: "image/png" }], apple: "/icons/ink/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "NEXUS", statusBarStyle: "default" },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: [{ media: "(prefers-color-scheme: light)", color: "#F2F1EC" }, { media: "(prefers-color-scheme: dark)", color: "#0A0A0B" }] };

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const theme = themePreference((await cookies()).get("nexus_theme")?.value);
  return <html lang="en" data-theme={theme} className={`${geist.variable} ${displayBasic.variable} ${display.variable} ${kannada.variable}`}><body><a className="skip" href="#main">Skip to content</a>{children}<UpdateWatcher /><OfflineCopies /><OpenAhead /></body></html>;
}
