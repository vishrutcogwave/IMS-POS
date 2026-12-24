package in.hiremathwebstudio.poscover;

import android.app.Application;

public final class CoverApp extends Application {
    @Override public void onCreate() {
        super.onCreate();
        PosApi.init(this);
    }
}
