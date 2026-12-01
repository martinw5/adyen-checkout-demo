import { AdyenCheckout, Dropin, Card } from '@adyen/adyen-web';
import '@adyen/adyen-web/styles/adyen.css';
import './style.css'

const statusElement = document.querySelector('#payment-status');

const newTestButton = document.querySelector('#new-test');

newTestButton.addEventListener('click', () => {
    newTestButton.disabled = true;
    window.location.reload();
});

function showPaymentResult(result) {
    const code = result.resultCode;

    console.info('Payment result:', code);

    statusElement.textContent = `Result code: "${code}"`;

    const resultStates = {
        Authorised: 'success',
        Refused: 'error',
        Cancelled: 'error',
        Error: 'error',
        Received: 'pending',
        Pending: 'pending',
    };

    statusElement.dataset.state = resultStates[code] ?? 'neutral';
    newTestButton.disabled = false;
}

const globalConfiguration = {
    environment: 'test', // Change to 'live' for the live environment.
    locale: 'en-AU',
    countryCode: 'AU',
    clientKey: import.meta.env.VITE_ADYEN_CLIENT_KEY,

    onPaymentCompleted: showPaymentResult,

    onPaymentFailed: showPaymentResult,

    onError: (error, component) => {
        console.error(error.name, error.message, error.stack, component);

        statusElement.textContent = `Checkout error: ${error.message}`;
        statusElement.dataset.state = 'error';
        newTestButton.disabled = false;
    },
};

async function initialiseDropin() {
    statusElement.textContent = 'Loading checkout...';

    const response = await fetch('/api/sessions', {
        method: 'POST',
    });

    if (!response.ok){
        throw new Error(
            `Could not create a payment session. HTTP ${response.status}`
        );
    }

    const sessionResponse = await response.json();
    document.querySelector('#order-reference').textContent =
        sessionResponse.reference;

    const checkout = await AdyenCheckout({
        ...globalConfiguration,

        session: {
            id: sessionResponse.id,
            sessionData: sessionResponse.sessionData,
        },

        amount: sessionResponse.amount,
        countryCode: sessionResponse.countryCode,
    });

    const dropin = new Dropin(checkout, {
        paymentMethodComponents: [Card],

        paymentMethodsConfiguration: {
            card: {
                hasHolderName: true,
                holderNameRequired: true,
            },
        },
    });

    dropin.mount('#dropin-container');

    statusElement.textContent = '';
}

initialiseDropin().catch((error) => {
    statusElement.textContent = 'Could not initialise checkout.';
    statusElement.dataset.state = 'error';
    newTestButton.disabled = false;

    console.error(error.message);
});