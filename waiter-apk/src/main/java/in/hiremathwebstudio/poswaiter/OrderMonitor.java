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
    private final Handler timer=new Handler(Looper.getMainLooper());
    private final Runnable chime=this::repeatSound;
    private OrderChime sound;
    private int ringingGeneration;
    private long nextChime, renewLockAt;
    private Vibrator vibrator;
    private PowerManager.WakeLock pendingLock;
    private String lastOrders="", lastBills="";
    private int failures;
    private int startId;

    static void channels(Context context) {
        NotificationManager nm=context.getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(SERVICE,"Waiter connection",NotificationManager.IMPORTANCE_LOW));
        NotificationChannel orders = new NotificationChannel(ORDERS,"New orders",NotificationManager.IMPORTANCE_HIGH);
        orders.enableVibration(true);
        orders.setSound(android.net.Uri.parse("android.resource://"+context.getPackageName()+"/raw/order_chime"),OrderChime.AUDIO);
        nm.createNotificationChannel(orders);
        nm.createNotificationChannel(new NotificationChannel(BILLS,"Bill requests",NotificationManager.IMPORTANCE_HIGH));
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
        sound=new OrderChime(this);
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
        if (!PosApi.listening()) { stopSelf(id); return; }
        int delay=2;
        boolean idle=false;
        try {
            WaiterApp.register(this,false);
            JSONArray requests=new JSONArray(PosApi.get("/waiter/alerts?outletId="+outlet));
            synchronized(this) {
                if (stopped || gen!=PosApi.generation || startId!=id || !PosApi.listening()) return;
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
                if (count==0 || (nextChime!=0 && ringingGeneration!=gen)) silence();
                if (count>0) {
                    // Only a confirmed pending order renews the wake lock.
                    long now=SystemClock.elapsedRealtime();
                    if (now>=renewLockAt || !pendingLock.isHeld()) {
                        pendingLock.acquire(30000);
                        renewLockAt=now+15000;
                    }
                    if (!lastOrders.contentEquals(orders)) manager.notify(ORDER,notice(this,ORDERS,"Table "+first+" · "+count+" waiting",
                            "Review and accept the order",true));
                    // Android plays the initial notification. Queue changes must not reset the cadence.
                    if (nextChime==0) {
                        ringingGeneration=gen;
                        nextChime=SystemClock.uptimeMillis()+OrderChime.INTERVAL_MS;
                        timer.postAtTime(chime,nextChime);
                    }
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

    private synchronized void repeatSound() {
        if (stopped || nextChime==0 || SystemClock.uptimeMillis()<nextChime) return;
        if (!PosApi.listening() || ringingGeneration!=PosApi.generation) {
            silence();
            return;
        }
        // Network polling may block. Keep one clock for the outlet and skip missed beats after sleep.
        nextChime+=OrderChime.INTERVAL_MS;
        long now=SystemClock.uptimeMillis();
        if (nextChime<=now) nextChime=now+OrderChime.INTERVAL_MS;
        timer.postAtTime(chime,nextChime);
        try {
            NotificationChannel channel=manager.getNotificationChannel(ORDERS);
            if (!manager.areNotificationsEnabled() || channel==null || channel.getImportance()<NotificationManager.IMPORTANCE_DEFAULT ||
                manager.getCurrentInterruptionFilter()!=NotificationManager.INTERRUPTION_FILTER_ALL) return;
            sound.play(this);
            if (channel.shouldVibrate() && getSystemService(AudioManager.class).getRingerMode()!=AudioManager.RINGER_MODE_SILENT)
                vibrator.vibrate(VibrationEffect.createOneShot(140,VibrationEffect.DEFAULT_AMPLITUDE));
        } catch (RuntimeException ignored) { health="Check phone sound settings"; }
    }
    private void silence() {
        timer.removeCallbacks(chime);
        nextChime=0;
        if (pendingLock.isHeld()) pendingLock.release();
        manager.cancel(ORDER);
        sound.stop();
        if (!lastOrders.isEmpty()) vibrator.cancel();
        lastOrders="";
    }
    @Override public void onTimeout(int id,int type) {
        manager.notify(WARNING,notice(this,ORDERS,"Monitoring paused","Reopen POS Waiter to resume checks",false));
        stopSelf();
    }
    @Override public synchronized void onDestroy() {
        stopped=true;
        worker.shutdownNow();
        silence();
        sound.release();
        manager.cancel(BILL);
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
