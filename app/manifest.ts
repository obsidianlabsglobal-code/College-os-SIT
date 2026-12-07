import type { MetadataRoute } from "next";

// Installable app shell for phones. Offline, a page shows its last copy seen on this device, wiped at sign-out; see public/sw.js.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "NEXUS College OS",
    short_name: "NEXUS",
    description: "Your college day: classes, work, requests and the bus.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#0C0C0E",
    theme_color: "#0C0C0E",
    icons: [
      // NEXUS Ink icons (5 Dec): new file names so phones fetch them fresh instead of reusing a cached icon.
      { src: "/icons/ink/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/ink/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/ink/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icons/ink/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    ],
  };
}
