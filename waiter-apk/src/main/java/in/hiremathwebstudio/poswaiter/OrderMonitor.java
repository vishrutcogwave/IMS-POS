package in.hiremathwebstudio.poswaiter;

import android.app.*;
import android.content.*;
import android.media.*;
import android.os.*;
import java.util.concurrent.*;
import org.json.*;

public final class OrderMonitor extends Service {
    static final String ORDERS="orders", BILLS="bills", SERVICE="monitor";
    static final int MONITOR=10, ORDER=11, BILL=12, WARNING=13;
    static volatile String health="Starting";
    static volatile boolean connected;
    private final ScheduledExecutorService worker=Executors.newSingleThreadScheduledExecutor();
    private ScheduledFuture<?> scheduled;
    private volatile boolean stopped;
    private NotificationManager manager;
    private Ringtone tone;
    private Vibrator vibrator;
    private PowerManager.WakeLock pendingLock;
    private long lastRing;
    private String lastOrders="", lastBills="";
    private int failures;
    private int startId;

    static void channels(Context context) {
        NotificationManager nm=context.getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(SERVICE,"Waiter connection",NotificationManager.IMPORTANCE_LOW));
        NotificationChannel orders = new NotificationChannel(ORDERS,"New orders",NotificationManager.IMPORTANCE_HIGH);
        orders.enableVibration(true);
        nm.createNotificationChannel(orders);
        nm.createNotificationChannel(new NotificationChannel(BILLS,"Bill requests",NotificationManager.IMPORTANCE_HIGH));
    }
    static boolean audible(Context c) {
        NotificationManager nm=c.getSystemService(NotificationManager.class);
        NotificationChannel channel=nm.getNotificationChannel(ORDERS);
        return nm.areNotificationsEnabled() && channel.getImportance()>=NotificationManager.IMPORTANCE_DEFAULT
            && channel.getSound()!=null && c.getSystemService(AudioManager.class).getRingerMode()==AudioManager.RINGER_MODE_NORMAL
            && nm.getCurrentInterruptionFilter()==NotificationManager.INTERRUPTION_FILTER_ALL;
    }
    static Notification notice(Context c,String channel,String title,String subtitle,boolean persistent) {
        PendingIntent open=PendingIntent.getActivity(c,channel.hashCode(),
            new Intent(c,MainActivity.class).setAction(channel),PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(c,channel).setSmallIcon(R.drawable.ic_bell)
            .setContentTitle(title).setContentText(subtitle).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setOngoing(persistent).setOnlyAlertOnce(persistent).setAutoCancel(!persistent).setContentIntent(open).build();
    }
    static void start(Context c) {
        if (!PosApi.listening()) return;
        try { c.startForegroundService(new Intent(c,OrderMonitor.class)); }
        catch (RuntimeException denied) {
            c.getSystemService(NotificationManager.class).notify(WARNING,
                notice(c,ORDERS,"Check the request queue","Open POS Waiter to resume alerts",false));
        }
    }
    static void stop(Context c) {
        c.stopService(new Intent(c,OrderMonitor.class));
        NotificationManager nm=c.getSystemService(NotificationManager.class);
        nm.cancel(ORDER); nm.cancel(BILL); nm.cancel(WARNING);
        connected=false;
    }
    @Override public void onCreate() {
        manager=getSystemService(NotificationManager.class);
        vibrator=getSystemService(Vibrator.class);
        pendingLock=getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"poswaiter:pending");
        pendingLock.setReferenceCounted(false);
        startForeground(MONITOR,notice(this,SERVICE,"POS Waiter","Checking for requests",true));
        manager.cancel(WARNING);
    }
    @Override public synchronized int onStartCommand(Intent intent,int flags,int id) {
        startId=id;
        if (!PosApi.listening()) { stopSelf(); return START_NOT_STICKY; }
        if (scheduled!=null) scheduled.cancel(false);
        scheduled=worker.schedule(() -> tick(id),0,TimeUnit.MILLISECONDS);
        return START_STICKY;
    }
    private void tick(int id) {
        int gen=PosApi.generation;
        String outlet=PosApi.outlet;
        int delay=2;
        boolean idle=false;
        try {
            WaiterApp.register(this,false);
            JSONArray requests=new JSONArray(PosApi.get("/waiter/alerts?outletId="+outlet));
            synchronized(this) {
                if (stopped || gen!=PosApi.generation || startId!=id) return;
                StringBuilder orders=new StringBuilder(),bills=new StringBuilder();
                String first="",bill="";
                int count=0;
                for (int i=0;i<requests.length();i++) {
                    JSONObject r=requests.getJSONObject(i);
                    if ("ORDER".equals(r.getString("request_type"))) {
                        if (count++==0) first=r.getString("table_name");
                        orders.append(r.getString("id"));
                    } else {
                        bill=r.getString("table_name");
                        bills.append(r.getString("id"));
                    }
                }
                if (count==0) silence();
                else if (!lastOrders.contentEquals(orders) || SystemClock.elapsedRealtime()-lastRing>=5000) {
                    // Renew only while the server confirms an outstanding order.
                    pendingLock.acquire(30000);
                    boolean changed=!lastOrders.contentEquals(orders);
                    if (changed) manager.notify(ORDER,notice(this,ORDERS,"Table "+first+" · "+count+" waiting",
                            "Review and accept the order",true));
                    else repeatSound();
                    lastRing=SystemClock.elapsedRealtime();
                }
                if (bills.length()==0) manager.cancel(BILL);
                else if (!lastBills.contentEquals(bills))
                    manager.notify(BILL,notice(this,BILLS,"Bill requested · "+bill,"Let the cashier know",false));
                lastOrders=orders.toString(); lastBills=bills.toString();
                if (!connected || failures>0) manager.notify(MONITOR,notice(this,SERVICE,"POS Waiter","Listening for requests",true));
                connected=true;
                failures=0;
                health="Connected";
                idle=requests.length()==0;
                delay=count>0 ? 1 : 3;
            }
        } catch (Exception e) {
            synchronized(this) {
                if (stopped || startId!=id) return;
                if (!PosApi.listening() || (e instanceof PosApi.Failure f && (f.status==403 || f.status==404))) {
                    PosApi.select("");
                    connected=false;
                    health="Check login, QR access and server version";
                    manager.notify(WARNING,notice(this,ORDERS,"Order alerts paused",health,false));
                    stopSelf(id);
                    return;
                }
                if (gen!=PosApi.generation) return;
                connected=false;
                health="Connection lost · retrying";
                if (failures++==0) manager.notify(MONITOR,notice(this,SERVICE,"POS Waiter",health,true));
                delay=Math.min(15,2*failures);
                if (!lastOrders.isEmpty()) repeatSound();
            }
        }
        synchronized(this) {
            if (stopped || startId!=id) return;
            if (idle && !WaiterApp.visible && WaiterApp.registered) {
                stopSelf(id);
                return;
            }
            scheduled=worker.schedule(() -> tick(id),delay,TimeUnit.SECONDS);
        }
    }

    private void repeatSound() {
        NotificationChannel channel=manager.getNotificationChannel(ORDERS);
        if (!manager.areNotificationsEnabled() || channel.getImportance()<NotificationManager.IMPORTANCE_DEFAULT ||
            manager.getCurrentInterruptionFilter()!=NotificationManager.INTERRUPTION_FILTER_ALL) return;
        try {
            if (audible(this)) {
                if (tone!=null) tone.stop();
                tone=RingtoneManager.getRingtone(this,channel.getSound());
                if (tone!=null) {
                    tone.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build());
                    tone.play();
                }
            }
            if (channel.shouldVibrate() && getSystemService(AudioManager.class).getRingerMode()!=AudioManager.RINGER_MODE_SILENT)
                vibrator.vibrate(VibrationEffect.createWaveform(new long[]{0,250,130,250},-1));
        } catch (RuntimeException ignored) { health="Check phone sound settings"; }
    }
    private void silence() {
        if (pendingLock.isHeld()) pendingLock.release();
        manager.cancel(ORDER);
        if (tone!=null) { tone.stop(); tone=null; }
        if (!lastOrders.isEmpty()) vibrator.cancel();
    }
    @Override public void onTimeout(int id,int type) {
        manager.notify(WARNING,notice(this,ORDERS,"Monitoring paused","Reopen POS Waiter to resume checks",false));
        stopSelf();
    }
    @Override public synchronized void onDestroy() {
        stopped=true;
        worker.shutdownNow();
        silence();
        manager.cancel(BILL);
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
