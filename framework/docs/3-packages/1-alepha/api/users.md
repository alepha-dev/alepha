# Alepha - Api Users

## Installation

Part of the `alepha` package. Import from `alepha/api/users`.

```bash
npm install alepha
```

## Overview

Complete user management with support for separate user realms.

**Features:**

- User registration, login, and profile management
- Password reset workflows
- Email verification
- Session management with multiple devices
- Identity management (social logins, SSO)
- Multi-realm user separation
- Credential management
- Entities: `users`, `identities`, `sessions`

## API Reference

### Primitives

- [`$realm`](/docs/reference-primitives-$realm) - Already configured realm for user management.

### Environment Variables

Environment variables used to configure this module. These can be set in your `.env` file or through your deployment configuration.

| Variable            | Type | Default | Description                                                                                                                                         |
| ------------------- | ---- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SERVER_HOST`       | text | -       | The address the server binds.                                                                                                                       |
| `TEST_ACCOUNTS`     | text | -       | Accounts the sign-in page offers with no password, as a JSON list: [{"id":"ada","role":"admin"}]. Only on a server bound to a loopback SERVER_HOST. |
| `TEST_ACCOUNTS_KEY` | text | -       | What the links that sign a test account in are signed with, at least 32 characters. Whoever holds it signs in as anyone it names.                   |
