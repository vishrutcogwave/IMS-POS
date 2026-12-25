package in.hiremathwebstudio.poscover;

import android.app.*;
import android.graphics.Color;
import android.os.*;
import android.view.*;
import android.webkit.*;
import org.json.*;
import java.util.concurrent.*;


public final class MainActivity extends Activity {
    private static final String ORIGIN="https://appassets.androidplatform.net";
    private final ExecutorService calls=Executors.newSingleThreadExecutor();
    private WebView page;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        page=new WebView(this);
        page.setBackgroundColor(Color.rgb(249,247,242));
        WebSettings settings=page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        page.setOnApplyWindowInsetsListener((v,insets)->{
            v.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets;
        });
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
                } catch (Exception ignored) {}
                return new WebResourceResponse("text/plain","UTF-8",null);
            }
        });
        page.addJavascriptInterface(new Bridge(),"Cover");
        setContentView(page);
        page.loadUrl(ORIGIN+"/index.html");
    }

    private void js(String script) {
        runOnUiThread(() -> { if (!isDestroyed()) page.evaluateJavascript(script,null); });
    }

    @Override public void onBackPressed() {
        page.evaluateJavascript("window.goBack?.()",value -> { if (!"true".equals(value)) moveTaskToBack(true); });
    }

    @Override protected void onDestroy() {
        calls.shutdownNow();
        page.destroy();
        super.onDestroy();
    }

    private final PassCard cards=new PassCard(this);
    @Override protected void onActivityResult(int request,int result,android.content.Intent data){
        super.onActivityResult(request,result,data);
        if(request==42)cards.save(result,data,calls);
    }

    private final class Bridge {
        @JavascriptInterface public String qr(String code){return cards.image(code);}
        @JavascriptInterface public void exportPass(String code,boolean share){
            calls.execute(()->cards.export(code,share));
        }
        @JavascriptInterface public String nonce() { return java.util.UUID.randomUUID().toString(); }
        @JavascriptInterface public boolean session() { return PosApi.signedIn(); }
        @JavascriptInterface public String outlet() { return PosApi.outlet; }
        @JavascriptInterface public void select(String id) { PosApi.select(id); }
        @JavascriptInterface public void logout() { calls.execute(PosApi::clear); }
        @JavascriptInterface public void request(int id,String method,String path,String body,String key) {
            calls.execute(() -> {
                int code=200; String raw;
                try {
                    raw=PosApi.call(method,path,body,key);
                } catch (PosApi.Failure failure) {
                    code=failure.code;
                    raw=failure.getMessage();
                } catch (Exception e) {
                    code=503; raw="Connection failed. Check your network and retry.";
                }
                final int finalCode=code; final String finalRaw=raw;
                js("window.reply("+id+","+finalCode+","+JSONObject.quote(finalRaw)+")");
            });
        }
    }
}
