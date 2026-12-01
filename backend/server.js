import express, {response} from 'express';
import { Client, CheckoutAPI, EnvironmentEnum, hmacValidator } from '@adyen/api-library';
import { randomUUID } from 'node:crypto';
import { createOrder } from './orders.js';
import { saveWebhookEvent } from './webhook-events.js';

const app = express();

app.use(express.json());

const adyenApiKey = process.env.ADYEN_API_KEY;
const adyenMerchantAccount = process.env.ADYEN_MERCHANT_ACCOUNT;
const adyenHmacKey = process.env.ADYEN_HMAC_KEY;
const validator = new hmacValidator();

if (!adyenApiKey || !adyenMerchantAccount) {
    throw new Error('set ADYEN_API_KEY and/or ADYEN_MERCHANT_ACCOUNT in .env file!');
}

const client = new Client({
    apiKey: adyenApiKey,
    environment: EnvironmentEnum.TEST
});

const checkoutApi = new CheckoutAPI(client);

app.post('/api/sessions', async (request, response) => {
    const attemptId = randomUUID();

    const sessionRequest = {
        merchantAccount: adyenMerchantAccount,
        amount:{
            currency: 'AUD',
            value: 100,
        },
        countryCode: 'AU',
        channel: 'Web',
        reference: `demo-${attemptId}`,
        returnUrl: 'http://localhost:8080/checkout',
        allowedPaymentMethods: ['scheme'],
    };

    try {
        createOrder(
            sessionRequest.reference,
            sessionRequest.amount
        );

        console.info('Order saved:', sessionRequest.reference);
    } catch (error) {
        console.error('Could not save order:', error.message);

        return response.status(500).json({
            error: 'Could not save the order.',
        });
    }

    try {
        const session = await checkoutApi.PaymentsApi.sessions(
            sessionRequest,
            {
                idempotencyKey: attemptId,
            }
        );

        response.set('Cache-Control', 'no-store');

        response.status(201).json(session);
    } catch (error) {
        console.error('Adyen session creation failed:', {
            name: error.name,
            code: error.code,
            message: error.message,
            statusCode: error.statusCode,
            errorCode: error.errorCode,
        });

        response.status(502).json({
            error: 'Could not create a payment session.',
        });
    }
});

app.post('/api/webhooks/adyen', (request, response) => {
    if (!adyenHmacKey) {
        return response.status(503).json({
            error: 'Webhook HMAC key is not configured!',
        })
    }

    const notificationItems = request.body?.notificationItems;

    if (!Array.isArray(notificationItems) || notificationItems.length === 0) {
        return response.status(400).json({
            error: 'Expected a non-empty noticciationItems array'
        });
    }

    for (const notification of notificationItems) {
        const item = notification?.NotificationRequestItem;

        let signatureIsValid = false;

        try {
            signatureIsValid = validator.validateHMAC(
                item,
                adyenHmacKey
            );
        } catch {
            signatureIsValid = false;
        }

        if (!signatureIsValid) {
            return response.sendStatus(401);
        }

        if (item.merchantAccountCode !== adyenMerchantAccount) {
            return response.sendStatus(403)
        }
    }

    try {
        for (const notification of notificationItems) {
            const item = notification.NotificationRequestItem;

            const stored = saveWebhookEvent(item);

            console.info(
                stored
                    ? 'Webhook event stored:'
                    : 'Duplicate or older webhook left unchanged:',
                {
                    eventCode: item.eventCode,
                    merchantReference: item.merchantReference,
                    pspReference: item.pspReference,
                }
            );
        }
    } catch (error) {
        console.error('Could not store webhook:', error.message);

        return response.sendStatus(500);
    }

    return response.sendStatus(202);
});

app.get('/api/health', (request, response) => {
    response.json({
        status: 'ok',
    });
});

app.listen(3001, '127.0.0.1', () => {
    console.log('Backend running at http://127.0.0.1:3001');
}).on('error', (error) => {
    console.error('Backend failed to start: ',error.message);
});