# Fleet setup and GPS check

**Transport office only.** Use fictional records until SIT approves the pilot, supplies the actual fleet and confirms the assigned drivers. This import starts no trips, enables no live tracking and binds no phones. It creates new fleet records; use the normal office forms for later changes. Driver assignment is for the dated first trip; the weekly service is retained for future scheduling. Import one service date and up to seven new vehicles at a time.

1. Add or verify the driver memberships first. Prepare one CSV row per stop, repeating the bus, route, service date and driver columns. Enter stops in increasing scheduled order per route. Enter 24-hour times in IST, coordinates in decimal degrees and driver membership email. A route can have a different inbound and outbound sequence. One vehicle has one primary driver per import. The validator rejects overlaps in the file and known scheduled trips for that driver, duplicate stop names, invalid capacity/coordinates and existing bus/route keys.
2. Open **Transport → Import a fleet from CSV**. Upload or paste the file, then select **Preview import**. Check the date, driver names, stops and mode. The preview saves no records, expires after 15 minutes, and cannot confirm changed import data, different office account or tenant. On confirmation records are written as one transaction, or none are written.
3. Working against an approved pilot host, use the [bilingual driver guide](TRAFFIC_DRIVER_SETUP.md) and the office device screen to issue a distinct revocable Traccar identifier for each phone. Office user: open **Transport → Fleet GPS check** after starting a live test trip. A simulation, quarantined fix or rejected upload never counts as a live GPS ping. The page shows only accepted receipt and position timestamps, device count and status; not coordinates or driver details.

Example only:

```csv
bus,seats,capacity,route_code,route_name,direction,service_date,driver_email,stop_name,latitude,longitude,scheduled_time
Fictional Bus 1,36,40,DEMO-001,Cedar line,inbound,2026-12-02,driver@example.invalid,Cedar depot,12.250000,76.620000,07:20
Fictional Bus 1,36,40,DEMO-001,Cedar line,inbound,2026-12-02,driver@example.invalid,Fern square,12.254000,76.615000,07:25
```

The [seven-bus fictional template](TRANSPORT_FLEET_SAMPLE.csv) is not institutional data. Replace its fake emails only in an approved environment with matching driver memberships.
