# Orbit

A ride screen for Yesoul exercise bikes, in the browser. It connects over Web Bluetooth and shows live power, cadence, speed and heart rate on a dark full-screen ride view, over a landscape that moves with your speed.

- **Sessions:** structured sessions with targets from your FTP, a ramp test, and a builder for your own.
- **Ghost:** race against your best past ride of the same session.
- **Progress:** weekly hours, fitness and fatigue, your power curve and personal records.
- **Export:** rides export as TCX for Strava, Garmin Connect, TrainingPeaks or intervals.icu.

Open it in Chrome on Android, Windows, macOS or ChromeOS. Safari on iPhone does not support Web Bluetooth. Add it to the home screen to use it like an app; it works offline once loaded.

## Bikes

- Bikes whose Bluetooth name starts with `YS_` (M1, M1 Pro, S3, C1H, G1M, A1, A6) use the standard FTMS protocol: service `0x1826`, Indoor Bike Data `0x2AD2`.
- Older consoles named `YESOUL` use service `FFF0`: Orbit writes `f5 20 20 40 f6` to `FFF1`, then reads 12-byte frames from `FFF4`.
- Any other FTMS indoor bike should work too.

The protocol details come from the open-source [QZ app](https://github.com/cagnulein/qdomyos-zwift). Orbit is not affiliated with Yesoul.

## Privacy

Everything stays in your browser: settings in localStorage, rides in IndexedDB. Nothing is sent anywhere.

## Files

`index.html` is the whole app, with no build step. `sw.js` and `manifest.webmanifest` make it installable and offline-capable. `check/browser-check.js` is a Playwright test that drives a simulated bike:

    node check/browser-check.js index.html <empty folder>
