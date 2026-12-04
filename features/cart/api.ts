import { ApiClientError, apiRaw } from '@/lib/api/api-client';

/**
 * Order placement helper. Wraps POST /api/orders with the X-Idempotency-Key
 * header (Story 3.14 server-side enforcement). The caller provides the key
 * so retries from a network failure surface the same order id rather than
 * creating a duplicate.
 *
 * Uses apiRaw (not the typed `api` client) because openapi-fetch doesn't
 * expose request headers per-call cleanly — and the backend doesn't yet
 * declare X-Idempotency-Key in the OpenAPI schema.
 */

// Stripe dynamic payment methods — the Payment Element surfaces eligible
// instruments (card + any wallet enabled in the Dashboard) at confirm time,
// so the app no longer pre-selects a method. The column stays for reporting.
export type PaymentMethod = 'CARD';

export interface PlaceOrderInput {
  vendorId: string;
  items: Array<{ itemId: string; quantity: number }>;
  paymentMethod: PaymentMethod;
  noteForVendor?: string;
  deliveryLat: number;
  deliveryLng: number;
  deliveryQuartier: string;
  deliveryLandmark?: string;
  deliveryDescription?: string;
  deliveryPhone: string;
  /**
   * Pre-orders (#187): when set (ISO 8601), the order is scheduled for that
   * time. Omit / undefined for immediate delivery (today's flow). Vendor must
   * have `acceptsPreOrders: true` else the backend rejects with
   * `pre_orders_not_accepted_by_this_vendor`.
   */
  scheduledFor?: string;
  /**
   * Promo coupon code (#167) — e.g. "BIENVENUE". Validated + redeemed
   * atomically inside the order-creation transaction. Server uppercases
   * before lookup, so casing here doesn't matter. An invalid code rejects
   * the whole order with a structured `code` error (coupon_first_order_only,
   * coupon_expired, coupon_already_redeemed, …) — UI should validate via
   * POST /api/v1/coupons/validate before submit to avoid that round-trip.
   */
  couponCode?: string;
}

export interface PlacedOrder {
  id: string;
  code: string;
  status: string;
  paymentStatus: string;
  paymentMethod: PaymentMethod;
  subtotalXAF: number;
  deliveryFeeXAF: number;
  /** Coupon discount absorbed by the platform (#167). 0 if no coupon was applied. */
  discountXAF?: number;
  /** Uppercased redeemed code, e.g. "BIENVENUE". null if none. */
  couponCode?: string | null;
  totalXAF: number;
}

// ── Coupon validation (#167) ─────────────────────────────────────────

export type CouponType = 'FREE_DELIVERY' | 'FIXED_AMOUNT_OFF';

export interface ValidatedCoupon {
  couponId: string;
  code: string;
  type: CouponType;
  description: string;
  discountXAF: number;
}

/**
 * Pre-validate a promo code against the current cart before submit.
 * The backend re-runs every check inside the order-creation transaction,
 * so this is advisory — the user gets immediate "valid/invalid" feedback
 * instead of learning at POST /orders that their code is bad.
 *
 * Throws an Error with a `.code` property set to one of:
 *   coupon_not_found, coupon_disabled, coupon_not_yet_active, coupon_expired,
 *   coupon_first_order_only, coupon_min_subtotal, coupon_already_redeemed,
 *   coupon_exhausted.
 */
export async function validateCoupon(
  code: string,
  subtotalXAF: number,
  deliveryFeeXAF: number,
): Promise<ValidatedCoupon> {
  try {
    return await apiRaw.post<ValidatedCoupon>('/api/v1/coupons/validate', {
      code,
      subtotalXAF,
      deliveryFeeXAF,
    });
  } catch (err) {
    if (err instanceof ApiClientError) {
      const e = extractCode(err);
      const customError = new Error(e.message) as Error & OrderError;
      customError.code = e.code;
      throw customError;
    }
    throw err;
  }
}

/** Surface backend codes 1:1 so the UI can branch on the structured `code` field. */
export interface OrderError {
  code: string;
  message: string;
}

function extractCode(err: ApiClientError): OrderError {
  const body = err.body as { code?: string; message?: string } | undefined;
  return {
    code: body?.code ?? `http_${err.status}`,
    message: body?.message ?? `Erreur ${err.status}`,
  };
}

export async function placeOrder(
  input: PlaceOrderInput,
  idempotencyKey: string,
): Promise<PlacedOrder> {
  try {
    return await apiRaw.post<PlacedOrder>('/api/v1/orders', input, {
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  } catch (err) {
    if (err instanceof ApiClientError) {
      const e = extractCode(err);
      const customError = new Error(e.message) as Error & OrderError;
      customError.code = e.code;
      throw customError;
    }
    throw err;
  }
}

export interface InitiatePaymentResult {
  /** Client secret the Payment Element confirms against (pi_..._secret_...). */
  clientSecret: string;
  paymentIntentId: string;
  /** Stripe publishable key for Stripe.js init; may be null if unset server-side. */
  publishableKey: string | null;
}

/**
 * Creates a Stripe PaymentIntent for the order and returns the client secret
 * the embedded Payment Element needs to confirm the payment. The order flips
 * to CONFIRMED + PAID once the payment_intent.succeeded webhook lands.
 */
export async function initiatePayment(orderId: string): Promise<InitiatePaymentResult> {
  try {
    return await apiRaw.post<InitiatePaymentResult>(`/api/v1/orders/${orderId}/pay`, {});
  } catch (err) {
    if (err instanceof ApiClientError) {
      const e = extractCode(err);
      const customError = new Error(e.message) as Error & OrderError;
      customError.code = e.code;
      throw customError;
    }
    throw err;
  }
}
