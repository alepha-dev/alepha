# An app without Google sign-in ships none of these, and GoogleSheet is never loaded in it.
-dontwarn androidx.credentials.**
-dontwarn com.google.android.libraries.identity.googleid.**

# Credential Manager finds its Google Play services provider by name.
-if class androidx.credentials.CredentialManager
-keep class androidx.credentials.playservices.** { *; }
