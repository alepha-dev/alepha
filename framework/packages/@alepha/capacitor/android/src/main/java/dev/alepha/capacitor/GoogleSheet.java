package dev.alepha.capacitor;

import android.app.Activity;
import android.os.CancellationSignal;
import androidx.core.content.ContextCompat;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException;
import androidx.credentials.exceptions.GetCredentialUnsupportedException;
import androidx.credentials.exceptions.NoCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;

/**
 * Google's sheet through Credential Manager. Loaded only in an app that ships
 * Google's libraries.
 */
final class GoogleSheet {

    private GoogleSheet() {}

    static void show(Activity activity, String clientId, String nonce, PluginCall call) {
        GetCredentialRequest request = new GetCredentialRequest.Builder()
            .addCredentialOption(new GetSignInWithGoogleOption.Builder(clientId).setNonce(nonce).build())
            .build();
        CredentialManager.create(activity).getCredentialAsync(
            activity,
            request,
            new CancellationSignal(),
            ContextCompat.getMainExecutor(activity),
            new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                @Override
                public void onResult(GetCredentialResponse response) {
                    answer(response.getCredential(), call);
                }

                @Override
                public void onError(GetCredentialException error) {
                    call.reject(String.valueOf(error.getMessage()), codeOf(error), error);
                }
            }
        );
    }

    private static void answer(Credential credential, PluginCall call) {
        if (
            !(credential instanceof CustomCredential) ||
            !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())
        ) {
            call.reject("Google gave another credential: " + credential.getType());
            return;
        }
        JSObject answer = new JSObject();
        try {
            answer.put("idToken", GoogleIdTokenCredential.createFrom(credential.getData()).getIdToken());
        } catch (RuntimeException e) {
            call.reject("Google's credential could not be read", e);
            return;
        }
        call.resolve(answer);
    }

    /**
     * No Google services, or no account and no way to add one: the browser is
     * left.
     */
    private static String codeOf(GetCredentialException error) {
        if (error instanceof GetCredentialCancellationException) {
            return "CANCELLED";
        }
        if (
            error instanceof GetCredentialProviderConfigurationException ||
            error instanceof GetCredentialUnsupportedException ||
            error instanceof NoCredentialException
        ) {
            return "UNAVAILABLE";
        }
        return null;
    }
}
