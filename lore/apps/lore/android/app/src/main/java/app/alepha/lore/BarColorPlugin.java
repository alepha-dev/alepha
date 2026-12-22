package app.alepha.lore;

import android.content.res.Configuration;
import android.view.View;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.util.WebColor;

/**
 * Paints what shows behind the system bars in the page's colour (#Q6072).
 *
 * On a WebView older than 140, Capacitor's SystemBars keeps the page between
 * the bars and paints the rest with the theme's `windowBackground`, again on
 * every style and configuration change. `NativeBars` (web) says the colour.
 */
@CapacitorPlugin(name = "BarColor")
public class BarColorPlugin extends Plugin {

    private Integer color;

    @PluginMethod
    public void set(PluginCall call) {
        int parsed;
        try {
            parsed = WebColor.parseColor(call.getString("color", ""));
        } catch (RuntimeException e) {
            call.reject("Not a colour: " + call.getString("color"));
            return;
        }
        getBridge().executeOnMainThread(() -> {
            color = parsed;
            paint();
            call.resolve();
        });
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        // SystemBars repaints from a post of its own: this one comes after it.
        View decor = getActivity().getWindow().getDecorView();
        decor.post(() -> decor.post(this::paint));
    }

    private void paint() {
        if (color != null) {
            getActivity().getWindow().getDecorView().setBackgroundColor(color);
        }
    }
}
