"use client";
import { useState, useTransition } from "react";
import { saveStopPlaceAction } from "../actions/bus-list";
import { noAnswer } from "../../lib/lost-answer";
import styles from "./your-bus.module.css";

/** "I'm at my stop now": one high-accuracy fix from the phone, saved as the rider's own stop's place (when it has none). */
export function SaveStopPlace({ institution, role, stop }: { institution: string; role: string; stop: string }) {
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();
  const save = () => {
    setMessage(null);
    if (!("geolocation" in navigator)) { setMessage({ ok: false, text: "This phone can’t share its location here." }); return; }
    navigator.geolocation.getCurrentPosition(p => start(async () => {
      const r = await saveStopPlaceAction(institution, role, { lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }).catch(noAnswer);
      setMessage(r.error ? { ok: false, text: r.error } : { ok: true, text: r.message ?? "Saved." });
    }), e => setMessage({ ok: false, text: e.code === e.PERMISSION_DENIED
      ? "Location is turned off for this site. Allow it in your browser settings and try again."
      : "Could not get your location. Try again outside, away from buildings." }),
    { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 });
  };
  return <div className={styles.place}>
    <p className="meta">{stop} isn’t on the map yet. Standing at the stop? Save its place so everyone sees the bus coming. Only the stop’s place is saved, not your location history.</p>
    <button type="button" className="button" onClick={save} disabled={busy || message?.ok}>{busy ? "Saving…" : "I’m at my stop now — save its place"}</button>
    {message && <p role={message.ok ? "status" : "alert"}>{message.text}</p>}
  </div>;
}
