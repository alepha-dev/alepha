# Alepha @alepha/smtp

SMTP email provider for Alepha framework, on Nodemailer.

## Installation

Part of the Alepha framework, published on its own:

```bash
npm install @alepha/smtp
```

## Module

SMTP for `alepha/email`, on Nodemailer.

Registering it makes `NodemailerEmailProvider` the app's email
provider, configured by `EMAIL_HOST` and the other `EMAIL_*` variables.

It does not run on Cloudflare Workers, which have no `node:net`: send
through `AlephaEmailCloudflare` from `alepha/email/cloudflare` there.

## API Reference

### Providers

- [`NodemailerEmailProvider`](https://alepha.dev/docs/reference-providers-nodemaileremailprovider) - Email provider using Nodemailer for SMTP transport.

### Environment Variables

Environment variables used to configure this package.

| Variable       | Type    | Default | Description                  |
| -------------- | ------- | ------- | ---------------------------- |
| `EMAIL_FROM`   | text    | -       | Default from email address   |
| `EMAIL_HOST`   | text    | -       | SMTP server host             |
| `EMAIL_PASS`   | text    | -       | SMTP authentication password |
| `EMAIL_PORT`   | number  | 587     | SMTP server port             |
| `EMAIL_SECURE` | boolean | false   | Use secure connection (TLS)  |
| `EMAIL_USER`   | text    | -       | SMTP authentication username |
