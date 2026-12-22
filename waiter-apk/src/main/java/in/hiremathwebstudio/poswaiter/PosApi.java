package in.hiremathwebstudio.poswaiter;

import android.content.*;
import android.security.keystore.*;
import android.util.Base64;
import java.io.IOException;
import java.security.KeyStore;
import java.util.*;
import java.util.concurrent.TimeUnit;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import okhttp3.*;
import org.json.*;

final class PosApi {
    private static final OkHttpClient http = new OkHttpClient.Builder()
        .followRedirects(false).callTimeout(15,TimeUnit.SECONDS).connectTimeout(6,TimeUnit.SECONDS).build();
    private static final String KEY = "waiter.session";
    private static SharedPreferences prefs;
    private static volatile String cookie = "", csrf = "";
    static volatile String outlet = "";
    static volatile int generation;
    static boolean signedIn() { return !cookie.isEmpty(); }
    static boolean listening() { return signedIn() && !outlet.isEmpty(); }

    private static SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY)) return (SecretKey)ks.getKey(KEY,null);
        KeyGenerator kg = KeyGenerator.getInstance("AES","AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder(KEY,KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return kg.generateKey();
    }
    static synchronized void init(Context context) {
        prefs = context.getSharedPreferences("waiter",Context.MODE_PRIVATE);
        if (!prefs.contains("session")) return;
        try {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128,Base64.decode(prefs.getString("iv",""),0)));
            JSONObject data = new JSONObject(new String(c.doFinal(Base64.decode(prefs.getString("session",""),0)),"UTF-8"));
            cookie = data.getString("cookie");
            csrf = data.getString("csrf");
            outlet = prefs.getString("outlet","");
        } catch (Exception invalid) { clear(); }
    }
    private static synchronized void save(String sid, String token) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE,key());
        String json = new JSONObject().put("cookie",sid).put("csrf",token).toString();
        prefs.edit().putString("session",Base64.encodeToString(c.doFinal(json.getBytes("UTF-8")),2))
            .putString("iv",Base64.encodeToString(c.getIV(),2)).apply();
        cookie = sid;
        csrf = token;
    }
    static synchronized void select(String id) {
        if (!outlet.equals(id)) {
            generation++;
            WaiterApp.registered = false;
            outlet = id;
            prefs.edit().putString("outlet",id).apply();
        }
    }
    static synchronized void clear() {
        generation++;
        cookie = csrf = outlet = "";
        WaiterApp.registered = false;
        prefs.edit().clear().apply();
    }
    static final class Failure extends IOException {
        final int status;
        Failure(int status,String message) { super(message); this.status=status; }
    }
    static String get(String path) throws Exception { return call("GET",path,null,false); }
    static String call(String method,String path,String body,boolean human) throws Exception {
        final int gen = generation;
        boolean login = path.equals("/auth/login");
        if (!signedIn() && !login) throw new Failure(401,"Sign in to continue.");
        Request.Builder req = new Request.Builder().url(BuildConfig.API + path);
        if (!login) req.header("Cookie",cookie).header("X-CSRF-Token",csrf);
        if (human) req.header("X-User-Activity","true");
        if (!method.equals("GET")) {
            req.header("Idempotency-Key",UUID.randomUUID().toString());
            req.method(method,RequestBody.create(body,MediaType.get("application/json")));
        }
        Request request = req.build();
        for (int attempt=0;;attempt++) {
            try (Response response = http.newCall(request).execute()) {
                String raw = response.body().string();
                synchronized (PosApi.class) {
                    if (gen != generation) throw new Failure(409,"Session changed. Refresh.");
                    if (!response.isSuccessful()) {
                        if (response.code()==401 && !login) clear();
                        String reason = "POS returned HTTP " + response.code();
                        try { reason = new JSONObject(raw).optString("message",reason); } catch (JSONException ignored) {}
                        throw new Failure(response.code(),reason);
                    }
                    if (login) {
                        String sid = "";
                        for (String s : response.headers("Set-Cookie"))
                            if (s.startsWith("hearth_session=")) sid=s.split(";",2)[0];
                        if (sid.isEmpty()) throw new Failure(401,"Sign-in did not return a session.");
                        clear();
                        save(sid,new JSONObject(raw).getString("csrfToken"));
                    }
                    if (login || path.equals("/auth/me")) {
                        JSONObject data = new JSONObject(raw);
                        data.remove("csrfToken");
                        return data.toString();
                    }
                    return raw.isEmpty() ? "{}" : raw;
                }
            } catch (Failure e) { throw e; }
            catch (IOException ex) {
                // Only retry versioned, idempotency-protected order/KOT operations, using the original key.
                if (attempt>0 || gen!=generation || method.equals("GET") ||
                    !(path.startsWith("/orders") || path.startsWith("/kots/"))) throw ex;
            }
        }
    }
    static Response image(String path) throws Exception {
        if (!signedIn()) throw new IOException();
        return http.newCall(new Request.Builder().url(BuildConfig.API+path).header("Cookie",cookie).build()).execute();
    }
}
