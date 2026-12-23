/**
 * Coupon sharing without a server-side messaging client: the admin panel gets
 * a wa.me link with the message pre-filled and sends it from their own phone.
 */

/** Indian 10-digit numbers get the 91 country code; anything else is used as-is (digits only). */
export const normalizePhone = (phone: string): string => {
  const digits = phone.replace(/\D/g, '');
  return digits.length === 10 ? `91${digits}` : digits;
};

export const buildWaMeUrl = (phone: string, message: string): string =>
  `https://wa.me/${normalizePhone(phone)}?text=${encodeURIComponent(message)}`;

export const couponShareMessage = (params: {
  code: string;
  couponName?: string | null;
  description?: string | null;
  discountLabel: string;
  expiresAt: Date | null;
  userName?: string | null;
}): string => {
  const greeting = params.userName ? `Hi ${params.userName}!\n` : '';
  const title = params.couponName?.trim() || params.code;
  const desc = params.description?.trim() ? `${params.description.trim()}\n` : '';
  const expiry = params.expiresAt ? ` Valid until ${params.expiresAt.toLocaleDateString('en-IN')}.` : '';
  return (
    `${greeting}*${title}*\n` +
    `${desc}` +
    `Your one-time code: *${params.code}* — ${params.discountLabel}.` +
    `${expiry} Use it once at checkout in the app.`
  );
};
