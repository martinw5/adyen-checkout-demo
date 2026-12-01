# System architecture

This project demonstrates an Adyen Web Drop-in integration using the Sessions flow.

The browser displays checkout and payment feedback. The backend creates payment
sessions, verifies incoming webhooks and stores them. A separate worker processes
stored events and updates orders.

## Architecture overview

**Diagram scope:** This diagram shows the current local TEST deployment.
Production considerations are described later in this document.

```mermaid
flowchart LR
    Browser["Browser<br/>Adyen Web Drop-in"]
    Adyen["Adyen TEST APIs"]
    Tunnel["ngrok<br/>Local demo HTTPS tunnel"]

    subgraph Local["Local demo application"]
        Vite["Vite<br/>Development server and API proxy<br/>localhost:8080"]

        subgraph Backend["Local backend"]
            API["Express API<br/>127.0.0.1:3001"]
            Database[("SQLite<br/>Local database<br/>orders + webhook_events")]
            Worker["Separate polling worker<br/>Local Node.js process"]
        end
    end

    Browser <-->|"Frontend and API requests"| Vite
    Vite <-->|"/api development proxy"| API

    API <-->|"Create payment session"| Adyen
    Browser <-->|"Payment flow and browser result"| Adyen

    Adyen -->|"Signed webhook"| Tunnel
    Tunnel -->|"POST /api/webhooks/adyen"| API
    API -->|"Save order or verified event"| Database

    Database -->|"Pending or due failed event"| Worker
    Worker -->|"Commit order update and<br/>event completion together"| Database
```

## Component responsibilities

| Component | Responsibility |
| --- | --- |
| Browser | Requests a session, mounts Drop-in and displays Adyen's result code. |
| Vite | Serves the frontend on port 8080 and proxies `/api` requests to Express during development. |
| Express | Creates payment sessions and receives webhook notifications on port 3001. |
| Adyen Web | Provides the payment UI and handles the browser-side payment flow. |
| Adyen API library | Makes authenticated server-side requests and verifies webhook HMAC signatures. |
| ngrok | Provides the public HTTPS endpoint used for local webhook delivery. |
| SQLite | Stores orders, webhook events and processing/retry information. |
| Webhook worker | Processes eligible stored events and updates matching orders. |

## Payment and webhook sequence

This diagram illustrates session creation, browser feedback and processing
of an AUTHORISATION notification.

```mermaid
sequenceDiagram
    participant Browser as Browser / Drop-in
    participant API as Express backend
    participant DB as SQLite
    participant Adyen as Adyen TEST
    participant Worker as Webhook worker

    Browser->>API: POST /api/sessions through Vite
    API->>DB: Save order as AwaitingPayment
    DB-->>API: Order saved

    API->>Adyen: POST /sessions using API key and idempotency key
    Adyen-->>API: Session response
    API-->>Browser: HTTP 201 with session data and reference

    Browser->>Browser: Initialise and mount Drop-in
    Browser->>Adyen: Drop-in handles payment

    par Browser feedback
        Adyen-->>Browser: Payment resultCode
        Browser->>Browser: Display result to shopper
    and Webhook delivery
        Adyen->>API: POST /api/webhooks/adyen through ngrok
        API->>API: Verify all HMAC signatures and merchant accounts
        API->>DB: Store new or newer events transactionally
        DB-->>API: Storage committed

        par Delivery acknowledgement
            API-->>Adyen: HTTP 202 through ngrok
        and Independent background processing
            Worker->>DB: Begin transaction and select eligible event
            DB-->>Worker: Committed AUTHORISATION event
            Worker->>Worker: Validate order, payment details and event time
            Worker->>DB: Update order and mark event processed
            Worker->>DB: Commit transaction
            DB-->>Worker: Changes committed
        end
    end
```

### Important distinctions

- Browser feedback and webhook delivery can arrive in either order.
- HTTP `202` confirms delivery acceptance, not completion of order processing.
- The worker polls stored events independently; the webhook route does not
  directly invoke it.
- The order update and event completion are committed together.
- The webhook's `merchantReference` matches the local order reference.

## Payment session creation

1. The browser sends `POST /api/sessions`.
2. Vite forwards the request to Express.
3. Express generates a unique order reference and an idempotency key.
4. Express saves an order with status `AwaitingPayment`.
5. Express requests an Adyen session using the server-side API library.
6. Express returns the session response to the browser.
7. The browser initialises AdyenCheckout and mounts Drop-in.

The backend defines the test amount: AUD 1.00, represented as `100` minor units.

A failed session request can leave the previously created order in
`AwaitingPayment`. The demo does not currently reconcile or expire those orders.

The frontend's **New test** button reloads the page, intentionally creating a
new order and session. Earlier orders remain stored and can still receive
webhook updates.

## Payment results and order updates

Drop-in returns a browser result through `onPaymentCompleted` or `onPaymentFailed`.

The frontend displays the actual `resultCode`, such as `Authorised`, `Refused`,
`Cancelled` or `Received`.

The browser result provides shopper feedback. Saved order status is updated
by the backend worker using verified webhook data.

A browser result and the local order status describe different parts of the
flow. For example, a browser result of `Refused` can correspond to a local
order status of `AuthorisationFailed` after its webhook is processed.

`Received` is an intermediate browser result, not confirmation of authorisation.

## Webhook reception

The webhook endpoint is:

`POST /api/webhooks/adyen`

The receiver:

1. Checks that a non-empty notification array is present.
2. Verifies every notification item's HMAC signature and merchant account
   before storing any notification items.
3. Stores each verified event through `saveWebhookEvent()`.
4. Returns HTTP `202` after successful storage or duplicate handling.

Storage is transactional per event.

Invalid signatures return HTTP `401`. Merchant-account mismatches return
HTTP `403`.

If event storage fails, the endpoint returns HTTP `500`, allowing Adyen's
delivery retry mechanism to retry the notification.

The receiver and worker run independently. Acknowledgement confirms delivery;
it does not mean business processing has completed.

## Stored webhook events

The `webhook_events` table retains the latest event version for each combination of:

- Merchant account
- PSP reference
- Event code

Exact duplicates and older versions leave the stored event unchanged.

A newer version replaces the saved payload, becomes `pending`, and resets
its processing attempt count and retry information.

Notifications with the same identity and event timestamp but conflicting
payment facts fail the storage check. The receiver returns HTTP `500`.

This table is an event-processing store, rather than a complete history of
every HTTP webhook delivery.

## Background processing

The worker runs in a separate Node.js process.

It processes eligible events in batches and waits one second between batches.

An event is eligible when it has fewer than five recorded attempts **and** is either:

- `pending`; or
- `failed` with its retry time due.

For an `AUTHORISATION` event, the worker checks:

- A matching local order exists.
- The amount and currency match the order.
- The success value is valid.
- The payment reference matches this demo's order/payment relationship.
- The event is newer than the authorisation already applied to the order.

When processing succeeds, the order update, applied event timestamp and event
completion marker are committed in one SQLite transaction.

Unsupported event types and already-applied older/equal authorisations are
marked `ignored`.

## Worker decisions and retries

The diagram below describes processing of one selected event.

```mermaid
flowchart TD
    Start["Begin transaction<br/>Select an eligible event"]
    Found{"Event available?"}
    Empty["Commit empty transaction<br/>Return to polling loop"]

    Type{"AUTHORISATION event?"}
    Validate{"Order and payment checks pass?"}
    Newer{"New or newer authorisation?"}

    Ignored["Mark ignored<br/>Increment attempt count<br/>Commit"]
    Update["Update order and applied timestamp<br/>Mark processed<br/>Increment attempt count"]
    Commit["Commit changes together"]

    Rollback["Roll back partial changes<br/>Calculate current attempt number"]
    Budget{"Current attempt below 5?"}
    Scheduled["Record failed status and error<br/>Increment attempt count<br/>Save next retry time"]
    Exhausted["Record failed status and error<br/>Increment attempt count<br/>Clear retry time<br/>Manual review"]

    Start --> Found
    Found -->|"No"| Empty
    Found -->|"Yes"| Type

    Type -->|"No"| Ignored
    Type -->|"Yes"| Validate

    Validate -->|"No"| Rollback
    Validate -->|"Yes"| Newer

    Newer -->|"No"| Ignored
    Newer -->|"Yes"| Update

    Update --> Commit
    Update -->|"Processing error"| Rollback
    Commit -->|"Database error"| Rollback
    Ignored -->|"Database error"| Rollback

    Rollback --> Budget
    Budget -->|"Yes"| Scheduled
    Budget -->|"No"| Exhausted

    Scheduled -.->|"Eligible after retry delay"| Start
```

Failure recording is conditional on the stored event version and previous
attempt count still matching the selected event. This prevents a stale
failure update from overwriting newer processing information.

Worker-level errors, including errors before event selection or errors that
prevent failure information being saved, are reported by the worker loop.
Attempt counts reflect successfully recorded processing outcomes.

## Order status mapping

These are application-defined order statuses.

| Condition | Stored order status |
| --- | --- |
| Order created | `AwaitingPayment` |
| AUTHORISATION with `success: "true"` | `Authorised` |
| AUTHORISATION with `success: "false"` | `AuthorisationFailed` |

This demo processes authorisation outcomes. Capture, refund and settlement
handling are outside its current scope.

## Processing failures and retries

If event processing fails:

1. Partial transactional changes are rolled back.
2. Failure details, the attempt count and the next retry time are recorded
   separately from the rolled-back transaction.
3. Another attempt becomes eligible when its retry time arrives, provided
   the recorded attempt limit has not been reached.

| Recorded failed attempt | Delay before another attempt |
| --- | --- |
| 1 | 2 seconds |
| 2 | 4 seconds |
| 3 | 8 seconds |
| 4 | 16 seconds |
| 5 | No further automatic retry |

These delays are the earliest retry times; actual execution also depends on
the worker's polling cycle.

The limit is five recorded attempts per stored event version. Exhausted events
remain `failed` for manual review. A newer event version starts a fresh budget.

### Two separate retry mechanisms

**Adyen delivery retries** concern notifications that were not successfully
accepted by the webhook endpoint.

**Application processing retries** concern stored events that the worker
could not successfully process.

The five-attempt limit and 2/4/8/16-second delays are settings chosen for this
application. They are not Adyen's webhook delivery retry schedule.

Processing retries operate on saved webhook data. They do not submit another payment.

## Security boundaries

- The API key and HMAC key remain in backend environment variables.
- The frontend uses Adyen's public client key.
- This backend does not receive raw card numbers.
- Incoming webhook signatures and merchant accounts are verified before storage.
- The backend controls the payment amount and currency.
- ngrok provides HTTPS for delivery to the local webhook endpoint.

## Source files

| File | Purpose |
| --- | --- |
| `index.html` | Page structure and test instructions. |
| `src/main.js` | Session request, Drop-in initialisation and result display. |
| `src/style.css` | Styling for the surrounding checkout page. |
| `backend/server.js` | Express routes and server startup. |
| `backend/database.js` | SQLite connection, WAL configuration and schema. |
| `backend/orders.js` | Order insertion and authorisation updates. |
| `backend/webhook-events.js` | Event storage, duplicate handling and version checks. |
| `backend/webhook-processor.js` | Transactional processing and retry scheduling. |
| `backend/process-webhooks.js` | Continuous worker loop and graceful shutdown. |

## Demo scope and production considerations

The table below lists production considerations beyond this demo’s scope

| Current demo choice or limitation | Reason for this scope | Production consideration |
| --- | --- | --- |
| Vite development server and localhost URLs | Fast local development and demonstration. | Build and deploy frontend assets with appropriate HTTPS, routing, origins and return URLs. |
| ngrok forwards webhooks to a laptop | Allows Adyen to reach the local backend. | Provide a stable HTTPS deployment with appropriate access controls and monitoring. |
| Local SQLite database with WAL | Durable storage and convenient inspection without a separate database service. | Assess concurrency, availability, backup and recovery requirements when selecting the database setup. |
| Locally launched polling worker | Demonstrates separate processing with minimal infrastructure. | Add supervision, metrics, alerts and operational handling of exhausted events; evaluate queue infrastructure if requirements justify it. |
| Fixed AU/AUD configuration, AUD 1.00 amount and card payments | Provides a repeatable test scenario. | Use trusted business-order pricing and configure countries, currencies and payment methods for the customer. |
| One payment attempt per order | Keeps each demonstration attempt easy to trace. | Model multiple attempts against an order and define state transitions. |
| New order and idempotency key for each incoming session request | Each new test creates an independent order/session. | Persist and reuse identifiers for retries of the same business action. |
| AUTHORISATION processing only | Focuses the demo on verified webhook-driven order updates. | Handle the capture, cancellation, refund and other lifecycle events required by the business. |

The demo does not currently implement production controls such as order-access
authorisation, rate limiting or operational monitoring.

Broader payment-method, authentication and redirect scenarios require their own
implementation review and validation.

## Related documentation

- [Adyen Sessions flow](https://docs.adyen.com/online-payments/build-your-integration/sessions-flow?integration=Drop-in&platform=Web)
- [Handling webhook events](https://docs.adyen.com/development-resources/webhooks/handle-webhook-events)
- [Verifying HMAC signatures](https://docs.adyen.com/development-resources/webhooks/secure-webhooks/verify-hmac-signatures)
- [AUTHORISATION webhook fields](https://docs.adyen.com/api-explorer/Webhooks/latest/post/AUTHORISATION)
- [API idempotency](https://docs.adyen.com/development-resources/api-idempotency/)
- [SQLite WAL mode](https://sqlite.org/wal.html)
- [Mermaid diagrams on GitHub](https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-formatting/creating-diagrams)