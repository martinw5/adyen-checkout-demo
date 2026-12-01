import { setTimeout as delay } from 'node:timers/promises';

import { database } from './database.js';

import { processNextWebhookEvent} from './webhook-processor.js';

let running = true;

// Request a graceful stop when you press Control + C.
process.once('SIGINT', () => {
    running = false;
});

process.once('SIGTERM', () => {
    running = false;
});

console.info('Webhook worker started. Press Control + C to stop.');

try {
    while (running) {
        try {
            // Process a bounded batch before checking again.
            for (let count = 0; running && count < 25; count++) {
                const result = processNextWebhookEvent();

                if (result === null) {
                    break;
                }

                console.info('Webhook processing:', result);
            }
        } catch (error) {
            console.error('Webhook worker error:', error.message);
        }

        // Wait without continuously querying SQLite.
        if (running) {
            await delay(1000);
        }
    }
} finally {
    database.close();
    console.info('Webhook worker stopped.');
}