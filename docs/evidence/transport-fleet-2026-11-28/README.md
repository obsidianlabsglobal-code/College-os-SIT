# Fleet setup, route choice, boarding and driver evidence

These are running-app screenshots from fictional local PostgreSQL and Chromium 159.0.8154.6. No physical handset, hosted PWA install, SIT records, fleet credentials or live bus was used.

- Fleet import: the office reviewed the dry run at 390 px, edited the CSV (which invalidated the old preview), confirmed the updated preview and saw the scheduled bus in GPS check. The fixture proved the database stored the correct driver assignment with state `scheduled`, not `active`. The separate database test imports seven buses and rejects wrong role, another college, forged/replayed preview and invalid or conflicting data.
- Fleet GPS: office view at 390 and 1366 px. Fixture device-status service checks verify waiting, receipt of accepted live-mode fictional telemetry, and off duty. The screenshot shows a bus without a bound device; it is not a live ping.
- Route and stop selection: phone and laptop checked; the student retained the chosen pickup on reload.
- The two explicit local device flows ran in development mode only. The driver accepted a one-time phone code and PIN, replayed one offline checklist, then locked moving-bus controls except SOS and read-aloud. The separate door screen showed a signed trip QR and the rider stored a verified boarding. The desktop check ran at 1366 × 768.
