# Traccar setup for bus drivers | ಬಸ್ ಚಾಲಕರಿಗೆ Traccar ಸೆಟಪ್

**Use a college-approved phone. Set up and check it only when parked. Never use the default public demo server for a real bus.**

1. Install [Traccar Client](https://www.traccar.org/client/) and open its settings. In **Server URL**, enter the full HTTPS NEXUS address the office gives you, ending in `/api/transport/osmand`. In **Device identifier**, paste your bus phone’s private ID from the office. Do not share it or use the boarding QR or your driver PIN here.
2. Turn on mobile data and precise location. Allow background location and unrestricted battery use for Traccar Client; on iPhone choose **Always** if prompted and do not swipe the app closed. Keep the phone charging. The office sets reporting intervals for the approved pilot.
3. While parked, open **NEXUS Driver → Start trip**, then start Traccar tracking. Ask the office to confirm your bus shows **GPS reaching College OS** on Fleet GPS check. A green upload status on the phone alone does not prove NEXUS accepted a position.
4. **No signal after 90 seconds?** Open Traccar and check tracking is on. Turn on location and mobile data. Turn off battery saver for Traccar. If it still fails, call the transport office while parked and confirm the correct bus and phone are bound.
5. Park before using **End trip**. Open Traccar Client and stop tracking after the trip. Ending a NEXUS trip stops the server from accepting positions, but does not turn off tracking on the separate phone app. Tell the office if the phone is lost or replaced so it can revoke the old ID.

**ಕಾಲೇಜು ಅನುಮೋದಿಸಿದ ಫೋನ್ ಬಳಸಿ. ಬಸ್ ನಿಲ್ಲಿಸಿದಾಗ ಮಾತ್ರ ಸೆಟಪ್ ಮಾಡಿ. ನಿಜವಾದ ಬಸ್‌ಗೆ ಸಾರ್ವಜನಿಕ ಡೆಮೊ ಸರ್ವರ್ ಬಳಸಬೇಡಿ.**

1. [Traccar Client](https://www.traccar.org/client/) ಇನ್‌ಸ್ಟಾಲ್ ಮಾಡಿ. **Server URL** ಜಾಗದಲ್ಲಿ ಕಚೇರಿ ನೀಡುವ ಪೂರ್ಣ HTTPS ವಿಳಾಸವನ್ನು ನಮೂದಿಸಿ; ಅದರ ಕೊನೆಯಲ್ಲಿ `/api/transport/osmand` ಇರಬೇಕು. **Device identifier** ಜಾಗದಲ್ಲಿ ಈ ಫೋನ್‌ಗೆ ನೀಡಿದ ಖಾಸಗಿ ಐಡಿ ಹಾಕಿ. ಇದನ್ನು ಯಾರಿಗೂ ಹಂಚಬೇಡಿ. ಬೋರ್ಡಿಂಗ್ QR ಅಥವಾ ಚಾಲಕರ PIN ಇಲ್ಲಿ ಬಳಸಬೇಡಿ.
2. ಮೊಬೈಲ್ ಡೇಟಾ ಮತ್ತು ನಿಖರ ಸ್ಥಳ ಸೇವೆ ಆನ್ ಮಾಡಿ. Traccar‌ಗೆ ಹಿನ್ನೆಲೆಯಲ್ಲೂ ಸ್ಥಳ ಬಳಸಲು ಮತ್ತು ಬ್ಯಾಟರಿ ನಿರ್ಬಂಧವಿಲ್ಲದೆ ಕೆಲಸ ಮಾಡಲು ಅನುಮತಿ ನೀಡಿ. iPhone ಕೇಳಿದರೆ **Always** ಆಯ್ಕೆ ಮಾಡಿ; ಆ್ಯಪ್ ಅನ್ನು ಸ್ವೈಪ್ ಮಾಡಿ ಮುಚ್ಚಬೇಡಿ. ಫೋನ್ ಚಾರ್ಜ್‌ಗೆ ಹಾಕಿ.
3. ಬಸ್ ನಿಲ್ಲಿಸಿದಾಗ **NEXUS Driver → Start trip** ಒತ್ತಿ. ನಂತರ Traccar ಟ್ರ್ಯಾಕಿಂಗ್ ಆನ್ ಮಾಡಿ. ಕಚೇರಿಯ **Fleet GPS check** ನಲ್ಲಿ ನಿಮ್ಮ ಬಸ್‌ಗೆ ಸಿಗ್ನಲ್ ಬಂದಿದೆ ಎಂದು ಖಚಿತಪಡಿಸಿಕೊಳ್ಳಿ.
4. **90 ಸೆಕೆಂಡುಗಳ ನಂತರವೂ ಸಿಗ್ನಲ್ ಇಲ್ಲವೇ?** Traccar ತೆರೆದು ಟ್ರ್ಯಾಕಿಂಗ್ ಆನ್ ಇದೆಯೇ ನೋಡಿ. ಸ್ಥಳ ಸೇವೆ ಮತ್ತು ಮೊಬೈಲ್ ಡೇಟಾ ಆನ್ ಮಾಡಿ. Traccar‌ಗೆ ಬ್ಯಾಟರಿ ಸೇವರ್ ಆಫ್ ಮಾಡಿ. ಸಮಸ್ಯೆ ಮುಂದುವರಿದರೆ ಬಸ್ ನಿಲ್ಲಿಸಿದಾಗ ಸಾರಿಗೆ ಕಚೇರಿಗೆ ಕರೆ ಮಾಡಿ.
5. ಬಸ್ ನಿಲ್ಲಿಸಿದ ನಂತರ **End trip** ಒತ್ತಿ ಮತ್ತು Traccar ಟ್ರ್ಯಾಕಿಂಗ್ ನಿಲ್ಲಿಸಿ. NEXUS ನಲ್ಲಿ ಪ್ರಯಾಣ ಮುಗಿಸಿದರೆ ಸರ್ವರ್ ಸ್ಥಳ ಮಾಹಿತಿ ಸ್ವೀಕರಿಸುವುದಿಲ್ಲ; ಫೋನ್‌ನ Traccar ಆ್ಯಪ್ ಮಾತ್ರ ಸ್ವತಃ ನಿಲ್ಲುವುದಿಲ್ಲ. ಫೋನ್ ಕಳೆದುಹೋದರೆ ಅಥವಾ ಬದಲಾಯಿಸಿದರೆ ಹಳೆಯ ಐಡಿಯನ್ನು ರದ್ದು ಮಾಡಲು ಕಚೇರಿಗೆ ತಿಳಿಸಿ.

Before pilot sign-off, check the approved school endpoint and the parked reporting interval on a fictional handset trip. Close the trip with a queued fix and verify it does not appear as an accepted GPS ping. Verify the button names on the installed Traccar version.

Office reference: [Traccar Client configuration](https://www.traccar.org/client-configuration/) and [troubleshooting](https://www.traccar.org/client-troubleshooting/). This is a rollout guide, not evidence of a connected bus.
