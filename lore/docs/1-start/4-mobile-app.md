# The mobile app

Lore has an app for iOS and Android. It is the same Lore, page for page, with
what a phone adds: a bar of tabs within a thumb's reach, notifications on the
lock screen, the back button and the phone's own browser to sign in.

The app is not on the App Store or Google Play yet: this page also says how to
[build it](#build-it-yourself), for your own instance or for ours.

## Signing in

**Sign in** opens Lore's own sign-in page in your phone's browser, so your
password manager, a passkey or your provider's account work as they do
everywhere else. Lore then asks whether the app may sign in as you; **Allow**
brings you back to the app, signed in.

The app never sees your password. It holds the session in the phone's secure
storage, and signing out ends it.

## Getting around

Inside a project, the bar at the bottom holds:

- **Quests** and **Chat**, with its unread count, when the project has them;
- **+**, the same menu as the header's on the website;
- **Jobs**, with how many are running, when you can see them;
- **Menu**, the sidebar, with everything else.

The project's icon, at the top left, opens the list of your projects: tap one to
go to it.

The bar leaves while you type and comes back after. On Android, the back button
closes what is open on top of the page first, then goes back, then leaves the
app.

The first time you write to a bot, the app asks whether your messages may go to
the AI service that answers it, and says which companies those are. It asks once
for your account; until you allow it, nothing you write reaches a bot from the
app.

A file opens the phone's share sheet, where you save it or open it in another
app. A link you copy is the public one, for anybody with a browser.

## Notifications

Your mentions and direct messages, in every project, reach your phone once you
are signed in on the app, which asks for your permission then. To get anything
else there, or to stop these, choose **Push** on a subscription, as
described in [Notifications](/lore/docs/project-notifications). A tap on a
notification opens what it is about.

On an iPhone or an iPad, the app's icon shows how many notifications you have
not read, in every project. The number follows what you read in the app; after
reading on another device, it is right again at the next notification or once
you open the app. Android shows a dot instead.

## Build it yourself

The app lives in Lore's repository, in `lore/apps/lore`: `ios` and `android`
are the two native projects, and the pages inside are the website's own build.
You need the repository's own setup, Xcode for iOS and Android Studio for
Android.

```bash
cd lore/apps/lore
LORE_MOBILE_API_URL=https://lore.example.app yarn alepha capacitor sync
```

`LORE_MOBILE_API_URL` is the instance the app talks to; without it, it is
`https://lore.alepha.app`. The command builds the pages and puts them in both
projects. Then open the project, and run the app from there on a simulator or
on a phone plugged in:

```bash
yarn alepha capacitor open ios
yarn alepha capacitor open android
```

To run it on an iPhone, set `LORE_MOBILE_IOS_TEAM_ID` to your own Apple
developer team too, and use an app identifier of your own.

An instance answers the app from the release this page came with: there is
nothing to turn on. It must be served over **https**, with a certificate the
phone trusts.

### Notifications on your own build

Push notifications go through Firebase Cloud Messaging, with a Firebase project
of your own. Without one the app works, and offers no notification.

1. In the Firebase console, add an iOS and an Android app with the app's
   identifier, `app.alepha.lore` or your own.
2. Put `google-services.json` in `android/app` and `GoogleService-Info.plist`
   in `ios/App/App`. Git ignores both.
3. For iOS, give Firebase an APNs key from your Apple developer account.
4. On the instance, set `FCM_SERVICE_ACCOUNT_JSON` to the JSON of a service
   account of that Firebase project.
5. Run `yarn alepha capacitor sync` again.

### Sign-in sheets on your own build

The app signs in through the phone's browser. With accounts of your own at
Apple and Google, it can offer their sheets as well, without leaving the app.
Android has Google's only.

- **Apple**: turn on **Sign in with Apple** for the app's identifier in your
  Apple developer account, and group your Services ID with it, or the same
  person gets two accounts. Set `APPLE_NATIVE_CLIENT_IDS` to that identifier on
  the instance, and `LORE_MOBILE_APPLE_SIGN_IN=true` when you build.
- **Google**: in the Google Cloud project of your `GOOGLE_CLIENT_ID`, create an
  OAuth client of type **iOS** for the app's identifier, and one of type
  **Android** with the SHA-1 of the key that signs your build. Set
  `GOOGLE_NATIVE_CLIENT_IDS` to the iOS client's ID on the instance. When you
  build, set `LORE_MOBILE_GOOGLE_IOS_CLIENT_ID` to the same ID, and
  `LORE_MOBILE_GOOGLE_WEB_CLIENT_ID` to the instance's `GOOGLE_CLIENT_ID`.

Then run `yarn alepha capacitor sync` again and build the app.

### Live updates on your own build

An app already on a phone can take a new version of its pages from your
instance, without a new build. It downloads in the background and shows the
next time the app opens. A new icon, a new plugin or anything else in `ios` or
`android` still needs a build.

1. Generate a key pair. The app holds the public key and refuses an update
   signed with another one:

   ```bash
   mkdir -p .ota
   openssl genrsa -out .ota/signing-key.pem 2048
   openssl rsa -in .ota/signing-key.pem -RSAPublicKey_out -out my-ota-public.pem
   ```

   Git ignores `.ota`. Keep the private key: without it, no phone takes another
   update until it gets a new build.

2. Set `LORE_MOBILE_OTA_PUBLIC_KEY=my-ota-public.pem` for every `capacitor`
   command, then build the app with `yarn alepha capacitor build ios` or
   `android`, which records the build that updates are made for.
3. On the instance, set `OTA_DOWNLOAD_SECRET` to a long random value.
4. In the admin, open **Live updates**, add the app with its public key, and
   list on it an API key of an administrator's account.

Then publish:

```bash
OTA_SIGNING_KEY=.ota/signing-key.pem OTA_API_KEY=<key> \
  yarn alepha capacitor release ios --channel production
```

One phone in ten takes the update at first. Raise the share, go back to an
older update or stop one from **Live updates**. An update that does not start
is undone by the phone itself.

## Next

- [Notifications](/lore/docs/project-notifications): choose what reaches your
  phone.
- [Self-hosting](/lore/docs/start-self-hosting): run your own instance.
