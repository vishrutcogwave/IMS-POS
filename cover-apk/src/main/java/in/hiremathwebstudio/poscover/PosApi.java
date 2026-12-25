package in.hiremathwebstudio.poscover;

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
    private static final String KEY = "cover.session";
    private static SharedPreferences prefs;
    private static volatile String cookie = "", csrf = "";
    static volatile String outlet = "";

    static boolean signedIn() { return !cookie.isEmpty(); }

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
        prefs = context.getSharedPreferences("cover",Context.MODE_PRIVATE);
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
        outlet = id;
        prefs.edit().putString("outlet",id).apply();
    }

    static synchronized void clear() {
        cookie = csrf = outlet = "";
        prefs.edit().clear().apply();
    }

    static final class Failure extends IOException {
        final int code;
        Failure(int code,String message) { super(message); this.code=code; }
    }

    static String call(String method,String path,String body,String attempt) throws Exception {
        boolean allowed = ("GET".equals(method) && ("/auth/me".equals(path)
                || path.matches("/cover-passes[?]outletId=[a-fA-F0-9-]{36}")))
            || ("POST".equals(method) && Arrays.asList("/auth/login","/auth/logout","/cover-passes").contains(path))
            || ("POST".equals(method) && path.matches("/cover-passes/[a-fA-F0-9-]{36}/resend"));
        if (!allowed) throw new Failure(403,"Unsupported request.");
        boolean login = path.equals("/auth/login");
        Request.Builder req = new Request.Builder().url(BuildConfig.API + path);
        req.header("X-User-Activity","true");
        if (!login && cookie.isEmpty()) throw new Failure(401,"Sign in again.");
        if (!login) req.header("Cookie",cookie).header("X-CSRF-Token",csrf);
        if (!method.equals("GET")) {
            req.header("Idempotency-Key",UUID.fromString(attempt).toString());
            req.method(method,RequestBody.create(body,MediaType.get("application/json")));
        }
        try (Response response = http.newCall(req.build()).execute()) {
            String raw = response.body().string();
            if (!response.isSuccessful()) {
                if (response.code()==401) clear();
                String message="Request failed. Please retry.";
                try { message=new JSONObject(raw).optString("message",message); } catch (JSONException ignored) {}
                throw new Failure(response.code(),message);
            }
            if (login) {
                String sid = "";
                for (String s : response.headers("Set-Cookie"))
                    if (s.startsWith("hearth_session=")) sid=s.split(";",2)[0];
                if (sid.isEmpty()) throw new Failure(401,"Session unavailable. Sign in again.");
                save(sid,new JSONObject(raw).getString("csrfToken"));
            }
            if (login || path.equals("/auth/me")) {
                JSONObject data=new JSONObject(raw);
                data.remove("csrfToken");
                return data.toString();
            }
            if (path.equals("/auth/logout")) clear();
            return raw;
        }
    }
}
