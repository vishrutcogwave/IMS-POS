package in.hiremathwebstudio.poswaiter;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.*;
import android.provider.Settings;
import android.view.*;
import android.webkit.*;
import java.io.*;
import java.util.concurrent.*;
import org.json.*;
import okhttp3.Response;

public final class MainActivity extends Activity {
    private static final String ORIGIN="https://appassets.androidplatform.net";
    private static final String ID="[a-fA-F0-9-]{36}";
    private static final String READ="/auth/me|/(catalog|orders|waiter/tickets)\\?outletId="+ID+
        "|/qr/requests\\?outletId="+ID+"&pendingOnly=true|/business-day\\?branchId="+ID+"|/orders/"+ID;
    private static final String POST="/auth/(login|logout)|/qr/requests/"+ID+"|/orders|/orders/"+ID+
        "/(send|transfer|transfer-items|cancel|items|items/"+ID+"/cancel)|/kots/"+ID+"/(cancel|reprint)";
    private final ExecutorService calls=Executors.newFixedThreadPool(4);
    private WebView page;
    private OrderChime preview;
    private final Runnable repeatPreview=()->playPreview(false);

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        preview=new OrderChime(this);
        page=new WebView(this);
        page.setBackgroundColor(Color.rgb(249,247,242));
        android.widget.FrameLayout frame=new android.widget.FrameLayout(this);
        frame.setBackgroundColor(Color.WHITE);
        frame.setOnApplyWindowInsetsListener((v,insets) -> {
            if (Build.VERSION.SDK_INT>=30) {
                var edges=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());
                v.setPadding(edges.left,edges.top,edges.right,edges.bottom);
            }
            return insets;
        });
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR|View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        WebSettings settings=page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true);
        page.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest r) { return true; }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r) {
                String url=r.getUrl().toString();
                if (url.startsWith(ORIGIN+"/")) try {
                    String path=url.substring(ORIGIN.length());
                    if (path.matches("/(index\\.html|app\\.js|app\\.css)")) {
                        String mime=path.endsWith("html")?"text/html":path.endsWith("js")?"application/javascript":"text/css";
                        return new WebResourceResponse(mime,"UTF-8",getAssets().open(path.substring(1)));
                    }
                    if (path.matches("/menu-images/ITEM/"+ID+"\\?outletId="+ID)) {
                        Response response=PosApi.image(path);
                        String type=response.header("Content-Type","");
                        if (response.isSuccessful() && type.matches("image/(png|jpeg|webp)"))
                            return new WebResourceResponse(type,null,response.body().byteStream());
                        response.close();
                    }
                } catch (Exception ignored) {}
                return new WebResourceResponse("text/plain","UTF-8",null);
            }
        });
        page.addJavascriptInterface(new Bridge(),"Waiter");
        frame.addView(page);
        setContentView(frame);
        page.loadUrl(ORIGIN+"/index.html");
    }
    private void js(String script) {
        runOnUiThread(() -> { if (!isDestroyed()) page.evaluateJavascript(script,null); });
    }
    @Override protected void onResume() {
        super.onResume();
        WaiterApp.visible=true;
        if (PosApi.listening()) OrderMonitor.start(this);
        js("window.resumeApp?.()");
    }
    @Override protected void onPause() {
        WaiterApp.visible=false;
        page.removeCallbacks(repeatPreview);
        preview.stop();
        super.onPause();
    }
    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (OrderMonitor.ORDERS.equals(intent.getAction()) || OrderMonitor.BILLS.equals(intent.getAction()))
            js("window.requestsPage?.()");
    }
    @Override public void onBackPressed() {
        page.evaluateJavascript("window.goBack?.()",value -> { if (!"true".equals(value)) moveTaskToBack(true); });
    }
    @Override protected void onDestroy() {
        calls.shutdownNow();
        preview.release();
        page.destroy();
        super.onDestroy();
    }

    private void playPreview(boolean first) {
        if (!WaiterApp.visible || !PosApi.listening() || isDestroyed()) return;
        page.removeCallbacks(repeatPreview);
        String message=preview.play(this);
        if (message.isEmpty() && first) {
            message="Testing two chimes, two seconds apart.";
            page.postDelayed(repeatPreview,OrderChime.INTERVAL_MS);
        }
        if (!message.isEmpty()) js("toast("+JSONObject.quote(message)+")");
    }

    private void openAlertSettings() {
        String action=OrderChime.check(this).settings;
        Intent settings=new Intent(action);
        if (!Settings.ACTION_SOUND_SETTINGS.equals(action))
            settings.putExtra(Settings.EXTRA_APP_PACKAGE,getPackageName());
        if (Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS.equals(action))
            settings.putExtra(Settings.EXTRA_CHANNEL_ID,OrderMonitor.ORDERS);
        try { startActivity(settings); }
        catch (ActivityNotFoundException e) {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+getPackageName())));
        }
    }

    private final class Bridge {
        @JavascriptInterface public boolean session() { return PosApi.signedIn(); }
        @JavascriptInterface public String outlet() { return PosApi.outlet; }
        @JavascriptInterface public String status() { return OrderMonitor.health+" · "+WaiterApp.pushStatus; }
        @JavascriptInterface public String soundIssue() { return OrderChime.check(MainActivity.this).reason; }
        @JavascriptInterface public void testRing() { runOnUiThread(()->playPreview(true)); }
        @JavascriptInterface public void settings() { runOnUiThread(MainActivity.this::openAlertSettings); }
        @JavascriptInterface public void monitor(String id) {
            if (!id.isEmpty() && !id.matches(ID)) return;
            boolean changed=!PosApi.outlet.equals(id);
            if (changed) OrderMonitor.stop(MainActivity.this);
            PosApi.select(id);
            if (id.isEmpty()) return;
            runOnUiThread(() -> {
                if (Build.VERSION.SDK_INT>=33 && checkSelfPermission("android.permission.POST_NOTIFICATIONS")!=PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"},101);
                WaiterApp.register(MainActivity.this,true);
                OrderMonitor.start(MainActivity.this);
            });
        }
        @JavascriptInterface public void request(int id,String method,String path,String body,boolean human) {
            final int generation=PosApi.generation;
            calls.execute(() -> {
                int code=200;
                String raw;
                boolean logout=path.equals("/auth/logout") && method.equals("POST");
                try {
                    boolean allowed=switch (method) {
                        case "GET" -> path.matches(READ);
                        case "POST" -> path.matches(POST);
                        case "PATCH" -> path.matches("/orders/"+ID+"/items/"+ID);
                        default -> false;
                    };
                    if (!allowed || generation!=PosApi.generation) throw new PosApi.Failure(409,"Refresh before continuing.");
                    raw=PosApi.call(method,path,body,human);
                    if (path.startsWith("/qr/requests/")) OrderMonitor.start(MainActivity.this);
                } catch (PosApi.Failure e) {
                    code=e.status; raw=e.getMessage();
                } catch (Exception e) {
                    code=0; raw=method.equals("GET") ? "Cannot reach POS. Retrying…" : "Connection interrupted. Refresh to verify the result.";
                } finally {
                    if (logout) PosApi.clear();
                    if (!PosApi.signedIn()) OrderMonitor.stop(MainActivity.this);
                }
                js("window.reply("+id+","+code+","+JSONObject.quote(raw)+")");
            });
        }
    }
}
