import { normalizeSquareGiftCardCode } from './squareGiftCards.js';

export function normalizeGiftCode(raw) {
  const compact = String(raw ?? '').trim().toUpperCase().replace(/[\s-]/g, '');
  if (/^ES[0-9A-F]{20}$/.test(compact)) return 'ES-' + compact.slice(2).match(/.{4}/g).join('-');
  if (/^ES-/i.test(String(raw).trim())) return String(raw).trim().toUpperCase();
  return normalizeSquareGiftCardCode(raw);
}

export async function callPosGiftCard(staffId, input) {
  return giftRequest('pos-gift-cards', staffId, input, 15000);
}

export async function callGiftMail(staffId, input) {
  return giftRequest('gift-card-email', staffId, input, 45000);
}

async function giftRequest(endpoint, staffId, input, timeout) {
  const current = JSON.parse(localStorage.getItem('esencia-club-pin-session-v1') || sessionStorage.getItem('esencia-club-pin-session-v1') || 'null');
  if (!staffId || current?.staffId !== staffId || !current.token) throw Error('Vuelve a entrar con tu PIN en el TPV.');
  const response = await fetch(import.meta.env.VITE_SUPABASE_URL + '/functions/v1/' + endpoint, {
    method: 'POST', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { 'content-type': 'application/json', 'x-tpv-request': '1' },
    body: JSON.stringify({ ...input, staffId, session: current.token, device: localStorage.getItem('esencia-club-terminal-v1') })
  });
  const result = await response.json();
  if (!response.ok || result.error) throw Error(result.error || 'No se pudo completar la operación.');
  return result;
}
