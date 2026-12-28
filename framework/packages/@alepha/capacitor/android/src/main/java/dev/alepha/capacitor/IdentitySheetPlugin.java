package dev.alepha.capacitor;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The phone's own sheet to sign in with Google (`NativeSignIn` on the page).
 * Apple has none on Android.
 *
 * Google's libraries ship only with an app that asks for them
 * (`alepha.googleSignIn=true` in `gradle.properties`): nothing here names one
 * of their classes, `GoogleSheet` does.
 */
@CapacitorPlugin(name = "IdentitySheet")
public class IdentitySheetPlugin extends Plugin {

    @PluginMethod
    public void available(PluginCall call) {
        JSObject answer = new JSObject();
        answer.put("apple", false);
        answer.put("google", hasGoogle());
        call.resolve(answer);
    }

    @PluginMethod
    public void apple(PluginCall call) {
        call.reject("Apple has no sign-in sheet on Android", "UNAVAILABLE");
    }

    @PluginMethod
    public void google(PluginCall call) {
        String nonce = call.getString("nonce", "");
        String clientId = call.getString("clientId", "");
        if (nonce.isEmpty() || clientId.isEmpty()) {
            call.reject("A nonce and the server's client ID are required");
            return;
        }
        if (!hasGoogle()) {
            call.reject("This app ships without Google sign-in", "UNAVAILABLE");
            return;
        }
        getBridge().executeOnMainThread(() -> GoogleSheet.show(getActivity(), clientId, nonce, call));
    }

    private boolean hasGoogle() {
        try {
            Class.forName("androidx.credentials.CredentialManager", false, getClass().getClassLoader());
            Class.forName(
                "com.google.android.libraries.identity.googleid.GoogleIdTokenCredential",
                false,
                getClass().getClassLoader()
            );
            return true;
        } catch (ClassNotFoundException e) {
            return false;
        }
    }
}
