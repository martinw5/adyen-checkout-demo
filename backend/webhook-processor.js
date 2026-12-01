import { database } from './database.js';

import { updateOrderFromAuthorisation } from './orders.js';


// Allow five total processing attempts, including the first attempt.
const MAX_WEBHOOK_ATTEMPTS = 5;

// Start with a two-second delay between processing attempts.
const WEBHOOK_RETRY_BASE_MS = 2000;

const nextReadyWebhook = database.prepare(`
    SELECT * FROM webhook_events
    WHERE attempt_count < ?
      AND (
        processing_status = 'pending'
            OR (
            processing_status = 'failed'
                AND COALESCE(next_attempt_at_ms, 0) <= ?
            )
        )
    ORDER BY event_date_ms, id
        LIMIT 1
`);

const findOrderForWebhook = database.prepare(`
    SELECT * FROM orders WHERE reference = ?
`);

const setOrderEventTime = database.prepare(`
    UPDATE orders
    SET authorisation_event_ms = ?
    WHERE reference = ?
`);

const finishWebhookEvent = database.prepare(`
    UPDATE webhook_events
    SET processing_status = ?,
        last_error = ?,
        attempt_count = attempt_count + 1,
        next_attempt_at_ms = NULL,
        processed_at = CURRENT_TIMESTAMP
    WHERE id = ?
`);

const failWebhookEvent = database.prepare(`
    UPDATE webhook_events
    SET processing_status = 'failed',
        last_error = ?,
        attempt_count = attempt_count + 1,
        processed_at = NULL,
        next_attempt_at_ms = ?
    WHERE id = ?
      AND event_date_ms = ?
      AND attempt_count = ?
      AND processing_status IN ('pending', 'failed')
`);

export function processNextWebhookEvent() {
    let event;

    try {
        // Keep the order update and event completion in one transaction.
        database.exec('BEGIN IMMEDIATE');

        event = nextReadyWebhook.get(
            MAX_WEBHOOK_ATTEMPTS,
            Date.now()
        );

        if (!event) {
            database.exec('COMMIT');
            return null;
        }

        let status = 'ignored';
        let note = 'Event type is outside this authorisation demo.';

        if (event.event_code === 'AUTHORISATION') {
            const item = JSON.parse(event.payload_json);

            const order = findOrderForWebhook.get(
                event.merchant_reference
            );

            if (!order) {
                throw new Error(
                    'Matching local order is not available.'
                );
            }

            // Confirm the payment matches the saved order.
            if (
                item.amount?.value !== order.amount_value ||
                item.amount?.currency !== order.currency
            ) {
                throw new Error(
                    'Webhook amount or currency does not match order.'
                );
            }

            if (
                item.success !== 'true' &&
                item.success !== 'false'
            ) {
                throw new Error(
                    'Unexpected authorisation success value.'
                );
            }

            // This demo associates one payment reference with each order.
            if (
                order.psp_reference !== null &&
                order.psp_reference !== item.pspReference
            ) {
                throw new Error(
                    'A different payment attempt for this order needs review.'
                );
            }

            // Compare event times, not notification arrival times.
            const isOlderOrEqual =
                order.authorisation_event_ms !== null &&
                event.event_date_ms <= order.authorisation_event_ms;

            if (isOlderOrEqual) {
                note =
                    'An equal or newer authorisation is already applied.';
            } else {
                const changes = updateOrderFromAuthorisation(item);

                if (changes !== 1) {
                    throw new Error(
                        'Expected to update exactly one order.'
                    );
                }

                setOrderEventTime.run(
                    event.event_date_ms,
                    order.reference
                );

                status = 'processed';
                note = null;
            }
        }

        // Commit this marker together with any order changes.
        finishWebhookEvent.run(status, note, event.id);

        database.exec('COMMIT');

        return {
            id: event.id,
            status,
            reference: event.merchant_reference,
            note,
        };
    } catch (error) {
        // Undo any partial order changes.
        if (database.isTransaction) {
            database.exec('ROLLBACK');
        }

        // Errors before selecting an event belong to the runner.
        if (!event) {
            throw error;
        }

        // Include the processing attempt that just failed.
        const attempt = event.attempt_count + 1;

        // Schedule another attempt only if the limit is not reached.
        const retryAt =
            attempt < MAX_WEBHOOK_ATTEMPTS
                ? Date.now() +
                WEBHOOK_RETRY_BASE_MS * 2 ** (attempt - 1)
                : null;

        // Save failure information after rolling back the transaction.
        const recorded = failWebhookEvent.run(
            error.message,
            retryAt,
            event.id,
            event.event_date_ms,
            event.attempt_count
        );

        return {
            id: event.id,
            status: 'failed',
            reference: event.merchant_reference,
            error: error.message,
            attempt,
            nextAttemptAt:
                retryAt === null
                    ? null
                    : new Date(retryAt).toISOString(),
            failureRecorded: recorded.changes === 1,
        };
    }
}