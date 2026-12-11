package in.nexus.collegeos.driver;

import android.Manifest;
import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.PowerManager;
import android.webkit.CookieManager;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Sends the bus location to NEXUS every 5 seconds during the driver's live trip, with the screen off or another app in
 * front. Runs as a location foreground service with an ongoing notification and a partial wake lock. It never runs
 * without an active trip id, and stops when the page says the trip ended, when the server no longer accepts this phone
 * (401/403 twice in a row), or when the server says the trip is no longer live.
 */
public class LocationService extends Service {
    static final String ACTION_START = "in.nexus.collegeos.driver.START";
    static final String ACTION_STOP = "in.nexus.collegeos.driver.STOP";
    static final String EXTRA_TRIP = "trip";

    private static final long TICK_MS = 5_000;
    private static final long FRESH_FIX_MS = 30_000;   // re-send a stationary fix only while it is this fresh
    private static final long GPS_PREFERRED_MS = 15_000;

    private HandlerThread thread;
    private Handler handler;
    private LocationManager locations;
    private PowerManager.WakeLock wake;
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final AtomicBoolean inFlight = new AtomicBoolean(false);
    private volatile String trip;
    private volatile Location gpsFix, networkFix;
    private volatile long lastSentFixTime;
    private volatile int authFailures, noTrip;
    private volatile boolean listening;

    private final LocationListener gpsListener = new Listener(true);
    private final LocationListener networkListener = new Listener(false);

    private final class Listener implements LocationListener {
        private final boolean gps;
        Listener(boolean gps) { this.gps = gps; }
        @Override public void onLocationChanged(Location l) {
            if (gps) gpsFix = l; else networkFix = l;
            Tracker.lastFixAt = System.currentTimeMillis();
        }
        @Override public void onProviderEnabled(String provider) {}
        @Override public void onProviderDisabled(String provider) {}
        // Needed on Android 9 and older (still called there), harmless later.
        @Override public void onStatusChanged(String provider, int status, Bundle extras) {}
    }

    private final Runnable tick = new Runnable() {
        @Override public void run() {
            try { sendLatest(); } finally {
                if (handler != null) handler.postDelayed(this, TICK_MS);
            }
        }
    };

    static void start(Context c, String trip) {
        Intent i = new Intent(c, LocationService.class).setAction(ACTION_START).putExtra(EXTRA_TRIP, trip);
        c.startForegroundService(i);
    }

    static void stop(Context c) {
        Tracker.setTrip(c, null);
        c.stopService(new Intent(c, LocationService.class));
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        Tracker.channels(this);
        locations = getSystemService(LocationManager.class);
        thread = new HandlerThread("nexus-location");
        thread.start();
        handler = new Handler(thread.getLooper());
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            finish();
            return START_NOT_STICKY;
        }
        String requested = intent != null ? intent.getStringExtra(EXTRA_TRIP) : null;
        String id = Tracker.validTrip(requested) ? requested : Tracker.trip(this);
        if (id == null || !hasLocation()) {
            // Never run without an active trip and a location permission. startForeground must still be called once
            // after startForegroundService, or Android stops the app; then the service ends straight away.
            try { goForeground(); } catch (RuntimeException ignored) { /* stopping anyway */ }
            Tracker.lastResult = id == null ? "no-trip" : "permission";
            finish();
            return START_NOT_STICKY;
        }
        try {
            goForeground();
        } catch (RuntimeException e) {
            // Android refused a location foreground service (for example started from the background without
            // "Allow all the time"). Nothing is sent; the page shows "Not sending".
            Tracker.lastResult = "blocked";
            finish();
            return START_NOT_STICKY;
        }
        if (!id.equals(trip)) {
            // A new trip starts with a clean slate, so the page never shows the last trip's "last sent" time.
            authFailures = 0; noTrip = 0; lastSentFixTime = 0;
            Tracker.lastSentAt = 0; Tracker.lastResult = null;
        }
        trip = id;
        Tracker.setTrip(this, id);
        Tracker.running = true;
        holdWakeLock();
        listen();
        handler.removeCallbacks(tick);
        handler.post(tick);
        return START_STICKY;
    }

    private boolean hasLocation() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private void goForeground() {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(this, Tracker.CHANNEL_TRACKING)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(getString(R.string.tracking_title))
                .setContentText(getString(R.string.tracking_text))
                .setContentIntent(pi)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_SERVICE)
                .addAction(new Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_notification),
                        getString(R.string.tracking_open), pi).build())
                .build();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(Tracker.NOTIFICATION_TRACKING, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(Tracker.NOTIFICATION_TRACKING, n);
        }
    }

    private void holdWakeLock() {
        if (wake != null && wake.isHeld()) return;
        PowerManager pm = getSystemService(PowerManager.class);
        if (pm == null) return;
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "nexus-driver:location");
        wake.setReferenceCounted(false);
        wake.acquire(14 * 60 * 60 * 1000L); // safety cap; released when the trip ends
    }

    @SuppressWarnings("MissingPermission") // checked in hasLocation() before this runs
    private void listen() {
        if (listening || locations == null) return;
        try {
            if (locations.getAllProviders().contains(LocationManager.GPS_PROVIDER)) {
                locations.requestLocationUpdates(LocationManager.GPS_PROVIDER, TICK_MS, 0f, gpsListener, thread.getLooper());
            }
        } catch (RuntimeException ignored) { /* no GPS on this phone, or permission removed */ }
        try {
            if (locations.getAllProviders().contains(LocationManager.NETWORK_PROVIDER)) {
                locations.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, TICK_MS, 0f, networkListener, thread.getLooper());
            }
        } catch (RuntimeException ignored) { /* network location not available */ }
        listening = true;
    }

    /** The newest usable fix: GPS while it is fresh, otherwise the network fix. */
    private Location best() {
        long now = System.currentTimeMillis();
        Location g = gpsFix, n = networkFix;
        if (g != null && now - g.getTime() <= GPS_PREFERRED_MS) return g;
        if (n != null && (g == null || n.getTime() > g.getTime())) return n;
        return g;
    }

    private void sendLatest() {
        final String forTrip = trip;
        if (forTrip == null) return;
        Location fix = best();
        long now = System.currentTimeMillis();
        if (fix == null) return;
        boolean fresh = fix.getTime() > lastSentFixTime;
        // A parked bus can stop producing new fixes; the server wants a steady stream, so the last fix is sent again,
        // timed now, while it is recent. An old fix is never sent as new.
        if (!fresh && now - Math.max(fix.getTime(), Tracker.lastFixAt) > FRESH_FIX_MS) return;
        if (!inFlight.compareAndSet(false, true)) return; // the previous send is still running: drop this one
        final long observed = fresh ? Math.min(fix.getTime(), now) : now;
        final JSONObject body = new JSONObject();
        try {
            body.put("operation", "position");
            body.put("observedAt", Instant.ofEpochMilli(observed).toString());
            body.put("lat", fix.getLatitude());
            body.put("lon", fix.getLongitude());
            if (fix.hasAccuracy()) body.put("accuracy", Math.min(5000.0, Math.max(0.0, fix.getAccuracy())));
            if (fix.hasSpeed() && fix.getSpeed() >= 0) body.put("speedKmh", Math.min(500.0, fix.getSpeed() * 3.6));
        } catch (Exception e) {
            inFlight.set(false);
            return;
        }
        lastSentFixTime = Math.max(lastSentFixTime, fix.getTime());
        network.execute(() -> {
            try { post(forTrip, body); } finally { inFlight.set(false); }
        });
    }

    private void post(String forTrip, JSONObject body) {
        HttpURLConnection http = null;
        int code;
        String result = null;
        try {
            http = (HttpURLConnection) new URL(Tracker.ENDPOINT).openConnection();
            http.setConnectTimeout(10_000);
            http.setReadTimeout(10_000);
            http.setRequestMethod("POST");
            http.setDoOutput(true);
            http.setUseCaches(false);
            http.setRequestProperty("Content-Type", "application/json");
            http.setRequestProperty("Origin", Tracker.BASE);
            http.setRequestProperty("Accept", "application/json");
            String cookie = CookieManager.getInstance().getCookie(Tracker.ENDPOINT);
            if (cookie != null) http.setRequestProperty("Cookie", cookie);
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            http.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream out = http.getOutputStream()) { out.write(bytes); }
            code = http.getResponseCode();
            InputStream in = code < 400 ? http.getInputStream() : http.getErrorStream();
            if (in != null) {
                try (InputStream stream = in) {
                    String text = read(stream);
                    try { result = new JSONObject(text).optString("result", null); } catch (Exception ignored) { /* not JSON */ }
                }
            }
        } catch (Exception e) {
            Tracker.lastResult = "offline";
            return;
        } finally {
            if (http != null) http.disconnect();
        }
        if (!forTrip.equals(trip)) return; // the trip changed while this was in flight
        Tracker.lastResult = result != null ? result : "http-" + code;
        if (code == 401 || code == 403 || code == 404) {
            noTrip = 0;
            if (++authFailures >= 2) stopFromWorker();
            return;
        }
        authFailures = 0;
        if (code == 200 && "no-trip".equals(result)) {
            if (++noTrip >= 2) stopFromWorker();
            return;
        }
        noTrip = 0;
        if (code == 200 && result != null && !"invalid-time".equals(result)) Tracker.lastSentAt = System.currentTimeMillis();
    }

    private static String read(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[2048];
        int n, total = 0;
        while ((n = in.read(buf)) > 0 && total < 16_384) { out.write(buf, 0, n); total += n; }
        return out.toString(StandardCharsets.UTF_8.name());
    }

    private void stopFromWorker() {
        Handler h = handler;
        if (h != null) h.post(this::finish);
    }

    private void finish() {
        trip = null;
        Tracker.setTrip(this, null);
        Tracker.running = false;
        if (handler != null) handler.removeCallbacks(tick);
        if (locations != null && listening) {
            try { locations.removeUpdates(gpsListener); } catch (RuntimeException ignored) { /* already gone */ }
            try { locations.removeUpdates(networkListener); } catch (RuntimeException ignored) { /* already gone */ }
            listening = false;
        }
        if (wake != null && wake.isHeld()) wake.release();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onDestroy() {
        Tracker.running = false;
        if (handler != null) handler.removeCallbacks(tick);
        if (locations != null && listening) {
            try { locations.removeUpdates(gpsListener); } catch (RuntimeException ignored) { /* already gone */ }
            try { locations.removeUpdates(networkListener); } catch (RuntimeException ignored) { /* already gone */ }
            listening = false;
        }
        if (wake != null && wake.isHeld()) wake.release();
        network.shutdownNow();
        if (thread != null) thread.quitSafely();
        handler = null;
        super.onDestroy();
    }
}
