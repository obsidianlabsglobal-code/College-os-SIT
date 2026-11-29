# Transport iPhone-size WebKit acceptance — Nov 28, 2026

Fictional loopback data only. Tested transport code `8732334`, based on audit `b432fa3`. Playwright `1.65.1`, WebKit `27.2`, iPhone 13 profile at **390 × 844 CSS px**. The one desktop-width image was taken at **1366 × 768**. These are screenshots of the running app, not concepts.

`npx playwright test -c playwright.webkit.config.ts`: **6 passed** on a fresh PostgreSQL database (70 migrations, second pass no-op, fictional seed). The local development server used explicit transport test flags. No hosted system accepted those flags.

| Screenshot | What was verified |
| --- | --- |
| [Password sign-in](iphone-sign-in.png), [email-code sign-in](iphone-email-code.png) | Both sign-in surfaces fit; the join test completed the actual email-code flow using the local fake mail sink. |
| [Join form](iphone-join-student.png), [privacy notice](privacy-notice-390.png) | Student requested access, teacher approved, student read and accepted the notice. The existing integrated Home shortcut still needs the direct Transport redirect. |
| [Install banner](iphone-install-banner.png) | Appears in the browser, is dismissed for that visit, points to iPhone instructions, and is hidden in an emulated standalone context. |
| [My bus and its alert](iphone-my-bus-and-alert-390.png) | A fictional position triggered the in-app five-minute alert. This is not evidence of a delivered phone push. |
| [Boarding via JS QR fallback](iphone-webkit-qr-boarding-390.png) | Native detector absent. A controlled signed QR camera frame reached the real canvas/decoder, the track was released, and the server saved one boarding entry. Manual entry remained available when camera permission was denied. |
| [Pass no longer valid](demo-pass-expired-1366.png) | The fictional pass was valid for the active simulated trip only; after end it was no longer valid. This is not a real travel credential. |

This verifies Playwright WebKit, not a physical iPhone camera, iOS installation, a real Traccar phone, background push or an approved SIT host.
