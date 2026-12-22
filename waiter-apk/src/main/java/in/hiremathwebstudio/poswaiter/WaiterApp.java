package in.hiremathwebstudio.poswaiter;

import android.app.*;
import android.content.*;
import com.google.firebase.*;
import com.google.firebase.messaging.*;
import java.util.concurrent.*;
import org.json.*;

public final class WaiterApp extends Application {
    static volatile boolean registered, visible;
    static volatile String pushStatus = "Checking notification setup";
    private static final ExecutorService sync = Executors.newSingleThreadExecutor();
    private static volatile long lastAttempt;
    private static String currentProject = "";

    @Override public void onCreate() {
        super.onCreate();
        PosApi.init(this);
        OrderMonitor.channels(this);
        try {
            String s = getSharedPreferences("mobile",0).getString("firebase","");
            if (!s.isEmpty()) configure(new JSONObject(s));
        } catch (Exception ignored) { pushStatus="Reconnect to set up notifications"; }
    }
    private synchronized boolean configure(JSONObject config) throws Exception {
        String id = config.getString("appId");
        if (!currentProject.isEmpty()) return id.equals(currentProject);
        FirebaseOptions options = new FirebaseOptions.Builder()
            .setApplicationId(id).setProjectId(config.getString("project"))
            .setApiKey(config.getString("apiKey")).setGcmSenderId(config.getString("sender")).build();
        FirebaseApp.initializeApp(this,options);
        currentProject=id;
        return true;
    }

    static synchronized void register(Context context,boolean force) {
        if (!PosApi.listening() || (!force && (registered || System.currentTimeMillis()-lastAttempt<60000))) return;
        lastAttempt=System.currentTimeMillis();
        final String outlet=PosApi.outlet;
        final int generation=PosApi.generation;
        WaiterApp app=(WaiterApp)context.getApplicationContext();
        sync.execute(() -> {
            try {
                JSONObject config = new JSONObject(PosApi.get("/waiter/config?outletId="+outlet));
                if (generation!=PosApi.generation) return;
                if (!config.has("appId")) {
                    registered=false;
                    pushStatus="Firebase not set up · keep waiter monitoring on";
                    return;
                }
                app.getSharedPreferences("mobile",0).edit().putString("firebase",config.toString()).apply();
                if (!app.configure(config)) {
                    registered=false;
                    pushStatus="Restart app to update Firebase";
                    return;
                }
                FirebaseMessaging.getInstance().getToken().addOnCompleteListener(result -> {
                    if (generation!=PosApi.generation) return;
                    if (result.isSuccessful()) bind(outlet,generation,result.getResult());
                    else { registered=false; pushStatus="Push unavailable · check Google Play services"; }
                });
            } catch (Exception e) {
                registered=false;
                pushStatus="Push unavailable · check POS connection";
            }
        });
    }
    static void bind(String outlet,int generation,String token) {
        sync.execute(() -> {
            if (generation!=PosApi.generation || outlet.isEmpty()) return;
            try {
                String body=new JSONObject().put("outletId",outlet).put("token",token).toString();
                PosApi.call("POST","/waiter/device",body,false);
                if (generation==PosApi.generation) {
                    registered=true;
                    pushStatus="Firebase registered";
                }
            } catch (Exception e) { registered=false; pushStatus="Push registration failed · retrying"; }
        });
    }
}
