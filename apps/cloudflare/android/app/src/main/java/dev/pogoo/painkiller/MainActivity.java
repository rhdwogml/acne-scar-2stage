package dev.pogoo.painkiller;

import android.os.Bundle;
import android.os.Environment;
import android.util.Log;
import com.getcapacitor.BridgeActivity;
import java.io.File;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        if (savedInstanceState == null) removeTemporaryCaptures();
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onDestroy() {
        boolean finishing = isFinishing();
        super.onDestroy();
        if (finishing) removeTemporaryCaptures();
    }

    private void removeTemporaryCaptures() {
        File pictures = getExternalFilesDir(Environment.DIRECTORY_PICTURES);
        if (pictures == null) return;
        File[] captures = pictures.listFiles((directory, name) -> name.startsWith("JPEG_") && name.endsWith(".jpg"));
        if (captures == null) return;
        for (File capture : captures) {
            if (capture.isFile() && !capture.delete()) {
                Log.w("PainKiller", "A temporary camera capture could not be removed.");
            }
        }
    }
}
