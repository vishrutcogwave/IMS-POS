package in.hiremathwebstudio.poswaiter;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.SoundPool;
import android.net.Uri;
import android.provider.Settings;

/** The live reminder and the local sound test use the same audio path and settings. */
final class OrderChime {
    static final int INTERVAL_MS=2_000;
    static final AudioAttributes AUDIO=new AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();

    enum Check {
        APP_OFF("Allow notifications for POS Waiter.", Settings.ACTION_APP_NOTIFICATION_SETTINGS),
        CHANNEL_OFF("Turn on New orders notifications.", Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS),
        CHANNEL_SILENT("Set New orders to Alerting and choose a sound.", Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS),
        NO_TONE("Choose a sound for New orders. It is set to None.", Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS),
        DND("Do Not Disturb is on. Turn it off to hear orders.", Settings.ACTION_SOUND_SETTINGS),
        UNKNOWN("Android could not confirm the Do Not Disturb setting. Check sound settings.", Settings.ACTION_SOUND_SETTINGS),
        SILENT("Phone is on Silent. Switch to Ring.", Settings.ACTION_SOUND_SETTINGS),
        VIBRATE("Phone is on Vibrate. Switch to Ring.", Settings.ACTION_SOUND_SETTINGS),
        ZERO_VOLUME("Raise the notification volume above zero.", Settings.ACTION_SOUND_SETTINGS),
        READY("", Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS);

        final String reason, settings;
        Check(String reason,String settings) { this.reason=reason; this.settings=settings; }
    }

    static Check check(Context c) {
        NotificationManager nm=c.getSystemService(NotificationManager.class);
        if (!nm.areNotificationsEnabled()) return Check.APP_OFF;
        NotificationChannel channel=nm.getNotificationChannel(OrderMonitor.ORDERS);
        if (channel==null || channel.getImportance()==NotificationManager.IMPORTANCE_NONE) return Check.CHANNEL_OFF;
        if (channel.getImportance()<NotificationManager.IMPORTANCE_DEFAULT) return Check.CHANNEL_SILENT;
        if (channel.getSound()==null || Uri.EMPTY.equals(channel.getSound())) return Check.NO_TONE;
        int filter=nm.getCurrentInterruptionFilter();
        if (filter==NotificationManager.INTERRUPTION_FILTER_UNKNOWN) return Check.UNKNOWN;
        if (filter!=NotificationManager.INTERRUPTION_FILTER_ALL) return Check.DND;
        AudioManager audio=c.getSystemService(AudioManager.class);
        if (audio.getRingerMode()==AudioManager.RINGER_MODE_SILENT) return Check.SILENT;
        if (audio.getRingerMode()==AudioManager.RINGER_MODE_VIBRATE) return Check.VIBRATE;
        if (audio.getStreamVolume(AudioManager.STREAM_NOTIFICATION)==0) return Check.ZERO_VOLUME;
        return Check.READY;
    }

    private final SoundPool sounds=new SoundPool.Builder().setAudioAttributes(AUDIO).setMaxStreams(1).build();
    private final int sample;
    private int stream;

    OrderChime(Context context) {
        sample=sounds.load(context,R.raw.order_chime,1);
    }
    String play(Context context) {
        Check result=check(context);
        if (result!=Check.READY) return result.reason;
        stream=sounds.play(sample,1,1,1,0,1);
        return stream==0 ? "Could not play the chime. Try again in a moment." : "";
    }
    void stop() {
        if (stream!=0) { sounds.stop(stream); stream=0; }
    }
    void release() { sounds.release(); }
}
