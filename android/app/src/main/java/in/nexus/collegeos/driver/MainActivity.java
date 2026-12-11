package in.nexus.collegeos.driver;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Insets;
import android.location.LocationManager;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONObject;

import java.time.Instant;

/**
 * The whole app is the NEXUS Driver page in a full-screen WebView. The page talks to the phone through the
 * NexusDriverApp bridge, which answers only while the WebView shows a page on the NEXUS site itself.
 */
public class MainActivity extends Activity {
    private static final int REQ_LOCATION = 1, REQ_BACKGROUND = 2, REQ_NOTIFY = 3, REQ_GEO = 4, REQ_FILE = 10;

    private WebView web;
    private volatile String currentUrl;
    private GeolocationPermissions.Callback geoCallback;
    private String geoOrigin;
    private ValueCallback<Uri[]> fileCallback;
    // One walk through the permissions at a time; each permission is asked at most once per walk.
    private boolean walking, askedLocation, askedBackground, askedNotify;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Tracker.channels(this);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0A0A0B);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        if (Build.VERSION.SDK_INT >= 35) {
            // Android 15 draws apps edge to edge; keep the page clear of the status bar, navigation bar and keyboard.
            root.setOnApplyWindowInsetsListener((View v, WindowInsets insets) -> {
                Insets i = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime() | WindowInsets.Type.displayCutout());
                v.setPadding(i.left, i.top, i.right, i.bottom);
                return WindowInsets.CONSUMED;
            });
        }

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setGeolocationEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setSupportMultipleWindows(false);
        s.setUserAgentString(s.getUserAgentString() + " NexusDriverApp/" + BuildConfig.VERSION_NAME);

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, false);

        web.addJavascriptInterface(new Bridge(), "NexusDriverApp");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        if (saved == null || web.restoreState(saved) == null) web.loadUrl(Tracker.BASE + "/driver");
    }

    @Override protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (web != null) web.saveState(out);
    }

    @Override protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush(); // the location service reads the same cookies
    }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        if (web != null) {
            web.removeJavascriptInterface("NexusDriverApp");
            web.destroy();
            web = null;
        }
        super.onDestroy(); // the location service keeps running on its own
    }

    // ---- navigation ----

    private final class Client extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (Tracker.sameOrigin(url.toString())) return false;
            if (!request.isForMainFrame()) return true; // no other site inside the app
            String scheme = url.getScheme() == null ? "" : url.getScheme().toLowerCase();
            Intent out = "tel".equals(scheme) ? new Intent(Intent.ACTION_DIAL, url) : new Intent(Intent.ACTION_VIEW, url);
            if (!"tel".equals(scheme)) out.addCategory(Intent.CATEGORY_BROWSABLE);
            try { startActivity(out); } catch (ActivityNotFoundException ignored) { /* nothing can open it */ }
            return true;
        }

        @Override public void onPageStarted(WebView view, String url, Bitmap favicon) {
            currentUrl = url;
        }

        @Override public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            currentUrl = url;
        }

        @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            currentUrl = null;
            String retry = Tracker.BASE + "/driver";
            view.loadDataWithBaseURL(null, "<!doctype html><html lang=\"kn\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
                    + "<body style=\"margin:0;padding:24px;background:#0A0A0B;color:#F2F1EC;font:20px/1.5 sans-serif\">"
                    + "<h1 style=\"font-size:28px\">NEXUS Driver</h1>"
                    + "<p>ಇಂಟರ್ನೆಟ್ ಇಲ್ಲ. ಮೊಬೈಲ್ ಡೇಟಾ ಆನ್ ಮಾಡಿ.</p><p>No internet. Turn on mobile data.</p>"
                    + "<p><a href=\"" + retry + "\" style=\"display:inline-block;padding:18px 28px;border-radius:18px;background:#D6FF3A;color:#0A0A0B;font-weight:700;text-decoration:none\">"
                    + "ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ · Try again</a></p></body></html>", "text/html", "utf-8", null);
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
            if (!Tracker.sameOrigin(origin)) { callback.invoke(origin, false, false); return; }
            if (hasLocation()) { callback.invoke(origin, true, false); return; }
            geoOrigin = origin;
            geoCallback = callback;
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_GEO);
        }

        @Override public void onGeolocationPermissionsHidePrompt() {
            geoCallback = null;
            geoOrigin = null;
        }

        // Report photos: the page's file input opens the phone's picker.
        @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (!Tracker.sameOrigin(currentUrl)) return false;
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            try {
                startActivityForResult(params.createIntent(), REQ_FILE);
            } catch (ActivityNotFoundException e) {
                fileCallback = null;
                return false;
            }
            return true;
        }
    }

    @SuppressWarnings("deprecation")
    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE && fileCallback != null) {
            fileCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            fileCallback = null;
        }
    }

    // ---- permissions ----

    private boolean granted(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasLocation() {
        return granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION);
    }

    private boolean hasBackground() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || granted(Manifest.permission.ACCESS_BACKGROUND_LOCATION);
    }

    private boolean hasNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS)) return false;
        NotificationManager nm = getSystemService(NotificationManager.class);
        return nm == null || nm.areNotificationsEnabled();
    }

    private void startWalk() {
        if (walking) return;
        walking = true;
        askedLocation = askedBackground = askedNotify = false;
        walk();
    }

    /** Fine location, then "Allow all the time" (after a short explanation), then notifications on Android 13+. */
    private void walk() {
        if (!walking || isFinishing()) return;
        if (!hasLocation() && !askedLocation) {
            askedLocation = true;
            requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
            return;
        }
        if (hasLocation() && !hasBackground() && !askedBackground) {
            askedBackground = true;
            new AlertDialog.Builder(this)
                    .setTitle(R.string.background_title)
                    .setMessage(R.string.background_text)
                    .setCancelable(false)
                    .setPositiveButton(R.string.background_go, (d, w) ->
                            requestPermissions(new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, REQ_BACKGROUND))
                    .setNegativeButton(R.string.background_later, (d, w) -> walk())
                    .show();
            return;
        }
        if (Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS) && !askedNotify) {
            askedNotify = true;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFY);
            return;
        }
        walking = false;
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == REQ_GEO) {
            if (geoCallback != null) geoCallback.invoke(geoOrigin, hasLocation(), false);
            geoCallback = null;
            geoOrigin = null;
            return;
        }
        if (requestCode == REQ_LOCATION && !hasLocation()
                && !shouldShowRequestPermissionRationale(Manifest.permission.ACCESS_FINE_LOCATION)) {
            // Android will not ask again: open this app's settings so the driver can turn location on there.
            openAppSettings();
            walking = false;
            return;
        }
        walk();
    }

    private void openAppSettings() {
        try {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
        } catch (ActivityNotFoundException ignored) { /* no settings screen */ }
    }

    // ---- status ----

    private boolean locationOn() {
        LocationManager lm = getSystemService(LocationManager.class);
        if (lm == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) return lm.isLocationEnabled();
        return lm.isProviderEnabled(LocationManager.GPS_PROVIDER) || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
    }

    private String status() {
        long now = System.currentTimeMillis();
        JSONObject o = new JSONObject();
        try {
            boolean running = Tracker.running, on = locationOn();
            long sent = Tracker.lastSentAt, fix = Tracker.lastFixAt;
            o.put("sending", running && sent > 0 && now - sent < 30_000);
            o.put("gps", on && hasLocation() && (!running || (fix > 0 && now - fix < 30_000)));
            o.put("locationOn", on);
            o.put("running", running);
            o.put("permission", !hasLocation() ? "denied" : hasBackground() ? "granted" : "foreground-only");
            o.put("notifications", hasNotifications());
            o.put("lastSentAt", sent > 0 ? Instant.ofEpochMilli(sent).toString() : JSONObject.NULL);
            o.put("lastResult", Tracker.lastResult == null ? JSONObject.NULL : Tracker.lastResult);
            BatteryManager bm = getSystemService(BatteryManager.class);
            int pct = bm == null ? -1 : bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
            o.put("batteryPct", pct > 0 && pct <= 100 ? pct : JSONObject.NULL);
            o.put("charging", bm != null && bm.isCharging());
            PowerManager pm = getSystemService(PowerManager.class);
            o.put("ignoringBatteryOptimisations", pm != null && pm.isIgnoringBatteryOptimizations(getPackageName()));
            o.put("version", BuildConfig.VERSION_NAME);
        } catch (Exception ignored) { /* partial status is still useful */ }
        return o.toString();
    }

    // ---- the page bridge ----

    /** Called by the page as window.NexusDriverApp. Every method checks the page is on the NEXUS site itself. */
    private final class Bridge {
        private boolean allowed() {
            return Tracker.sameOrigin(currentUrl);
        }

        @JavascriptInterface public boolean isApp() {
            return allowed();
        }

        @JavascriptInterface public void startTracking(String tripId) {
            if (!allowed() || !Tracker.validTrip(tripId)) return;
            runOnUiThread(() -> {
                if (!hasLocation()) {
                    Tracker.lastResult = "permission";
                    startWalk();
                    return;
                }
                Tracker.setTrip(MainActivity.this, tripId);
                try {
                    LocationService.start(MainActivity.this, tripId);
                } catch (RuntimeException e) {
                    Tracker.lastResult = "blocked"; // Android refused to start it now; the page asks again
                }
            });
        }

        @JavascriptInterface public void stopTracking() {
            if (!allowed()) return;
            runOnUiThread(() -> LocationService.stop(MainActivity.this));
        }

        @JavascriptInterface public String status() {
            if (!allowed()) return "{}";
            return MainActivity.this.status();
        }

        @JavascriptInterface public void requestPermissions() {
            if (!allowed()) return;
            runOnUiThread(MainActivity.this::startWalk);
        }

        @JavascriptInterface public void openBatterySettings() {
            if (!allowed()) return;
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
                } catch (ActivityNotFoundException e) {
                    try { startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); }
                    catch (ActivityNotFoundException ignored) { openAppSettings(); }
                }
            });
        }

        @JavascriptInterface public void setReminders(String json) {
            if (!allowed() || json == null || json.length() > 20_000) return;
            ReminderReceiver.schedule(MainActivity.this, json);
        }
    }
}
