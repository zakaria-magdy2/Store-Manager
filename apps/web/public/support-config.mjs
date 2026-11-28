export const DEFAULT_SUPPORT_WHATSAPP_PHONE = '01200562966';

export function buildSupportWhatsappUrl(phone) {
  const digits = String(phone ?? '').replace(/\D+/g, '');
  if (!digits) {
    return `https://wa.me/2${DEFAULT_SUPPORT_WHATSAPP_PHONE}`;
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return `https://wa.me/2${digits}`;
  }
  return `https://wa.me/${digits}`;
}

export function resolveSupportWhatsappConfig(rawPhone) {
  const candidate = typeof rawPhone === 'string' ? rawPhone.trim() : '';
  const digits = candidate.replace(/\D+/g, '');
  const isValidCandidate =
    candidate.length >= 6 &&
    candidate.length <= 24 &&
    /^[+0-9()\-\s]+$/u.test(candidate) &&
    digits.length >= 6;
  const phone = isValidCandidate ? candidate : DEFAULT_SUPPORT_WHATSAPP_PHONE;
  return {
    phone,
    url: buildSupportWhatsappUrl(phone),
  };
}
