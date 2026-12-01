import { database } from './database.js';


const findWebhookEvent = database.prepare(`
    SELECT event_date_ms, payload_json
    FROM webhook_events
    WHERE merchant_account = ?
      AND psp_reference = ?
      AND event_code = ?
`);

const upsertWebhookEvent = database.prepare(`
    INSERT INTO webhook_events (
        merchant_account,
        psp_reference,
        merchant_reference,
        event_code,
        event_date_ms,
        payload_json
    )
    VALUES (?, ?, ?, ?, ?, ?)

    ON CONFLICT (
        merchant_account,
        psp_reference,
        event_code
    )
    DO UPDATE SET
        merchant_reference = excluded.merchant_reference,
        event_date_ms = excluded.event_date_ms,
        payload_json = excluded.payload_json,
        processing_status = 'pending',
        attempt_count = 0,
        next_attempt_at_ms = NULL,
        last_error = NULL,
        received_at = CURRENT_TIMESTAMP,
        processed_at = NULL

    WHERE excluded.event_date_ms > webhook_events.event_date_ms
`);

function paymentFacts(item) {
    return JSON.stringify([
        item.merchantReference,
        item.originalReference ?? null,
        item.amount?.value,
        item.amount?.currency,
        item.success,
    ]);
}

export function saveWebhookEvent(item) {
    const requiredFields = [
        'merchantAccountCode',
        'pspReference',
        'merchantReference',
        'eventCode',
        'eventDate',
    ];

    for (const field of requiredFields) {
        if (
            typeof item?.[field] !== 'string' ||
            item[field].trim() === ''
        ) {
            throw new Error(`Missing or invalid webhook field: ${field}`);
        }
    }

    const eventDateMs = Date.parse(item.eventDate);

    if (!Number.isFinite(eventDateMs)) {
        throw new Error('Invalid webhook eventDate.');
    }

    const payloadJson = JSON.stringify(item);

    database.exec('BEGIN IMMEDIATE');

    try {
        const existing = findWebhookEvent.get(
            item.merchantAccountCode,
            item.pspReference,
            item.eventCode
        );

        if (
            existing &&
            existing.event_date_ms === eventDateMs &&
            paymentFacts(JSON.parse(existing.payload_json)) !==
            paymentFacts(item)
        ) {
            throw new Error(
                'Conflicting webhook payment data at the same eventDate.'
            );
        }

        const result = upsertWebhookEvent.run(
            item.merchantAccountCode,
            item.pspReference,
            item.merchantReference,
            item.eventCode,
            eventDateMs,
            payloadJson
        );

        database.exec('COMMIT');

        return result.changes === 1;
    } catch (error) {
        database.exec('ROLLBACK');
        throw error;
    }
}