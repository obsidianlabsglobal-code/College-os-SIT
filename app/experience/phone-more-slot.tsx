"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

// Living Geometry (3 Dec, Krishna's call): on phones the top bar is one 56 px row, so the account tools (workspace switch,
// install, appearance, name) move into the More sheet. The same elements are moved, never copied, so each control exists once.
const PHONE = "(max-width: 54.99rem)";

export function PhoneMoreSlot({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const query = window.matchMedia(PHONE);
    const update = () => setTarget(query.matches ? document.getElementById("more-account") : null);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return target ? createPortal(<div className="account-extra">{children}</div>, target) : <div className="account-extra">{children}</div>;
}
