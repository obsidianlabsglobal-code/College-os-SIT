package in.nexus.collegeos.driver;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;

import java.util.regex.Pattern;

/** Shared state between the page bridge and the location service, plus the app's fixed settings. */
final class Tracker {
    private Tracker() {}

    static final String BASE = BuildConfig.BASE_URL;
    static final String ENDPOINT = BASE + "/api/transport/driver";
    static final String CHANNEL_TRACKING = "tracking";
    static final String CHANNEL_REMINDERS = "reminders";
    static final int NOTIFICATION_TRACKING = 1;

    private static final String PREFS = "nexus-driver";
    private static final String KEY_TRIP = "trip";
    private static final Pattern TRIP_ID = Pattern.compile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$");

    // Written by the service thread, read by the page bridge.
    static volatile boolean running;
    static volatile long lastSentAt;
    static volatile long lastFixAt;
    static volatile String lastResult;

    static boolean validTrip(String id) {
        return id != null && TRIP_ID.matcher(id).matches();
    }

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** The trip the service sends for; null when no live trip is set, so a restarted service never runs without one. */
    static String trip(Context c) {
        String id = prefs(c).getString(KEY_TRIP, null);
        return validTrip(id) ? id : null;
    }

    static void setTrip(Context c, String id) {
        if (id == null) prefs(c).edit().remove(KEY_TRIP).apply();
        else prefs(c).edit().putString(KEY_TRIP, id).apply();
    }

    /** True only for pages on the app's own site (scheme, host and port all match). */
    static boolean sameOrigin(String url) {
        if (url == null) return false;
        Uri u = Uri.parse(url), base = Uri.parse(BASE);
        return "https".equals(u.getScheme()) && base.getHost() != null && base.getHost().equalsIgnoreCase(u.getHost())
                && u.getPort() == base.getPort();
    }

    static void channels(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel tracking = new NotificationChannel(CHANNEL_TRACKING, c.getString(R.string.channel_tracking), NotificationManager.IMPORTANCE_LOW);
        tracking.setShowBadge(false);
        nm.createNotificationChannel(tracking);
        NotificationChannel reminders = new NotificationChannel(CHANNEL_REMINDERS, c.getString(R.string.channel_reminders), NotificationManager.IMPORTANCE_HIGH);
        nm.createNotificationChannel(reminders);
    }
}
