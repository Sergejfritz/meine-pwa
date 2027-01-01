package de.sfritz.wasserwage;

import android.app.Activity;
import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Locale;

/** Zeigt wasserwage.html aus den Assets und reicht ungerundete Sensorwerte hinein. */
public class MainActivity extends Activity implements SensorEventListener {
    private static final String ORIGIN = "https://wasserwage.invalid/";

    private WebView web;
    private SensorManager sensors;
    private Sensor accel, rotation;
    private boolean ready;
    private double sx, sy, sz;
    private int n;
    private long batchStart;
    private double yaw = Double.NaN;
    private PermissionRequest camera;
    private ValueCallback<Uri[]> picker;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setVolumeControlStream(AudioManager.STREAM_MUSIC);

        sensors = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        // Unkalibriert bevorzugt: Android verschiebt sonst im Betrieb selbst den
        // Nullpunkt und macht die Umschlag-Kalibrierung ungültig.
        accel = sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER_UNCALIBRATED);
        if (accel == null) accel = sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        rotation = sensors.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR);

        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                String s = r.getUrl().getScheme();
                if ("blob".equals(s) || "data".equals(s)) return null; // Bilder aus der Galerie
                return asset(r.getUrl().toString());
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return !r.getUrl().toString().startsWith(ORIGIN);
            }
            @Override public void onPageFinished(WebView v, String url) { ready = true; }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest r) {
                boolean video = r.getResources().length == 1
                        && PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r.getResources()[0]);
                if (!video || !r.getOrigin().toString().startsWith("https://wasserwage.invalid")) { r.deny(); return; }
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    r.grant(r.getResources());
                } else {
                    if (camera != null) camera.deny();
                    camera = r;
                    requestPermissions(new String[] { Manifest.permission.CAMERA }, 1);
                }
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest r) { if (camera == r) camera = null; }
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (picker != null) picker.onReceiveValue(null);
                picker = cb;
                try {
                    startActivityForResult(p.createIntent(), 2);
                } catch (ActivityNotFoundException e) {
                    picker = null;
                    return false;
                }
                return true;
            }
        });
        setContentView(web);
        web.loadUrl(ORIGIN + "wasserwage.html?native=1");
    }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        if (camera == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) camera.grant(camera.getResources());
        else camera.deny();
        camera = null;
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        if (code != 2 || picker == null) return;
        picker.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
        picker = null;
    }

    /** Alles kommt aus den Assets, nie aus dem Netz. */
    private WebResourceResponse asset(String url) {
        String path = url.startsWith(ORIGIN) ? url.substring(ORIGIN.length()).split("[?#]")[0] : "";
        String type = path.endsWith(".html") ? "text/html" : path.endsWith(".js") ? "text/javascript"
                : path.endsWith(".css") ? "text/css" : path.endsWith(".png") ? "image/png" : "application/json";
        try {
            return new WebResourceResponse(type, path.endsWith(".png") ? null : "utf-8", getAssets().open(path));
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", null,
                    new ByteArrayInputStream(new byte[0]));
        }
    }

    @Override protected void onResume() {
        super.onResume();
        web.onResume();
        n = 0; sx = sy = sz = 0;
        if (accel != null) sensors.registerListener(this, accel, 5000);
        if (rotation != null) sensors.registerListener(this, rotation, 50000);
    }

    @Override protected void onPause() {
        sensors.unregisterListener(this);
        web.onPause();
        super.onPause();
    }

    @Override protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    @Override public void onSensorChanged(SensorEvent e) {
        if (e.sensor.getType() == Sensor.TYPE_GAME_ROTATION_VECTOR) {
            float[] m = new float[9], o = new float[3];
            SensorManager.getRotationMatrixFromVector(m, e.values);
            SensorManager.getOrientation(m, o);
            yaw = Math.toDegrees(o[0]);
            return;
        }
        if (n == 0) batchStart = e.timestamp;
        sx += e.values[0]; sy += e.values[1]; sz += e.values[2]; n++;
        if (e.timestamp - batchStart < 35_000_000L) return;
        if (ready) {
            web.evaluateJavascript(String.format(Locale.US, "window.nativeLevel&&nativeLevel(%.7f,%.7f,%.7f,%s,%.6f)",
                    sx / n, sy / n, sz / n,
                    Double.isNaN(yaw) ? "null" : String.format(Locale.US, "%.1f", yaw),
                    accel.getResolution()), null);
        }
        n = 0; sx = sy = sz = 0;
    }

    @Override public void onAccuracyChanged(Sensor s, int accuracy) { }
}
