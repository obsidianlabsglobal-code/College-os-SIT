import type { ReactNode } from "react";

export const metadata = { title: "Print a bus sticker" };
// The page itself runs in the browser, and only a server file can carry the title.
export default function StickerLayout({ children }: { children: ReactNode }) { return children; }
