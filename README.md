# Outreachly (web)

WhatsApp and email outreach for Nigerian startups and small businesses. This is the first working slice of the web conversion described in the Outreachly PRD.

## Run it

Needs Node 22.13 or newer. There is nothing to install.

```
npm start                 # http://localhost:3000
npm test                  # 21 tests
npm run tokens            # rebuild public/tokens.css from tools/tokens.json (design system export)
```

Useful settings (environment variables):

| Variable | Purpose |
|---|---|
| `ADMIN_EMAILS` | Comma-separated admin emails loaded on start, for example `ayobola.adedayo@gmail.com,other@company.com`. Default `ayobola.adedayo@gmail.com`. Admins then add, edit and remove emails in the Admin console. |
| `GOOGLE_CLIENT_ID` | OAuth Client ID from Google Cloud Console (Credentials > Create Credentials > OAuth client ID > Web application). Verifies sign-in tokens and shows the "Continue with Google" button. No Firebase project needed. |
| `NODE_ENV=production` | Turns off the dev sign-in completely. |
| `APP_SECRET` | Signs session tokens. Set a long random value in production. |
| `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID` | Official WhatsApp Cloud API credentials. Without them, sends are simulated. |
| `WA_VERIFY_TOKEN`, `WA_APP_SECRET` | WhatsApp webhook verification and signature checking. |
| `NGN_PER_USD` | Dollar to naira rate used for WhatsApp cost estimates. Default 1373. |
| `BASE_URL` | Public address, used for email unsubscribe links. |
| `DB_FILE` | SQLite file. Default `outreachly.db`. |

## Roles

- **Customer**: anyone who signs in with an email that is not on the whitelist. Sees Dashboard, WhatsApp broadcasts, Email campaigns and Contacts, and only their own data.
- **Administrator**: an email on the whitelist, signing in with Google. Also sees the Admin console: platform totals, a customers list, and add, edit and remove for administrators. The last administrator cannot be removed. Role is checked on every request, so removing an admin takes effect at once.

## What works now

- Contacts with a consent record. Imports require a consent confirmation. Opt-outs are honoured by WhatsApp "STOP" replies and by an unsubscribe link in every email.
- WhatsApp and email campaigns: draft, audience preview with estimated cost and time, two-step launch, pause and resume.
- Drip sending engine with low limits (10 on day one, rising to 20 in the first week, then 50 a day), 60 to 180 second gaps, 5-message batches with 15 to 30 minute breaks, 8am to 6pm Lagos time, one campaign message per contact per week, and automatic pause when more than 5% of sends fail. Hard ceilings are enforced in code (`server/limits.js`).
- Official WhatsApp Cloud API adapter, signed webhook handling and delivery receipts.
- Design system tokens, light and dark themes, keyboard focus states, responsive layout with a drawer on phones.

## Not done yet

- **Email sending.** Emails are simulated until an SMTP or email API transport is added (`server/providers.js`).
- **Google sign-in in a real browser.** The server-side token check is tested with generated keys. The sign-in button needs your real `GOOGLE_CLIENT_ID` and has not been run against Google.
- **Auto-reply, analytics charts, templates, scheduling, settings screen, payments.**
- **Stack.** This slice uses Node's built-in server and SQLite so it could be built and tested without installing packages. The PRD stack (React, Vite, Express, PostgreSQL, Firebase Admin) is the target. The API contract, schema and tests carry over.
- **WhatsApp opt-outs** from the webhook apply to every customer's matching contact, because one platform number is assumed. Per-customer numbers (Embedded Signup) are the next step.

## Plans and pricing

Plans (Free, Starter, Pro or whatever you define) live in the database, in naira, and are edited in Admin console > Plans and pricing. Active plans appear on the landing page; if none are active the pricing section is hidden. Prices are placeholders until approved.

## Google sign-in

Set `GOOGLE_CLIENT_ID` to an OAuth Client ID from Google Cloud Console: console.cloud.google.com > APIs & Services > Credentials > Create Credentials > OAuth client ID > Web application. Under "Authorized JavaScript origins" add your deployed URL (e.g. `https://outreachly.bonto.page`); no redirect URI is needed. No Firebase project, app registration or config object is required at all. The sign-in page then shows the real "Continue with Google" button. Anyone whose Google email is in the admin list sees the admin console; everyone else is a customer. Set `NODE_ENV=production` to switch off the test sign-in.

## WhatsApp tools

Groups (put contacts in groups, send a broadcast to one group) and Auto-reply (keyword rules answered when a customer replies, delivered through the Meta webhook) are under WhatsApp in the sidebar.

## Access keys and email

Admins generate access keys in Admin console > Access keys, for one customer email or in bulk, and each key is emailed to the customer. The customer enters it under Settings > Redeem an access key to start the plan for the chosen number of days. Keys work once, are stored only as hashes (the full key is shown once when generated), and a key issued to an email address only works for that address.

Email sending uses SMTP. Set `SMTP_HOST`, `SMTP_PORT` (587 or 465), `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM`. Without them, emails are simulated and the key is still shown on screen when generated.

Keys are per channel: each key gives WhatsApp access, Email access, or both, for the chosen number of days, and redeeming extends only the channels on the key. Set `REQUIRE_KEYS=1` to stop customers without active access from launching campaigns on that channel (admins are exempt). It is off by default.

## Email module
Templates with a block editor, SMTP servers with rotation and limits, scheduled campaigns, open and click tracking, bounces and suppression, DNS-based verification, SPF/DKIM/DMARC checks, A/B subject tests and simple analytics. Admins set limits, plan caps and Outreachly managed sending (with an enterprise discount) from the Admin console. Set CREDENTIAL_KEY in production to encrypt SMTP passwords with your own key.
