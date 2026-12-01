import { database } from './database.js';

const insertOrder = database.prepare(`
    INSERT INTO orders (
        reference,
        amount_value,
        currency
    )
    VALUES (?, ?, ?)
`);

export function createOrder(reference, amount) {
    insertOrder.run(
        reference,
        amount.value,
        amount.currency
    );
}

const updateAuthorisation = database.prepare(`
    UPDATE orders
    SET payment_status = ?,
        psp_reference = ?,
        updated_at = CURRENT_TIMESTAMP
    WHERE reference = ?
      AND amount_value = ?
      AND currency = ?
      AND (psp_reference IS NULL OR psp_reference = ?)
`);

export function updateOrderFromAuthorisation(item) {
    if (item.eventCode !== 'AUTHORISATION') {
        return;
    }

    if (item.success !== 'true' && item.success !== 'false') {
        throw new Error('Unexpected authorisation success value.');
    }

    const status =
        item.success === 'true'
            ? 'Authorised'
            : 'AuthorisationFailed';

    const result = updateAuthorisation.run(
        status,
        item.pspReference,
        item.merchantReference,
        item.amount.value,
        item.amount.currency,
        item.pspReference
    );

    return result.changes;
}
