package in.hiremathwebstudio.poswaiter;

import com.google.firebase.messaging.*;

public final class PushService extends FirebaseMessagingService {
    @Override public void onNewToken(String token) {
        if (PosApi.listening()) WaiterApp.bind(PosApi.outlet,PosApi.generation,token);
    }
    @Override public void onMessageReceived(RemoteMessage message) {
        if (PosApi.listening() && PosApi.outlet.equals(message.getData().get("outlet"))) {
            OrderMonitor.start(this);
        }
    }
}
