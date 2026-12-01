# Adyen checkout demo

A local payment integration demonstrating Adyen Web Drop-in with the Sessions
flow, an Express backend, verified webhooks and persistent order updates.

The demo uses Adyen's TEST environment and a fixed order total of **AUD 1.00**.

## What this demonstrates

- Creating payment sessions from a backend.
- Mounting Adyen Web Drop-in in the browser.
- Displaying the actual Adyen payment result code.
- Verifying webhook HMAC signatures and merchant accounts.
- Storing notifications before acknowledging delivery.
- Processing stored events in a separate worker.
- Updating orders and completing events transactionally.
- Handling duplicates, delayed events and processing failures.
- Starting the local stack with one command.

See [System architecture](docs/architecture.md) for diagrams, component
responsibilities and processing details.

## Technology

| Area | Technology |
| --- | --- |
| Frontend | HTML, CSS and JavaScript |
| Frontend tooling | Vite |
| Payment UI | `@adyen/adyen-web` 6.48.1 |
| Backend | Node.js and Express |
| Adyen server SDK | `@adyen/api-library` 32.3.0 |
| Database | SQLite through Node's built-in `node:sqlite` module |
| Public webhook endpoint | ngrok |
| Combined startup | concurrently |

The frontend uses vanilla JavaScript to keep the checkout flow small and easy
to inspect. Adyen Web provides the payment UI.

## Prerequisites

- Node.js 24; developed using Node.js 24.19.0.
- npm.
- An installed ngrok CLI and an ngrok account.
- Authorised Adyen TEST credentials:
  - API key with the required Checkout API permissions.
  - Merchant account with card payments enabled.
  - Public client key.
  - Permission to configure webhooks through the Management API or Customer Area.

SQLite does not require a separate database server or additional driver package.

## Installation and configuration

Run commands from the project root.

### 1. Install dependencies

```bash
npm ci
```

This installs the dependency versions recorded in `package-lock.json`.

### 2. Configure environment variables

For a new local setup, copy the supplied template:

```bash
cp -n .env.example .env
```

The `-n` option avoids overwriting an existing `.env` file.

Fill in the four variables:

```dotenv
# Backend configuration
ADYEN_API_KEY=YOUR_ADYEN_TEST_API_KEY
ADYEN_MERCHANT_ACCOUNT=YOUR_MERCHANT_ACCOUNT
ADYEN_HMAC_KEY=YOUR_WEBHOOK_HMAC_KEY

# Public frontend configuration
VITE_ADYEN_CLIENT_KEY=YOUR_ADYEN_TEST_CLIENT_KEY
```

| Variable | Purpose | Exposure |
| --- | --- | --- |
| `ADYEN_API_KEY` | Authenticates backend requests to Adyen. | Backend only; secret. |
| `ADYEN_MERCHANT_ACCOUNT` | Identifies the merchant account used for sessions and webhook checks. | Backend configuration. |
| `ADYEN_HMAC_KEY` | Verifies signatures on incoming Standard webhook notifications. | Backend only; secret. |
| `VITE_ADYEN_CLIENT_KEY` | Authenticates Adyen Web requests from the allowed frontend origin. | Public; included in the frontend bundle. |

The HMAC key belongs to the configured webhook. It is different from the
Adyen API key and the ngrok authtoken.

If configuring a new webhook, add its HMAC key after generating it in step 5.

Keep the API key on one uninterrupted line. Embedded newline characters cause
an invalid HTTP header error.

The backend loads `.env` through Node's `--env-file=.env` option.
Vite loads environment variables for the frontend separately.

Only public frontend configuration should use the `VITE_` prefix.
Never prefix the API key or HMAC key with `VITE_`.

Keep `.env` out of version control. Commit `.env.example` with empty values.

### 3. Configure frontend authentication

The frontend reads its public client key in `src/main.js`:

```js
clientKey: import.meta.env.VITE_ADYEN_CLIENT_KEY,
```

The variable name must match the entry in `.env`.

Configure this allowed origin for the Adyen client key:

```text
http://localhost:8080
```

Use that exact address when opening checkout.

The client key is public by design. Keeping it in `.env` makes the setup
configurable; it does not hide the value from the browser.

Restart Vite after changing `.env`. When using the combined startup command,
stop it with **Control + C**, then run `npm run dev:all` again.

Vite also includes the value when building the frontend, so rebuild after
changing the client key used for a build.

### 4. Configure ngrok

If ngrok has not already been authenticated:

```bash
ngrok config add-authtoken YOUR_NGROK_AUTHTOKEN
```

In `package.json`, update `dev:tunnel` to use the domain assigned to your
ngrok account:

```text
ngrok http http://127.0.0.1:3001 --url=https://YOUR-DOMAIN.ngrok-free.dev --log=stdout
```

The domain must match the URL registered for your Adyen webhook.

The tunnel forwards requests from the public HTTPS address to the local
Express backend. Keep it running while testing webhook delivery.

### 5. Configure the Adyen webhook

For an existing working setup, reuse the configured webhook and its matching
HMAC key.

For a new setup, register a **Standard** webhook using JSON communication
and this URL:

```text
https://YOUR-DOMAIN.ngrok-free.dev/api/webhooks/adyen
```

When using the Management API, use the TEST base URL:

```text
https://management-test.adyen.com/v3
```

Management API requests require an `X-API-Key` header containing credentials
with the appropriate permissions.

The configuration sequence is:

| Action | Method and path |
| --- | --- |
| Create an inactive webhook | `POST /merchants/{merchantId}/webhooks` |
| Generate its HMAC key | `POST /merchants/{merchantId}/webhooks/{webhookId}/generateHmac` |
| Send a signed test notification | `POST /merchants/{merchantId}/webhooks/{webhookId}/test` |
| Activate the webhook | `PATCH /merchants/{merchantId}/webhooks/{webhookId}` |

Example creation body:

```json
{
  "type": "standard",
  "communicationFormat": "json",
  "url": "https://YOUR-DOMAIN.ngrok-free.dev/api/webhooks/adyen",
  "active": false
}
```

Save the generated HMAC key as `ADYEN_HMAC_KEY` in `.env` before starting
the backend.

After starting the local stack as described below, send a signed test using:

```json
{
  "types": ["AUTHORISATION"]
}
```

Check the test response's delivery result and receiver response code.
The outer Management API HTTP `200` alone does not prove successful delivery.
The local receiver should return `202`.

Once verified, activate the webhook:

```json
{
  "active": true
}
```

A generated test notification may reference a sample order that does not exist
locally. Its delivery can succeed while subsequent worker processing reports
a missing order.

Use a payment through Drop-in to verify the complete order flow.

## Run the demo

Stop any separately running copies of the frontend, backend, worker or ngrok
before starting the combined command:

```bash
npm run dev:all
```

This starts:

| Process | Purpose |
| --- | --- |
| Frontend | Serves checkout at `http://localhost:8080`. |
| Backend | Runs Express at `http://127.0.0.1:3001`. |
| Worker | Processes saved webhook events. |
| Tunnel | Forwards the configured public HTTPS URL to the backend. |

SQLite opens automatically when the backend and worker start.
There is no separate database service to launch.

Wait for the startup messages before opening checkout.

Check the frontend-to-backend connection:

```bash
curl http://localhost:8080/api/health
```

Expected response:

```json
{"status":"ok"}
```

Open:

```text
http://localhost:8080/
```

Use **Control + C** to stop the combined group.

The output prefixes identify each process:

- `[frontend]`
- `[backend]`
- `[worker]`
- `[tunnel]`

## Test a payment

Use these Adyen test-card details:

| Field | Value |
| --- | --- |
| Card number | `5555 4444 3333 1111` |
| Expiry | `03/30` |
| CVC | `737` |

Change the cardholder name to select a simulated outcome:

| Cardholder name | Simulated scenario | Expected browser result code |
| --- | --- | --- |
| `APPROVED` | Successful authorisation | `Authorised` |
| `DECLINED` | General refusal | `Refused` |
| `NOT_ENOUGH_BALANCE` | Insufficient funds | `Refused` |
| `CARD_EXPIRED` | Expired card | `Refused` |
| `CVC_DECLINED` | Security-code refusal | `Refused` |
| `ERROR` | Acquirer processing error | `Error` |
| `FRAUD_CANCELLED` | Fraud-related cancellation | `Cancelled` |
| `PENDING` | Payment received; outcome not final | `Received` |

Use **New test** after a result to create a fresh order and session.

`Received` is an intermediate result, not confirmation of authorisation.
Browser feedback and webhook delivery can arrive in either order.

### Verify the complete flow

For an approved payment:

1. Enter `APPROVED` as the cardholder name.
2. Submit the test payment.
3. Confirm that the browser displays `Authorised`.
4. Note the displayed order reference.
5. Find the matching `merchantReference` in the backend's stored-webhook log.
6. Confirm that the worker logs `status: 'processed'` for that reference.
7. Inspect the matching order and confirm `payment_status = 'Authorised'`.

Repeat with a new test and cardholder name `DECLINED`.

The browser should display `Refused`. After its unsuccessful AUTHORISATION
notification is processed, the order should become `AuthorisationFailed`.

A refused payment is different from a processing failure. A refusal
notification can be successfully marked `processed`. Worker status `failed`
means the application could not process a stored notification.

Other browser outcomes depend on the notifications received. The worker
currently applies only AUTHORISATION events.

The browser result provides checkout feedback. It does not directly update
the saved order. The worker updates the order from a verified webhook.

`Authorised` represents authorisation; it does not by itself confirm capture
or settlement.

## Database inspection

The application creates `checkout.sqlite` automatically in the project root.

The backend and worker use separate connections to the same database file.
WAL mode allows readers to view committed data while a writer updates the
database. Connections use a one-second lock timeout.

You can inspect the database using DB Browser for SQLite.

### Inspect an order

Replace `YOUR_ORDER_REFERENCE` with the reference displayed in checkout:

```sql
SELECT
    reference,
    amount_value,
    currency,
    payment_status,
    psp_reference,
    authorisation_event_ms,
    updated_at
FROM orders
WHERE reference = 'YOUR_ORDER_REFERENCE';
```

### Inspect its webhook event

```sql
SELECT
    merchant_reference,
    psp_reference,
    event_code,
    processing_status,
    attempt_count,
    next_attempt_at_ms,
    last_error,
    processed_at
FROM webhook_events
WHERE merchant_reference = 'YOUR_ORDER_REFERENCE';
```

The `next_attempt_at_ms` and `authorisation_event_ms` fields contain Unix
timestamps in milliseconds.

Refresh the database view to see newly committed changes. Commit or discard
pending edits in DB Browser so they do not hold a write transaction open.

Records persist across application restarts. Starting a new test does not
delete previous orders.

### Order statuses

| Status | Meaning in this application |
| --- | --- |
| `AwaitingPayment` | The local order exists; no authorisation outcome has been applied. |
| `Authorised` | An AUTHORISATION notification with `success: "true"` was applied. |
| `AuthorisationFailed` | An AUTHORISATION notification with `success: "false"` was applied. |

These are application statuses, not a complete list of Adyen result codes.

### Webhook processing statuses

| Status | Meaning |
| --- | --- |
| `pending` | Saved and awaiting processing. |
| `processed` | Applied successfully. |
| `ignored` | Outside the supported event scope or superseded by an authorisation already applied. |
| `failed` | Processing failed; inspect the error and retry information. |

A failed event is retried when its scheduled time is reached, provided it
has fewer than five recorded attempts.

After five failed attempts, it remains `failed` with no next retry time
and requires investigation.

## Reliability validation

The following scenarios were exercised manually using an isolated temporary
database:

| Scenario | Observed behaviour |
| --- | --- |
| Missing order | Processing fails and records a retry time. |
| Repeated failure | Delays increase through 2, 4, 8 and 16 seconds; processing stops after five recorded attempts. |
| Recovery | Creating the missing order allows the next eligible attempt to process successfully. |
| Exact duplicate | No extra processing attempt or order update occurs. |
| Older notification | The older event leaves newer saved information unchanged. |
| Worker restart | A previously saved pending event is processed when the worker starts again. |

These were manual validation exercises, not an automated test suite.

The retry settings above belong to this application's processing worker.
They are separate from Adyen's webhook delivery retry mechanism.

The worker processes stored notifications; it does not resubmit payments.

The order update and successful event completion share a database
transaction. If processing fails, that transaction is rolled back before
failure and retry information is recorded.

See [System architecture](docs/architecture.md) for transaction boundaries,
event ordering, duplicate handling and retry details.

## Available commands

| Command | Purpose |
| --- | --- |
| `npm run dev:all` | Start frontend, backend, worker and ngrok together. |
| `npm run dev` | Start the Vite frontend. |
| `npm run dev:backend` | Start Express with `.env` loaded. |
| `npm run dev:worker` | Start the webhook worker. |
| `npm run dev:tunnel` | Start the configured ngrok tunnel. |
| `npm run build` | Build the frontend into `dist`. |

The frontend build does not package or start the backend, worker or tunnel.

A successful build verifies that the frontend can be bundled. It does not
verify API credentials, webhook delivery or the complete payment flow.

## Project structure

```text
.
├── index.html
├── src/
│   ├── main.js
│   ├── style.css
│   └── assets/
├── public/
├── backend/
│   ├── server.js
│   ├── process-webhooks.js
│   ├── database.js
│   ├── orders.js
│   ├── webhook-events.js
│   └── webhook-processor.js
├── docs/
│   └── architecture.md
├── .env.example
├── .gitignore
├── README.md
├── package.json
├── package-lock.json
└── vite.config.js
```

| File | Responsibility |
| --- | --- |
| `index.html` | Checkout page, result display and test instructions. |
| `src/main.js` | Session request, Drop-in initialisation and browser result handling. |
| `src/style.css` | Page styling and responsive layout. |
| `backend/server.js` | HTTP endpoints, session creation and webhook verification/storage. |
| `backend/database.js` | Database connection, WAL configuration and schema creation. |
| `backend/orders.js` | Order insertion and authorisation updates. |
| `backend/webhook-events.js` | Event storage, duplicate checks and newer-version handling. |
| `backend/webhook-processor.js` | Transactional processing and retry scheduling. |
| `backend/process-webhooks.js` | Worker loop and shutdown handling. |
| `vite.config.js` | Frontend development server and backend proxy. |

`.env` and `checkout.sqlite` are local runtime files.

## Demo scope and production considerations

This is a local TEST integration supporting a technical workshop.

| Current demo choice | Production consideration |
| --- | --- |
| Vite development server | Serve the built frontend through suitable production hosting. |
| ngrok exposes the local backend | Deploy a stable HTTPS endpoint with appropriate access controls and monitoring. |
| Fixed AUD 1.00 amount and card-only configuration | Derive trusted amounts from orders and configure countries, currencies and payment methods for the business. |
| One payment attempt per order | Model multiple payment attempts and the wider payment lifecycle. |
| A new order and idempotency key for each session request | Persist and reuse identifiers where requests represent the same business action. |
| Local SQLite database | Define backup, recovery, concurrency and deployment requirements before selecting the production database setup. |
| Locally started polling worker | Add process supervision, monitoring, alerts and operational handling for exhausted events. |
| AUTHORISATION processing | Extend the state model for required capture, cancellation, refund and other lifecycle events. |
| Demo session endpoint without shopper authentication or rate limiting | Add the access controls and abuse protection required by the application. |

A failed session-creation request can leave an order in `AwaitingPayment`.
The demo does not currently reconcile or expire those orders.

The event table stores the latest version per merchant/payment/event identity.
It is not a complete webhook delivery audit history.

A newer stored version resets its processing attempts. The five-attempt
limit applies to each stored version.

The demo has not validated a complete 3D Secure or redirect-return flow.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Connection refused | Confirm the backend is running on `127.0.0.1:3001`. |
| Checkout cannot initialise after moving the client key | Use `VITE_ADYEN_CLIENT_KEY` in `.env` and `import.meta.env.VITE_ADYEN_CLIENT_KEY` in `src/main.js`, then restart Vite. |
| Client-side authentication or origin error | Check that the client key is for TEST and allows `http://localhost:8080`. |
| Session request returns `502` | Inspect the backend log; check the TEST API key, merchant account and permissions. |
| Invalid character in `X-API-Key` | Remove embedded newline characters from the API key. |
| Webhook returns `404` | Check the exact path: `/api/webhooks/adyen`. |
| Webhook returns `503` | Configure `ADYEN_HMAC_KEY` and restart the backend. |
| Webhook returns `401` | Check that the notification is signed and the HMAC key matches this webhook configuration. |
| Webhook returns `403` | Check the notification's merchant account against the configured merchant account. |
| Webhook returns `500` | Inspect the backend storage error; the receiver could not save the notification successfully. |
| Stored event remains `pending` | Confirm the worker is running and inspect its logs. |
| Event becomes `failed` | Inspect `last_error`, `attempt_count` and `next_attempt_at_ms`. |
| Signed sample reports a missing order | Sample notifications may not match an order created by this application. |
| Database is locked | Commit/discard DB Browser edits and check for another open write transaction. |
| One combined process exits and everything stops | Inspect the first labelled error; `--kill-others` intentionally stops the remaining processes. |

For some unsuccessful test outcomes, Drop-in may show a generic error panel.
The separate result display shows the actual Adyen `resultCode`.

## Local files and credentials

Git excludes `.env`, `checkout.sqlite*`, installed dependencies and build output.
Use `.env.example` as the configuration template.

## Related documentation

- [Adyen Sessions flow](https://docs.adyen.com/online-payments/build-your-integration/sessions-flow?integration=Drop-in&platform=Web)
- [Client-side authentication](https://docs.adyen.com/development-resources/client-side-authentication)
- [Handling webhook events](https://docs.adyen.com/development-resources/webhooks/handle-webhook-events)
- [Verifying HMAC signatures](https://docs.adyen.com/development-resources/webhooks/secure-webhooks/verify-hmac-signatures)
- [API idempotency](https://docs.adyen.com/development-resources/api-idempotency/)
- [Management API: create a webhook](https://docs.adyen.com/api-explorer/Management/3/post/merchants/%28merchantId%29/webhooks)
- [Adyen test cards](https://docs.adyen.com/development-resources/test-cards-and-credentials/test-card-numbers/)
- [Testing result codes](https://docs.adyen.com/development-resources/testing/result-codes)
- [Vite environment variables](https://vite.dev/guide/env-and-mode)
- [Node.js SQLite](https://nodejs.org/api/sqlite.html)
- [SQLite WAL mode](https://sqlite.org/wal.html)
- [ngrok CLI](https://ngrok.com/docs/gateway/agent/cli)