"use client";

import { useClientReady } from "./use-client-ready";

import { themePreference, type Theme } from "./theme-preference";

/** System, Light or Dark: one tap, kept on this device. */
export function ThemePicker({ initial }: { initial: Theme }) {
  const ready = useClientReady();
  return <fieldset className="theme-picker" disabled={!ready} onChange={event => {
    const theme = themePreference((event.target as unknown as HTMLInputElement).value);
    document.documentElement.dataset.theme = theme;
    document.cookie = `nexus_theme=${theme}; Path=/; Max-Age=31536000; SameSite=Lax`;
  }}>
    <legend>Appearance</legend>
    <div>{["System", "Light", "Dark"].map(name => <label key={name}><input type="radio" name="appearance" value={name.toLowerCase()} defaultChecked={initial === name.toLowerCase()} />{name}</label>)}</div>
  </fieldset>;
}
