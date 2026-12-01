import { DatabaseSync } from 'node:sqlite';

const databasePath = new URL('../checkout.sqlite', import.meta.url);

// Wait briefly if another connection holds a write lock.
export const database = new DatabaseSync(databasePath, {
    timeout: 1000,
});

// Allow readers and a writer to use the database concurrently.
const journalMode = database
    .prepare('PRAGMA journal_mode = WAL')
    .get()
    .journal_mode;

if (journalMode !== 'wal') {
    throw new Error('Could not enable SQLite WAL mode.');
}

console.info('SQLite journal mode:', journalMode);

// Create the complete schema for a new database.
database.exec(`
    CREATE TABLE IF NOT EXISTS orders (
      reference TEXT PRIMARY KEY NOT NULL,
      amount_value INTEGER NOT NULL CHECK (amount_value >= 0),
        currency TEXT NOT NULL,
        payment_status TEXT NOT NULL DEFAULT 'AwaitingPayment',
        psp_reference TEXT,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
        -- Timestamp of the latest authorisation applied to this order.
        authorisation_event_ms INTEGER
    );

    CREATE TABLE IF NOT EXISTS webhook_events (
                                                  id INTEGER PRIMARY KEY,
                                                  merchant_account TEXT NOT NULL,
                                                  psp_reference TEXT NOT NULL,
                                                  merchant_reference TEXT NOT NULL,
                                                  event_code TEXT NOT NULL,
                                                  event_date_ms INTEGER NOT NULL,
                                                  payload_json TEXT NOT NULL,

                                                  processing_status TEXT NOT NULL DEFAULT 'pending'
                                                  CHECK (
                                                  processing_status IN (
                                                  'pending',
                                                  'processed',
                                                  'ignored',
                                                  'failed'
    )
        ),

        attempt_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        processed_at TEXT,

        -- Earliest time a failed event can be retried.
        next_attempt_at_ms INTEGER,

        UNIQUE (
                   merchant_account,
                   psp_reference,
                   event_code
               )
        );

    CREATE INDEX IF NOT EXISTS webhook_events_processing
        ON webhook_events (processing_status, id);
`);