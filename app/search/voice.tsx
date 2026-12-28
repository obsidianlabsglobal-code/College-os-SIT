"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import styles from "./ask.module.css";

// Speaking instead of typing, with the phone browser's own speech recognition and nothing else: no audio and no recording reaches College
// OS, only the words, and only once the person sends them. Where the browser has no recognition the button is not shown.
type Heard = { transcript: string };
type Recognition = { lang: string; interimResults: boolean; maxAlternatives: number; start(): void; stop(): void; abort(): void;
  onresult: ((event: { results: ArrayLike<ArrayLike<Heard>> }) => void) | null; onerror: ((event: { error: string }) => void) | null; onend: (() => void) | null };
type Maker = new () => Recognition;
const maker = () => typeof window === "undefined" ? undefined : (window as unknown as { SpeechRecognition?: Maker; webkitSpeechRecognition?: Maker }).SpeechRecognition
  ?? (window as unknown as { webkitSpeechRecognition?: Maker }).webkitSpeechRecognition;
const never = () => () => undefined;

const TOLD = "nexus-voice-told", LANGUAGE = "nexus-voice-language";
const keep = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* storage blocked: asked again next time */ } };
const kept = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
export const voiceProblem = (error: string) => error === "not-allowed" || error === "service-not-allowed" ? "The microphone is not allowed here. Allow it in your browser's settings for this site, or type instead."
  : error === "audio-capture" ? "No microphone was found. Type instead." : error === "no-speech" ? "I didn't hear anything. Press the microphone and try again, or type."
  : error === "network" ? "Speech needs a better connection. Type instead." : error === "language-not-supported" ? "This phone can't listen in that language. Try the other one, or type." : "Speech did not work. Type instead.";

type State = "idle" | "telling" | "listening" | "heard" | "problem";

export function Voice({ onHeard, button }: { /** The words, to be shown for checking. */ onHeard: (text: string) => void; /** The button that uses the words, named in the message. */ button: string }) {
  const supported = useSyncExternalStore(never, () => Boolean(maker()), () => false);
  const [state, setState] = useState<State>("idle"), [problem, setProblem] = useState(""), [language, setLanguage] = useState<"en-IN" | "kn-IN">("en-IN");
  const active = useRef<Recognition | null>(null), start = useRef<HTMLButtonElement>(null);
  useEffect(() => () => { active.current?.abort(); }, []);
  useEffect(() => { if (state === "telling") start.current?.focus(); }, [state]);
  if (!supported) return null;

  const listen = (lang: "en-IN" | "kn-IN") => {
    const Make = maker();
    if (!Make) return;
    active.current?.abort();
    const recognition = new Make();
    let done = false;
    const finish = (next: State, message = "") => { if (done || active.current !== recognition) return; done = true; active.current = null; setProblem(message); setState(next); };
    recognition.lang = lang; recognition.interimResults = false; recognition.maxAlternatives = 1;
    recognition.onresult = event => { const text = Array.from(event.results).map(r => r[0]?.transcript ?? "").join(" ").replace(/\s+/g, " ").trim().slice(0, 200); if (text) { onHeard(text); finish("heard"); } };
    recognition.onerror = event => finish(event.error === "aborted" ? "idle" : "problem", event.error === "aborted" ? "" : voiceProblem(event.error));
    recognition.onend = () => finish("problem", voiceProblem("no-speech"));
    active.current = recognition;
    setState("listening");
    try { recognition.start(); } catch { finish("problem", voiceProblem("")); }
  };
  const press = () => {
    if (state === "listening") { active.current?.abort(); active.current = null; setState("idle"); return; }
    const saved = kept(LANGUAGE) === "kn-IN" ? "kn-IN" : "en-IN";
    setLanguage(saved);
    if (kept(TOLD) === "1") listen(saved); else setState("telling");
  };
  const choose = (lang: "en-IN" | "kn-IN") => { setLanguage(lang); keep(LANGUAGE, lang); if (state === "listening") listen(lang); };
  return <div className={styles.voice}>
    <button type="button" className={styles.mic} data-listening={state === "listening" || undefined} aria-pressed={state === "listening"} aria-label={state === "listening" ? "Stop listening" : "Speak instead of typing"} onClick={press}>
      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-5a3.5 3.5 0 0 0-7 0v5A3.5 3.5 0 0 0 12 15Zm-7-4a7 7 0 0 0 14 0M12 18v3.5" /></svg>
    </button>
    {state !== "idle" && <div className={styles.voicePanel}>
      {state === "telling" && <>
        <p>Your phone&apos;s browser, or the company that makes it, turns your voice into words and may process the sound on its own servers. College OS never gets the sound. You see the words first and decide whether to use them.</p>
        <div className="row"><button ref={start} type="button" className="button" onClick={() => { keep(TOLD, "1"); listen(language); }}>Start listening</button>
          <button type="button" className="button secondary" onClick={() => setState("idle")}>Not now</button></div></>}
      <p role="status">{state === "listening" ? "Listening. Speak now." : state === "heard" ? `Check the words, then press ${button}.` : state === "problem" ? problem : ""}</p>
      {state !== "heard" && <div className={styles.languages} role="group" aria-label="Language you speak">
        {([["en-IN", "English"], ["kn-IN", "ಕನ್ನಡ"]] as const).map(([code, name]) => <button key={code} type="button" lang={code.slice(0, 2)} aria-pressed={language === code} onClick={() => choose(code)}>{name}</button>)}</div>}
    </div>}
  </div>;
}
