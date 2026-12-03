import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { themePreference } from "./experience/theme-preference";
import { Inter, JetBrains_Mono, Noto_Sans_Kannada } from "next/font/google";
import "./styles.css";
import { UpdateWatcher } from "./experience/update-watcher";

// Design v1: fonts are downloaded at build time and served from this app (no request to Google at runtime).
// Living Geometry: the variable Inter with optical sizing, so in-between weights (550, 650) render as drawn.
const inter = Inter({ subsets: ["latin"], axes: ["opsz"], display: "swap", variable: "--font-inter" });
const kannada = Noto_Sans_Kannada({ subsets: ["kannada"], weight: ["400", "500", "600", "700"], display: "swap", variable: "--font-noto-kannada", preload: false });
const mono = JetBrains_Mono({ subsets: ["latin"], weight: ["500"], display: "swap", variable: "--font-jetbrains", preload: false });

export const metadata: Metadata = {
  title: "NEXUS · College OS", description: "Assignments and feedback for higher education.",
  icons: { icon: "/icons/icon.svg", apple: "/icons/apple-touch-icon.png" },
  appleWebApp: { capable: true, title: "NEXUS", statusBarStyle: "default" },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#4F46E5" };

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const theme = themePreference((await cookies()).get("nexus_theme")?.value);
  return <html lang="en" data-theme={theme} className={`${inter.variable} ${kannada.variable} ${mono.variable}`}><body><a className="skip" href="#main">Skip to content</a>{children}<UpdateWatcher /></body></html>;
}
