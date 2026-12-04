'use client';

import * as React from 'react';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { Button } from '@/components/ui/button';

/**
 * Embedded Stripe Payment Element checkout.
 *
 * Mounted after POST /orders/:id/pay returns a PaymentIntent client secret.
 * The user confirms the payment in-app (never leaves the PWA); on success
 * Stripe redirects to `return_url` (/orders/:id), where the order-tracking
 * page polls for the webhook-driven CONFIRMED transition.
 */

// Memoise the Stripe.js loader per publishable key so we don't re-download
// the script on every render. Keyed outside the component so remounts reuse it.
const stripePromiseCache = new Map<string, Promise<Stripe | null>>();
function getStripe(publishableKey: string): Promise<Stripe | null> {
  let p = stripePromiseCache.get(publishableKey);
  if (!p) {
    p = loadStripe(publishableKey);
    stripePromiseCache.set(publishableKey, p);
  }
  return p;
}

export function StripeCheckout({
  clientSecret,
  publishableKey,
  orderId,
  orderCode,
  totalLabel,
}: {
  clientSecret: string;
  // Falls back to the public env var when the backend didn't return one.
  publishableKey: string | null;
  orderId: string;
  orderCode: string;
  totalLabel: string;
}) {
  const key = publishableKey ?? process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? '';

  if (!key) {
    return (
      <div className="rounded-lg border border-destructive/40 bg-background p-4 text-sm text-destructive">
        Paiement indisponible — clé Stripe manquante. Réessaie plus tard.
      </div>
    );
  }

  return (
    <Elements
      stripe={getStripe(key)}
      options={{
        clientSecret,
        appearance: { theme: 'flat', variables: { colorPrimary: '#E4002B' } },
      }}
    >
      <PaymentForm orderId={orderId} orderCode={orderCode} totalLabel={totalLabel} />
    </Elements>
  );
}

function PaymentForm({
  orderId,
  orderCode,
  totalLabel,
}: {
  orderId: string;
  orderCode: string;
  totalLabel: string;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const onPay = async () => {
    if (!stripe || !elements) return;
    setSubmitting(true);
    setError(null);
    const { error: confirmError } = await stripe.confirmPayment({
      elements,
      confirmParams: { return_url: `${window.location.origin}/orders/${orderId}` },
    });
    // We only reach here if confirmation failed immediately (card declined,
    // validation error). On success Stripe redirects to return_url, so this
    // code never runs for the happy path.
    if (confirmError) {
      setError(confirmError.message ?? 'Le paiement a échoué. Vérifie ta carte et réessaie.');
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between">
        <h2 className="text-lg font-extrabold">Paiement — {orderCode}</h2>
        <span className="text-base font-extrabold">{totalLabel}</span>
      </div>
      <PaymentElement />
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <Button
        type="button"
        size="lg"
        className="w-full"
        disabled={!stripe || submitting}
        onClick={onPay}
      >
        {submitting ? 'Paiement en cours…' : `Payer ${totalLabel}`}
      </Button>
      <p className="text-center text-xs text-muted-foreground">Paiement sécurisé par Stripe.</p>
    </div>
  );
}
