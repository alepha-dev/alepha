# Test Accounts

A test account signs in with no password. Its name, e-mail and role come from the environment: for browser tests, local work, and a demo copy people try the app on.

## Turning it on

```typescript check
import { $realm } from "alepha/api/users";

class AuthService {
  realm = $realm({
    features: { testAccounts: true },
  });
}
```

The flag alone opens nothing. Without it, the app has no such route and reads neither variable below.

## On your machine

`TEST_ACCOUNTS` lists the accounts. The sign-in page of `@alepha/ui` then shows **Use a test account**, and picking one signs in.

```bash
SERVER_HOST=127.0.0.1
TEST_ACCOUNTS='[{"id":"ada","name":"Ada Lovelace","role":"admin"},{"id":"bob"}]'
```

| Field        | Description                                                           |
| ------------ | --------------------------------------------------------------------- |
| `id`         | What finds the account again. The only required field                 |
| `name`       | Its full name. Defaults to the id                                     |
| `title`      | One line under the name in the picker                                 |
| `email`      | Defaults to `<id>@test-accounts.invalid`, which receives no mail      |
| `role`       | Its one role. Defaults to the realm's default roles                   |
| `realm`      | The realm it signs into, for an app with several. Each needs the flag |
| `attributes` | Free text values for [your own setup](#your-own-setup)                |

⚠️ **Anyone who reaches the sign-in page gets in**, so the app refuses to start unless `SERVER_HOST` is a loopback address. A request a proxy forwarded, or sent to a public name, is offered nothing.

In browser tests, [`alepha e2e`](/docs/guides-testing-e2e-tests) sets both variables for you.

## On a deployed copy

`TEST_ACCOUNTS_KEY` (32 characters at least) lets a deployed copy accept signed links. Its sign-in page shows nothing. Whatever holds the key makes the links, and names the account in each:

```typescript check
import { $inject } from "alepha";
import { TestAccountTicketCodec } from "alepha/api/users";

class DemoLinks {
  codec = $inject(TestAccountTicketCodec);

  async link(copyUrl: string, key: string) {
    const { token } = await this.codec.create(
      { id: "ada", name: "Ada Lovelace", role: "admin" },
      key,
      { redirect: "/orders" },
    );
    return `${copyUrl}/_auth/test-account?ticket=${encodeURIComponent(token)}`;
  }
}
```

A link works once, within a minute. It also passes the [site gate](/docs/guides-security-authentication#site-gate) of the copy. Give every copy a key of its own, and never set one on a server with real users: the key signs in as anyone it names, with any role.

Spent links are remembered in the app's cache. On several servers, use a cache they share, such as Redis, or a link works once on each.

## The user behind it

The first sign-in creates a user with no password. The next ones find it by its `id` and restore its e-mail, name and role, so a test that changed them starts clean.

A test account never signs into an existing user: an e-mail someone else already has is refused.

Each sign-in is written to the [audit log](/docs/guides-security-audit-log).

## Your own setup

What your app needs beyond a user (a team, a second role) goes in the `testAccount:signIn:before` hook. It runs on every sign-in, before the session opens, and throwing refuses the sign-in.

```typescript check
import { $hook } from "alepha";

class TestTeams {
  onTestAccount = $hook({
    on: "testAccount:signIn:before",
    handler: async ({ user, account }) => {
      if (account.attributes?.team) {
        await this.join(user.id, account.attributes.team);
      }
    },
  });

  protected async join(userId: string, team: string) {
    // ...
  }
}
```

To forbid test accounts in one of your app's own profiles, refuse to start when `TestAccountService.enabled` says the environment turns them on:

```typescript check
import { $hook, $inject, AlephaError } from "alepha";
import { TestAccountService } from "alepha/api/users";

class HardenedProfile {
  protected readonly testAccounts = $inject(TestAccountService);

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      if (this.testAccounts.enabled) {
        throw new AlephaError("No test account in the hardened profile");
      }
    },
  });
}
```
