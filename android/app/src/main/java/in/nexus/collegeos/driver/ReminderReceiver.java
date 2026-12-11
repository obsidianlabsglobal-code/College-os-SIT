package in.nexus.collegeos.driver;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;

/**
 * Local trip reminders, 15 and 5 minutes before each of today's trips. The page hands over the list whenever it loads;
 * the old alarms are replaced. AlarmManager.setAndAllowWhileIdle needs no exact-alarm permission (Android may deliver
 * it a few minutes late in deep sleep, which is fine for a heads-up).
 */
public class ReminderReceiver extends BroadcastReceiver {
    private static final String EXTRA_LABEL = "label", EXTRA_MINUTES = "minutes", EXTRA_CODE = "code";
    private static final String KEY_CODES = "reminder-codes";
    private static final int[] LEADS = {15, 5};
    private static final int MAX_TRIPS = 12;

    @Override public void onReceive(Context c, Intent intent) {
        Tracker.channels(c);
        int minutes = intent.getIntExtra(EXTRA_MINUTES, 15), code = intent.getIntExtra(EXTRA_CODE, 7);
        String label = intent.getStringExtra(EXTRA_LABEL);
        Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(c, 1, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String text = (label == null || label.isEmpty() ? "" : label + " · ") + c.getString(R.string.reminder_text);
        Notification n = new Notification.Builder(c, Tracker.CHANNEL_REMINDERS)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(c.getString(R.string.reminder_title, minutes))
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setContentIntent(pi)
                .setAutoCancel(true)
                .setCategory(Notification.CATEGORY_REMINDER)
                .build();
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        try {
            if (nm != null) nm.notify(code, n);
        } catch (RuntimeException ignored) { /* notifications are turned off */ }
    }

    private static PendingIntent pending(Context c, int code, Intent intent, int flags) {
        return PendingIntent.getBroadcast(c, code, intent, PendingIntent.FLAG_IMMUTABLE | flags);
    }

    /** json: [{tripId, startsAt (ISO), label}]. Replaces every reminder set before. */
    static void schedule(Context c, String json) {
        AlarmManager alarms = c.getSystemService(AlarmManager.class);
        if (alarms == null) return;
        SharedPreferences prefs = Tracker.prefs(c);
        String old = prefs.getString(KEY_CODES, "");
        for (String part : old.split(",")) {
            if (part.isEmpty()) continue;
            try {
                PendingIntent pi = pending(c, Integer.parseInt(part), new Intent(c, ReminderReceiver.class), PendingIntent.FLAG_NO_CREATE);
                if (pi != null) { alarms.cancel(pi); pi.cancel(); }
            } catch (NumberFormatException ignored) { /* skip */ }
        }
        List<String> codes = new ArrayList<>();
        long now = System.currentTimeMillis();
        try {
            JSONArray list = new JSONArray(json);
            for (int i = 0; i < Math.min(list.length(), MAX_TRIPS); i++) {
                JSONObject trip = list.optJSONObject(i);
                if (trip == null) continue;
                String id = trip.optString("tripId", "");
                long starts = parse(trip.optString("startsAt", ""));
                if (!Tracker.validTrip(id) || starts <= 0) continue;
                String label = trip.optString("label", "");
                if (label.length() > 80) label = label.substring(0, 80);
                for (int lead : LEADS) {
                    long at = starts - lead * 60_000L;
                    if (at <= now + 5_000 || at > now + 24L * 3600_000) continue;
                    int code = (id + ":" + lead).hashCode();
                    Intent intent = new Intent(c, ReminderReceiver.class)
                            .putExtra(EXTRA_LABEL, label).putExtra(EXTRA_MINUTES, lead).putExtra(EXTRA_CODE, code);
                    alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending(c, code, intent, PendingIntent.FLAG_UPDATE_CURRENT));
                    codes.add(String.valueOf(code));
                }
            }
        } catch (Exception ignored) { /* a bad list sets no reminders */ }
        prefs.edit().putString(KEY_CODES, String.join(",", codes)).apply();
    }

    private static long parse(String iso) {
        if (iso == null || iso.isEmpty()) return 0;
        try { return Instant.parse(iso).toEpochMilli(); } catch (Exception e) {
            try { return OffsetDateTime.parse(iso).toInstant().toEpochMilli(); } catch (Exception ignored) { return 0; }
        }
    }
}
