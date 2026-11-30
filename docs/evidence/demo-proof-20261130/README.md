# Dec 2 demonstration proof

Status is in development. No current full-demo or release-gate success is claimed.

The branch starts at audit `7f693eff932fa41b12aa6433f99cd1e325857b5b`. The rehearsal now defines a test for every documented step, adds the assigned driver's phone enrollment and the attendance what-if controls, and runs on separately created fictional databases at 390 × 844 and 1366 × 768. It uses a worker for actual notification delivery. The normal integration suite requires a separate plain-seed database.

Run `NEXUS_DEMO_SEED=1 NEXUS_DEMO_PORT=3042 node --import tsx scripts/rehearse-demo.ts` with local runtime, migration and worker URLs configured. This command creates and retains distinct databases for the two viewport runs. The development server uses the explicit loopback-only transport fixture flag. Production startup protections are retained.

Exploratory observations before the final run

- The original office trip selector searched the internal word `active`, while the UI now uses its plain-language state label. The test now retains the actual selected trip and waits for its server-confirmed completion control.
- A cold development login must finish navigation before checking the destination. The test waits for that navigation.
- Driver enrollment over HTTP needs the documented loopback-only test flag. Without it, the transport API correctly returns 403 and the existing driver view remains at Checking connection. A request for a clear failure message is in the engineering ledger for Dot.
- The focused driver enrollment, PIN unlock and assigned bus view passed once on a fictional active trip. This exploratory check does not establish full-demo completion.

Full demo, standard fresh-database CI, screenshots and any remaining owner requests will be recorded after actual execution.
