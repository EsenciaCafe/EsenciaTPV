import { kitchenRule, selectKitchenFinish, kitchenSelectionError, kitchenNotice } from './kitchenCatalog.js';
import { initializePromotionFlow, removeClubOffer } from './clubPromotionRuntime.js';
import { choosePromotionClear } from './clubPromotionUi.js';
import { clubTicketOptions, clearClubTicket } from './clubTicket.js';
import { store } from './store.js';
import { checkoutTableId, fetchCheckoutTable, sameCheckoutItems, giftCardOrderReference } from './kdsCheckout.js';
import { renderKdsAccount } from './kdsAccount.js';
import { openPaymentCorrection } from './paymentCorrectionUi.js';
import { openCustomerInvoice } from './customerInvoiceUi.js';
import { openInvoiceDirectory } from './invoiceDirectoryUi.js';
import { clubServerEnabled } from './clubServerTransport.js';
import { loadSaleById, loadKitchenPublication } from './db.js';
import { clubEnabled, clubAfterSale, clubAfterRefund, initializeClub, clubLogout, clubLoginWithPin, clubPinEnabled, clubPinBridge, clubQueue, clubActor } from './clubRuntime.js';
import { mountTransactionIdentity } from './transactionIdentity.js';
import { createClubPayment, showClubPanel, showClubAssignment, showClubCourtesy, showClubTicketIdentity } from './clubUi.js';
import { supabase } from './supabase.js';
import QRCode from 'qrcode';
import {
  addLoyaltyPurchase,
  addManualLoyaltyPointsWithoutPurchase,
  calculateLoyaltyPoints,
  createLoyaltyCustomer,
  findLoyaltyCustomerByRfid,
  getLoyaltyAdminOverview,
  getLoyaltyDashboard,
  getLoyaltyCustomerPurchases,
  isLoyaltyConfigured,
  listLoyaltyPromos,
  listPendingLoyaltyVouchers,
  normalizeRfidUid,
  saveLoyaltyPromo,
  searchLoyaltyCustomers,
  setLoyaltyPromoActive,
  updateLoyaltyCustomer,
  updateLoyaltyVoucherStatus
} from './loyalty.js';
import {
  formatGiftCardBalance,
  lookupSquareGiftCard,
  redeemSquareGiftCard
} from './squareGiftCards.js';
import { callGiftMail, callPosGiftCard, normalizeGiftCode } from './posGiftCards.js';
import { configureGiftMail, formatGiftMoney, selectGiftAmount, showGiftReceipt } from './posGiftCardUi.js';
import { showGiftRegister } from './giftRegister.js';
import { GIFT_ARTICLE_ID, hasDiscountedGift, hasGiftArticle } from './giftArticle.js';
import { createOrderFingerprint } from './orderIdentity.js';
import {
  bindMenuManager,
  initMenuManager,
  renderMenuAvailability,
  renderMenuManagerHome,
  renderMenuPromos
} from './menuManager.js';
import {
  buildSalesReport,
  REPORT_PAYMENT_METHODS
} from './salesReporting.js';
import { buildTransactionPaymentSummary, getTransactionChargedAmount } from './transactionReporting.js';
import { createUuid } from './localDb.js';

const kdsCheckoutTableId = checkoutTableId(window.location.search);
let kdsCheckoutStarting = false;
let kdsCheckoutStarted = false;
let kdsCheckoutFinished = false;
let kdsAccountTable = null;
function returnToKds() {
  kdsCheckoutFinished = true;
  window.location.replace(new URL('./kds.html', document.baseURI).href);
}

async function startKdsCheckout() {
  if (!kdsCheckoutTableId || !store.state.auth.profile || kdsCheckoutStarting || kdsCheckoutStarted) return;
  kdsCheckoutStarting = true;
  const status = document.getElementById('kds-checkout-status');
  try {
    if (store.isEmergencyMode() || !store.canProcessSales()) throw new Error('El cobro desde KDS requiere conexión. Usa el TPV de emergencia.');
    const table = await fetchCheckoutTable(supabase, kdsCheckoutTableId);
    showKdsAccount(table);
    kdsCheckoutStarted = true;
  } catch (error) {
    if (status) status.textContent = error.message;
  } finally { kdsCheckoutStarting = false; }
}

function showKdsAccount(table, message = '') {
  kdsAccountTable = structuredClone(table);
  const items = store.sortTicketItemsForService(kdsAccountTable.items);
  const lines = items.map(item => ({ ...item, total: store.getItemTotal(item), gross: store.getItemGrossTotal(item), discount: store.getItemDiscountAmount(item) }));
  const appRoot = document.getElementById('app-root');
  appRoot.innerHTML = renderKdsAccount({
    tableName: table.name || 'Mesa', lines,
    total: store.getTableTotal(kdsAccountTable),
    grossTotal: lines.reduce((sum, line) => sum + line.gross, 0),
    discountTotal: lines.reduce((sum, line) => sum + line.discount, 0)
  });
  appRoot.querySelector('#kds-checkout-status').textContent = message;
  appRoot.querySelector('#kds-checkout-return').onclick = () => {
    if (!kdsCheckoutStarting && !store.paymentInFlight && !document.getElementById('payment-modal')) returnToKds();
  };
  appRoot.querySelector('#kds-account-pay').onclick = openKdsAccountPayment;
}

function returnToKdsAccount() {
  // Keep the reviewed account and its scroll position; payment never edits it.
  document.getElementById('kds-account-pay')?.focus({ preventScroll: true });
}

async function openKdsAccountPayment() {
  if (kdsCheckoutStarting || !kdsAccountTable || document.getElementById('payment-modal') || store.paymentInFlight) return;
  kdsCheckoutStarting = true;
  const button = document.getElementById('kds-account-pay');
  button.disabled = true;
  const status = document.getElementById('kds-checkout-status');
  status.textContent = '';
  try {
    if (store.isEmergencyMode() || !store.canProcessSales()) throw new Error('El cobro desde KDS requiere conexión. Usa el TPV de emergencia.');
    const table = await fetchCheckoutTable(supabase, kdsCheckoutTableId);
    const sameNotes = JSON.stringify((table.items || []).map(i => [i.ticketItemId, i.note || '']).sort())
      === JSON.stringify(kdsAccountTable.items.map(i => [i.ticketItemId, i.note || '']).sort());
    if (!sameCheckoutItems(table.items, kdsAccountTable.items) || !sameNotes) {
      showKdsAccount(table, 'La cuenta ha cambiado. Revisa los artículos antes de cobrar.');
      return;
    }
    const index = store.state.tables.findIndex(t => String(t.id) === String(table.id));
    if (index < 0) throw new Error('No se encuentra la mesa. Vuelve al KDS y actualiza.');
    store.state.tables[index] = table;
    store.state.selectedTableId = table.id;
    store.kdsCheckout = { tableId: table.id, items: structuredClone(table.items) };
    showPaymentModal(store.getActiveTicketTotal());
  } catch (error) {
    status.textContent = error.message;
  } finally {
    kdsCheckoutStarting = false;
    button.disabled = false;
  }
}

// SVG Icons
const ICONS = {
  mesas: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 10h16" />
    <path d="M6 10V7a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v3" />
    <path d="M7 10l-2 9" />
    <path d="M17 10l2 9" />
    <path d="M9 14h6" />
  </svg>`,
  inicio: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 2L2 7l10 5 10-5-10-5Z" />
    <path d="M2 17l10 5 10-5M2 12l10 5 10-5" />
  </svg>`,
  transacciones: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
    <path d="M17 1v22M17 23l-4-4M17 23l4-4M7 23V1M7 1L3 5M7 1l4 5"/>
  </svg>`,
  ajustes: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>`,
  pencil: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="width: 16px; height: 16px;">
    <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" />
  </svg>`,
  stack: `<svg class="card-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
    <path d="m12 12 8-4-8-4-8 4zm0 5 8-4-8-4-8 4zm0 5 8-4-8-4-8 4" />
  </svg>`,
  back: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" style="width: 24px; height: 24px;">
    <path d="m15 18-6-6 6-6" />
  </svg>`,
  coffee: `<svg class="header-logo" viewBox="0 0 512 512" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M160 180H320C320 250 280 290 220 290H200C160 290 160 250 160 180Z" fill="url(#cupGrad)" />
    <path d="M320 200H345C365 200 365 240 345 240H320" stroke="url(#cupGrad)" stroke-width="20" stroke-linecap="round"/>
    <rect x="170" y="300" width="100" height="12" rx="6" fill="#64748b"/>
    <path d="M195 140Q205 120 195 100" stroke="#10b981" stroke-width="12" stroke-linecap="round"/>
    <path d="M240 135Q250 115 240 95" stroke="#10b981" stroke-width="12" stroke-linecap="round"/>
    <path d="M285 140Q295 120 285 100" stroke="#10b981" stroke-width="12" stroke-linecap="round"/>
    <defs>
      <linearGradient id="cupGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#10b981"/>
        <stop offset="100%" stop-color="#059669"/>
      </linearGradient>
    </defs>
  </svg>`,
  sun: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 16px; height: 16px;">
    <circle cx="12" cy="12" r="5" />
    <line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" />
    <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" /><line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
    <line x1="1" y1="12" x2="3" y2="12" /><line x1="21" y1="12" x2="23" y2="12" />
    <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" /><line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
  </svg>`,
  moon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 16px; height: 16px;">
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
  </svg>`,
  trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 18px; height: 18px; margin-right: 4px;">
    <polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>`
};

// UI Local states
let keypadAmount = '0'; // Accumulated cents as string
let productSearchText = '';
let isDrawerOpen = false;
let dbStatus = 'loading'; // 'loading' | 'connected' | 'fallback' | 'error'
let cashClosureEditLocked = false;
let cashClosureDraft = null;
let selectedReportsTab = 'horas'; // 'horas' | 'diaria' | 'semanal' | 'mensual' | 'anual'
let loyaltyAdminQuery = '';
let loyaltyAdminTab = 'resumen';
let loyaltyAdminCustomers = [];
let loyaltyAdminSelectedCustomer = null;
let loyaltyAdminPurchases = [];
let loyaltyAdminDashboard = null;
let loyaltyAdminOverview = null;
let loyaltyAdminPromos = [];
let loyaltyAdminVouchers = [];
let loyaltyAdminLoading = false;
let loyaltyAdminError = '';
let transactionsFiltersOpen = false;
let transactionsPaymentFilter = 'all';
function escapeHtml(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatIsoDateEs(value = '') {
  if (!value || !String(value).includes('-')) return value || '';
  const [year, month, day] = String(value).slice(0, 10).split('-');
  return `${day}/${month}/${year}`;
}

function shiftIsoDateKey(value, days) {
  const [year, month, day] = String(value || '').split('-').map(Number);
  const date = new Date(year, (month || 1) - 1, (day || 1) + days, 12, 0, 0, 0);
  const nextYear = date.getFullYear();
  const nextMonth = String(date.getMonth() + 1).padStart(2, '0');
  const nextDay = String(date.getDate()).padStart(2, '0');
  return `${nextYear}-${nextMonth}-${nextDay}`;
}

function getTransactionDateObject(tx = {}) {
  if (tx.createdAt) {
    const parsed = new Date(tx.createdAt);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }

  const [datePart = '', timePart = '00:00'] = String(tx.date || '').split(', ');
  const [day, month, year] = datePart.split('/').map(Number);
  const [hour, minute] = timePart.split(':').map(Number);
  const parsed = new Date(year, (month || 1) - 1, day || 1, hour || 0, minute || 0);
  return Number.isNaN(parsed.getTime()) ? new Date(0) : parsed;
}

function getTransactionDayKey(tx = {}) {
  const date = getTransactionDateObject(tx);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatTransactionDayLabel(dayKey) {
  const [year, month, day] = dayKey.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  const todayKey = getTransactionDayKey({ createdAt: new Date().toISOString() });
  const label = date.toLocaleDateString('es-ES', {
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
  return dayKey === todayKey ? `Hoy · ${label}` : label;
}

function getPaymentBreakdown(tx = {}) {
  if (Array.isArray(tx.payments) && tx.payments.length > 0) {
    return tx.payments
      .map(payment => ({
        method: payment.method || tx.paymentMethod || 'Pago',
        amount: Number(payment.amount || 0),
        saleAmount: Number(payment.saleAmount ?? payment.amount ?? 0),
        tipAmount: Number(payment.tipAmount || 0),
        provider: payment.provider || ''
      }))
      .filter(payment => payment.amount > 0 || payment.method);
  }

  return [{
    method: tx.paymentMethod || 'Pago',
    amount: Number(tx.totalCharged ?? (Number(tx.total || 0) + Math.max(0, Number(tx.tipAmount || 0)))),
    saleAmount: Number(tx.total || 0),
    tipAmount: Math.max(0, Number(tx.tipAmount || 0)),
    provider: String(tx.paymentMethod || '').toLowerCase().includes('tarjeta') ? 'BBVA' : ''
  }];
}

function summarizePayments(tx = {}) {
  const payments = getPaymentBreakdown(tx);
  const count = payments.length;
  const byMethod = payments.reduce((acc, payment) => {
    const method = payment.method || 'Pago';
    if (!acc[method]) acc[method] = { count: 0, amount: 0 };
    acc[method].count += 1;
    acc[method].amount += Number(payment.amount || 0);
    return acc;
  }, {});
  const parts = Object.entries(byMethod).map(([method, info]) =>
    `${info.count} ${method}${info.amount > 0 ? ` (${info.amount.toFixed(2)}€)` : ''}`
  );

  return {
    count,
    summary: count > 1 ? `${count} pagos: ${parts.join(' · ')}` : (payments[0]?.method || tx.paymentMethod || ''),
    rows: payments
  };
}

function renderPaymentReconciliationNotice(reconciliation) {
  if (reconciliation.isBalanced) {
    return `
      <div class="gemini-muted" style="margin:0 16px 16px; padding:12px; border:1px solid var(--secondary); border-radius:var(--border-radius-md); background:var(--bg-item);">
        <strong style="color:var(--secondary);">Metodos de pago conciliados</strong><br>
        Los cobros netos coinciden con las ventas netas: ${reconciliation.transactionNet.toFixed(2)}&euro;.
      </div>
    `;
  }
  return `
    <div class="gemini-muted needs-review" style="margin:0 16px 16px; padding:12px; border:1px solid var(--danger); border-radius:var(--border-radius-md); background:var(--bg-item);">
      <strong>Informe bloqueado por descuadre</strong><br>
      Ventas netas: ${reconciliation.transactionNet.toFixed(2)}&euro;. Metodos de pago: ${reconciliation.paymentNet.toFixed(2)}&euro;.
      Diferencia: ${reconciliation.difference.toFixed(2)}&euro;. No exportes este informe hasta revisarlo.
    </div>
  `;
}

const TRANSACTION_PAYMENT_FILTERS = [
  { id: 'all', label: 'Todos' },
  { id: 'card', label: 'Tarjeta' },
  { id: 'cash', label: 'Efectivo' },
  { id: 'gift', label: 'Regalo' }
];

const TRANSACTION_REPORT_METHODS = {
  card: REPORT_PAYMENT_METHODS.CARD,
  cash: REPORT_PAYMENT_METHODS.CASH,
  gift: REPORT_PAYMENT_METHODS.GIFT_CARD
};

function getPaymentFilterId(method = '') {
  const value = String(method).toLowerCase();
  if (value.includes('regalo') || value.includes('gift')) return 'gift';
  if (value.includes('efectivo')) return 'cash';
  if (value.includes('tarjeta') || value.includes('bbva') || value.includes('card')) return 'card';
  return 'other';
}

function getTransactionAmountForPaymentFilter(tx = {}, filterId = 'all') {
  return getTransactionChargedAmount(tx, getPaymentBreakdown(tx), TRANSACTION_REPORT_METHODS[filterId]);
}

function renderPaymentSummaryForFilter(tx = {}, filterId = 'all') {
  const paymentSummary = summarizePayments(tx);
  if (!filterId || filterId === 'all' || paymentSummary.rows.length <= 1) {
    return escapeHtml(paymentSummary.summary);
  }

  return paymentSummary.rows.map(payment => {
    const method = payment.method || tx.paymentMethod || 'Pago';
    const matches = getPaymentFilterId(method) === filterId;
    const amount = Number(payment.amount || 0);
    const label = `${method}${amount > 0 ? ` (${amount.toFixed(2)}€)` : ''}`;
    return `<span class="tx-payment-part ${matches ? 'is-match' : 'is-muted'}">${escapeHtml(label)}</span>`;
  }).join('<span class="tx-payment-separator"> · </span>');
}

// ─────────────────────────────────────────
// Toast notification system
// ─────────────────────────────────────────
function showToast(message, type = 'error') {
  const existing = document.getElementById('db-toast');
  if (existing) existing.remove();

  let icon = '✓';
  if (type === 'error' || type === 'warning') icon = '⚠';
  else if (type === 'info') icon = 'ℹ';

  const toast = document.createElement('div');
  toast.id = 'db-toast';
  toast.className = `db-toast db-toast--${type}`;
  toast.innerHTML = `
    <span class="db-toast-icon">${icon}</span>
    <span class="db-toast-text">${message}</span>
  `;
  document.body.appendChild(toast);

  // Trigger animation
  requestAnimationFrame(() => toast.classList.add('db-toast--visible'));

  // Auto-dismiss after 4s
  setTimeout(() => {
    toast.classList.remove('db-toast--visible');
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

async function loadLoyaltyAdminCustomers({ keepSelection = true } = {}) {
  if (!isLoyaltyConfigured) {
    loyaltyAdminError = 'Falta configurar la conexion con fidelidad.';
    render(store.state);
    return;
  }

  loyaltyAdminLoading = true;
  loyaltyAdminError = '';
  render(store.state);

  try {
    const [dashboard, customers] = await Promise.all([
      getLoyaltyDashboard(),
      searchLoyaltyCustomers(loyaltyAdminQuery)
    ]);
    loyaltyAdminDashboard = dashboard;
    loyaltyAdminCustomers = customers;
    if (keepSelection && loyaltyAdminSelectedCustomer) {
      loyaltyAdminSelectedCustomer = loyaltyAdminCustomers.find(customer => customer.id === loyaltyAdminSelectedCustomer.id) || loyaltyAdminSelectedCustomer;
    } else {
      loyaltyAdminSelectedCustomer = null;
      loyaltyAdminPurchases = [];
    }
  } catch (error) {
    loyaltyAdminError = error.message || 'No se pudieron cargar los clientes.';
  } finally {
    loyaltyAdminLoading = false;
    render(store.state);
  }
}

async function loadLoyaltyAdminOverview() {
  if (!isLoyaltyConfigured) return;
  loyaltyAdminLoading = true;
  loyaltyAdminError = '';
  render(store.state);
  try {
    loyaltyAdminOverview = await getLoyaltyAdminOverview();
    loyaltyAdminDashboard = loyaltyAdminOverview;
  } catch (error) {
    loyaltyAdminError = error.message || 'No se pudo cargar el resumen de fidelidad.';
  } finally {
    loyaltyAdminLoading = false;
    render(store.state);
  }
}

async function loadLoyaltyAdminPromos() {
  if (!isLoyaltyConfigured) return;
  loyaltyAdminLoading = true;
  loyaltyAdminError = '';
  render(store.state);
  try {
    loyaltyAdminPromos = await listLoyaltyPromos();
  } catch (error) {
    loyaltyAdminError = error.message || 'No se pudieron cargar las promos.';
  } finally {
    loyaltyAdminLoading = false;
    render(store.state);
  }
}

async function loadLoyaltyAdminVouchers() {
  if (!isLoyaltyConfigured) return;
  loyaltyAdminLoading = true;
  loyaltyAdminError = '';
  render(store.state);
  try {
    loyaltyAdminVouchers = await listPendingLoyaltyVouchers();
  } catch (error) {
    loyaltyAdminError = error.message || 'No se pudieron cargar los canjes.';
  } finally {
    loyaltyAdminLoading = false;
    render(store.state);
  }
}

async function refreshLoyaltyAdminCurrentTab({ keepSelection = true } = {}) {
  if (loyaltyAdminTab === 'resumen') {
    await loadLoyaltyAdminOverview();
  } else if (loyaltyAdminTab === 'promos') {
    await loadLoyaltyAdminPromos();
  } else if (loyaltyAdminTab === 'canjes') {
    await loadLoyaltyAdminVouchers();
  } else {
    await loadLoyaltyAdminCustomers({ keepSelection });
  }
}

async function selectLoyaltyAdminCustomer(customerId) {
  const customer = loyaltyAdminCustomers.find(item => String(item.id) === String(customerId));
  if (!customer) return;

  loyaltyAdminSelectedCustomer = customer;
  loyaltyAdminPurchases = [];
  loyaltyAdminError = '';
  render(store.state);

  try {
    loyaltyAdminPurchases = await getLoyaltyCustomerPurchases(customer.id);
  } catch (error) {
    loyaltyAdminError = error.message || 'No se pudieron cargar las compras del cliente.';
  }
  render(store.state);
}

function showCreateLoyaltyCustomerModal() {
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'create-loyalty-customer-modal';
  modal.innerHTML = `
    <div class="modal-dialog" style="max-width: 440px; width: 94%; padding: 20px;">
      <div class="modal-header" style="border-bottom:1px solid var(--border-color); padding-bottom:12px; margin-bottom:16px;">
        <h3>Nuevo cliente fidelidad</h3>
        <button class="modal-close-btn" id="loyalty-create-close-btn" aria-label="Cerrar">&times;</button>
      </div>
      <form id="loyalty-create-form" style="display:grid; gap:14px;">
        <div class="editor-form-group">
          <label class="editor-form-label">Nombre</label>
          <input class="editor-form-input" id="loyalty-create-name" autocomplete="off" required>
        </div>
        <div class="editor-form-group">
          <label class="editor-form-label">Email</label>
          <input class="editor-form-input" id="loyalty-create-email" type="email" autocomplete="off">
        </div>
        <div class="editor-form-group">
          <label class="editor-form-label">Teléfono</label>
          <input class="editor-form-input" id="loyalty-create-phone" inputmode="tel" autocomplete="off">
        </div>
        <div class="editor-form-group">
          <label class="editor-form-label">RFID</label>
          <input class="editor-form-input" id="loyalty-create-rfid" autocomplete="off" placeholder="Opcional">
        </div>
        <div class="modal-footer" style="display:flex; justify-content:flex-end; gap:10px; border-top:1px solid var(--border-color); padding-top:14px;">
          <button type="button" class="btn btn-secondary" id="loyalty-create-cancel-btn" style="height:42px;">Cancelar</button>
          <button type="submit" class="btn btn-primary" id="loyalty-create-save-btn" style="height:42px; background:var(--secondary); border-color:var(--secondary); color:white;">Crear</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(modal);

  const close = () => modal.remove();
  modal.querySelector('#loyalty-create-close-btn').addEventListener('click', close);
  modal.querySelector('#loyalty-create-cancel-btn').addEventListener('click', close);
  modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
  modal.querySelector('#loyalty-create-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const saveBtn = modal.querySelector('#loyalty-create-save-btn');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Creando...';
    try {
      const customer = await createLoyaltyCustomer({
        name: modal.querySelector('#loyalty-create-name')?.value,
        email: modal.querySelector('#loyalty-create-email')?.value,
        phone: modal.querySelector('#loyalty-create-phone')?.value,
        rfidUid: modal.querySelector('#loyalty-create-rfid')?.value
      });
      loyaltyAdminQuery = customer?.name || '';
      close();
      await loadLoyaltyAdminCustomers({ keepSelection: false });
      if (customer?.id) await selectLoyaltyAdminCustomer(customer.id);
      showToast('Cliente creado en fidelidad.', 'success');
    } catch (error) {
      console.error('[Fidelidad] Error creando cliente', error);
      showToast(error.message || error.details || 'No se pudo crear el cliente.', 'error');
      saveBtn.disabled = false;
      saveBtn.textContent = 'Crear';
    }
  });
  setTimeout(() => modal.querySelector('#loyalty-create-name')?.focus(), 50);
}

function showEditLoyaltyCustomerModal(customer) {
  if (!customer) return;
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.innerHTML = `
    <div class="modal-dialog" style="max-width: 440px; width: 94%; padding: 20px;">
      <div class="modal-header" style="border-bottom:1px solid var(--border-color); padding-bottom:12px; margin-bottom:16px;">
        <h3>Editar cliente</h3>
        <button class="modal-close-btn" id="loyalty-edit-close-btn" aria-label="Cerrar">&times;</button>
      </div>
      <form id="loyalty-edit-form" style="display:grid; gap:14px;">
        <div class="editor-form-group"><label class="editor-form-label">Nombre</label><input class="editor-form-input" id="loyalty-edit-name" value="${escapeHtml(customer.name)}" required></div>
        <div class="editor-form-group"><label class="editor-form-label">Email</label><input class="editor-form-input" id="loyalty-edit-email" type="email" value="${escapeHtml(customer.email)}"></div>
        <div class="editor-form-group"><label class="editor-form-label">Teléfono</label><input class="editor-form-input" id="loyalty-edit-phone" inputmode="tel" value="${escapeHtml(customer.phone)}"></div>
        <div class="editor-form-group"><label class="editor-form-label">RFID</label><input class="editor-form-input" id="loyalty-edit-rfid" value="${escapeHtml(customer.rfidUid)}"></div>
        <div class="editor-form-group"><label class="editor-form-label">Puntos</label><input class="editor-form-input" id="loyalty-edit-points" type="number" min="0" step="1" value="${customer.points}"></div>
        <div class="modal-footer" style="display:flex; justify-content:flex-end; gap:10px; border-top:1px solid var(--border-color); padding-top:14px;">
          <button type="button" class="btn btn-secondary" id="loyalty-edit-cancel-btn" style="height:42px;">Cancelar</button>
          <button type="submit" class="btn btn-primary" id="loyalty-edit-save-btn" style="height:42px; background:var(--secondary); border-color:var(--secondary); color:white;">Guardar</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(modal);
  const close = () => modal.remove();
  modal.querySelector('#loyalty-edit-close-btn').addEventListener('click', close);
  modal.querySelector('#loyalty-edit-cancel-btn').addEventListener('click', close);
  modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
  modal.querySelector('#loyalty-edit-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const saveBtn = modal.querySelector('#loyalty-edit-save-btn');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Guardando...';
    try {
      const updated = await updateLoyaltyCustomer({
        id: customer.id,
        name: modal.querySelector('#loyalty-edit-name')?.value,
        email: modal.querySelector('#loyalty-edit-email')?.value,
        phone: modal.querySelector('#loyalty-edit-phone')?.value,
        rfidUid: modal.querySelector('#loyalty-edit-rfid')?.value,
        points: modal.querySelector('#loyalty-edit-points')?.value
      });
      close();
      await loadLoyaltyAdminCustomers({ keepSelection: false });
      await selectLoyaltyAdminCustomer(updated.id);
      showToast('Cliente actualizado.', 'success');
    } catch (error) {
      console.error('[Fidelidad] Error editando cliente', error);
      showToast(error.message || 'No se pudo guardar el cliente.', 'error');
      saveBtn.disabled = false;
      saveBtn.textContent = 'Guardar';
    }
  });
}

function showLoyaltyPromoModal(promo = null) {
  const isNew = !promo?.id;
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.innerHTML = `
    <div class="modal-dialog" style="max-width: 460px; width: 94%; padding: 20px;">
      <div class="modal-header" style="border-bottom:1px solid var(--border-color); padding-bottom:12px; margin-bottom:16px;">
        <h3>${isNew ? 'Nueva promo' : 'Editar promo'}</h3>
        <button class="modal-close-btn" id="loyalty-promo-close-btn" aria-label="Cerrar">&times;</button>
      </div>
      <form id="loyalty-promo-form" style="display:grid; gap:14px;">
        <div class="editor-form-group"><label class="editor-form-label">Título</label><input class="editor-form-input" id="loyalty-promo-title" value="${escapeHtml(promo?.title || '')}" required></div>
        <div class="editor-form-group"><label class="editor-form-label">Descripción</label><textarea class="editor-form-input" id="loyalty-promo-description" rows="3">${escapeHtml(promo?.description || '')}</textarea></div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
          <div class="editor-form-group"><label class="editor-form-label">Etiqueta</label><input class="editor-form-input" id="loyalty-promo-tag" value="${escapeHtml(promo?.tag || '')}"></div>
          <div class="editor-form-group"><label class="editor-form-label">Tipo</label><select class="editor-form-input" id="loyalty-promo-type">
            ${['discount','deal','birthday','redeem'].map(type => `<option value="${type}" ${promo?.type === type ? 'selected' : ''}>${type}</option>`).join('')}
          </select></div>
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
          <div class="editor-form-group"><label class="editor-form-label">Puntos</label><input class="editor-form-input" id="loyalty-promo-points" type="number" min="0" step="1" value="${promo?.pointsRequired || 0}"></div>
          <div class="editor-form-group"><label class="editor-form-label">Caducidad</label><input class="editor-form-input" id="loyalty-promo-expiry" type="date" value="${escapeHtml((promo?.expiry || '').slice(0, 10))}"></div>
        </div>
        <label class="staff-active-toggle"><input type="checkbox" id="loyalty-promo-active" ${promo?.active !== false ? 'checked' : ''}><span>Promo activa</span></label>
        <label class="staff-active-toggle"><input type="checkbox" id="loyalty-promo-hidden" ${promo?.hidden ? 'checked' : ''}><span>Ocultar en la app de clientes</span></label>
        <div class="modal-footer" style="display:flex; justify-content:flex-end; gap:10px; border-top:1px solid var(--border-color); padding-top:14px;">
          <button type="button" class="btn btn-secondary" id="loyalty-promo-cancel-btn" style="height:42px;">Cancelar</button>
          <button type="submit" class="btn btn-primary" id="loyalty-promo-save-btn" style="height:42px; background:var(--secondary); border-color:var(--secondary); color:white;">Guardar</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(modal);
  const close = () => modal.remove();
  modal.querySelector('#loyalty-promo-close-btn').addEventListener('click', close);
  modal.querySelector('#loyalty-promo-cancel-btn').addEventListener('click', close);
  modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
  modal.querySelector('#loyalty-promo-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const saveBtn = modal.querySelector('#loyalty-promo-save-btn');
    saveBtn.disabled = true;
    saveBtn.textContent = 'Guardando...';
    try {
      await saveLoyaltyPromo({
        id: promo?.id || null,
        title: modal.querySelector('#loyalty-promo-title')?.value,
        description: modal.querySelector('#loyalty-promo-description')?.value,
        tag: modal.querySelector('#loyalty-promo-tag')?.value,
        type: modal.querySelector('#loyalty-promo-type')?.value,
        pointsRequired: modal.querySelector('#loyalty-promo-points')?.value,
        expiry: modal.querySelector('#loyalty-promo-expiry')?.value,
        active: modal.querySelector('#loyalty-promo-active')?.checked,
        hidden: modal.querySelector('#loyalty-promo-hidden')?.checked
      });
      close();
      await loadLoyaltyAdminPromos();
      showToast('Promo guardada.', 'success');
    } catch (error) {
      console.error('[Fidelidad] Error guardando promo', error);
      showToast(error.message || 'No se pudo guardar la promo.', 'error');
      saveBtn.disabled = false;
      saveBtn.textContent = 'Guardar';
    }
  });
}

// 1. Header component renderer
function renderHeader(state) {
  const table = store.getSelectedTable();
  const title = state.activeTab === 'mesas' ? 'Mesas' : table ? table.name : 'Selecciona una mesa';
  const roleLabel = store.getRoleLabel();
  const staffName = state.auth.profile?.display_name || 'Usuario';

  const offline = state.offline || {};
  const statusMode = offline.mode === 'emergency'
    ? 'emergency'
    : offline.syncing
      ? 'syncing'
      : offline.degraded || dbStatus === 'fallback'
        ? 'offline'
        : dbStatus;
  const statusLabel = statusMode === 'emergency'
    ? `Emergencia · ${offline.pending || 0}`
    : statusMode === 'syncing'
      ? `Sincronizando · ${offline.pending || 0}`
      : statusMode === 'offline'
        ? 'Sin conexión'
        : statusMode === 'connected' ? 'Base de Datos' : 'Comandero';
  const dbDot = statusMode === 'connected'
    ? '<div class="status-dot" title="Base de Datos conectada"></div>'
    : statusMode === 'offline' || statusMode === 'emergency'
    ? '<div class="status-dot status-dot--warn" title="Modo sin conexión — datos locales"></div>'
    : statusMode === 'error'
    ? '<div class="status-dot status-dot--error" title="Error de base de datos"></div>'
    : '<div class="status-dot status-dot--loading" title="Conectando..."></div>';

  return `
    <header class="app-header">
      <div class="header-brand">
        ${ICONS.coffee}
        <h1 class="header-title">${title}</h1>
      </div>
      <div class="header-meta">
        <button class="staff-session-btn" id="staff-session-btn" title="Cerrar sesion">
          <span class="staff-session-name">${staffName}</span>
          <span class="staff-session-role">${roleLabel}</span>
        </button>
        <div class="status-badge" id="connectivity-status-badge" data-mode="${statusMode}">
          ${dbDot}
          <span>${statusLabel}</span>
        </div>
      </div>
    </header>
  `;
}

// 2. Bottom Navbar renderer (MESAS, COMANDA, TRANSACCIONES, AJUSTES)
function renderNavbar(state) {
  const activeItems = store.getActiveItems();
  const ticketCount = activeItems.reduce((sum, item) => sum + item.qty, 0);
  const settingsItem = store.canAccessSettings() ? `
        <button class="bottom-nav__item ${state.activeTab === 'ajustes' ? 'is-active' : ''}" data-tab="ajustes">
          ${ICONS.ajustes}
          <span class="bottom-nav__label">AJUSTES</span>
        </button>
  ` : '';

  return `
    <nav class="bottom-nav" aria-label="Navegacion principal">
      <div class="bottom-nav__content">
        <button class="bottom-nav__item ${state.activeTab === 'mesas' ? 'is-active' : ''}" data-tab="mesas">
          ${ICONS.mesas}
          <span class="bottom-nav__label">MESAS</span>
        </button>
        <button class="bottom-nav__item ${state.activeTab === 'inicio' ? 'is-active' : ''}" data-tab="inicio">
          ${ICONS.inicio}
          <span class="bottom-nav__label">COMANDA</span>
          ${ticketCount > 0 ? `<span class="badge-count">${ticketCount}</span>` : ''}
        </button>
        <button class="bottom-nav__item ${state.activeTab === 'transacciones' ? 'is-active' : ''}" data-tab="transacciones">
          ${ICONS.transacciones}
          <span class="bottom-nav__label">TRANSACCIONES</span>
        </button>
        ${settingsItem}
      </div>
    </nav>
  `;
}

function renderAuthView(state) {
  const isDisabled = state.auth.isLoading ? 'disabled' : '';
  return `
    <section class="auth-screen">
      <form class="auth-card" id="staff-login-form">
        <div class="auth-brand">
          ${ICONS.coffee}
          <h1>Esencia TPV</h1>
        </div>
        <div class="auth-copy">
          <h2>Acceso de personal</h2>
          <p>Introduce tu codigo de 4 a 8 digitos para abrir tu sesion.</p>
        </div>
        <input id="staff-pin-input" class="pin-hidden-input" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off" required ${isDisabled}>
        <div class="pin-dots" aria-hidden="true">
          <span></span><span></span><span></span><span></span>
        </div>
        <div class="pin-keypad">
          ${[1,2,3,4,5,6,7,8,9].map(num => `<button type="button" class="pin-key" data-pin-key="${num}" ${isDisabled}>${num}</button>`).join('')}
          <button type="button" class="pin-key pin-key--ghost" data-pin-clear ${isDisabled}>C</button>
          <button type="button" class="pin-key" data-pin-key="0" ${isDisabled}>0</button>
          <button type="button" class="pin-key pin-key--ghost" data-pin-back ${isDisabled}>DEL</button>
        </div>
        <button class="auth-submit-btn" type="submit" ${isDisabled}>
          ${state.auth.isLoading ? 'Entrando...' : 'Entrar'}
        </button>
        <p class="auth-note">Los perfiles y codigos se gestionan desde Ajustes > Personal. Mínimo 4, máximo 8 dígitos.</p>
      </form>
    </section>
  `;
}

// 3. TPV POS Screen tabs (Teclado, Atajos, Todos los prod)
function renderPosTabs(state) {
  return `
    <div class="pos-top-tabs">
      <div class="pos-tabs-list">
        <button class="pos-tab-link ${state.activePosTab === 'teclado' ? 'active' : ''}" data-pos-tab="teclado">Teclado</button>
        <button class="pos-tab-link ${state.activePosTab === 'atajos' ? 'active' : ''}" data-pos-tab="atajos">Atajos</button>
        <button class="pos-tab-link ${state.activePosTab === 'productos' ? 'active' : ''}" data-pos-tab="productos">Todos los prod</button>
      </div>
      <button class="pos-edit-btn ${state.isEditingGrid ? 'active' : ''}" title="Editar atajos">
        ${ICONS.pencil}
      </button>
    </div>
  `;
}

// 4. Teclado (Numeric Keypad) View
function renderKeypadView() {
  const cents = parseInt(keypadAmount, 10);
  const formattedAmount = (cents / 100).toFixed(2);
  
  return `
    <div class="keypad-container">
      <div class="keypad-display">${formattedAmount} €</div>
      <div class="keypad-grid">
        <button class="keypad-btn num-key" data-val="1">1</button>
        <button class="keypad-btn num-key" data-val="2">2</button>
        <button class="keypad-btn num-key" data-val="3">3</button>
        <button class="keypad-btn num-key" data-val="4">4</button>
        <button class="keypad-btn num-key" data-val="5">5</button>
        <button class="keypad-btn num-key" data-val="6">6</button>
        <button class="keypad-btn num-key" data-val="7">7</button>
        <button class="keypad-btn num-key" data-val="8">8</button>
        <button class="keypad-btn num-key" data-val="9">9</button>
        <button class="keypad-btn clear-key" style="color: var(--danger);">C</button>
        <button class="keypad-btn num-key" data-val="0">0</button>
        <button class="keypad-btn num-key" data-val="00">00</button>
        <button class="keypad-btn action btn-full" id="keypad-add-btn" style="grid-column: span 3; font-size:1.1rem; height: 52px; margin-top:8px;">
          Añadir venta rápida
        </button>
      </div>
    </div>
  `;
}

// 5. Atajos (3x3 Grid Navigation) View
function addCatalogArticle(itemId, name) {
  if (itemId === GIFT_ARTICLE_ID) {
    selectGiftAmount(cents => {
      store.addItemToActiveTicket(itemId, [], 1, '', cents);
      showToast('Tarjeta regalo añadida a la comanda.', 'success');
    });
  } else if (itemHasModifiers(itemId)) {
    showModifierSelectionModal(itemId);
  } else {
    store.addItemToActiveTicket(itemId);
    if (name) showToast(`Añadido: ${name}`, 'success');
  }
}

function openIssuedCards(orderId) {
  const staffId = store.state.auth.profile?.id;
  return showGiftReceipt(async () => {
    await clubPinBridge?.ready();
    return callPosGiftCard(staffId, { action: 'sale_cards', orderId });
  }, input => callGiftMail(staffId, { ...input, action: 'send', orderId }));
}

function renderAtajosView(state) {
  const currentKey = state.gridPath[state.gridPath.length - 1];
  const items = state.gridItems[currentKey] || [];
  
  const isNested = state.gridPath.length > 1;
  const gridHTML = [];
  const visibleSlots = state.isEditingGrid
    ? Math.max(items.length + 3, isNested ? 8 : 9)
    : Math.max(items.length, isNested ? 8 : 9);

  // If nested, slot 1 is ALWAYS the back button (Volver)
  if (isNested) {
    gridHTML.push(`
      <div class="grid-card action-card" id="grid-back-btn">
        ${ICONS.back}
        <span class="card-label">Volver</span>
      </div>
    `);
  }

  // Map elements to the grid
  for (let slotIndex = 0; slotIndex < visibleSlots; slotIndex++) {
    const item = items[slotIndex];

    if (!item) {
      // Empty slot placeholder
      if (state.isEditingGrid) {
        gridHTML.push(`
          <div class="grid-card placeholder-card editable-placeholder" data-add-slot="${slotIndex}" data-grid-key="${currentKey}">
            <span style="font-size: 1.6rem; font-weight: bold; color: var(--text-muted);">+</span>
          </div>
        `);
      } else if (slotIndex < 9) {
        gridHTML.push(`<div class="grid-card placeholder-card"></div>`);
      }
    } else {
      const deleteBadge = state.isEditingGrid ? `<span class="shortcut-delete-badge" data-delete-slot="${slotIndex}" data-grid-key="${currentKey}">&times;</span>` : '';
      const editClass = state.isEditingGrid ? 'is-editable' : '';

      if (item.type === 'category' || item.type === 'subcategory') {
        const cardClass = item.type === 'category' ? 'category-card' : 'subcategory-card';
        gridHTML.push(`
          <div class="grid-card ${cardClass} ${editClass}" data-target="${item.target}">
            ${deleteBadge}
            ${ICONS.stack}
            <span class="card-label">${item.name}</span>
          </div>
        `);
      } else if (item.type === 'article') {
        const cardStyle = item.image ? `style="background-image: url('${item.image}');"` : '';
        const imageClass = item.image ? 'has-image' : '';
        gridHTML.push(`
          <div class="grid-card article-card ${imageClass} ${editClass}" ${cardStyle} data-item-id="${item.itemId}">
            ${deleteBadge}
            <div class="article-card-overlay">
              <span class="article-card-name">${item.name}</span>
              <span class="article-card-price">${item.itemId === GIFT_ARTICLE_ID ? 'Importe libre' : item.price.toFixed(2) + '€'}</span>
            </div>
          </div>
        `);
      }
    }
  }

  const hasPayBar = store.getActiveItems().length > 0;
  return `
    <div class="grid-3x3 ${hasPayBar ? 'has-paybar' : ''}">
      ${gridHTML.join('')}
    </div>
  `;
}

// 6. Todos los prod (Products Search List) View
function renderProductsView(state) {
  const filtered = state.menuItems.filter(item => 
    item.name.toLowerCase().includes(productSearchText.toLowerCase())
  ).sort((a,b) => a.name.localeCompare(b.name));

  const rowsHTML = filtered.map(item => `
    <button class="product-row-btn" data-item-id="${item.id}">
      <span class="product-row-name">${item.name}</span>
      <span class="product-row-price">${item.id === GIFT_ARTICLE_ID ? 'Importe libre' : item.price.toFixed(2) + '€'}</span>
    </button>
  `).join('');

  return `
    <div class="products-list-container">
      <input type="text" class="search-input" id="prod-search-input" placeholder="Buscar producto..." value="${productSearchText}">
      <div class="products-scroll-area">
        ${rowsHTML.length > 0 ? rowsHTML : '<p style="text-align:center; padding: 20px; color: var(--text-muted);">No se encontraron productos</p>'}
      </div>
    </div>
  `;
}

function renderTablesView(state) {
  const diningTables = state.tables.filter(t => (t.type || 'table') === 'table');
  const takeawayTables = state.tables.filter(t => t.type === 'takeaway');
  const occupiedCount = state.tables.filter(t => t.items.length > 0).length;
  const pendingCount = state.tables.filter(t => t.status === 'pending-bill').length;
  const totalOpen = state.tables.reduce((sum, table) => sum + store.getTableTotal(table), 0);
  const pendingPreviousClosure = store.getPendingPreviousDayClosure();
  const pendingPreviousClosureHtml = pendingPreviousClosure ? `
    <div class="pending-closure-alert">
      <div>
        <strong>Falta cerrar el ${formatIsoDateEs(pendingPreviousClosure.businessDate)}</strong>
        <span>${pendingPreviousClosure.transactionsCount} tickets · ${pendingPreviousClosure.totalSales.toFixed(2)}€ en ventas. Revisa el cierre antes de seguir el dia.</span>
      </div>
      <button type="button" class="btn btn-secondary" data-open-cash-closure-date="${pendingPreviousClosure.businessDate}">
        Cerrar dia
      </button>
    </div>
  ` : '';

  const renderTableCards = (tables) => tables.map(table => {
    const total = store.getTableTotal(table);
    const itemCount = table.items.reduce((sum, item) => sum + item.qty, 0);
    const isSelected = state.selectedTableId === table.id;
    const status = table.status === 'pending-bill'
      ? 'Cuenta pendiente'
      : itemCount > 0
        ? 'Ocupada'
        : 'Libre';
    const statusClass = table.status === 'pending-bill'
      ? 'pending'
      : itemCount > 0
        ? 'occupied'
        : 'available';
    const typeClass = table.type === 'takeaway' ? 'takeaway' : '';
    const isEmpty = itemCount === 0 && table.status !== 'pending-bill';
    const kitchenState = state.kdsState?.[table.id] || state.kdsState?.[String(table.id)];
    const hasPendingKitchenItems = Array.isArray(kitchenState?.deliveredItems) && table.items.some(item =>
      Number(item.qty) > Number(kitchenState.deliveredItems.find(delivered => delivered.ticketItemId === item.ticketItemId)?.qty || 0)
    );
    const showKitchenBadge = itemCount > 0 && table.status !== 'pending-bill' && (kitchenState?.status !== 'ready' || hasPendingKitchenItems);
    const kitchenBadge = showKitchenBadge
      ? `<span class="table-kitchen-badge" title="Pedido en preparación">En cocina</span>`
      : '';

    if (isEmpty) {
      return `
        <button class="table-card ${statusClass} ${typeClass} ${isSelected ? 'selected' : ''} table-card--empty" data-table-id="${table.id}">
          <span class="table-card-name-large">${table.name}</span>
        </button>
      `;
    }

    return `
      <button class="table-card ${statusClass} ${typeClass} ${isSelected ? 'selected' : ''}" data-table-id="${table.id}">
        <div class="table-card-topline">
          <span class="table-card-name">${table.name}</span>
          <span class="table-card-status">${status}</span>
        </div>
        ${kitchenBadge}
        <div class="table-card-meta">
          <span>${itemCount === 1 ? '1 articulo' : `${itemCount} articulos`}</span>
          <strong>${total.toFixed(2)}€</strong>
        </div>
      </button>
    `;
  }).join('');

  return `
    <div class="tables-view">
      ${pendingPreviousClosureHtml}
      <div class="tables-summary">
        <div>
          <span class="tables-summary-label">Mesas ocupadas</span>
          <strong>${occupiedCount}/${state.tables.length}</strong>
        </div>
        <div>
          <span class="tables-summary-label">Cuentas pendientes</span>
          <strong>${pendingCount}</strong>
        </div>
        <div>
          <span class="tables-summary-label">Importe abierto</span>
          <strong>${totalOpen.toFixed(2)}€</strong>
        </div>
      </div>
      <section class="tables-section">
        <h2 class="tables-section-title">Sala</h2>
        <div class="tables-grid">
          ${renderTableCards(diningTables)}
        </div>
      </section>
      <section class="tables-section">
        <h2 class="tables-section-title">Take Away</h2>
        <div class="tables-grid takeaway-grid">
          ${renderTableCards(takeawayTables)}
        </div>
      </section>
    </div>
  `;
}

// 7. Transacciones View
function renderTransaccionesView(state) {
  const activeFilter = transactionsPaymentFilter || 'all';
  const filterLabel = TRANSACTION_PAYMENT_FILTERS.find(item => item.id === activeFilter)?.label || 'Todos';
  const todayKey = getTransactionDayKey({ createdAt: new Date().toISOString() });
  const selectedDate = state.selectedTransactionDate || todayKey;
  const issued = new Map();
  for (const movement of state.posGiftIssues || []) {
    if ((!movement.order_id && !movement.is_topup) || store.toLocalDateKey(new Date(movement.created_at)) !== selectedDate) continue;
    if (activeFilter !== 'all' && (!movement.tender || activeFilter !== (movement.tender === 'Efectivo' ? 'cash' : 'card'))) continue;
    if (movement.is_topup) {
      issued.set(movement.id, { cents:movement.cents, date:movement.created_at, topUpTender:movement.tender });
      continue;
    }
    const order = issued.get(movement.order_id) || { cents: 0, date: movement.created_at, value: Number(movement.value_cents) };
    order.cents += movement.cents;
    issued.set(movement.order_id, order);
  }
  const giftRows = [...issued].sort((a,b) => Date.parse(b[1].date) - Date.parse(a[1].date)).map(([id, entry]) => {
    if (entry.topUpTender) {
      return `<div class="tx-card gr-tx"><span class="tx-meta"><strong>Recarga de tarjeta regalo</strong>
        <span class="tx-date-method">${new Date(entry.date).toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'})} · ${escapeHtml(entry.topUpTender)}</span>
        </span><strong>${formatGiftMoney(entry.cents)}</strong></div>`;
    }
    const discounted = activeFilter === 'all' && entry.value > entry.cents;
    return `<button class="tx-card" data-gift-order="${escapeHtml(id)}"><span class="tx-meta"><strong>Tarjeta regalo${entry.cents === 0 ? ' · Invitación' : ''}</strong>
      ${discounted ? `<span class="tx-date-method">Saldo emitido ${formatGiftMoney(entry.value)}</span>` : ''}
      <span class="tx-date-method">${new Date(entry.date).toLocaleTimeString('es-ES',{hour:'2-digit',minute:'2-digit'})} · Ver tarjeta emitida</span>
      </span><strong>${formatGiftMoney(entry.cents)}</strong></button>`;
  }).join('');
  const dayTransactions = (state.transactions || [])
    .filter(tx => getTransactionDayKey(tx) === selectedDate);
  const paymentSummary = buildTransactionPaymentSummary(dayTransactions, {
    method: TRANSACTION_REPORT_METHODS[activeFilter],
    getPayments: getPaymentBreakdown
  });
  const filteredTransactions = paymentSummary.transactions;
  const filtersHtml = transactionsFiltersOpen ? `
    <div class="tx-filter-panel">
      ${TRANSACTION_PAYMENT_FILTERS.map(filter => `
        <button class="tx-filter-chip ${activeFilter === filter.id ? 'is-active' : ''}" data-tx-payment-filter="${filter.id}">
          ${escapeHtml(filter.label)}
        </button>
      `).join('')}
    </div>
  ` : '';

  const grouped = filteredTransactions.reduce((groups, tx) => {
    const dayKey = getTransactionDayKey(tx);
    if (!groups[dayKey]) groups[dayKey] = [];
    groups[dayKey].push(tx);
    return groups;
  }, {});
  if (paymentSummary.withdrawnTips > 0 && !grouped[selectedDate]) grouped[selectedDate] = [];

  const daySections = Object.entries(grouped)
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([dayKey, transactions]) => {
      const dayTotal = paymentSummary.total;
      const rows = transactions.map(tx => {
        const isRefund = tx.type === 'refund';
        const displayAmount = getTransactionAmountForPaymentFilter(tx, activeFilter);
        const badge = isRefund
          ? `<span class="badge badge--danger" style="margin-left: 8px;">Devolución</span>`
          : tx.hasRefund
          ? `<span class="badge badge--warning" style="margin-left: 8px;">Devuelta parcial</span>`
          : '';
        const paymentSummaryHtml = renderPaymentSummaryForFilter(tx, activeFilter);
        const paymentSummary = { summary: paymentSummaryHtml };

        return `
          <button class="tx-card" data-transaction-id="${tx.id}">
            <div class="tx-meta">
              <span class="tx-table-name">${escapeHtml(tx.table || 'Venta')} ${badge}</span>
              <span class="tx-date-method">${tx.date} · ${paymentSummary.summary}</span>
              ${(activeFilter === 'all' || activeFilter === 'card') && tx.type !== 'refund' && Number(tx.tipAmount || 0) > 0 ? `<span class="tx-date-method">Incluye ${Number(tx.tipAmount).toFixed(2)}€ de propina</span>` : ''}
            </div>
            <div class="tx-financial">
              <span class="tx-amount ${isRefund ? 'text-danger' : ''}" style="${isRefund ? 'color: var(--danger); font-weight: 700;' : ''}">${displayAmount.toFixed(2)}€</span>
              <div class="tx-qty">${tx.itemsCount} art.</div>
            </div>
          </button>
        `;
      }).join('');

      return `
        <section class="tx-day-group">
          <div class="tx-day-header">
            <span>${formatTransactionDayLabel(dayKey)}</span>
            <strong>${transactions.length} ticket${transactions.length !== 1 ? 's' : ''} · ${activeFilter === 'all' || activeFilter === 'cash' ? 'Neto ' : ''}${dayTotal.toFixed(2)}€</strong>
          </div>
          ${paymentSummary.withdrawnTips > 0 ? `
            <div class="tx-card tx-tip-withdrawal">
              <div class="tx-meta">
                <span class="tx-table-name">Retirada de propinas</span>
                <span class="tx-date-method">Efectivo · Propinas cobradas con tarjeta</span>
              </div>
              <div class="tx-financial"><span class="tx-amount text-danger">-${paymentSummary.withdrawnTips.toFixed(2)}€</span></div>
            </div>
          ` : ''}
          ${rows}
        </section>
      `;
    }).join('');

  return `
    <div class="tx-list-container">
      <div class="tx-header-row">
        <h2 class="tx-header">Historial de Ventas</h2>
        <button class="tx-filter-toggle ${transactionsFiltersOpen || activeFilter !== 'all' ? 'is-active' : ''}" id="tx-filter-toggle-btn" type="button" aria-label="Filtrar transacciones">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 5h18" />
            <path d="M7 12h10" />
            <path d="M10 19h4" />
          </svg>
          ${activeFilter !== 'all' ? `<span>${escapeHtml(filterLabel)}</span>` : ''}
        </button>
      </div>
      ${clubServerEnabled && state.auth.profile?.role === 'admin' ? `
        <button type="button" class="gift-register-open" id="gift-register-open">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <rect x="2" y="5" width="20" height="14" rx="3"/><path d="M2 11h20M10 5v14M10 11C1 10 8 4 10 11c2-7 9-1 0 0z"/>
          </svg>
          Tarjetas regalo <small>Todas las fechas</small><span aria-hidden="true">›</span>
        </button>` : ''}
      <div class="tx-date-selector" aria-label="Seleccionar día de transacciones">
        <button class="tx-date-step" id="tx-date-prev" type="button" aria-label="Día anterior" title="Día anterior">
          <span aria-hidden="true">&larr;</span>
        </button>
        <input id="tx-date-input" type="date" value="${selectedDate}" max="${todayKey}" aria-label="Fecha de transacciones">
        <button class="tx-date-step" id="tx-date-next" type="button" aria-label="Día siguiente" title="Día siguiente" ${selectedDate >= todayKey ? 'disabled' : ''}>
          <span aria-hidden="true">&rarr;</span>
        </button>
      </div>
      ${filtersHtml}
      <div class="tx-history-list">
        ${giftRows}
        ${state.salesHistoryLoading
          ? '<p class="tx-empty-state">Cargando transacciones...</p>'
          : daySections.length > 0
            ? daySections
            : giftRows ? '' : '<p class="tx-empty-state">No hay transacciones cobradas este día</p>'}
      </div>
    </div>
  `;
}

function renderOfflineBanner(state = store.state) {
  const offline = state.offline || {};
  if (offline.mode === 'emergency') {
    return `
      <div class="offline-banner offline-banner--emergency">
        <div><strong>Modo de emergencia</strong><span>${offline.pending || 0} operaciones pendientes de sincronizar.</span></div>
        <div class="offline-banner__actions">
          <a class="offline-banner__button" href="./kds.html">Cocina local</a>
          ${navigator.onLine !== false ? '<button class="offline-banner__button" id="offline-sync-now-btn">Sincronizar</button>' : ''}
        </div>
      </div>`;
  }
  if (!offline.degraded) return '';
  if (offline.designated) {
    return `
      <div class="offline-banner">
        <div><strong>Sin conexión con Supabase</strong><span>Los cobros están bloqueados. Un responsable puede activar Emergencia desde Ajustes.</span></div>
      </div>`;
  }
  return `
    <div class="offline-banner offline-banner--blocked">
      <div><strong>Dispositivo en espera</strong><span>Los cobros offline solo están permitidos en el TPV de emergencia.</span></div>
    </div>`;
}

async function showReceiptQrModal(transactionId) {
  const tx = store.ensureTransactionReceiptToken(transactionId);
  if (!tx?.receiptToken) {
    showToast('No se pudo generar el enlace del ticket.', 'error');
    return;
  }
  if (tx.syncStatus === 'pending') {
    showToast('El enlace y el QR estaran disponibles cuando este ticket termine de sincronizarse.', 'warning');
    return;
  }
  const txDisplayNumber = tx.fiscalData?.fiscalNumber || tx.id;

  const ticketUrl = new URL(`ticket.html?t=${encodeURIComponent(tx.receiptToken)}`, window.location.href).href;
  let qrDataUrl = '';

  try {
    qrDataUrl = await QRCode.toDataURL(ticketUrl, {
      width: 280,
      margin: 1,
      color: {
        dark: '#111111',
        light: '#ffffff'
      }
    });
  } catch (err) {
    showToast('No se pudo generar el QR del ticket.', 'error');
    return;
  }

  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.innerHTML = `
    <div class="modal-dialog receipt-qr-dialog">
      <div class="modal-header">
        <h3>Ticket para cliente</h3>
        <button class="modal-close-btn tx-detail-close-btn" id="receipt-qr-close-btn" aria-label="Cerrar QR">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <div class="receipt-qr-body">
        <img class="receipt-qr-image" src="${qrDataUrl}" alt="QR del ticket ${txDisplayNumber}">
        <div class="receipt-qr-meta">
          <strong>${txDisplayNumber}</strong>
          <span>${tx.date} • ${Number(tx.total || 0).toFixed(2)}€</span>
        </div>
        <p>El cliente puede escanear este QR para ver el ticket en su móvil y descargarlo si lo necesita.</p>
        <button class="pay-btn-opt" id="receipt-copy-link-btn">Copiar enlace</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
  modal.querySelector('#receipt-qr-close-btn').addEventListener('click', () => modal.remove());
  modal.querySelector('#receipt-copy-link-btn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(ticketUrl);
      showToast('Enlace del ticket copiado.', 'success');
    } catch (err) {
      window.prompt('Copia el enlace del ticket:', ticketUrl);
    }
  });
  modal.addEventListener('click', (event) => {
    if (event.target === modal) modal.remove();
  });
}

const customerInvoicesEnabled = import.meta.env.VITE_CUSTOMER_INVOICES_ENABLED === 'true' && clubServerEnabled;
const canManageInvoiceLinks = () => ['admin','manager'].includes(store.state.auth.profile?.role);
function invoiceAccess() {
  const staffId = store.state.auth.profile?.id;
  const checkSession = () => {
    if (!staffId || store.state.auth.profile?.id !== staffId || clubPinBridge?.currentStaff() !== staffId) {
      throw Error('Vuelve a entrar con tu PIN para acceder a las facturas.');
    }
  };
  return {canManage:canManageInvoiceLinks(), call:async(action,payload)=>{
    if (store.isEmergencyMode() || !navigator.onLine) throw Error('Las facturas requieren conexión.');
    await clubPinBridge?.ready();
    checkSession();
    const result = await clubPinBridge.action(action,payload);
    checkSession();
    return result;
  }};
}

function showTransactionDetailModal(transactionId) {
  const tx = store.state.transactions.find(item => item.id === transactionId);
  if (!tx) return;

  const total = Number(tx.total || 0);
  const tipAmount = tx.type === 'refund' ? 0 : Math.max(0, Number(tx.tipAmount || 0));
  const totalCharged = Number(tx.totalCharged ?? (total + tipAmount));
  const fiscal = tx.fiscalData || null;
  const txDisplayNumber = fiscal?.fiscalNumber || tx.id;
  const legal = tx.legalData || {};
  const taxRate = Number(legal.taxRate || 0);
  const taxName = legal.taxName || "IGIC";
  const baseImponible = total / (1 + (taxRate / 100));
  const cuotaImpuesto = total - baseImponible;
  const paymentSummary = summarizePayments(tx);
  const paymentRowsHTML = paymentSummary.rows.map((payment, index) => `
    <div class="tx-detail-payment-row">
      <span>Pago ${index + 1} · ${payment.method}${payment.provider ? ` · ${payment.provider}` : ''}</span>
      <strong>${Number(payment.amount || 0).toFixed(2)}€</strong>
    </div>
  `).join('');

  const items = Array.isArray(tx.items) ? tx.items : [];
  const itemsHTML = items.length > 0 ? items.map(item => `
    <div class="tx-detail-item">
      <div class="tx-detail-item-main">
        <div>
          <span class="tx-detail-item-name">${item.name}</span>
          <span class="tx-detail-item-unit">${Number(item.price || 0).toFixed(2)}€ x ud.</span>
          ${(item.selectedOptions || []).length > 0 ? `
            <div class="tx-detail-options">
              ${(item.selectedOptions || []).map(opt => `
                <div class="tx-detail-option-row">
                  <span>+ ${opt.name} (x${opt.qty})</span>
                  <span>+${(Number(opt.price || 0) * Number(opt.qty || 1)).toFixed(2)}€</span>
                </div>
              `).join('')}
            </div>
          ` : ''}
          ${item.note ? `<div class="tx-detail-note">Nota: ${escapeHtml(item.note)}</div>` : ''}
          ${Number(item.discountAmount || 0) > 0 ? `
            <div class="tx-detail-note" style="color:var(--secondary);">
              ${escapeHtml(item.discountReason || 'Descuento')}: -${Number(item.discountAmount || 0).toFixed(2)}€${item.clubPromotion ? '' : ` (${Number(item.discountPercent || 0)}%)`}
            </div>
          ` : ''}
        </div>
        <span class="tx-detail-qty">x${item.qty}</span>
      </div>
      <strong>${Number(item.discountAmount || 0) > 0 ? `<span style="text-decoration:line-through; color:var(--text-muted); margin-right:6px;">${Number(item.grossTotal || 0).toFixed(2)}€</span>` : ''}${Number(item.total || 0).toFixed(2)}€</strong>
    </div>
  `).join('') : `
    <div class="tx-detail-empty">
      Esta transacción se registró antes de guardar el detalle de artículos.
    </div>
  `;

  // Refund block elements
  let refundStatusHTML = '';
  if (tx.type === 'refund') {
    refundStatusHTML = `
      <div style="background-color: rgba(239, 68, 68, 0.1); border: 1px solid rgba(239, 68, 68, 0.2); border-radius: var(--border-radius-sm); padding: 10px; margin-bottom: 12px; font-size: 0.85rem; color: var(--danger);">
        <strong>Tipo: Devolución</strong><br>
        <span>Devolución del ticket: ${tx.parentId}</span><br>
        ${tx.reason ? `<span>Motivo: ${tx.reason}</span>` : ''}
      </div>
    `;
  } else if (store.hasRefundForTransaction(tx.id)) {
    const refundedAmount = store.getRefundedAmountForTransaction(tx.id);
    refundStatusHTML = `
      <div style="background-color: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.2); border-radius: var(--border-radius-sm); padding: 10px; margin-bottom: 12px; font-size: 0.85rem; color: #f59e0b;">
        <strong>Estado: Devuelto</strong><br>
        <span>Importe devuelto: ${refundedAmount.toFixed(2)}€</span>
      </div>
    `;
  }

  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.innerHTML = `
    <div class="modal-dialog tx-detail-dialog">
      <div class="modal-header" style="flex-direction: column; align-items: flex-start; gap: 8px;">
        <div style="display:flex; justify-content:space-between; width:100%; align-items:center;">
          <h3 style="margin:0;">Factura Simplificada</h3>
          <button class="modal-close-btn tx-detail-close-btn" id="tx-detail-close-btn" aria-label="Cerrar detalle" style="margin:0;">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        <div class="tx-detail-emitter" style="font-size: 0.8rem; color: var(--text-muted); line-height: 1.4;">
          <strong>${escapeHtml(legal.businessName || legal.companyName || 'Datos fiscales no disponibles')}</strong><br>
          ${legal.companyName ? `${escapeHtml(legal.companyName)} · ` : ''}NIF: ${escapeHtml(legal.nif || 'No disponible')}<br>
          ${escapeHtml(legal.address || '')}
        </div>
      </div>
      <div class="tx-detail-body">
        ${refundStatusHTML}
        <div class="tx-detail-summary">
          <div>
            <span>Factura Nº</span>
            <strong>${txDisplayNumber}</strong>
          </div>
          ${fiscal?.hash ? `
            <div>
              <span>Ref. fiscal</span>
              <strong>${fiscal.hash.slice(0, 12)}</strong>
            </div>
          ` : ''}
          <div>
            <span>Fecha</span>
            <strong>${tx.date}</strong>
          </div>
          <div>
            <span>Método de pago</span>
            <strong>${paymentSummary.summary}</strong>
          </div>
          <div>
            <span>Art&iacute;culos</span>
            <strong>${tx.itemsCount} art.</strong>
          </div>
        </div>
        <div class="tx-detail-summary" data-transaction-identity></div>
        <div class="tx-detail-list">
          ${itemsHTML}
        </div>

        ${paymentSummary.count > 1 ? `
          <div class="tx-detail-payments">
            <div class="tx-detail-section-title">Desglose de cobro</div>
            ${paymentRowsHTML}
          </div>
        ` : ''}
        
        <div class="tx-detail-tax-breakdown" style="padding: 12px 0; border-bottom: 1px dashed var(--border-color); display: grid; gap: 6px; font-size: 0.85rem; color: var(--text-muted);">
          ${Number(tx.discountTotal || 0) > 0 ? `
            <div style="display:flex; justify-content:space-between;">
              <span>Subtotal antes de descuentos</span>
              <strong>${Number(tx.grossTotal || total).toFixed(2)}€</strong>
            </div>
            <div style="display:flex; justify-content:space-between; color:var(--secondary);">
              <span>Descuentos / invitaciones</span>
              <strong>-${Number(tx.discountTotal || 0).toFixed(2)}€</strong>
            </div>
          ` : ''}
          <div style="display:flex; justify-content:space-between;">
            <span>Base Imponible (${taxRate}%)</span>
            <strong>${baseImponible.toFixed(2)}€</strong>
          </div>
          <div style="display:flex; justify-content:space-between;">
            <span>${taxName} (${taxRate}% Incluido)</span>
            <strong>${cuotaImpuesto.toFixed(2)}€</strong>
          </div>
          ${tipAmount > 0 ? `
            <div style="display:flex; justify-content:space-between; padding-top:6px; border-top:1px dashed var(--border-color); color:var(--text-main);">
              <span>Propina en tarjeta</span>
              <strong>${tipAmount.toFixed(2)}€</strong>
            </div>
          ` : ''}
        </div>

        <div class="tx-detail-total">
          <span>${tx.type === 'refund' ? 'Total devuelto' : 'Total cobrado'}</span>
          <strong class="${tx.type === 'refund' ? 'text-danger' : ''}">${(tx.type === 'refund' ? total : totalCharged).toFixed(2)}€</strong>
        </div>
        <div style="display:flex; flex-direction:column; gap:8px;">
          ${tx.syncStatus === 'pending' ? `
            <div class="tx-detail-empty">Ticket pendiente de sincronizar. El QR publico se activara al recuperar la conexion.</div>
          ` : `
            <button class="pay-btn-opt primary tx-detail-share-btn" id="tx-detail-share-btn" style="height: 40px; font-size: 0.9rem;">
              Mostrar QR del ticket
            </button>
          `}
          ${store.canCorrectTransactionPayment(tx) ? `
            <button class="pay-btn-opt payment-correction-open-btn" id="tx-payment-correction-btn" style="height:40px; font-size:0.9rem; margin:0;">
              Corregir cobro
            </button>
          ` : ''}
          ${customerInvoicesEnabled && tx.type !== 'refund' ? `
            <button class="pay-btn-opt payment-correction-open-btn" id="tx-customer-invoice-btn" style="min-height:48px; margin:0;">Factura con datos del cliente</button>
          ` : ''}
          ${(store.canRefundTransaction(tx) && store.canIssueRefunds()) ? `
            <button class="pay-btn-opt danger tx-detail-refund-btn" id="tx-detail-refund-btn" style="height: 40px; font-size: 0.9rem; margin: 0;">
              Registrar Devolución
            </button>
          ` : ''}
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
  modal.querySelector('#tx-detail-close-btn').addEventListener('click', () => modal.remove());
  modal.querySelector('#tx-detail-share-btn')?.addEventListener('click', () => {
    showReceiptQrModal(tx.id);
  });

  const paymentCorrectionBtn = modal.querySelector('#tx-payment-correction-btn');
  modal.querySelector('#tx-customer-invoice-btn')?.addEventListener('click', () => {
    openCustomerInvoice({saleId:tx.id,...invoiceAccess()});
  });
  if (paymentCorrectionBtn) {
    paymentCorrectionBtn.addEventListener('click', () => {
      modal.remove();
      showPaymentCorrectionModal(tx);
    });
  }
  
  const identity = mountTransactionIdentity(modal.querySelector('[data-transaction-identity]'), tx,
    clubPinEnabled && tx.type !== 'refund' ? () => clubPinBridge.action('assignment', {sale_id: tx.id}) : null);
  if(clubPinEnabled && tx.type !== 'refund') { const b=document.createElement('button'); b.className='pay-btn-opt';b.textContent='Asignación de puntos Club';b.onclick=()=>showClubAssignment(tx,{onChange:identity.update});modal.querySelector('.tx-detail-body').append(b); }
  const refundBtn = modal.querySelector('#tx-detail-refund-btn');
  if (refundBtn) {
    refundBtn.addEventListener('click', () => {
      modal.remove();
      showRefundModal(tx);
    });
  }

  modal.addEventListener('click', (event) => {
    if (event.target === modal) modal.remove();
  });
}

function showPaymentCorrectionModal(transaction) {
  if (!store.canCorrectTransactionPayment(transaction)) {
    showToast('Este cobro no admite correcciones: turno cerrado, devolución o tarjeta regalo.', 'warning');
    return;
  }
  openPaymentCorrection({
    transaction,
    save: (...args) => store.correctTransactionPayments(...args),
    onSaved: updated => {
      showToast('Cobro corregido.', 'success');
      showTransactionDetailModal(updated.id);
    }
  });
}

function showRefundModal(tx) {
  if (!store.canIssueRefunds()) {
    showToast('Solo administrador o encargado pueden registrar devoluciones.', 'error');
    return;
  }

  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  
  modal.innerHTML = `
    <div class="modal-dialog refund-dialog" style="max-width: 400px; padding: 20px;">
      <div class="modal-header" style="padding-bottom: 12px; border-bottom: 1px solid var(--border-color); display:flex; justify-content:space-between; align-items:center;">
        <h3 style="margin:0;">Registrar Devolución</h3>
        <button class="modal-close-btn" id="refund-close-btn" aria-label="Cerrar modal" style="background:transparent; border:none; color:var(--text-muted); cursor:pointer;">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" style="width:20px; height:20px;">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <div class="modal-body" style="padding: 16px 0 0 0; display: grid; gap: 16px;">
        <div>
          <span style="font-size: 0.8rem; color: var(--text-muted); text-transform:uppercase; font-weight:700;">Ticket Original:</span>
          <strong style="display: block; font-size: 1.05rem; color: var(--text-main); margin-top:4px;">${tx.id} (${tx.total.toFixed(2)}€)</strong>
        </div>
        <form id="refund-form" style="display: grid; gap: 16px; margin: 0;">
          <div class="editor-form-group">
            <label class="editor-form-label" style="font-weight:700;">Importe a Devolver (€)</label>
            <input type="number" step="0.01" min="0.01" max="${tx.total}" class="editor-form-input" id="refund-amount-input" value="${tx.total.toFixed(2)}" required style="width:100%; padding:10px; background:var(--bg-main); border:1px solid var(--border-color); border-radius:var(--border-radius-sm); color:var(--text-main); font-size:1.1rem; font-weight:700;">
          </div>
          <div class="editor-form-group">
            <label class="editor-form-label" style="font-weight:700;">Motivo de la Devolución (Opcional)</label>
            <textarea class="editor-form-input" id="refund-reason-input" rows="3" placeholder="Ej: Error en cobro, producto defectuoso, etc." style="width:100%; padding:10px; background:var(--bg-main); border:1px solid var(--border-color); border-radius:var(--border-radius-sm); color:var(--text-main); font-family:var(--font-family); resize:none; font-size:0.9rem;"></textarea>
          </div>
          <div style="display: flex; gap: 12px; margin-top: 8px;">
            <button type="button" class="btn btn-secondary" id="refund-cancel-btn" style="flex: 1; height: 44px; font-weight:700;">Cancelar</button>
            <button type="submit" class="btn btn-primary pay-btn-opt danger" style="flex: 1; height: 44px; margin:0; font-weight:700; color:white !important; display:flex; align-items:center; justify-content:center;">Confirmar</button>
          </div>
        </form>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  const closeBtn = modal.querySelector('#refund-close-btn');
  const cancelBtn = modal.querySelector('#refund-cancel-btn');
  const form = modal.querySelector('#refund-form');

  const closeModal = () => modal.remove();
  closeBtn.addEventListener('click', closeModal);
  cancelBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = parseFloat(modal.querySelector('#refund-amount-input').value);
    const reason = modal.querySelector('#refund-reason-input').value.trim();

    if (isNaN(amount) || amount <= 0 || amount > tx.total) {
      showToast('Por favor, introduce un importe válido de devolución.', 'error');
      return;
    }

    const result = await store.registerRefund({
      parentTransactionId: tx.id,
      amount: amount,
      reason: reason
    });

    if (result) {
      if (clubEnabled && tx.loyaltyCustomer?.provider === 'club-esencia') {
        try { await clubAfterRefund(tx); }
        catch (_) { /* The saved sale/refund will be recovered by the Club queue. */ }
        showToast('Devolución registrada. Revisa sus puntos en Club Esencia; no se retiran automáticamente.', 'warning');
      }
      closeModal();
      if (!clubEnabled || tx.loyaltyCustomer?.provider !== 'club-esencia') showToast('Devolución registrada correctamente.', 'success');
    } else {
      showToast('Error al registrar la devolución.', 'error');
    }
  });
}

// 8. Ajustes View
function renderAjustesView(state) {
  const path = state.settingsPath;

  // Icons
  const chevron = `<svg class="settings-tree-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="m9 18 6-6-6-6"/></svg>`;
  const backArrow = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" style="width:18px; height:18px;"><path d="m15 18-6-6 6-6"/></svg>`;
  const firstPath = path[0];
  const restrictedSettingsPath =
    (firstPath === 'articulos' && !store.canManageCatalog()) ||
    (firstPath === 'menu-manager' && !store.canManageCatalog()) ||
    (firstPath === 'legal' && !store.canManageAccounting()) ||
    (firstPath === 'fidelidad' && !store.canManageLoyalty()) ||
    (firstPath === 'informes' && !store.canViewReports()) ||
    (firstPath === 'cierre' && !store.canCloseCash()) ||
    (firstPath === 'staff' && !store.canManageStaff());

  if (restrictedSettingsPath) {
    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Ajustes
          </button>
        </div>
        <div class="settings-editor-container">
          <h2 class="settings-nav-title">Sin permiso</h2>
          <p class="gemini-muted">Tu perfil no tiene acceso a este apartado.</p>
        </div>
      </div>
    `;
  }

  if (path.length === 0) {
    // 1. Root Settings Menu
    const tablesOptions = state.tables.map(t => {
      const isSelected = state.selectedTableId === t.id;
      return `<option value="${t.id}" ${isSelected ? 'selected' : ''}>${t.name} (${t.status === 'occupied' ? 'Ocupada' : t.status === 'pending-bill' ? 'Cuenta' : 'Libre'})</option>`;
    }).join('');

    const shiftSummary = store.getActiveShiftSummary();
    const shiftSinceText = shiftSummary.lastClosure?.closedAt
      ? `Desde ${new Date(shiftSummary.lastClosure.closedAt).toLocaleString('es-ES')}`
      : `Desde inicio del dia ${formatIsoDateEs(shiftSummary.businessDate)}`;
    const settingsMenuItems = [
      store.canManageCatalog() ? `
          <button class="settings-tree-item" id="settings-to-articulos">
            <span>Art&iacute;culos</span>
            ${chevron}
          </button>` : '',
      store.canManageCatalog() ? `
          <button class="settings-tree-item" id="settings-to-menu-manager">
            <span>
              <strong>Menu Manager</strong>
              <small>Disponibilidad y promociones del men&uacute; de clientes</small>
            </span>
            ${chevron}
          </button>` : '',
      store.canManageAccounting() ? `
          <button class="settings-tree-item" id="settings-to-legal">
            <span>Datos Fiscales</span>
            ${chevron}
          </button>` : '',
      `
        <button class="settings-tree-item" id="settings-open-accounting">
          <span>
            <strong>Contabilidad</strong>
            <small>Facturas, gastos, bancos e impuestos · requiere PIN administrador</small>
          </span>
          ${chevron}
        </button>`,
      store.canViewReports() ? `
          <button class="settings-tree-item" id="settings-to-informes">
            <span>Informes y Ventas</span>
            ${chevron}
          </button>` : '',
      store.canCloseCash() ? `
          <button class="settings-tree-item" id="settings-to-cierre">
            <span>Cierre de Caja</span>
            ${chevron}
          </button>` : '',
      clubServerEnabled && state.auth.profile?.role === 'admin' ? `
          <button class="settings-tree-item" id="settings-gift-mail">
            <span>Correo de tarjetas regalo</span>
            ${chevron}
          </button>` : '',
      customerInvoicesEnabled && canManageInvoiceLinks() ? `
          <button class="settings-tree-item" id="settings-invoice-customers">
            <span>Clientes de facturación</span>
            ${chevron}
          </button>` : '',
      store.canManageLoyalty() ? `
          <button class="settings-tree-item" id="settings-to-fidelidad">
            <span>Fidelidad</span>
            ${chevron}
          </button>` : '',
      store.canManageStaff() ? `
          <button class="settings-tree-item" id="settings-to-staff">
            <span>Personal y PIN</span>
            ${chevron}
          </button>` : ''
    ].join('');

    return `
      <div class="view-container">
        <h2 class="settings-nav-title">Ajustes</h2>
        <div class="settings-tree-list">
          ${settingsMenuItems}
          <div style="display:none;">
          <button class="settings-tree-item" id="settings-to-articulos">
            <span>Art&iacute;culos</span>
            ${chevron}
          </button>
          <button class="settings-tree-item" id="settings-to-legal">
            <span>Datos Fiscales</span>
            ${chevron}
          </button>
          <button class="settings-tree-item" id="settings-to-informes">
            <span>Informes y Ventas</span>
            ${chevron}
          </button>
          <button class="settings-tree-item" id="settings-to-cierre">
            <span>Cierre de Caja</span>
            ${chevron}
          </button>
          <button class="settings-tree-item" id="settings-to-fidelidad">
            <span>Fidelidad</span>
            ${chevron}
          </button>
          ${store.canManageStaff() ? `
            <button class="settings-tree-item" id="settings-to-staff">
              <span>Personal y PIN</span>
              ${chevron}
            </button>
          ` : ''}
          </div>
          
          <div style="margin-top: 24px; border-top: 1px solid var(--border-color); padding-top: 16px;">
            <div style="font-size: 0.8rem; font-weight: 600; text-transform: uppercase; color: var(--text-muted); margin-bottom: 8px;">Configuración de Dispositivo</div>

            <section class="offline-readiness-card">
              <div class="offline-readiness-card__head">
                <div>
                  <strong>Trabajo sin conexión</strong>
                  <span>${state.offline.designated ? 'Este es el TPV de emergencia' : 'Este dispositivo no está designado'}</span>
                </div>
                <span class="offline-readiness-pill ${state.offline.available && state.offline.hasCatalog && state.offline.hasOperationalSnapshot && state.offline.hasStaff && store.hasValidLegalProfile() ? 'is-ready' : ''}">
                  ${state.offline.available && state.offline.hasCatalog && state.offline.hasOperationalSnapshot && state.offline.hasStaff && store.hasValidLegalProfile() ? 'Preparado' : 'Incompleto'}
                </span>
              </div>
              <div class="offline-readiness-grid">
                <span>Base local <strong>${state.offline.available ? 'OK' : 'No disponible'}</strong></span>
                <span>Almacenamiento <strong>${state.offline.persistent ? 'Persistente' : 'Estándar'}</strong></span>
                <span>Espacio local <strong>${state.offline.storageQuota ? `${(Number(state.offline.storageUsage || 0) / 1048576).toFixed(1)} MB usados` : 'No disponible'}</strong></span>
                <span>Perfil fiscal <strong>${store.hasValidLegalProfile() ? 'Válido' : 'Incompleto'}</strong></span>
                <span>Pendientes <strong>${state.offline.pending || 0}</strong></span>
                <span>Conflictos <strong>${state.offline.conflicts || 0}</strong></span>
              </div>
              <div class="offline-readiness-actions">
                ${state.offline.designated && state.offline.degraded && state.offline.mode !== 'emergency' ? `
                  <button class="btn btn-primary" id="offline-settings-activate-btn">Activar Emergencia</button>` : ''}
                ${store.state.auth.role === 'admin' ? `
                  <button class="btn btn-secondary" id="offline-designate-btn">
                    ${state.offline.designated ? 'Quitar designación' : 'Designar este TPV'}
                  </button>` : ''}
                <button class="btn btn-secondary" id="offline-export-btn">Exportar respaldo</button>
                ${navigator.onLine !== false && Number(state.offline.pending || 0) > 0 ? '<button class="btn btn-primary" id="offline-settings-sync-btn">Sincronizar ahora</button>' : ''}
              </div>
              <small>Última sincronización: ${state.offline.lastSyncAt ? new Date(state.offline.lastSyncAt).toLocaleString('es-ES') : 'todavía no registrada'}</small>
            </section>
            
            <div class="settings-row" style="padding: 12px 0; border-bottom: 1px solid var(--border-color); display:flex; justify-content:space-between; align-items:center;">
              <div>
                <div class="settings-row-title" style="font-weight:600;">Comandera en Servicio</div>
                <div class="settings-row-desc" style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">Asignar ticket activo a una mesa</div>
              </div>
              <select id="settings-table-select" style="background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); font-family: var(--font-family); font-weight:600; padding: 6px 12px; border-radius: var(--border-radius-sm); outline:none;">
                <option value="direct" ${state.selectedTableId === null ? 'selected' : ''}>Venta Directa (Bar)</option>
                ${tablesOptions}
              </select>
            </div>

            <div class="settings-row" style="padding: 12px 0; border-bottom: 1px solid var(--border-color); display:flex; justify-content:space-between; align-items:center;">
              <div>
                <div class="settings-row-title" style="font-weight:600;">Tema Visual</div>
                <div class="settings-row-desc" style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">Elige la apariencia de la aplicación</div>
              </div>
              <div class="theme-select-group">
                <button class="theme-btn-opt ${state.theme === 'light' ? 'active' : ''}" data-theme="light">Claro</button>
                <button class="theme-btn-opt ${state.theme === 'dark' ? 'active' : ''}" data-theme="dark">Oscuro</button>
                <button class="theme-btn-opt ${state.theme === 'system' ? 'active' : ''}" data-theme="system">Sistema</button>
              </div>
            </div>

            <div class="settings-row" style="padding: 12px 0; border-bottom: 1px solid var(--border-color); display:flex; justify-content:space-between; align-items:center;">
              <div>
                <div class="settings-row-title" style="font-weight:600;">Resumen de Turno</div>
                <div class="settings-row-desc" style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">${shiftSinceText} &middot; ${shiftSummary.tickets} tickets</div>
              </div>
              <span style="font-weight:700; font-size:1.1rem; color:var(--secondary);">${shiftSummary.net.toFixed(2)}&euro;</span>
            </div>

            <div class="settings-row" style="padding: 12px 0; border-bottom: 1px solid var(--border-color); display:flex; justify-content:space-between; align-items:center; opacity:0.5;">
              <div>
                <div class="settings-row-title" style="font-weight:600;">Impresoras</div>
                <div class="settings-row-desc" style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">Ninguna impresora vinculada</div>
              </div>
              ${chevron}
            </div>

            <div class="settings-row" style="padding: 16px 0; display:${store.canResetTerminal() ? 'flex' : 'none'}; justify-content:space-between; align-items:center;">
              <div>
                <div class="settings-row-title" style="color:var(--danger); font-weight:600;">Restablecer Terminal</div>
                <div class="settings-row-desc" style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">Vaciar tickets y borrar transacciones</div>
              </div>
              <button class="btn btn-secondary" id="settings-reset-btn" style="height:36px; padding:0 12px; background: rgba(239, 68, 68, 0.1); border-color: rgba(239, 68, 68, 0.2); color: var(--danger); font-size: 0.85rem;">
                Restablecer
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (path.length === 1 && path[0] === 'menu-manager') {
    return renderMenuManagerHome(chevron);
  }

  if (path.length === 2 && path[0] === 'menu-manager' && path[1] === 'disponibilidad') {
    return renderMenuAvailability();
  }

  if (path.length === 2 && path[0] === 'menu-manager' && path[1] === 'promos') {
    return renderMenuPromos();
  }

  if (path.length === 1 && path[0] === 'fidelidad') {
    if (clubEnabled) return `<div class="settings-editor-container"><h2>Club Esencia</h2><p>Identifica al socio por su QR al cobrar. Cada euro completo suma un punto, sin niveles ni propinas.</p><button class="btn btn-primary" id="club-open-team">Acceso del equipo y puntos pendientes</button>${clubPinEnabled ? '<button class="btn btn-secondary" id="club-courtesy">Puntos de cortesía</button>' : ''}<p>Los canjes pendientes se consultan desde la ficha del socio durante el cobro. Las devoluciones de compras quedan señaladas para revisar sus puntos.</p><a href="https://esencia-club.pages.dev" target="_blank" rel="noopener noreferrer">Abrir clientes y recompensas en Club Esencia</a></div>`;
    const selected = loyaltyAdminSelectedCustomer;
    const dashboard = loyaltyAdminDashboard || {
      totalCustomers: 0,
      customersWithRfid: 0,
      totalPoints: 0,
      totalVisits: 0,
      totalSpent: 0,
      pendingVouchers: 0
    };
    const overview = loyaltyAdminOverview || {
      ...dashboard,
      active30d: 0,
      retention30d: 0,
      avgTicket: 0,
      expiringVouchers: 0,
      tierDistribution: [],
      topPromos: [],
      recentPurchases: []
    };
    const tabs = [
      ['resumen', 'Resumen'],
      ['clientes', 'Clientes'],
      ['promos', 'Promos'],
      ['canjes', 'Canjes']
    ];
    const tabButtons = tabs.map(([id, label]) => `
      <button class="loyalty-admin-tab-btn ${loyaltyAdminTab === id ? 'is-active' : ''}" data-loyalty-admin-tab="${id}">
        ${label}
      </button>
    `).join('');
    const customerRows = loyaltyAdminCustomers.map(customer => `
      <button class="loyalty-admin-row ${selected?.id === customer.id ? 'is-selected' : ''}" data-loyalty-customer-id="${customer.id}">
        <span>
          <strong>${escapeHtml(customer.name)}</strong>
          <small>${escapeHtml(customer.email || customer.phone || customer.rfidUid || 'Sin contacto')} · ${escapeHtml(customer.tier)} · ${customer.points.toLocaleString('es-ES')} pts</small>
        </span>
        <em>${Number(customer.totalSpent || 0).toFixed(2)}€</em>
      </button>
    `).join('');
    const purchaseRows = loyaltyAdminPurchases.map(purchase => `
      <div class="loyalty-admin-purchase-row">
        <span>${purchase.createdAt ? new Date(purchase.createdAt).toLocaleDateString('es-ES') : 'Sin fecha'}</span>
        <strong>${purchase.amount.toFixed(2)}€ · +${purchase.points} pts</strong>
      </div>
    `).join('');
    const promoRows = loyaltyAdminPromos.map(promo => `
      <div class="loyalty-admin-promo-row">
        <div>
          <strong>${escapeHtml(promo.title || 'Promo')}</strong>
          <small>${escapeHtml(promo.description || 'Sin descripcion')}</small>
          <span>${escapeHtml(promo.tag || promo.type || 'redeem')} · ${Number(promo.pointsRequired || 0).toLocaleString('es-ES')} pts${promo.expiry ? ` · hasta ${formatIsoDateEs(promo.expiry)}` : ''}</span>
        </div>
        <div class="loyalty-admin-actions">
          <button class="btn btn-secondary" data-loyalty-promo-edit-id="${promo.id}">Editar</button>
          <button class="btn ${promo.active ? 'btn-secondary' : 'btn-primary'}" data-loyalty-promo-toggle-id="${promo.id}" data-next-active="${promo.active ? 'false' : 'true'}">
            ${promo.active ? 'Pausar' : 'Activar'}
          </button>
        </div>
      </div>
    `).join('');
    const voucherRows = loyaltyAdminVouchers.map(voucher => `
      <div class="loyalty-admin-voucher-row">
        <div>
          <strong>${escapeHtml(voucher.customerName)}</strong>
          <small>${escapeHtml(voucher.promoTitle)} · ${escapeHtml(voucher.code || 'Sin codigo')}</small>
          <span>${Number(voucher.pointsCost || 0).toLocaleString('es-ES')} pts · ${voucher.redeemedAt ? new Date(voucher.redeemedAt).toLocaleDateString('es-ES') : 'Sin fecha'}</span>
        </div>
        <div class="loyalty-admin-actions">
          <button class="btn btn-primary" data-loyalty-voucher-use-id="${voucher.id}">Usado</button>
          <button class="btn btn-secondary" data-loyalty-voucher-cancel-id="${voucher.id}">Cancelar</button>
        </div>
      </div>
    `).join('');
    const tierRows = (overview.tierDistribution || []).map(tier => {
      const count = Number(tier.count || 0);
      const total = Math.max(Number(overview.totalCustomers || 0), 1);
      const width = Math.max(4, Math.round((count / total) * 100));
      return `
        <div class="loyalty-admin-tier-row">
          <span>${escapeHtml(tier.tier || 'Nivel')}</span>
          <div><i style="width:${width}%"></i></div>
          <strong>${count}</strong>
        </div>
      `;
    }).join('');
    const topPromoRows = (overview.topPromos || []).map(promo => `
      <div class="loyalty-admin-mini-row">
        <span>
          <strong>${escapeHtml(promo.title || 'Promo')}</strong>
          <small>${Number(promo.used || 0)} usados · ${Number(promo.pending || 0)} pendientes</small>
        </span>
        <em>${Number(promo.total || 0)}</em>
      </div>
    `).join('');
    const recentPurchaseRows = (overview.recentPurchases || []).map(purchase => `
      <div class="loyalty-admin-mini-row">
        <span>
          <strong>${escapeHtml(purchase.customerName || 'Cliente')}</strong>
          <small>${purchase.createdAt ? new Date(purchase.createdAt).toLocaleDateString('es-ES') : 'Sin fecha'} · +${Number(purchase.points || 0)} pts</small>
        </span>
        <em>${Number(purchase.amount || 0).toFixed(2)}€</em>
      </div>
    `).join('');
    const overviewPane = `
      <div class="loyalty-admin-overview-grid">
        <div class="loyalty-admin-kpi-card"><span>Activos 30 dias</span><strong>${Number(overview.active30d || 0).toLocaleString('es-ES')}</strong><small>${Number(overview.retention30d || 0).toFixed(0)}% de la base</small></div>
        <div class="loyalty-admin-kpi-card"><span>Ticket medio</span><strong>${Number(overview.avgTicket || 0).toFixed(2)}€</strong><small>compras fidelizadas</small></div>
        <div class="loyalty-admin-kpi-card"><span>Canjes pendientes</span><strong>${Number(overview.pendingVouchers || 0).toLocaleString('es-ES')}</strong><small>${Number(overview.expiringVouchers || 0)} caducan pronto</small></div>
        <div class="loyalty-admin-kpi-card"><span>Puntos vivos</span><strong>${Number(overview.totalPoints || 0).toLocaleString('es-ES')}</strong><small>${Number(overview.totalVisits || 0).toLocaleString('es-ES')} visitas</small></div>
      </div>
      <div class="loyalty-admin-layout">
        <div class="loyalty-admin-card">
          <div class="loyalty-admin-section-title">Distribucion por nivel</div>
          ${tierRows || '<p class="gemini-muted">Sin datos de niveles.</p>'}
        </div>
        <div class="loyalty-admin-card">
          <div class="loyalty-admin-section-title">Promos mas canjeadas</div>
          ${topPromoRows || '<p class="gemini-muted">Sin canjes todavia.</p>'}
        </div>
      </div>
      <div class="loyalty-admin-card">
        <div class="loyalty-admin-section-title">Ultimas compras fidelizadas</div>
        ${recentPurchaseRows || '<p class="gemini-muted">Sin compras recientes.</p>'}
      </div>
    `;
    const clientsPane = `
      <div class="loyalty-admin-search">
        <input class="search-input" id="loyalty-admin-search-input" value="${escapeHtml(loyaltyAdminQuery)}" placeholder="Buscar cliente, email, telefono o RFID">
        <button class="btn btn-primary" id="loyalty-admin-search-btn" ${loyaltyAdminLoading ? 'disabled' : ''}>
          ${loyaltyAdminLoading ? '...' : 'Buscar'}
        </button>
      </div>
      <div class="loyalty-admin-layout">
        <div class="loyalty-admin-list">
          <div class="loyalty-admin-section-title">Clientes</div>
          ${customerRows || `<p class="gemini-muted">${loyaltyAdminLoading ? 'Cargando clientes...' : 'Pulsa Actualizar. Si sigue vacio, ejecuta supabase/loyalty_admin_bridge.sql en la base de fidelidad.'}</p>`}
        </div>
        <div class="loyalty-admin-detail">
          ${selected ? `
            <div class="loyalty-admin-card">
              <div class="loyalty-admin-detail-head">
                <span>
                  <strong>${escapeHtml(selected.name)}</strong>
                  <small>${escapeHtml(selected.email || 'Sin email')} · ${escapeHtml(selected.phone || 'Sin telefono')}</small>
                </span>
                <em>${escapeHtml(selected.tier)}</em>
              </div>
              <div class="loyalty-admin-metrics">
                <div><span>Puntos</span><strong>${selected.points.toLocaleString('es-ES')}</strong></div>
                <div><span>Visitas</span><strong>${selected.visits}</strong></div>
                <div><span>Gastado</span><strong>${selected.totalSpent.toFixed(2)}€</strong></div>
                <div><span>RFID</span><strong>${escapeHtml(selected.rfidUid || '-')}</strong></div>
              </div>
              <div class="loyalty-admin-card-footer">
                <button class="btn btn-secondary" id="loyalty-admin-edit-customer-btn">Editar cliente</button>
              </div>
            </div>
            <div class="loyalty-admin-card">
              <div class="loyalty-admin-section-title">Ultimas compras</div>
              ${purchaseRows || '<p class="gemini-muted">Sin compras recientes.</p>'}
            </div>
          ` : `
            <div class="loyalty-admin-empty">
              <strong>Selecciona un cliente</strong>
              <span>Aqui veremos su ficha, puntos, RFID y compras recientes.</span>
            </div>
          `}
        </div>
      </div>
    `;
    const promosPane = `
      <div class="loyalty-admin-section-head">
        <span>
          <strong>Promociones</strong>
          <small>Se guardan en la base de fidelidad y aparecen en la app del cliente segun su estado.</small>
        </span>
        <button class="btn btn-primary" id="loyalty-admin-create-promo-btn">Nueva promo</button>
      </div>
      <div class="loyalty-admin-list">
        ${promoRows || `<p class="gemini-muted">${loyaltyAdminLoading ? 'Cargando promos...' : 'No hay promos para mostrar.'}</p>`}
      </div>
    `;
    const vouchersPane = `
      <div class="loyalty-admin-section-head">
        <span>
          <strong>Canjes pendientes</strong>
          <small>Marca como usado cuando entregues la promo o cancela para devolver puntos.</small>
        </span>
      </div>
      <div class="loyalty-admin-list">
        ${voucherRows || `<p class="gemini-muted">${loyaltyAdminLoading ? 'Cargando canjes...' : 'No hay canjes pendientes.'}</p>`}
      </div>
    `;
    const activePane = loyaltyAdminTab === 'promos'
      ? promosPane
      : loyaltyAdminTab === 'canjes'
      ? vouchersPane
      : loyaltyAdminTab === 'resumen'
      ? overviewPane
      : clientsPane;
    const createButton = loyaltyAdminTab === 'clientes'
      ? '<button class="btn btn-primary" id="loyalty-admin-create-btn" style="height:36px; padding:0 12px; font-size:0.85rem; background-color:var(--secondary); color:white;">Nuevo</button>'
      : '';

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Ajustes
          </button>
          <button class="btn btn-secondary" id="loyalty-admin-refresh-btn" style="height:36px; padding:0 12px; font-size:0.85rem;">
            Actualizar
          </button>
          ${createButton}
        </div>
        <h2 class="settings-nav-title">Fidelidad</h2>
        <div class="settings-editor-container loyalty-admin-panel">
          ${isLoyaltyConfigured ? `
            <div class="loyalty-admin-dashboard">
              <div><span>Clientes</span><strong>${dashboard.totalCustomers.toLocaleString('es-ES')}</strong></div>
              <div><span>Con RFID</span><strong>${dashboard.customersWithRfid.toLocaleString('es-ES')}</strong></div>
              <div><span>Puntos vivos</span><strong>${dashboard.totalPoints.toLocaleString('es-ES')}</strong></div>
              <div><span>Canjes pendientes</span><strong>${dashboard.pendingVouchers.toLocaleString('es-ES')}</strong></div>
              <div><span>Visitas</span><strong>${dashboard.totalVisits.toLocaleString('es-ES')}</strong></div>
              <div><span>Gasto fidelizado</span><strong>${dashboard.totalSpent.toFixed(2)}€</strong></div>
            </div>
            <div class="loyalty-admin-tabs">${tabButtons}</div>
            ${loyaltyAdminError ? `<p class="payment-loyalty-status" style="color:var(--danger);">${escapeHtml(loyaltyAdminError)}</p>` : ''}
            ${activePane}
          ` : `
            <p class="gemini-muted">Falta configurar la conexión con la base de fidelidad. Revisa VITE_LOYALTY_SUPABASE_URL y VITE_LOYALTY_SUPABASE_ANON_KEY.</p>
          `}
        </div>
      </div>
    `;
  }

  if (path.length === 1 && path[0] === 'cierre') {
    const selectedDate = state.selectedReportDate || new Date().toISOString().slice(0, 10);
    const selectedMonth = state.selectedReportMonth || selectedDate.slice(0, 7);
    const lastClosureForDate = store.getLatestCashClosure(selectedDate);
    const shiftStartAt = lastClosureForDate?.closedAt || null;
    const summary = store.getCashClosureSummary(selectedDate, {
      sinceTime: shiftStartAt ? new Date(shiftStartAt).getTime() : 0
    });
    const nextShiftNumber = store.getNextCashClosureShiftNumber(selectedDate);
    const monthClosures = state.cashClosures
      .filter(item => String(item.businessDate || '').startsWith(selectedMonth))
      .sort((a, b) => {
        const byDate = String(a.businessDate).localeCompare(String(b.businessDate));
        return byDate || Number(a.shiftNumber || 1) - Number(b.shiftNumber || 1);
      });
    const monthGiftIssues = state.posGiftIssues.filter(row => store.toLocalDateKey(new Date(row.created_at)).startsWith(selectedMonth));
    const monthSalesDates = [...new Set(state.transactions
      .filter(tx => store.getTransactionDateKey(tx).startsWith(selectedMonth) && tx.type !== 'refund')
      .map(tx => store.getTransactionDateKey(tx)).concat(monthGiftIssues.map(row => store.toLocalDateKey(new Date(row.created_at)))))]
      .sort();
    const missingClosureDates = monthSalesDates.filter(date => {
      const latestForDate = store.getLatestCashClosure(date);
      if (!latestForDate) return true;
      const latestSaleTime = Math.max(...state.transactions
        .filter(tx => store.getTransactionDateKey(tx) === date && tx.type !== 'refund')
        .map(tx => store.getTransactionDate(tx).getTime()), ...monthGiftIssues
          .filter(row => store.toLocalDateKey(new Date(row.created_at)) === date).map(row => Date.parse(row.created_at)));
      return latestSaleTime > new Date(latestForDate.closedAt || `${date}T23:59:59`).getTime();
    });
    const monthClosureRows = monthClosures.map(closure => `
      <div class="gemini-summary-row">
        <span>${formatIsoDateEs(closure.businessDate)} · ${escapeHtml(closure.staffName || closure.staff?.name || 'Sin usuario')}</span>
        <strong>${Number(closure.cashDifference || 0).toFixed(2)}€ / ${Number(closure.cardDifference || 0).toFixed(2)}€</strong>
      </div>
    `).join('');
    const activeDraft = cashClosureDraft?.businessDate === selectedDate
      ? cashClosureDraft
      : null;
    const openingCashValue = activeDraft?.openingCash ?? '100';
    const countedCashValue = activeDraft?.countedCash ?? '';
    const bbvaTotalValue = activeDraft?.bbvaTotal ?? String(summary.expectedCard || '');
    const notesValue = activeDraft?.notes ?? '';
    const openingCash = parseFloat(openingCashValue || '0');
    const countedCash = parseFloat(countedCashValue || '0');
    const bbvaTotal = parseFloat(bbvaTotalValue || '0');
    const expectedDrawer = openingCash + summary.expectedCash;
    const cashDifference = 0;
    const cardDifference = bbvaTotal - summary.expectedCard;
    const disabledAttr = '';

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Ajustes
          </button>
        </div>
        <h2 class="settings-nav-title">Cierre de Caja</h2>
        <div class="settings-editor-container">
          <div style="display:grid; gap:12px; margin-bottom:16px;">
            <div class="accounting-month-bar">
              <label>Mes para asesoria</label>
              <input type="month" id="cash-closure-export-month-input" value="${selectedMonth}">
            </div>
            <button type="button" class="btn btn-secondary" id="cash-closure-export-btn" style="height:44px;" ${monthClosures.length ? '' : 'disabled'}>
              Exportar cierres Excel
            </button>
            <div class="gemini-muted" style="padding:12px; border:1px solid var(--border-color); border-radius:var(--border-radius-md); background:var(--bg-item);">
              <strong>${monthClosures.length}</strong> cierres guardados en este mes.
              ${monthClosureRows || '<div style="margin-top:8px;">Todavia no hay cierres guardados para exportar.</div>'}
            </div>
            ${missingClosureDates.length ? `
              <div class="gemini-muted needs-review" style="padding:12px; border:1px solid #f59e0b; border-radius:var(--border-radius-md); background:var(--bg-item);">
                Faltan cierres en dias con ventas: ${missingClosureDates.map(formatIsoDateEs).join(', ')}.
              </div>
            ` : monthSalesDates.length ? `
              <div class="gemini-muted" style="padding:12px; border:1px solid var(--secondary); border-radius:var(--border-radius-md); background:var(--bg-item);">
                Todos los dias con ventas de este mes tienen cierre guardado.
              </div>
            ` : ''}
          </div>
          ${store.cashClosurePersistenceReady ? '' : `
            <div class="gemini-muted" style="padding:12px; border:1px solid var(--border-color); border-radius:var(--border-radius-md); background:var(--bg-item);">
              Ejecuta <strong>sql/cash_closures_migration.sql</strong> en Supabase para poder guardar cierres.
            </div>
          `}
          <form id="cash-closure-form" style="display:grid; gap:16px;">
            <div class="accounting-month-bar">
              <label>Dia</label>
              <input type="date" id="cash-closure-date-input" value="${selectedDate}">
            </div>
            <div class="gemini-muted" style="padding:12px; border:1px solid var(--border-color); border-radius:var(--border-radius-md); background:var(--bg-item);">
              Cierre del turno ${nextShiftNumber}. ${shiftStartAt ? `Turno iniciado automaticamente tras el cierre de ${new Date(shiftStartAt).toLocaleString('es-ES')}.` : 'Primer turno registrado.'}
            </div>
            <div class="accounting-summary-grid">
              <div><span>Ventas netas</span><strong>${summary.netTotal.toFixed(2)}€</strong></div>
              <div><span>Ventas en efectivo</span><strong>${summary.cashPayments.toFixed(2)}€</strong></div>
              <div><span>Propinas tarjeta</span><strong>${summary.totalTips.toFixed(2)}€</strong></div>
              <div><span>Efectivo neto cajón</span><strong>${summary.expectedCash.toFixed(2)}€</strong></div>
              <div><span>Total esperado BBVA</span><strong>${summary.expectedCard.toFixed(2)}€</strong></div>
              <div><span>Regalo online Square</span><strong>${summary.squareGiftCardOnlineSales.toFixed(2)}€</strong></div>
              ${summary.giftIssueTotal ? `<div><span>Cobros por tarjetas regalo</span><strong>${summary.giftIssueTotal.toFixed(2)}€</strong><small>Efectivo ${summary.giftIssueCash.toFixed(2)}€ · SumUp ${summary.giftIssueSumUp.toFixed(2)}€ · BBVA ${summary.giftIssueBBVA.toFixed(2)}€</small></div>` : ''}
              <div><span>Devoluciones</span><strong>${summary.totalRefunds.toFixed(2)}€</strong></div>
              <div><span>Tickets</span><strong>${summary.transactionsCount}</strong></div>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
              <div class="editor-form-group">
                <label class="editor-form-label">Fondo inicial</label>
                <input type="number" step="0.01" min="0" class="editor-form-input" id="closure-opening-cash" value="${escapeHtml(openingCashValue)}" ${disabledAttr}>
              </div>
              <div class="editor-form-group">
                <label class="editor-form-label">Efectivo contado</label>
                <input type="number" step="0.01" min="0" class="editor-form-input" id="closure-counted-cash" value="${escapeHtml(countedCashValue)}" ${disabledAttr}>
              </div>
            </div>
            <div class="editor-form-group">
              <label class="editor-form-label">Total cierre datáfono BBVA</label>
              <input type="number" step="0.01" min="0" class="editor-form-input" id="closure-bbva-total" value="${escapeHtml(bbvaTotalValue)}" ${disabledAttr}>
            </div>
            <div class="accounting-summary-grid">
              <div><span>Cajón esperado</span><strong>${expectedDrawer.toFixed(2)}€</strong></div>
              <div class="${Math.abs(cashDifference) > 0.009 ? 'needs-review' : ''}"><span>Diferencia efectivo</span><strong>${cashDifference.toFixed(2)}€</strong></div>
              <div class="${Math.abs(cardDifference) > 0.009 ? 'needs-review' : ''}"><span>Diferencia BBVA</span><strong>${cardDifference.toFixed(2)}€</strong></div>
            </div>
            <div id="closure-live-preview" class="gemini-muted" data-expected-cash="${summary.expectedCash}" data-cash-payments="${summary.cashPayments}" data-total-tips="${summary.totalTips}" data-expected-card="${summary.expectedCard}" data-square-online="${summary.squareGiftCardOnlineSales}" style="padding:12px; border:1px solid var(--border-color); border-radius:var(--border-radius-md); background:var(--bg-item);">
              Introduce el efectivo contado y pulsa Calcular descuadre antes de cerrar el turno.
            </div>
            <button type="button" class="btn btn-secondary" id="closure-calc-btn" style="height:44px;">
              Calcular descuadre
            </button>
            <div class="editor-form-group">
              <label class="editor-form-label">Notas</label>
              <textarea class="editor-form-input" id="closure-notes" rows="3" placeholder="Descuadres, incidencias, observaciones..." ${disabledAttr}>${escapeHtml(notesValue)}</textarea>
            </div>
            <button type="submit" class="btn btn-primary" style="height:48px; background-color:var(--secondary);" ${store.cashClosurePersistenceReady && store.canCloseCash() && !state.salesHistoryLoading ? '' : 'disabled'}>
              Guardar cierre de turno
            </button>
            ${lastClosureForDate ? `<p class="gemini-muted">Ultimo cierre de este dia: ${new Date(lastClosureForDate.closedAt).toLocaleString('es-ES')}</p>` : ''}
          </form>
        </div>
      </div>
    `;
  }

  if (path.length === 1 && path[0] === 'staff' && store.canManageStaff()) {
    const permissionsRow = `
      <button class="settings-tree-item" id="settings-to-role-permissions">
        <span>
          <strong>Permisos por rol</strong>
          <small>Otorgar o revocar accesos de encargado y staff</small>
        </span>
        ${chevron}
      </button>
    `;
    const staffRows = state.staffProfiles.map(profile => `
      <button class="settings-tree-item staff-row" data-edit-staff-id="${profile.id}">
        <span>
          <strong>${profile.display_name}</strong>
          <small>${store.getRoleLabel(profile.role)} · ${profile.pin_code ? 'PIN configurado' : 'Sin PIN'} · ${profile.active ? 'Activo' : 'Inactivo'}</small>
        </span>
        ${chevron}
      </button>
    `).join('');

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Ajustes
          </button>
          <button class="btn btn-primary" id="settings-create-staff-btn" style="height:36px; padding:0 12px; font-size:0.85rem; background-color:var(--secondary);">
            Nuevo
          </button>
        </div>
        <h2 class="settings-nav-title">Personal</h2>
        <div class="settings-tree-list">
          ${permissionsRow}
          ${staffRows || '<p style="padding:24px; text-align:center; color:var(--text-muted);">No hay perfiles de personal.</p>'}
        </div>
      </div>
    `;
  }

  if (path.length === 2 && path[0] === 'staff' && path[1] === 'permisos' && store.canManageStaff()) {
    const permissions = state.rolePermissions || {};
    const permissionLabels = [
      ['accessSettings', 'Entrar en Ajustes'],
      ['manageCatalog', 'Gestionar articulos y cuadricula'],
      ['manageAccounting', 'Gestionar datos fiscales del TPV'],
      ['viewReports', 'Ver y exportar informes'],
      ['closeCash', 'Cerrar caja'],
      ['issueRefunds', 'Registrar devoluciones'],
      ['resetTerminal', 'Restablecer terminal'],
      ['manageStaff', 'Gestionar personal'],
      ['managePermissions', 'Gestionar permisos'],
      ['manageLoyalty', 'Gestionar fidelidad']
    ];
    const renderRolePermissions = (role, label) => `
      <div class="settings-editor-container" style="margin-bottom:16px;">
        <h3 style="margin:0 0 12px;">${label}</h3>
        ${permissionLabels.map(([key, text]) => `
          <label class="staff-active-toggle">
            <input type="checkbox" class="role-permission-input" data-role="${role}" data-permission="${key}" ${permissions?.[role]?.[key] ? 'checked' : ''}>
            <span>${text}</span>
          </label>
        `).join('')}
      </div>
    `;

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Personal
          </button>
        </div>
        <h2 class="settings-nav-title">Permisos por rol</h2>
        ${renderRolePermissions('manager', 'Encargado')}
        ${renderRolePermissions('staff', 'Staff')}
      </div>
    `;
  }

  if (path.length >= 2 && path[0] === 'staff' && store.canManageStaff()) {
    const isNew = path[1] === 'nuevo';
    const profile = isNew ? null : state.staffProfiles.find(item => item.id === path[1]);
    if (!isNew && !profile) {
      return '<div class="view-container"><p style="padding:24px;">Empleado no encontrado.</p></div>';
    }

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Personal
          </button>
        </div>
        <h2 class="settings-nav-title">${isNew ? 'Nuevo empleado' : 'Editar empleado'}</h2>
        <div class="settings-editor-container">
          <form id="settings-staff-form" data-staff-id="${profile?.id || ''}" style="display:grid; gap:16px;">
            <div class="editor-form-group">
              <label class="editor-form-label">Nombre</label>
              <input type="text" class="editor-form-input" id="staff-display-name" value="${profile?.display_name || ''}" required placeholder="Ej. Camarero 1">
            </div>
            <div class="editor-form-group">
              <label class="editor-form-label">Rol</label>
              <select class="editor-form-input" id="staff-role" required>
                <option value="staff" ${profile?.role === 'staff' ? 'selected' : ''}>Staff</option>
                <option value="manager" ${profile?.role === 'manager' ? 'selected' : ''}>Encargado</option>
                <option value="admin" ${profile?.role === 'admin' ? 'selected' : ''}>Administrador</option>
              </select>
            </div>
            <div class="editor-form-group">
              <label class="editor-form-label">Codigo PIN (4 a 8 digitos)</label>
              <input type="password" inputmode="numeric" pattern="[0-9]{4,8}" maxlength="8" class="editor-form-input" id="staff-pin-code" value="${profile?.pin_code || ''}" required placeholder="Minimo 4, maximo 8 digitos">
            </div>
            <label class="staff-active-toggle">
              <input type="checkbox" id="staff-active" ${profile?.active === false ? '' : 'checked'}>
              <span>Empleado activo</span>
            </label>
            <button type="submit" class="btn btn-primary" style="height:48px; background-color:var(--secondary);">Guardar empleado</button>
            ${!isNew ? `
              <button type="button" class="btn btn-secondary" id="settings-delete-staff-btn" style="height:44px; color:var(--danger); border-color:rgba(239,68,68,.3); background:rgba(239,68,68,.08);">
                Eliminar empleado
              </button>
            ` : ''}
          </form>
        </div>
      </div>
    `;
  }

  // Datos Fiscales Form
  if (path.length === 1 && path[0] === 'legal') {
    const legal = state.legal || {};
    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Ajustes
          </button>
        </div>
        <h2 class="settings-nav-title">Datos Fiscales</h2>
        <div class="settings-editor-container">
          <form id="settings-legal-form" style="display: grid; gap: 16px;">
            <div class="editor-form-group">
              <label class="editor-form-label">Nombre Comercial (Marca)</label>
              <input type="text" class="editor-form-input" id="legal-business-name" value="${legal.businessName || ''}" required placeholder="Ej. Esencia Café">
            </div>
            <div class="editor-form-group">
              <label class="editor-form-label">Razón Social</label>
              <input type="text" class="editor-form-input" id="legal-company-name" value="${legal.companyName || ''}" required placeholder="Ej. Esencia Café S.L.">
            </div>
            <div class="editor-form-group">
              <label class="editor-form-label">NIF / CIF</label>
              <input type="text" class="editor-form-input" id="legal-nif" value="${legal.nif || ''}" required placeholder="Ej. B-87654321">
            </div>
            <div class="editor-form-group">
              <label class="editor-form-label">Dirección</label>
              <input type="text" class="editor-form-input" id="legal-address" value="${legal.address || ''}" required placeholder="Ej. Calle del Grano 12, 38001 Santa Cruz de Tenerife">
            </div>
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px;">
              <div class="editor-form-group">
                <label class="editor-form-label">Nombre del Impuesto</label>
                <input type="text" class="editor-form-input" id="legal-tax-name" value="${legal.taxName || ''}" required placeholder="Ej. IGIC">
              </div>
              <div class="editor-form-group">
                <label class="editor-form-label">Porcentaje (%)</label>
                <input type="number" step="0.01" min="0" class="editor-form-input" id="legal-tax-rate" value="${legal.taxRate ?? ''}" required placeholder="Ej. 7.00">
              </div>
            </div>
            <button type="submit" class="btn btn-primary" style="margin-top: 16px; height: 44px; font-weight: 600; background-color: var(--secondary);">
              Guardar Cambios
            </button>
          </form>
        </div>
      </div>
    `;
  }

  // 1c. Informes y Ventas
  if (path.length === 1 && path[0] === 'informes') {
    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Ajustes
          </button>
        </div>
        <h2 class="settings-nav-title">Informes de Ventas</h2>
        <div class="settings-tree-list">
          <button class="settings-tree-item" id="settings-to-informes-diario">
            <div>
              <div style="font-weight: 600;">Informe Diario</div>
              <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 2px;">Ventas detalladas, métodos de pago y devoluciones de un día específico</div>
            </div>
            ${chevron}
          </button>
          <button class="settings-tree-item" id="settings-to-informes-mensual">
            <div>
              <div style="font-weight: 600;">Informe Mensual</div>
              <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 2px;">Resumen mensual y desglose diario de facturación</div>
            </div>
            ${chevron}
          </button>
        </div>
      </div>
    `;
  }

  if (path.length === 2 && path[0] === 'informes' && path[1] === 'diario') {
    const getTxDate = (tx) => {
      if (tx.createdAt) return new Date(tx.createdAt);
      if (tx.date) {
        const [datePart, timePart] = tx.date.split(', ');
        const [day, month, year] = datePart.split('/').map(Number);
        const [hour, minute] = timePart.split(':').map(Number);
        return new Date(year, month - 1, day, hour, minute);
      }
      return new Date();
    };

    const getTxDateKey = (tx) => {
      const d = getTxDate(tx);
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return `${yyyy}-${mm}-${dd}`;
    };

    const selectedDate = state.selectedReportDate || new Date().toISOString().slice(0, 10);
    const dayTx = state.transactions.filter(tx => getTxDateKey(tx) === selectedDate);

    const dailyReport = buildSalesReport(dayTx, {
      getTransactionDate: getTxDate,
      getPayments: getPaymentBreakdown
    });
    const totalGross = dailyReport.grossSales;
    const totalRefunds = dailyReport.refunds;
    const totalDiscounts = dailyReport.discounts;
    const totalTips = dailyReport.tips;
    const totalNet = dailyReport.netSales;
    const paymentMethods = {
      Efectivo: dailyReport.paymentMethods[REPORT_PAYMENT_METHODS.CASH],
      Tarjeta: dailyReport.paymentMethods[REPORT_PAYMENT_METHODS.CARD],
      'Tarjeta Regalo': dailyReport.paymentMethods[REPORT_PAYMENT_METHODS.GIFT_CARD]
    };
    const paymentReconciliation = {
      transactionNet: dailyReport.netSales,
      paymentNet: dailyReport.paymentNet,
      difference: dailyReport.paymentDifference,
      isBalanced: dailyReport.isPaymentBalanced
    };

    // El informe es el libro vivo de ventas; los cierres son fotografias inmutables
    // que deben conciliar con la parte ya cerrada de ese libro.
    const dayClosures = state.cashClosures
      .filter(closure => closure.businessDate === selectedDate)
      .sort((a, b) => new Date(a.closedAt || 0) - new Date(b.closedAt || 0));
    const latestDayClosure = dayClosures[dayClosures.length - 1] || null;
    const latestClosureTime = latestDayClosure ? new Date(latestDayClosure.closedAt || 0).getTime() : 0;
    const closedDayTx = latestDayClosure
      ? dayTx.filter(tx => getTxDate(tx).getTime() <= latestClosureTime)
      : [];
    const closedReportNet = closedDayTx.reduce((sum, tx) => sum + Number(tx.total || 0), 0);
    const closedReportTickets = closedDayTx.filter(tx => tx.type !== 'refund').length;
    const closuresNet = dayClosures.reduce((sum, closure) => (
      sum + Number(closure.totalSales || 0) - Number(closure.totalRefunds || 0)
    ), 0);
    const closuresTickets = dayClosures.reduce((sum, closure) => (
      sum + Number(closure.transactionsCount || 0)
    ), 0);
    const reconciliationDifference = Number((closedReportNet - closuresNet).toFixed(2));
    const reconciliationMatches = dayClosures.length > 0 &&
      Math.abs(reconciliationDifference) < 0.01 &&
      closedReportTickets === closuresTickets;
    const openShiftTx = latestDayClosure
      ? dayTx.filter(tx => getTxDate(tx).getTime() > latestClosureTime)
      : dayTx;
    const reconciliationHtml = dayClosures.length === 0
      ? `<div class="gemini-muted" style="margin:0 16px 16px; padding:12px; border:1px solid var(--border-color); border-radius:var(--border-radius-md); background:var(--bg-item);">
          Dia abierto: el informe muestra ${dayTx.filter(tx => tx.type !== 'refund').length} tickets por ${totalNet.toFixed(2)}&euro;. Todavia no existe un cierre con el que conciliar.
        </div>`
      : reconciliationMatches
        ? `<div class="gemini-muted" style="margin:0 16px 16px; padding:12px; border:1px solid var(--secondary); border-radius:var(--border-radius-md); background:var(--bg-item);">
            <strong style="color:var(--secondary);">Cierre conciliado</strong><br>
            Los cierres coinciden con ${closuresTickets} tickets y ${closuresNet.toFixed(2)}&euro; del informe.${openShiftTx.length ? ` Hay ${openShiftTx.filter(tx => tx.type !== 'refund').length} tickets posteriores en el turno abierto.` : ''}
          </div>`
        : `<div class="gemini-muted needs-review" style="margin:0 16px 16px; padding:12px; border:1px solid var(--danger); border-radius:var(--border-radius-md); background:var(--bg-item);">
            <strong>Diferencia entre informe y cierre</strong><br>
            Informe cerrado: ${closedReportTickets} tickets / ${closedReportNet.toFixed(2)}&euro;. Cierres: ${closuresTickets} tickets / ${closuresNet.toFixed(2)}&euro;. Diferencia: ${reconciliationDifference.toFixed(2)}&euro;.
          </div>`;

    // Time-based groupings for the hourly chart (only for selected day)
    const hourlySales = Array(24).fill(0);
    dayTx.forEach(tx => {
      const d = getTxDate(tx);
      const hour = d.getHours();
      hourlySales[hour] += Number(tx.total || 0);
    });

    // Render hourly chart
    let minH = 8;
    let maxH = 20;
    for (let h = 0; h < 24; h++) {
      if (hourlySales[h] !== 0) {
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }
    }
    
    const activeHours = [];
    let maxVal = 0.01;
    for (let h = minH; h <= maxH; h++) {
      activeHours.push(h);
      const absVal = Math.abs(hourlySales[h]);
      if (absVal > maxVal) maxVal = absVal;
    }

    const barCount = activeHours.length;
    const svgW = 500;
    const svgH = 180;
    const paddingX = 40;
    const paddingY = 30;
    const chartW = svgW - paddingX * 2;
    const chartH = svgH - paddingY * 2;
    const barW = barCount > 0 ? (chartW / barCount) * 0.6 : 10;
    const barGap = barCount > 0 ? (chartW / barCount) * 0.4 : 10;

    let barsSVG = '';
    let labelsSVG = '';
    
    activeHours.forEach((h, index) => {
      const sales = hourlySales[h];
      const hPct = Math.abs(sales) / maxVal;
      const bHeight = hPct * chartH;
      const bX = paddingX + index * (barW + barGap) + barGap / 2;
      const bY = sales >= 0 ? (svgH - paddingY - bHeight) : (svgH - paddingY);
      const barFill = sales >= 0 ? 'url(#barGrad)' : 'url(#barGradRefund)';

      barsSVG += `
        <g>
          <rect class="chart-bar-hover" x="${bX}" y="${bY}" width="${barW}" height="${bHeight}" fill="${barFill}" rx="3" ry="3">
            <title>${h.toString().padStart(2, '0')}:00 - ${sales.toFixed(2)}€</title>
          </rect>
        </g>
      `;
      
      if (barCount <= 12 || index % 2 === 0) {
        labelsSVG += `
          <text x="${bX + barW / 2}" y="${svgH - 10}" fill="var(--text-muted)" font-size="10" font-family="var(--font-family)" font-weight="600" text-anchor="middle">
            ${h.toString().padStart(2, '0')}h
          </text>
        `;
      }
    });

    const chartHTML = `
      <svg viewBox="0 0 ${svgW} ${svgH}" width="100%" height="100%">
        <defs>
          <linearGradient id="barGrad" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="var(--secondary)" />
            <stop offset="100%" stop-color="#059669" stop-opacity="0.6" />
          </linearGradient>
          <linearGradient id="barGradRefund" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stop-color="var(--danger)" />
            <stop offset="100%" stop-color="#ef4444" stop-opacity="0.6" />
          </linearGradient>
        </defs>
        <line x1="${paddingX}" y1="${paddingY}" x2="${svgW - paddingX}" y2="${paddingY}" stroke="var(--border-color)" stroke-width="1" stroke-dasharray="4" />
        <line x1="${paddingX}" y1="${paddingY + chartH / 2}" x2="${svgW - paddingX}" y2="${paddingY + chartH / 2}" stroke="var(--border-color)" stroke-width="1" stroke-dasharray="4" />
        <line x1="${paddingX}" y1="${svgH - paddingY}" x2="${svgW - paddingX}" y2="${svgH - paddingY}" stroke="var(--border-color)" stroke-width="1.5" />
        
        <text x="${paddingX - 10}" y="${paddingY + 4}" fill="var(--text-muted)" font-size="9" font-weight="700" text-anchor="end">${maxVal.toFixed(0)}€</text>
        <text x="${paddingX - 10}" y="${svgH - paddingY}" fill="var(--text-muted)" font-size="9" font-weight="700" text-anchor="end">0€</text>
        
        ${barsSVG}
        ${labelsSVG}
      </svg>
    `;

    // Render transactions for this day
    const txRows = dayTx.map(tx => {
      const isRefund = tx.type === 'refund';
      const badge = isRefund
        ? `<span class="badge badge--danger" style="margin-left: 8px;">Devolución</span>`
        : tx.hasRefund
        ? `<span class="badge badge--warning" style="margin-left: 8px;">Devuelta parcial</span>`
        : '';
      const txTime = tx.date.split(', ')[1] || '';
      return `
        <button class="tx-card" data-transaction-id="${tx.id}">
          <div class="tx-meta">
            <span class="tx-table-name">${tx.id} ${badge}</span>
            <span class="tx-date-method">${txTime} • ${tx.table} • ${summarizePayments(tx).summary}</span>
            ${!isRefund && Number(tx.tipAmount || 0) > 0 ? `<span class="tx-date-method">Incluye ${Number(tx.tipAmount).toFixed(2)}€ de propina</span>` : ''}
          </div>
          <div class="tx-financial">
            <span class="tx-amount ${isRefund ? 'text-danger' : ''}" style="${isRefund ? 'color: var(--danger); font-weight: 700;' : ''}">${getTransactionChargedAmount(tx, getPaymentBreakdown(tx)).toFixed(2)}€</span>
            <div class="tx-qty">${tx.itemsCount} art.</div>
          </div>
        </button>
      `;
    }).join('');

    // Prettify date for header
    const formattedDateHeader = new Date(selectedDate + 'T00:00:00').toLocaleDateString('es-ES', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    });

    return `
      <div class="view-container" style="display:flex; flex-direction:column; height:100%; overflow:hidden;">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Informes
          </button>
        </div>
        
        <div class="reports-scroll-area" style="flex-grow:1; overflow-y:auto; padding-bottom:32px;">
          <!-- Date Selector -->
          <div class="report-selector-card" style="margin: 0 16px 16px 16px; padding: 16px; background: var(--bg-item); border: 1px solid var(--border-color); border-radius: var(--border-radius); display: flex; flex-direction: column; gap: 12px; align-items: center;">
            <div style="font-size: 0.8rem; font-weight: 700; text-transform: uppercase; color: var(--text-muted);">Seleccionar Fecha</div>
            <div style="display: flex; align-items: center; gap: 12px; width: 100%; justify-content: center;">
              <button class="btn btn-secondary btn-icon-only" id="report-date-prev" style="height: 38px; width: 38px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 1.2rem;">&larr;</button>
              <input type="date" id="report-date-input" value="${selectedDate}" style="background: var(--bg-main); border: 1px solid var(--border-color); color: var(--text-main); font-family: var(--font-family); font-weight: 700; padding: 8px 16px; border-radius: var(--border-radius-sm); outline: none; text-align: center; font-size: 1rem;">
              <button class="btn btn-secondary btn-icon-only" id="report-date-next" style="height: 38px; width: 38px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 1.2rem;">&rarr;</button>
            </div>
            <div style="font-size: 0.9rem; font-weight: 600; color: var(--secondary); text-align: center; margin-top: 4px;">
              ${formattedDateHeader.charAt(0).toUpperCase() + formattedDateHeader.slice(1)}
            </div>
          </div>

          ${reconciliationHtml}

          <!-- 1. KPIs Section -->
          <div class="reports-kpis-grid" style="margin-bottom: 16px;">
            <div class="reports-kpi-card kpi-total">
              <span class="reports-kpi-label">Ventas Netas</span>
              <span class="reports-kpi-val">${totalNet.toFixed(2)}€</span>
              <span style="font-size:0.7rem; color:var(--text-muted); margin-top:2px;">Bruto: ${totalGross.toFixed(2)}€</span>
            </div>
            <div class="reports-kpi-card kpi-cash">
              <span class="reports-kpi-label">Devoluciones</span>
              <span class="reports-kpi-val" style="color:var(--danger);">${totalRefunds.toFixed(2)}€</span>
              <span style="font-size:0.7rem; color:var(--text-muted); margin-top:2px;">${dayTx.filter(t => t.type === 'refund').length} dev.</span>
            </div>
            <div class="reports-kpi-card kpi-card-pay">
              <span class="reports-kpi-label">Descuentos</span>
              <span class="reports-kpi-val" style="color:#f59e0b;">${totalDiscounts.toFixed(2)}€</span>
              <span style="font-size:0.7rem; color:var(--text-muted); margin-top:2px;">Aplicados</span>
            </div>
            <div class="reports-kpi-card">
              <span class="reports-kpi-label">Propinas tarjeta</span>
              <span class="reports-kpi-val" style="color:var(--secondary);">${totalTips.toFixed(2)}€</span>
              <span style="font-size:0.7rem; color:var(--text-muted); margin-top:2px;">Retiradas del cajón</span>
            </div>
          </div>

          <!-- Payment Methods Breakdown Section -->
          <div class="reports-chart-card" style="margin-bottom: 16px; padding: 16px;">
            <div class="reports-chart-title" style="margin-bottom: 12px; font-weight: 700;">Cobros y movimiento de caja</div>
            <div style="display: flex; flex-direction: column; gap: 10px;">
              <div style="display:flex; justify-content:space-between; align-items:center; padding-bottom: 6px; border-bottom: 1px solid var(--border-color);">
                <span style="font-weight: 600;">Efectivo neto (sin fondo inicial)</span>
                <strong style="color: #f59e0b;">${paymentMethods['Efectivo'].toFixed(2)}€</strong>
              </div>
              <div style="display:flex; justify-content:space-between; align-items:center; padding-bottom: 6px; border-bottom: 1px solid var(--border-color);">
                <span style="font-weight: 600;">Tarjeta bancaria (datáfono)</span>
                <strong style="color: #3b82f6;">${paymentMethods['Tarjeta'].toFixed(2)}€</strong>
              </div>
              <div style="display:flex; justify-content:space-between; align-items:center; padding-bottom: 6px;">
                <span style="font-weight: 600;">Tarjeta Regalo</span>
                <strong style="color: var(--secondary);">${paymentMethods['Tarjeta Regalo'].toFixed(2)}€</strong>
              </div>
              ${totalTips > 0 ? `
                <div style="display:flex; justify-content:space-between; align-items:center; padding-top:6px; border-top:1px dashed var(--border-color);">
                  <span style="font-weight:600;">Propinas incluidas en tarjeta y retiradas de caja</span>
                  <strong style="color:var(--secondary);">${totalTips.toFixed(2)}€</strong>
                </div>
              ` : ''}
            </div>
          </div>
          ${renderPaymentReconciliationNotice(paymentReconciliation)}

          <!-- Export Action -->
          <div style="padding: 0 16px 16px 16px;">
            <button class="btn btn-primary btn-full" id="btn-export-diario" style="height: 44px; font-size: 0.95rem; font-weight: 600; display: flex; align-items: center; justify-content: center; gap: 8px; background-color: var(--secondary); color: white;" ${paymentReconciliation.isBalanced ? '' : 'disabled'}>
              📄 Exportar Diario (PDF)
            </button>
          </div>

          <!-- 3. Chart Container -->
          <div class="reports-chart-card" style="margin-bottom: 16px;">
            <div class="reports-chart-title">Ventas Netas por Hora</div>
            <div class="chart-svg-container">
              ${chartHTML}
            </div>
          </div>

          <!-- 4. Transactions List -->
          <div class="reports-items-section">
            <h3 style="margin:0 0 12px 0; font-size:1.05rem; font-weight:700; color:var(--text-main);">Tickets y Transacciones (${dayTx.length})</h3>
            <div class="tx-history-list">
              ${txRows ? txRows : '<p style="text-align:center; padding: 20px; color: var(--text-muted); font-size:0.85rem;">No hay transacciones registradas este día</p>'}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  if (path.length === 2 && path[0] === 'informes' && path[1] === 'mensual') {
    const getTxDate = (tx) => {
      if (tx.createdAt) return new Date(tx.createdAt);
      if (tx.date) {
        const [datePart, timePart] = tx.date.split(', ');
        const [day, month, year] = datePart.split('/').map(Number);
        const [hour, minute] = timePart.split(':').map(Number);
        return new Date(year, month - 1, day, hour, minute);
      }
      return new Date();
    };

    const getTxMonthKey = (tx) => {
      const d = getTxDate(tx);
      const yyyy = d.getFullYear();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      return `${yyyy}-${mm}`;
    };

    const selectedMonth = state.selectedReportMonth || new Date().toISOString().slice(0, 7);
    const monthTx = state.transactions.filter(tx => getTxMonthKey(tx) === selectedMonth);

    const monthlyReport = buildSalesReport(monthTx, {
      getTransactionDate: getTxDate,
      getPayments: getPaymentBreakdown
    });
    const totalGross = monthlyReport.grossSales;
    const totalRefunds = monthlyReport.refunds;
    const totalDiscounts = monthlyReport.discounts;
    const totalTips = monthlyReport.tips;
    const totalNet = monthlyReport.netSales;
    const txCount = monthlyReport.ticketCount;
    const cashSales = monthlyReport.paymentMethods[REPORT_PAYMENT_METHODS.CASH];
    const cardSales = monthlyReport.paymentMethods[REPORT_PAYMENT_METHODS.CARD];
    const giftCardSales = monthlyReport.paymentMethods[REPORT_PAYMENT_METHODS.GIFT_CARD];
    const paymentReconciliation = {
      transactionNet: monthlyReport.netSales,
      paymentNet: monthlyReport.paymentNet,
      difference: monthlyReport.paymentDifference,
      isBalanced: monthlyReport.isPaymentBalanced
    };
    const sortedDays = monthlyReport.days.map(day => ({
      ...day,
      dateStr: day.date.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' })
    }));

    // Month name display
    const [yearPart, monthPart] = selectedMonth.split('-');
    const formattedMonthHeader = new Date(Number(yearPart), Number(monthPart) - 1, 1).toLocaleDateString('es-ES', {
      month: 'long',
      year: 'numeric'
    });

    // Build breakdown table rows
    const tableRowsHTML = sortedDays.map(day => `
      <tr>
        <td style="font-weight: 600;">${day.dateStr}</td>
        <td style="text-align: right;">${day.ticketCount}</td>
        <td style="text-align: right; color: #f59e0b;">${day.paymentMethods[REPORT_PAYMENT_METHODS.CASH].toFixed(2)}€</td>
        <td style="text-align: right; color: #3b82f6;">${day.paymentMethods[REPORT_PAYMENT_METHODS.CARD].toFixed(2)}€</td>
        <td style="text-align: right; color: var(--secondary);">${day.paymentMethods[REPORT_PAYMENT_METHODS.GIFT_CARD].toFixed(2)}€</td>
        <td style="text-align: right; color: var(--secondary);">${day.tips.toFixed(2)}€</td>
        <td style="text-align: right; color: var(--danger); font-size: 0.85rem;">${day.refunds > 0 ? `-${day.refunds.toFixed(2)}€` : '0.00€'}</td>
        <td style="text-align: right; color: var(--secondary); font-size: 0.85rem;">${day.discounts > 0 ? `-${day.discounts.toFixed(2)}€` : '0.00€'}</td>
        <td style="text-align: right; font-weight: 700; color: ${day.netSales >= 0 ? 'var(--secondary)' : 'var(--danger)'};">${day.netSales.toFixed(2)}€</td>
      </tr>
    `).join('');

    return `
      <div class="view-container" style="display:flex; flex-direction:column; height:100%; overflow:hidden;">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Informes
          </button>
        </div>
        
        <div class="reports-scroll-area" style="flex-grow:1; overflow-y:auto; padding-bottom:32px;">
          <!-- Month Selector -->
          <div class="report-selector-card" style="margin: 0 16px 16px 16px; padding: 16px; background: var(--bg-item); border: 1px solid var(--border-color); border-radius: var(--border-radius); display: flex; flex-direction: column; gap: 12px; align-items: center;">
            <div style="font-size: 0.8rem; font-weight: 700; text-transform: uppercase; color: var(--text-muted);">Seleccionar Mes</div>
            <div style="display: flex; align-items: center; gap: 12px; width: 100%; justify-content: center;">
              <button class="btn btn-secondary btn-icon-only" id="report-month-prev" style="height: 38px; width: 38px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 1.2rem;">&larr;</button>
              <input type="month" id="report-month-input" value="${selectedMonth}" style="background: var(--bg-main); border: 1px solid var(--border-color); color: var(--text-main); font-family: var(--font-family); font-weight: 700; padding: 8px 16px; border-radius: var(--border-radius-sm); outline: none; text-align: center; font-size: 1rem;">
              <button class="btn btn-secondary btn-icon-only" id="report-month-next" style="height: 38px; width: 38px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 1.2rem;">&rarr;</button>
            </div>
            <div style="font-size: 0.9rem; font-weight: 600; color: var(--secondary); text-align: center; margin-top: 4px;">
              ${formattedMonthHeader.charAt(0).toUpperCase() + formattedMonthHeader.slice(1)}
            </div>
          </div>

          <!-- 1. KPIs Section -->
          <div class="reports-kpis-grid" style="margin-bottom: 16px;">
            <div class="reports-kpi-card kpi-total">
              <span class="reports-kpi-label">Ventas Netas</span>
              <span class="reports-kpi-val">${totalNet.toFixed(2)}€</span>
              <span style="font-size:0.7rem; color:var(--text-muted); margin-top:2px;">${txCount} pedidos</span>
            </div>
            <div class="reports-kpi-card kpi-cash">
              <span class="reports-kpi-label">Efectivo neto</span>
              <span class="reports-kpi-val" style="color:#f59e0b;">${cashSales.toFixed(2)}€</span>
              <span style="font-size:0.7rem; color:var(--text-muted); margin-top:2px;">Tras retirar propinas · sin fondo inicial</span>
            </div>
            <div class="reports-kpi-card kpi-card-pay">
              <span class="reports-kpi-label">Tarjeta bancaria</span>
              <span class="reports-kpi-val" style="color:#3b82f6;">${cardSales.toFixed(2)}€</span>
              <span style="font-size:0.7rem; color:var(--text-muted); margin-top:2px;">Datáfono · incluye propinas</span>
            </div>
            <div class="reports-kpi-card">
              <span class="reports-kpi-label">Tarjeta regalo (Neto)</span>
              <span class="reports-kpi-val" style="color:var(--secondary);">${giftCardSales.toFixed(2)}€</span>
            </div>
            <div class="reports-kpi-card">
              <span class="reports-kpi-label">Descuentos / Invitaciones</span>
              <span class="reports-kpi-val" style="color:var(--secondary);">${totalDiscounts.toFixed(2)}€</span>
            </div>
            <div class="reports-kpi-card">
              <span class="reports-kpi-label">Propinas tarjeta</span>
              <span class="reports-kpi-val" style="color:var(--secondary);">${totalTips.toFixed(2)}€</span>
              <span style="font-size:0.7rem; color:var(--text-muted); margin-top:2px;">Fuera de ventas · retirada del cajón</span>
            </div>
          </div>
          ${renderPaymentReconciliationNotice(paymentReconciliation)}

          <!-- Export Action -->
          <div style="padding: 0 16px 16px 16px; display:grid; gap:10px;">
            <button class="btn btn-primary btn-full" id="btn-export-mensual" style="height: 44px; font-size: 0.95rem; font-weight: 600; display: flex; align-items: center; justify-content: center; gap: 8px; background-color: var(--secondary); color: white;" ${paymentReconciliation.isBalanced ? '' : 'disabled'}>
              📅 Exportar Mensual (PDF)
            </button>
            <button class="btn btn-secondary btn-full" id="btn-export-mensual-excel" style="height: 44px; font-size: 0.95rem; font-weight: 600; display: flex; align-items: center; justify-content: center; gap: 8px;" ${paymentReconciliation.isBalanced ? '' : 'disabled'}>
              Exportar Mensual Excel
            </button>
          </div>

          <!-- 4. Breakdown Table Section -->
          <div class="reports-items-section" style="padding: 0 16px;">
            <h3 style="margin:0 0 12px 0; font-size:1.05rem; font-weight:700; color:var(--text-main);">Desglose por Días</h3>
            <div style="overflow-x: auto; background: var(--bg-item); border: 1px solid var(--border-color); border-radius: var(--border-radius); padding: 8px;">
              <table class="reports-breakdown-table" style="width: 100%; border-collapse: collapse; font-size: 0.9rem;">
                <thead>
                  <tr style="border-bottom: 1.5px solid var(--border-color); text-align: left; font-size: 0.8rem; text-transform: uppercase; color: var(--text-muted);">
                    <th style="padding: 10px 8px;">Día</th>
                    <th style="padding: 10px 8px; text-align: right;">Pedidos</th>
                    <th style="padding: 10px 8px; text-align: right;">Efectivo</th>
                    <th style="padding: 10px 8px; text-align: right;">Tarjeta bancaria</th>
                    <th style="padding: 10px 8px; text-align: right;">Tarjeta regalo</th>
                    <th style="padding: 10px 8px; text-align: right;">Propinas</th>
                    <th style="padding: 10px 8px; text-align: right;">Devoluciones</th>
                    <th style="padding: 10px 8px; text-align: right;">Descuentos</th>
                    <th style="padding: 10px 8px; text-align: right;">Total Neto</th>
                  </tr>
                </thead>
                <tbody>
                  ${tableRowsHTML ? tableRowsHTML : `<tr><td colspan="9" style="text-align: center; padding: 20px; color: var(--text-muted);">No hay ventas este mes</td></tr>`}
                </tbody>
                ${sortedDays.length > 0 ? `
                  <tfoot>
                    <tr style="border-top: 1.5px solid var(--border-color); font-weight: 700; background: rgba(0,0,0,0.02);">
                      <td style="padding: 10px 8px;">TOTAL</td>
                      <td style="padding: 10px 8px; text-align: right;">${txCount}</td>
                      <td style="padding: 10px 8px; text-align: right; color: #f59e0b;">${cashSales.toFixed(2)}€</td>
                      <td style="padding: 10px 8px; text-align: right; color: #3b82f6;">${cardSales.toFixed(2)}€</td>
                      <td style="padding: 10px 8px; text-align: right; color: var(--secondary);">${giftCardSales.toFixed(2)}€</td>
                      <td style="padding: 10px 8px; text-align: right; color: var(--secondary);">${totalTips.toFixed(2)}€</td>
                      <td style="padding: 10px 8px; text-align: right; color: var(--danger); font-size: 0.85rem;">-${totalRefunds.toFixed(2)}€</td>
                      <td style="padding: 10px 8px; text-align: right; color: var(--secondary); font-size: 0.85rem;">-${totalDiscounts.toFixed(2)}€</td>
                      <td style="padding: 10px 8px; text-align: right; color: var(--secondary); font-size: 1.05rem;">${totalNet.toFixed(2)}€</td>
                    </tr>
                  </tfoot>
                ` : ''}
              </table>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // 2. Artículos Submenu (Matching mockup)
  if (path.length === 1 && path[0] === 'articulos') {
    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Ajustes
          </button>
        </div>
        <h2 class="settings-nav-title">Artículos</h2>
        <div class="settings-tree-list">
          <button class="settings-tree-item" id="settings-to-todos-articulos">
            <span>Todos los artículos</span>
            ${chevron}
          </button>
          <button class="settings-tree-item" style="pointer-events: none; opacity: 0.5;">
            <span>Todos los servicios</span>
            ${chevron}
          </button>
          <button class="settings-tree-item" id="settings-to-categorias">
            <span>Categorías</span>
            ${chevron}
          </button>
          <button class="settings-tree-item" id="settings-to-modificadores">
            <span>Modificadores</span>
            ${chevron}
          </button>
          <button class="settings-tree-item" style="pointer-events: none; opacity: 0.5;">
            <span>Descuentos</span>
            ${chevron}
          </button>
          <button class="settings-tree-item" style="pointer-events: none; opacity: 0.5;">
            <span>Opciones</span>
            ${chevron}
          </button>
          <button class="settings-tree-item" style="pointer-events: none; opacity: 0.5;">
            <span>Unidades</span>
            ${chevron}
          </button>
        </div>
      </div>
    `;
  }

  // 3. Todos los artículos Product Manager list
  if (path.length === 2 && path[0] === 'articulos' && path[1] === 'todos') {
    const query = (state.articleSearchQuery || '').toLowerCase().trim();
    let visibleItemsCount = 0;
    const rows = state.menuItems.map(item => {
      const categoryName = state.categories.find(c => c.id === item.category)?.name || item.category;
      const matchesQuery = !query ||
        item.name.toLowerCase().includes(query) ||
        String(categoryName || '').toLowerCase().includes(query);
      if (matchesQuery) visibleItemsCount += 1;
      return `
        <button class="product-manager-row" data-edit-item-id="${item.id}" ${matchesQuery ? '' : 'hidden'}>
          <div>
            <div class="product-manager-name">${item.name}</div>
            <div class="product-manager-meta">${categoryName}</div>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="product-manager-price">${item.price.toFixed(2)}€</span>
            ${chevron}
          </div>
        </button>
      `;
    }).join('');

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Artículos
          </button>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
          <h2 class="settings-nav-title" style="margin-bottom:0;">Todos los artículos</h2>
          <button class="btn btn-primary" id="settings-create-article-btn" style="height:36px; padding:0 12px; font-size:0.85rem; background-color:var(--secondary);">
            + Crear Artículo
          </button>
        </div>
        <div style="position:relative; margin-bottom:10px;">
          <svg style="position:absolute; left:12px; top:50%; transform:translateY(-50%); width:16px; height:16px; color:var(--text-muted); pointer-events:none;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>
          </svg>
          <input
            id="article-search-input"
            type="text"
            placeholder="Buscar artículo o categoría..."
            value="${query.replace(/"/g, '&quot;')}"
            autocomplete="off"
            style="width:100%; padding:9px 12px 9px 36px; background:var(--bg-surface); border:1px solid var(--border-color); border-radius:10px; color:var(--text-main); font-family:var(--font-family); font-size:0.88rem; outline:none; transition:border-color 0.2s;"
          >
        </div>
        <div class="settings-tree-list" style="padding-bottom: 24px;">
          ${rows}
          <p id="article-search-empty" ${visibleItemsCount > 0 ? 'hidden' : ''} style="text-align:center; padding:20px; color:var(--text-muted); font-size:0.85rem;">
            ${state.menuItems.length === 0 ? 'No hay artículos creados.' : 'No se encontraron resultados.'}
          </p>
        </div>
      </div>
    `;
  }


  // 3b. Create Article Screen
  if (path.length === 3 && path[0] === 'articulos' && path[1] === 'todos' && path[2] === 'new') {
    const categoriesOptions = state.categories.map(parent => {
      if (parent.type === 'category') {
        const parentOption = `<option value="${parent.id}">${parent.name}</option>`;
        const childOptions = state.categories.filter(c => c.type === 'subcategory' && c.parentId === parent.id).map(child =>
          `<option value="${child.id}">&nbsp;&nbsp;&nbsp;&nbsp;${child.name}</option>`
        ).join('');
        return [parentOption, childOptions].filter(Boolean).join('\n');
      }
      return '';
    }).filter(Boolean).join('\n');

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Cancelar
          </button>
        </div>
        <h2 class="settings-nav-title" style="font-size:1.4rem; padding-bottom:8px;">Nuevo artículo</h2>
        <div class="settings-editor-container">
          <div class="editor-form-group">
            <label class="editor-form-label">Nombre del artículo</label>
            <input type="text" class="editor-form-input" id="create-article-name" placeholder="Ej. Americano, Tarta de Zanahoria..." value="">
          </div>

          <div class="editor-form-group">
            <label class="editor-form-label">Precio (€)</label>
            <input type="number" step="0.01" min="0" class="editor-form-input" id="create-article-price" placeholder="0.00" value="">
          </div>

          <div class="editor-form-group">
            <label class="editor-form-label">Categoría</label>
            <select class="editor-form-select" id="create-article-category">
              <option value="">-- Selecciona una categoría --</option>
              ${categoriesOptions}
            </select>
          </div>

          <div class="editor-form-group">
            <label class="editor-form-label">Modificadores aplicados</label>
            <div class="assigned-items-grid" id="create-article-modifiers-checklist">
              ${state.modifiers.map(mod => `
                <div class="assign-checkbox-card" data-create-modifier-id="${mod.id}">
                  <input type="checkbox" id="create-chk-mod-${mod.id}" style="pointer-events: none;">
                  <span>${mod.name}</span>
                </div>
              `).join('') || '<p style="font-size:0.85rem; color:var(--text-muted); padding:4px 0;">No hay modificadores definidos</p>'}
            </div>
          </div>

          <div class="editor-form-group">
            <label class="editor-form-label">Imagen del artículo</label>
            <div style="display: flex; align-items: center; gap: 16px;">
              <div id="article-image-preview" data-image-base64="" style="width: 80px; height: 80px; border-radius: var(--border-radius-sm); border: 1px solid var(--border-color); background-size: cover; background-position: center; background-color: var(--bg-item); display: flex; align-items: center; justify-content: center; overflow: hidden; flex-shrink: 0;">
                <span style="font-size: 1.5rem; color: var(--text-muted);">📷</span>
              </div>
              <div style="display: flex; flex-direction: column; gap: 6px;">
                <button type="button" class="btn btn-secondary" id="btn-select-article-image" style="height: 36px; font-size: 0.85rem; padding: 0 12px; font-weight:600;">Elegir foto de mi móvil</button>
                <button type="button" class="btn btn-secondary" id="btn-remove-article-image" style="height: 36px; font-size: 0.85rem; padding: 0 12px; color: var(--danger); border-color: rgba(239, 68, 68, 0.2); background: rgba(239, 68, 68, 0.05); display: none; font-weight:600;">Quitar foto</button>
                <input type="file" id="article-image-file-input" accept="image/*" style="display: none;">
              </div>
            </div>
          </div>

          <div class="editor-form-actions">
            <button class="btn btn-secondary" id="create-article-cancel-btn">Cancelar</button>
            <button class="btn btn-primary" id="create-article-save-btn" style="background-color: var(--secondary);">Guardar</button>
          </div>
        </div>
      </div>
    `;
  }

  // 4. Edit Article Screen
  if (path.length === 3 && path[0] === 'articulos' && path[1] === 'todos') {
    const itemId = path[2];
    const item = state.menuItems.find(i => i.id === itemId);
    if (!item) {
      return `<div class="view-container"><p style="padding:20px; text-align:center;">Artículo no encontrado.</p></div>`;
    }

    const categoriesOptions = state.categories.filter(c => c.type === 'category').map(parent => {
      const parentOption = `<option value="${parent.id}" ${parent.id === item.category ? 'selected' : ''}>${parent.name}</option>`;
      const childOptions = state.categories.filter(c => c.type === 'subcategory' && c.parentId === parent.id).map(child => 
        `<option value="${child.id}" ${child.id === item.category ? 'selected' : ''}>&nbsp;&nbsp;&nbsp;&nbsp;${child.name}</option>`
      ).join('');
      return [parentOption, childOptions].filter(Boolean).join('\n');
    }).join('\n');

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Cancelar
          </button>
        </div>
        <h2 class="settings-nav-title" style="font-size:1.4rem; padding-bottom:8px;">Editar artículo</h2>
        <div class="settings-editor-container">
          <div class="editor-form-group">
            <label class="editor-form-label">Nombre del artículo</label>
            <input type="text" class="editor-form-input" id="edit-item-name" value="${item.name}">
          </div>

          <div class="editor-form-group">
            <label class="editor-form-label">Precio (€)</label>
            <input type="number" step="0.01" class="editor-form-input" id="edit-item-price" value="${item.price.toFixed(2)}">
          </div>

          <div class="editor-form-group">
            <label class="editor-form-label">Categoría</label>
            <select class="editor-form-select" id="edit-item-category">
              ${categoriesOptions}
            </select>
          </div>

          <div class="editor-form-group">
            <label class="editor-form-label">Modificadores aplicados</label>
            <div class="assigned-items-grid" id="article-modifiers-checklist">
              ${state.modifiers.map(mod => {
                const isAssigned = (item.modifiers || []).includes(mod.id);
                return `
                  <div class="assign-checkbox-card ${isAssigned ? 'assigned' : ''}" data-article-modifier-id="${mod.id}">
                    <input type="checkbox" id="chk-mod-${mod.id}" style="pointer-events: none;" ${isAssigned ? 'checked' : ''}>
                    <span>${mod.name}</span>
                  </div>
                `;
              }).join('') || '<p style="font-size:0.85rem; color:var(--text-muted); padding:4px 0;">No hay modificadores definidos</p>'}
            </div>
          </div>

          <div class="editor-form-group">
            <label class="editor-form-label">Imagen del artículo</label>
            <div style="display: flex; align-items: center; gap: 16px;">
              <div id="article-image-preview" data-image-base64="${item.image || ''}" style="width: 80px; height: 80px; border-radius: var(--border-radius-sm); border: 1px solid var(--border-color); background-size: cover; background-position: center; background-color: var(--bg-item); display: flex; align-items: center; justify-content: center; overflow: hidden; flex-shrink: 0; ${item.image ? `background-image: url('${item.image}');` : ''}">
                ${item.image ? '' : '<span style="font-size: 1.5rem; color: var(--text-muted);">📷</span>'}
              </div>
              <div style="display: flex; flex-direction: column; gap: 6px;">
                <button type="button" class="btn btn-secondary" id="btn-select-article-image" style="height: 36px; font-size: 0.85rem; padding: 0 12px; font-weight:600;">Elegir foto de mi móvil</button>
                <button type="button" class="btn btn-secondary" id="btn-remove-article-image" style="height: 36px; font-size: 0.85rem; padding: 0 12px; color: var(--danger); border-color: rgba(239, 68, 68, 0.2); background: rgba(239, 68, 68, 0.05); ${item.image ? '' : 'display: none;'} font-weight:600;">Quitar foto</button>
                <input type="file" id="article-image-file-input" accept="image/*" style="display: none;">
              </div>
            </div>
          </div>

          <div style="display:flex; justify-content:space-between; margin-top:24px;">
            <button class="btn btn-secondary" id="edit-item-delete-btn" data-delete-item-id="${item.id}" style="background-color: rgba(239, 68, 68, 0.1); border-color: rgba(239, 68, 68, 0.2); color: var(--danger); display:flex; align-items:center; justify-content:center; gap:6px;">
              ${ICONS.trash} Eliminar
            </button>
            <div style="display:flex; gap:8px;">
              <button class="btn btn-secondary" id="edit-item-cancel-btn">Cancelar</button>
              <button class="btn btn-primary" id="edit-item-save-btn" data-save-item-id="${item.id}" style="background-color: var(--secondary);">Guardar</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // 5. Root Categorías List (Main Categories Only)
  if (path.length === 2 && path[0] === 'articulos' && path[1] === 'categorias') {
    const rows = state.categories.filter(cat => cat.type === 'category').map(cat => {
      const subCount = state.categories.filter(c => c.parentId === cat.id).length;
      const subLabel = subCount === 1 ? '1 subcategoría' : `${subCount} subcategorías`;
      return `
        <button class="product-manager-row" data-category-id="${cat.id}">
          <div>
            <div class="product-manager-name">${cat.name}</div>
            <div class="product-manager-meta" style="display:flex; align-items:center; gap:6px; margin-top:2px;">
              <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background-color:var(--primary);"></span>
              <span>Categoría • ${subLabel}</span>
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            ${chevron}
          </div>
        </button>
      `;
    }).join('');

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Artículos
          </button>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:16px;">
          <h2 class="settings-nav-title" style="margin-bottom:0;">Categorías</h2>
          <button class="btn btn-primary" id="settings-create-category-btn" style="height:36px; padding:0 12px; font-size:0.85rem; background-color:var(--secondary);">
            + Crear Categoría
          </button>
        </div>
        <div class="settings-tree-list" style="padding-bottom: 24px;">
          ${rows.length > 0 ? rows : '<p style="text-align:center; padding:20px; color:var(--text-muted);">No hay categorías principales creadas.</p>'}
        </div>
      </div>
    `;
  }

  // 6. Create Main Category Screen
  if (path.length === 3 && path[0] === 'articulos' && path[1] === 'categorias' && path[2] === 'new') {
    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Cancelar
          </button>
        </div>
        <h2 class="settings-nav-title" style="font-size:1.4rem; padding-bottom:8px;">Crear categoría</h2>
        <div class="settings-editor-container">
          <div class="editor-form-group">
            <label class="editor-form-label">Nombre de la categoría principal</label>
            <input type="text" class="editor-form-input" id="create-cat-name" placeholder="Ej. Bebidas, Alimentos, Café..." value="">
          </div>

          <div class="editor-form-actions">
            <button class="btn btn-secondary" id="create-cat-cancel-btn">Cancelar</button>
            <button class="btn btn-primary" id="create-cat-save-btn" style="background-color: var(--secondary);">Guardar</button>
          </div>
        </div>
      </div>
    `;
  }

  // 7. Category Detail: Subcategories List
  if (path.length === 3 && path[0] === 'articulos' && path[1] === 'categorias') {
    const categoryId = path[2];
    const cat = state.categories.find(c => c.id === categoryId);
    if (!cat) {
      return `<div class="view-container"><p style="padding:20px; text-align:center;">Categoría no encontrada.</p></div>`;
    }

    const subcategories = state.categories.filter(c => c.type === 'subcategory' && c.parentId === categoryId);
    const rows = subcategories.map(sub => `
      <button class="product-manager-row" data-subcategory-id="${sub.id}">
        <div>
          <div class="product-manager-name">${sub.name}</div>
          <div class="product-manager-meta" style="display:flex; align-items:center; gap:6px; margin-top:2px;">
            <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background-color:var(--success);"></span>
            <span>Subcategoría</span>
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          ${chevron}
        </div>
      </button>
    `).join('');

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Categorías
          </button>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:16px; flex-wrap:wrap; gap:12px;">
          <div>
            <h2 class="settings-nav-title" style="margin-bottom:2px;">${cat.name}</h2>
            <button class="btn" id="settings-edit-parent-category-btn" data-parent-cat-id="${cat.id}" style="padding:0; background:none; border:none; color:var(--secondary); font-size:0.85rem; font-weight:600; text-decoration:underline; cursor:pointer;">
              Editar esta categoría
            </button>
          </div>
          <button class="btn btn-primary" id="settings-create-subcategory-btn" data-parent-cat-id="${cat.id}" style="height:36px; padding:0 12px; font-size:0.85rem; background-color:var(--secondary);">
            + Crear Subcategoría
          </button>
        </div>
        <div style="font-size:0.8rem; font-weight:600; text-transform:uppercase; color:var(--text-muted); margin-bottom:8px; border-bottom:1px solid var(--border-color); padding-bottom:4px;">Subcategorías</div>
        <div class="settings-tree-list" style="padding-bottom: 24px;">
          ${rows.length > 0 ? rows : '<p style="text-align:center; padding:20px; color:var(--text-muted);">No hay subcategorías en esta categoría.</p>'}
        </div>
      </div>
    `;
  }

  // 8. Create Subcategory Screen
  if (path.length === 4 && path[0] === 'articulos' && path[1] === 'categorias' && path[3] === 'new') {
    const parentId = path[2];
    const parentCat = state.categories.find(c => c.id === parentId);
    const parentName = parentCat ? parentCat.name : '';

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Cancelar
          </button>
        </div>
        <h2 class="settings-nav-title" style="font-size:1.4rem; padding-bottom:4px;">Crear subcategoría</h2>
        <div style="font-size: 0.85rem; color: var(--text-muted); margin-bottom: 20px;">
          Dentro de la categoría: <strong style="color: var(--text-main);">${parentName}</strong>
        </div>
        <div class="settings-editor-container">
          <div class="editor-form-group">
            <label class="editor-form-label">Nombre de la subcategoría</label>
            <input type="text" class="editor-form-input" id="create-subcat-name" placeholder="Ej. Filtro, Espresso, Tartas..." value="">
          </div>

          <div class="editor-form-actions">
            <button class="btn btn-secondary" id="create-subcat-cancel-btn">Cancelar</button>
            <button class="btn btn-primary" id="create-subcat-save-btn" data-parent-id="${parentId}" style="background-color: var(--secondary);">Guardar</button>
          </div>
        </div>
      </div>
    `;
  }

  // 9. Edit Parent Category Screen
  if (path.length === 4 && path[0] === 'articulos' && path[1] === 'categorias' && path[3] === 'edit') {
    const catId = path[2];
    const cat = state.categories.find(c => c.id === catId);
    if (!cat) {
      return `<div class="view-container"><p style="padding:20px; text-align:center;">Categoría no encontrada.</p></div>`;
    }

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Cancelar
          </button>
        </div>
        <h2 class="settings-nav-title" style="font-size:1.4rem; padding-bottom:8px;">Editar categoría</h2>
        <div class="settings-editor-container">
          <div class="editor-form-group">
            <label class="editor-form-label">Nombre de la categoría principal</label>
            <input type="text" class="editor-form-input" id="edit-parent-cat-name" value="${cat.name}">
          </div>

          <div style="display:flex; justify-content:space-between; margin-top:24px;">
            <button class="btn btn-secondary" id="edit-parent-cat-delete-btn" data-delete-cat-id="${cat.id}" style="background-color: rgba(239, 68, 68, 0.1); border-color: rgba(239, 68, 68, 0.2); color: var(--danger); display:flex; align-items:center; justify-content:center;">
              ${ICONS.trash} Eliminar
            </button>
            <div style="display:flex; gap:8px;">
              <button class="btn btn-secondary" id="edit-parent-cat-cancel-btn">Cancelar</button>
              <button class="btn btn-primary" id="edit-parent-cat-save-btn" data-save-cat-id="${cat.id}" style="background-color: var(--secondary);">Guardar</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // 10. Edit Subcategory Screen
  if (path.length === 4 && path[0] === 'articulos' && path[1] === 'categorias' && path[3] !== 'new' && path[3] !== 'edit') {
    const subcatId = path[3];
    const parentId = path[2];
    const cat = state.categories.find(c => c.id === subcatId);
    if (!cat) {
      return `<div class="view-container"><p style="padding:20px; text-align:center;">Subcategoría no encontrada.</p></div>`;
    }

    const parentCat = state.categories.find(c => c.id === parentId);
    const parentName = parentCat ? parentCat.name : '';

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Cancelar
          </button>
        </div>
        <h2 class="settings-nav-title" style="font-size:1.4rem; padding-bottom:4px;">Editar subcategoría</h2>
        <div style="font-size: 0.85rem; color: var(--text-muted); margin-bottom: 20px;">
          Dentro de la categoría: <strong style="color: var(--text-main);">${parentName}</strong>
        </div>
        <div class="settings-editor-container">
          <div class="editor-form-group">
            <label class="editor-form-label">Nombre de la subcategoría</label>
            <input type="text" class="editor-form-input" id="edit-subcat-name" value="${cat.name}">
          </div>

          <div style="display:flex; justify-content:space-between; margin-top:24px;">
            <button class="btn btn-secondary" id="edit-subcat-delete-btn" data-delete-subcat-id="${cat.id}" style="background-color: rgba(239, 68, 68, 0.1); border-color: rgba(239, 68, 68, 0.2); color: var(--danger); display:flex; align-items:center; justify-content:center;">
              ${ICONS.trash} Eliminar
            </button>
            <div style="display:flex; gap:8px;">
              <button class="btn btn-secondary" id="edit-subcat-cancel-btn">Cancelar</button>
              <button class="btn btn-primary" id="edit-subcat-save-btn" data-save-subcat-id="${cat.id}" style="background-color: var(--secondary);">Guardar</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  // 11. Modificadores Manager List
  if (path.length === 2 && path[0] === 'articulos' && path[1] === 'modificadores') {
    const rows = state.modifiers.map(mod => {
      const optionsCount = mod.options ? mod.options.length : 0;
      const assignedCount = mod.assignedItems ? mod.assignedItems.length : 0;
      const optionsLabel = optionsCount === 1 ? '1 opción' : `${optionsCount} opciones`;
      const assignedLabel = assignedCount === 1 ? '1 artículo' : `${assignedCount} artículos`;
      return `
        <button class="product-manager-row" data-modifier-id="${mod.id}">
          <div>
            <div class="product-manager-name">${mod.name}</div>
            <div class="product-manager-meta">${optionsLabel} • Aplicado a ${assignedLabel}</div>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            ${chevron}
          </div>
        </button>
      `;
    }).join('');

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Artículos
          </button>
        </div>
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:16px;">
          <h2 class="settings-nav-title" style="margin-bottom:0;">Modificadores</h2>
          <button class="btn btn-primary" id="settings-create-modifier-btn" style="height:36px; padding:0 12px; font-size:0.85rem; background-color:var(--secondary);">
            + Crear
          </button>
        </div>
        <div class="settings-tree-list" style="padding-bottom: 24px;">
          ${rows.length > 0 ? rows : '<p style="text-align:center; padding:20px; color:var(--text-muted);">No hay modificadores creados.</p>'}
        </div>
      </div>
    `;
  }

  // 12. Create Modifier Screen
  if (path.length === 3 && path[0] === 'articulos' && path[1] === 'modificadores' && path[2] === 'new') {
    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Cancelar
          </button>
        </div>
        <h2 class="settings-nav-title" style="font-size:1.4rem; padding-bottom:8px;">Crear modificador</h2>
        <div class="settings-editor-container">
          <div class="editor-form-group">
            <label class="editor-form-label">Nombre del grupo de modificadores</label>
            <input type="text" class="editor-form-input" id="create-mod-name" placeholder="Ej. Tamaño, Salsa, Extras..." value="">
          </div>

          <div class="editor-form-actions">
            <button class="btn btn-secondary" id="create-mod-cancel-btn">Cancelar</button>
            <button class="btn btn-primary" id="create-mod-save-btn" style="background-color: var(--secondary);">Guardar</button>
          </div>
        </div>
      </div>
    `;
  }

  // 13. Edit Modifier Screen (options editor & assignment checklist)
  if (path.length === 3 && path[0] === 'articulos' && path[1] === 'modificadores') {
    const modId = path[2];
    const mod = state.modifiers.find(m => m.id === modId);
    if (!mod) {
      return `<div class="view-container"><p style="padding:20px; text-align:center;">Modificador no encontrado.</p></div>`;
    }

    const options = mod.options || [];
    const optionsList = options.map((opt, idx) => `
      <div class="mod-option-row" data-option-index="${idx}">
        <div class="mod-option-info">
          <strong class="mod-option-name">${opt.name}</strong>
          <span class="mod-option-price">+${opt.price.toFixed(2)}€</span>
          <span class="mod-option-selection-badge ${opt.allowMultiple ? 'multiple' : 'single'}">
            ${opt.allowMultiple ? 'Varias unidades' : 'Solo una'}
          </span>
        </div>
        <div class="mod-option-actions">
          <button class="mod-option-btn btn-move-up-option" data-option-index="${idx}" title="Subir" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button class="mod-option-btn btn-move-down-option" data-option-index="${idx}" title="Bajar" ${idx === options.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="mod-option-btn btn-edit-option" data-option-index="${idx}" title="Editar">✏️</button>
          <button class="mod-option-btn btn-delete-option" data-option-index="${idx}" title="Eliminar" style="color:var(--danger);">✕</button>
        </div>
      </div>
    `).join('');

    const assignedCount = (mod.assignedItems || []).length;
    const assignedChecklist = state.menuItems.map(item => {
      const isAssigned = (mod.assignedItems || []).includes(item.id);
      return `
        <div class="assign-checkbox-card ${isAssigned ? 'assigned' : ''}" data-assign-item-id="${item.id}">
          <input type="checkbox" id="chk-assign-item-${item.id}" style="pointer-events: none;" ${isAssigned ? 'checked' : ''}>
          <span>${item.name}</span>
        </div>
      `;
    }).join('');

    return `
      <div class="view-container">
        <div class="settings-nav-header">
          <button class="settings-back-arrow-btn" id="settings-back-btn">
            ${backArrow} Cancelar
          </button>
        </div>
        <h2 class="settings-nav-title" style="font-size:1.4rem; padding-bottom:8px;">Editar modificador</h2>
        <div class="settings-editor-container" style="padding-bottom:40px;">
          <div class="editor-form-group">
            <label class="editor-form-label">Nombre del grupo</label>
            <input type="text" class="editor-form-input" id="edit-mod-name" value="${mod.name}">
          </div>

          <!-- Options Section -->
          <div class="editor-form-group" style="margin-top:16px;">
            <label class="editor-form-label">Opciones y Precios</label>
            <div id="edit-mod-options-container" style="max-height:260px; overflow-y:auto; margin-bottom:8px;">
              ${options.length > 0 ? optionsList : '<p style="font-size:0.85rem; color:var(--text-muted); padding:4px 0;">No hay opciones creadas.</p>'}
            </div>
            
            <!-- Add/Edit Option Form -->
            <div style="background:var(--bg-card); border:1px solid var(--border-color); border-radius:var(--border-radius-sm); padding:10px; margin-top:4px;">
              <div style="font-size:0.78rem; font-weight:600; text-transform:uppercase; color:var(--text-muted); margin-bottom:8px;" id="option-form-label">Nueva opción</div>
              <input type="hidden" id="edit-opt-index" value="">
              <div class="modifier-option-editor-grid">
                <input type="text" class="editor-form-input" id="new-opt-name" placeholder="Nombre opción" style="height:38px; padding:8px; font-size:0.9rem;">
                <input type="number" step="0.01" class="editor-form-input" id="new-opt-price" placeholder="0.00" style="height:38px; padding:8px; font-size:0.9rem;">
                <label class="modifier-option-multiple-toggle" for="new-opt-allow-multiple">
                  <input type="checkbox" id="new-opt-allow-multiple">
                  <span>
                    <strong>Permitir varias unidades</strong>
                    <small>Ej. doble queso o varios extras</small>
                  </span>
                </label>
                <button class="btn btn-primary" id="btn-add-mod-option" style="height:38px; background-color:var(--secondary); border-color:var(--secondary); font-size:0.85rem; padding:0 12px; white-space:nowrap;">
                  Guardar
                </button>
                <button class="btn btn-secondary" id="btn-cancel-edit-option" style="height:38px; font-size:0.85rem; padding:0 10px; display:none;">
                  Cancelar
                </button>
              </div>
            </div>
          </div>

          <!-- Assignment Section (collapsible) -->
          <div class="editor-form-group" style="margin-top:24px;">
            <button type="button" id="toggle-assigned-items-btn" style="display:flex; align-items:center; justify-content:space-between; width:100%; background:var(--bg-card); border:1px solid var(--border-color); border-radius:var(--border-radius-sm); padding:10px 14px; cursor:pointer; font-size:0.9rem; font-weight:600; color:var(--text-main);">
              <span>Artículos asignados <span style="font-weight:400; color:var(--text-muted); font-size:0.82rem;">(${assignedCount} asignado${assignedCount !== 1 ? 's' : ''})</span></span>
              <span id="assigned-toggle-icon" style="transition:transform 0.2s;">▼</span>
            </button>
            <div id="assigned-items-panel" style="display:none; margin-top:8px;">
              <div class="assigned-items-grid" id="edit-mod-assignment-grid">
                ${assignedChecklist}
              </div>
            </div>
          </div>

          <!-- Action buttons -->
          <div style="display:flex; justify-content:space-between; margin-top:32px;">
            <button class="btn btn-secondary" id="edit-mod-delete-btn" data-delete-mod-id="${mod.id}" style="background-color: rgba(239, 68, 68, 0.1); border-color: rgba(239, 68, 68, 0.2); color: var(--danger); display:flex; align-items:center; justify-content:center;">
              ${ICONS.trash} Eliminar
            </button>
            <div style="display:flex; gap:8px;">
              <button class="btn btn-secondary" id="edit-mod-cancel-btn">Cancelar</button>
              <button class="btn btn-primary" id="edit-mod-save-btn" data-save-mod-id="${mod.id}" style="background-color: var(--secondary);">Guardar</button>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  return `<div class="view-container"><p style="padding:20px; text-align:center;">Ruta no encontrada.</p></div>`;
}

// 9. Quick Pay Bar at the bottom of the grid
function renderQuickPayBar() {
  const activeItems = store.getActiveItems();
  if (activeItems.length === 0) return '';
  
  const count = activeItems.reduce((s, i) => s + i.qty, 0);
  const total = store.getActiveTicketTotal();
  const isFullyInvited = total <= 0 && store.getActiveTicketDiscountTotal() > 0;
  const label = count === 1 ? '1 artículo' : `${count} artículos`;

  return `
    <div class="quick-pay-bar-container">
      <button class="btn-quick-pay" id="quick-pay-trigger">
        ${isFullyInvited ? 'Cerrar invitación' : `Pagar ${label} • ${total.toFixed(2)}€`}
      </button>
    </div>
  `;
}

function renderTicketItemDiscount(item) {
  if(item.clubPromotion)return `<div class="ticket-item-discount">Promoción Club · ${escapeHtml(item.clubPromotion.title)}: -${(item.clubPromotion.discountCents/100).toFixed(2)}€ <button type="button" data-remove-club-promotion="${escapeHtml(item.clubPromotion.id)}">Retirar promoción</button></div>`;
  const percent = Number(item.discountPercent || 0);
  if (percent <= 0) return '';
  const label = percent >= 100 ? 'Invitación' : `${percent}% descuento`;
  return `<span class="ticket-item-discount-badge">${escapeHtml(label)}</span>`;
}

function renderTicketItemTotal(item) {
  const gross = store.getItemGrossTotal(item);
  const total = store.getItemTotal(item);
  if (Number(item.discountPercent || 0) <= 0 && !item.clubPromotion) return `${total.toFixed(2)}&euro;`;
  return `<span class="ticket-item-original-total">${gross.toFixed(2)}&euro;</span><span>${total.toFixed(2)}&euro;</span>`;
}

function canDiscountItem(item) {
  return item.id !== GIFT_ARTICLE_ID || store.state.auth.profile?.role === 'admin';
}

function renderDiscountButton(item) {
  if (!canDiscountItem(item)) return '';
  const active = Number(item.discountPercent) > 0;
  return `<button class="ticket-discount-btn ${active ? 'active' : ''}" data-discount-ticket-item-id="${item.ticketItemId}" type="button">
    ${active ? 'Editar descuento' : 'Descuento'}
  </button>`;
}

// 10. Active Ticket Panel (used in Tablet Split View)
function renderInlineTicketPanel() {
  const table = store.getSelectedTable();
  const tableName = table ? table.name : 'Nueva Comanda';
  const items = store.getActiveItems();

  const itemsList = items.map(item => `
    <div class="ticket-item" style="margin-bottom: 8px;" data-item-id="${item.id}" data-ticket-item-id="${item.ticketItemId}">
      <div class="ticket-item-details">
        <span class="ticket-item-name">${item.name}</span>
        ${renderTicketItemDiscount(item)}
        <span class="ticket-item-modifiers ticket-item-base-price" style="cursor: pointer; text-decoration: underline dashed 1px; text-underline-offset: 2px;" title="Editar precio base">${item.price.toFixed(2)}€ x ud.</span>
        ${item.selectedOptions && item.selectedOptions.length > 0 ? `
          <div class="ticket-item-options">
            ${item.selectedOptions.map(opt => `
              <div class="ticket-item-option-row">
                <span>+ ${opt.name} (x${opt.qty})</span>
                <span>+${(opt.price * opt.qty).toFixed(2)}€</span>
              </div>
            `).join('')}
          </div>
        ` : ''}
        ${item.note ? `<div class="ticket-item-note">Nota: ${escapeHtml(item.note)}</div>` : ''}
        <div class="ticket-item-tools">
          <button class="ticket-defer-btn ${item.deferUntilLater ? 'active' : ''}" data-defer-ticket-item-id="${item.ticketItemId}" type="button">
                    ${item.deferUntilLater ? 'Para después' : 'Servir ahora'}
                  </button>
          <button class="ticket-note-btn ${item.note ? 'active' : ''}" data-note-ticket-item-id="${item.ticketItemId}" type="button">
            ${item.note ? 'Editar nota' : 'Nota'}
          </button>
          ${renderDiscountButton(item)}
        </div>
      </div>
      <div class="ticket-item-qty-actions">
        <button class="qty-btn qty-minus-btn" data-ticket-item-id="${item.ticketItemId}">-</button>
        <span class="ticket-item-qty">${item.qty}</span>
        <button class="qty-btn qty-plus-btn" data-ticket-item-id="${item.ticketItemId}">+</button>
      </div>
      <span class="ticket-item-total ticket-item-total-price" style="cursor: pointer;" title="Editar precio base">${renderTicketItemTotal(item)}</span>
    </div>
  `).join('');

  const total = store.getActiveTicketTotal();
  const grossTotal = store.getActiveTicketGrossTotal();
  const discountTotal = store.getActiveTicketDiscountTotal();
  const tax = total * 0.10;
  const subtotal = total - tax;

  const content = items.length > 0 ? `
    <div class="ticket-list">
      ${itemsList}
    </div>
    <div class="ticket-summary" style="margin-top:auto;">
      ${discountTotal > 0 ? `
        <div class="summary-row discount-row"><span>Subtotal</span><span>${grossTotal.toFixed(2)}&euro;</span></div>
        <div class="summary-row discount-row"><span>Descuentos / invitaciones</span><span>-${discountTotal.toFixed(2)}&euro;</span></div>
      ` : ''}
      <div class="summary-row">
        <span></span>
        <span>${subtotal.toFixed(2)}€</span>
      </div>
      <div class="summary-row">
        <span></span>
        <span>${tax.toFixed(2)}€</span>
      </div>
      <div class="summary-row total">
        <span>Total</span>
        <span class="total-val">${total.toFixed(2)}€</span>
      </div>
    </div>
    <div class="ticket-actions-grid">
      <button class="pay-btn-opt primary" id="split-pay-btn">${total <= 0 && discountTotal > 0 ? 'Cerrar invitación' : 'Cobrar'}</button>
      <button class="pay-btn-opt" id="split-discount-btn">Descuento / Invitar</button>
      <button class="pay-btn-opt" id="split-save-order-btn">Guardar Comanda</button>
      ${clubPinEnabled ? '<button class="pay-btn-opt" data-club-identify>Cliente Club</button>' : ''}<button class="pay-btn-opt danger" id="split-clear-btn">Vaciar</button>
    </div>
  ` : `
    <div class="empty-ticket-state">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:40px; height:40px;">
        <path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z" />
      </svg>
      <p style="margin-top: 8px;">Ticket vacío</p>
    </div>
  `;

  const reassignButton = table ? `
    <button class="ticket-reassign-btn" title="Reasignar/Mover Mesa">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="width: 14px; height: 14px; display: block;">
        <path d="M17 2.1l4 4-4 4" />
        <path d="M3 12.2v-2a4 4 0 0 1 4-4h14" />
        <path d="M7 21.9l-4-4 4-4" />
        <path d="M21 11.8v2a4 4 0 0 1-4 4H3" />
      </svg>
    </button>
  ` : '';

  return `
    <div class="ticket-header">
      <span class="ticket-header-title">Ticket de Servicio</span>
      <div style="display: flex; align-items: center; gap: 6px;">
        <span class="ticket-header-table" style="color:var(--primary); font-weight:700;">${tableName}</span>
        ${reassignButton}
      </div>
    </div>
    ${content}
  `;
}

// 11. Modal Drawer overlay (Mobile only)
function renderDrawerOverlay() {
  if (!isDrawerOpen) return '';

  const table = store.getSelectedTable();
  const tableName = table ? table.name : 'Nueva Comanda';
  const items = store.getActiveItems();

  const itemsList = items.map(item => `
    <div class="ticket-item" style="margin-bottom: 8px;" data-item-id="${item.id}" data-ticket-item-id="${item.ticketItemId}">
      <div class="ticket-item-details">
        <span class="ticket-item-name">${item.name}</span>
        ${renderTicketItemDiscount(item)}
        <span class="ticket-item-modifiers ticket-item-base-price" style="cursor: pointer; text-decoration: underline dashed 1px; text-underline-offset: 2px;" title="Editar precio base">${item.price.toFixed(2)}€ x ud.</span>
        ${item.selectedOptions && item.selectedOptions.length > 0 ? `
          <div class="ticket-item-options">
            ${item.selectedOptions.map(opt => `
              <div class="ticket-item-option-row">
                <span>+ ${opt.name} (x${opt.qty})</span>
                <span>+${(opt.price * opt.qty).toFixed(2)}€</span>
              </div>
            `).join('')}
          </div>
        ` : ''}
        ${item.note ? `<div class="ticket-item-note">Nota: ${escapeHtml(item.note)}</div>` : ''}
        <div class="ticket-item-tools">
          <button class="ticket-defer-btn ${item.deferUntilLater ? 'active' : ''}" data-defer-ticket-item-id="${item.ticketItemId}" type="button">
                    ${item.deferUntilLater ? 'Para después' : 'Servir ahora'}
                  </button>
          <button class="ticket-note-btn ${item.note ? 'active' : ''}" data-note-ticket-item-id="${item.ticketItemId}" type="button">
            ${item.note ? 'Editar nota' : 'Nota'}
          </button>
          ${renderDiscountButton(item)}
        </div>
      </div>
      <div class="ticket-item-qty-actions">
        <button class="qty-btn qty-minus-btn" data-ticket-item-id="${item.ticketItemId}">-</button>
        <span class="ticket-item-qty">${item.qty}</span>
        <button class="qty-btn qty-plus-btn" data-ticket-item-id="${item.ticketItemId}">+</button>
      </div>
      <span class="ticket-item-total ticket-item-total-price" style="cursor: pointer;" title="Editar precio base">${renderTicketItemTotal(item)}</span>
    </div>
  `).join('');

  const total = store.getActiveTicketTotal();
  const grossTotal = store.getActiveTicketGrossTotal();
  const discountTotal = store.getActiveTicketDiscountTotal();
  const tax = total * 0.10;
  const subtotal = total - tax;

  const reassignButton = table ? `
    <button class="ticket-reassign-btn" title="Reasignar/Mover Mesa">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="width: 14px; height: 14px; display: block;">
        <path d="M17 2.1l4 4-4 4" />
        <path d="M3 12.2v-2a4 4 0 0 1 4-4h14" />
        <path d="M7 21.9l-4-4 4-4" />
        <path d="M21 11.8v2a4 4 0 0 1-4 4H3" />
      </svg>
    </button>
  ` : '';

  return `
    <div class="drawer-overlay" id="drawer-backdrop">
      <div class="drawer-content">
        <div class="drawer-header" style="display: flex; justify-content: space-between; align-items: center; width: 100%;">
          <span class="drawer-title">Pedido Actual</span>
          <div style="display: flex; align-items: center; gap: 6px;">
            <span class="drawer-table-sel">${tableName}</span>
            ${reassignButton}
            <button class="modal-close-btn drawer-close-btn" id="drawer-close-btn" type="button" aria-label="Cerrar carrito">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
        </div>
        
        <div class="ticket-list">
          ${itemsList}
        </div>

        <div class="ticket-summary">
          ${discountTotal > 0 ? `
            <div class="summary-row discount-row"><span>Subtotal</span><span>${grossTotal.toFixed(2)}&euro;</span></div>
            <div class="summary-row discount-row"><span>Descuentos / invitaciones</span><span>-${discountTotal.toFixed(2)}&euro;</span></div>
          ` : ''}
          <div class="summary-row">
            <span></span>
            <span>${subtotal.toFixed(2)}€</span>
          </div>
          <div class="summary-row">
            <span></span>
            <span>${tax.toFixed(2)}€</span>
          </div>
          <div class="summary-row total">
            <span>Total</span>
            <span class="total-val">${total.toFixed(2)}€</span>
          </div>
        </div>

        <div style="display:flex; flex-direction:column; gap:8px; margin-top: 10px;">
          <div class="ticket-actions-grid">
            <button class="pay-btn-opt primary" id="drawer-pay-btn">${total <= 0 && discountTotal > 0 ? 'Cerrar invitación' : 'Cobrar'}</button>
            <button class="pay-btn-opt" id="drawer-discount-btn">Descuento / Invitar</button>
            <button class="pay-btn-opt" id="drawer-save-order-btn">Guardar Comanda</button>
            ${clubPinEnabled ? '<button class="pay-btn-opt" data-club-identify>Cliente Club</button>' : ''}<button class="pay-btn-opt danger" id="drawer-clear-btn">Vaciar</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function setupTicketOnlyEventListeners(container) {
  container.querySelectorAll('.qty-minus-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ticketItemId = btn.dataset.ticketItemId;
      if (ticketItemId && store.updateItemQty(ticketItemId, -1) === false) showToast('Retira la promoción antes de modificar esta unidad.', 'warning');
    });
  });

  container.querySelectorAll('.qty-plus-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ticketItemId = btn.dataset.ticketItemId;
      if (ticketItemId && store.updateItemQty(ticketItemId, 1) === false) showToast('Retira la promoción antes de modificar esta unidad.', 'warning');
    });
  });

  container.querySelectorAll('.ticket-defer-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ticketItemId = btn.dataset.deferTicketItemId;
      if (ticketItemId) store.toggleTicketItemDeferred(ticketItemId);
    });
  });

  container.querySelectorAll('.ticket-note-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ticketItemId = btn.dataset.noteTicketItemId;
      if (ticketItemId) showItemNoteModal(ticketItemId);
    });
  });

  container.querySelectorAll('.ticket-discount-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      showDiscountModal(btn.dataset.discountTicketItemId || '');
    });
  });

  container.querySelectorAll('.ticket-item').forEach(row => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('.ticket-item-qty-actions')) return;
      if (e.target.closest('.ticket-defer-btn')) return;
      if (e.target.closest('.ticket-note-btn')) return;
      if (e.target.closest('.ticket-discount-btn')) return;
      const itemId = row.dataset.itemId;
      const ticketItemId = row.dataset.ticketItemId;
      if (itemHasModifiers(itemId) && ticketItemId) {
        showModifierSelectionModal(itemId, ticketItemId);
      }
    });
  });

  container.querySelectorAll('.ticket-item-base-price, .ticket-item-total-price').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const row = el.closest('.ticket-item');
      if (!row) return;
      const ticketItemId = row.dataset.ticketItemId;
      const item = store.getActiveItems().find(i => i.ticketItemId === ticketItemId);
      if (item) showPriceEditModal(ticketItemId, item.price);
    });
  });

  container.querySelectorAll('[data-remove-club-promotion]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await removeClubOffer(store,b.dataset.removeClubPromotion);}catch(e){showToast(e.message,'error');b.disabled=false;}});
  container.querySelectorAll('[data-club-identify]').forEach(b => b.onclick=()=>showClubTicketIdentity(store));
  const drawerClose = container.querySelector('#drawer-close-btn');
  if (drawerClose) {
    drawerClose.addEventListener('click', () => {
      isDrawerOpen = false;
      store.notify();
    });
  }

  const drawerClear = container.querySelector('#drawer-clear-btn');
  if (drawerClear) {
    drawerClear.addEventListener('click', () => {
      showConfirm(
        'Vaciar Pedido',
        '¿Seguro que deseas vaciar el pedido actual?',
        async () => {
          try {
            const clearResult = await (clubPinEnabled ? clearClubTicket(store, clubQueue, await clubActor()) : store.clearActiveTicket());
            showToast(clearResult?.review ? 'Pedido vaciado. Los puntos requieren revisión en Fidelidad.' : clearResult?.pointsQueued ? 'Pedido vaciado. Puntos guardados y cliente retirado.' : 'Pedido vaciado.', clearResult?.review ? 'warning' : 'success');
            isDrawerOpen = false;
          } catch (error) {
            console.error('[TPV] No se pudo confirmar el vaciado.', error);
            showToast(error?.message || 'No se pudo vaciar el pedido. Inténtalo de nuevo.', 'error');
          }
        },
        null,
        true
      );
    });
  }

  const drawerPrint = container.querySelector('#drawer-print-btn');
  if (drawerPrint) {
    drawerPrint.addEventListener('click', () => {
      showToast('Imprimiendo pre-factura del ticket...', 'success');
      store.printBill();
      isDrawerOpen = false;
    });
  }

  const drawerPayBtn = container.querySelector('#drawer-pay-btn');
  if (drawerPayBtn) {
    drawerPayBtn.addEventListener('click', () => {
      showPaymentModal(store.getActiveTicketTotal());
    });
  }

  const drawerSaveOrder = container.querySelector('#drawer-save-order-btn');
  if (drawerSaveOrder) {
    drawerSaveOrder.addEventListener('click', () => {
      if (store.state.selectedTableId !== null) {
        store.saveActiveOrder();
        isDrawerOpen = false;
      } else {
        isDrawerOpen = false;
        showTableSelectionModal();
      }
    });
  }

  const splitClear = container.querySelector('#split-clear-btn');
  if (splitClear) {
    splitClear.addEventListener('click', () => {
      showConfirm('Vaciar Pedido', '¿Seguro que deseas vaciar el pedido actual?', async () => {
        try {
          const clearResult = await (clubPinEnabled ? clearClubTicket(store, clubQueue, await clubActor()) : store.clearActiveTicket());
          showToast(clearResult?.review ? 'Pedido vaciado. Los puntos requieren revisión en Fidelidad.' : clearResult?.pointsQueued ? 'Pedido vaciado. Puntos guardados y cliente retirado.' : 'Pedido vaciado.', clearResult?.review ? 'warning' : 'success');
        } catch (error) {
          console.error('[TPV] No se pudo confirmar el vaciado.', error);
          showToast(error?.message || 'No se pudo vaciar el pedido. Inténtalo de nuevo.', 'error');
        }
      }, null, true);
    });
  }

  const splitDiscount = container.querySelector('#split-discount-btn');
  if (splitDiscount) {
    splitDiscount.addEventListener('click', () => showDiscountModal());
  }

  const splitPayBtn = container.querySelector('#split-pay-btn');
  if (splitPayBtn) {
    splitPayBtn.addEventListener('click', () => {
      showPaymentModal(store.getActiveTicketTotal());
    });
  }

  const splitSaveOrderBtn = container.querySelector('#split-save-order-btn');
  if (splitSaveOrderBtn) {
    splitSaveOrderBtn.addEventListener('click', () => {
      store.saveActiveOrder();
      showToast('Comanda guardada.', 'success');
    });
  }

  const drawerDiscount = container.querySelector('#drawer-discount-btn');
  if (drawerDiscount) {
    drawerDiscount.addEventListener('click', () => showDiscountModal());
  }

  container.querySelectorAll('.ticket-reassign-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      showReassignTableModal();
    });
  });
}

function refreshDrawerOverlay() {
  const existing = document.getElementById('drawer-backdrop');
  const html = renderDrawerOverlay();

  if (!html) {
    if (existing) existing.remove();
    return true;
  }

  const template = document.createElement('template');
  template.innerHTML = html.trim();
  const freshOverlay = template.content.querySelector('#drawer-backdrop');
  if (!freshOverlay) return false;

  if (!existing) {
    document.body.appendChild(freshOverlay);
    freshOverlay.addEventListener('click', (e) => {
      if (e.target.id === 'drawer-backdrop') {
        isDrawerOpen = false;
        store.notify();
      }
    });
    setupTicketOnlyEventListeners(freshOverlay);
    return true;
  }

  const currentContent = existing.querySelector('.drawer-content');
  const freshContent = freshOverlay.querySelector('.drawer-content');
  if (!currentContent || !freshContent) {
    existing.replaceWith(freshOverlay);
    setupTicketOnlyEventListeners(freshOverlay);
    return true;
  }

  currentContent.innerHTML = freshContent.innerHTML;
  setupTicketOnlyEventListeners(currentContent);
  return true;
}

function renderTicketOnly() {
  const isDesktop = window.innerWidth >= 768;
  if (isDesktop && store.state.activeTab === 'inicio') {
    const splitTicket = document.querySelector('.pos-split-ticket');
    if (!splitTicket) return false;
    splitTicket.innerHTML = renderInlineTicketPanel();
    setupTicketOnlyEventListeners(splitTicket);
    return true;
  }

  if (isDrawerOpen) {
    return refreshDrawerOverlay();
  }

  return false;
}

const SCROLL_PRESERVE_SELECTORS = [
  '.app-workspace',
  '.tables-view',
  '.products-scroll-area',
  '.tx-history-list',
  '.settings-tree-list',
  '.settings-editor-container',
  '.reports-scroll-area',
  '.loyalty-admin-panel',
  '.gemini-import-panel',
  '.pos-split-grid > div',
  '.pos-grid-container > div',
  '.drawer-content .ticket-list'
];

function getScrollViewKey(state = store.state) {
  return [
    state.activeTab,
    state.activePosTab,
    (state.gridPath || []).join('/'),
    (state.settingsPath || []).join('/')
  ].join('|');
}

function captureScrollState(state = store.state) {
  const positions = [];
  const seen = new Set();
  const openMenuToppingSections = Array.from(
    document.querySelectorAll('details[data-menu-toppings-section][open]')
  ).map(element => element.dataset.menuToppingsSection);

  SCROLL_PRESERVE_SELECTORS.forEach(selector => {
    document.querySelectorAll(selector).forEach((el, index) => {
      seen.add(el);
      if (el.scrollTop > 0 || el.scrollLeft > 0) {
        positions.push({
          selector,
          index,
          top: el.scrollTop,
          left: el.scrollLeft
        });
      }
    });
  });

  document.querySelectorAll('*').forEach(el => {
    if (seen.has(el)) return;
    const canScroll = el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;
    if (!canScroll || (el.scrollTop <= 0 && el.scrollLeft <= 0)) return;

    const selector = el.id
      ? `#${CSS.escape(el.id)}`
      : el.className && typeof el.className === 'string'
        ? `.${el.className.trim().split(/\s+/).map(part => CSS.escape(part)).join('.')}`
        : null;
    if (!selector) return;

    const matches = Array.from(document.querySelectorAll(selector));
    positions.push({
      selector,
      index: Math.max(0, matches.indexOf(el)),
      top: el.scrollTop,
      left: el.scrollLeft
    });
  });

  return {
    key: getScrollViewKey(state),
    windowX: window.scrollX || 0,
    windowY: window.scrollY || 0,
    positions,
    openMenuToppingSections
  };
}

function restoreScrollState(snapshot, state = store.state) {
  if (!snapshot || snapshot.key !== getScrollViewKey(state)) return;

  snapshot.positions.forEach(pos => {
    const el = document.querySelectorAll(pos.selector)[pos.index];
    if (!el) return;
    el.scrollTop = pos.top;
    el.scrollLeft = pos.left;
  });

  (snapshot.openMenuToppingSections || []).forEach(sectionId => {
    const details = document.querySelector(
      `details[data-menu-toppings-section="${CSS.escape(sectionId)}"]`
    );
    if (details) details.open = true;
  });

  if (snapshot.windowX || snapshot.windowY) {
    window.scrollTo(snapshot.windowX, snapshot.windowY);
  }
}

function captureFocusState() {
  const el = document.activeElement;
  if (!el || !['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return null;

  const idSelector = el.id ? `#${CSS.escape(el.id)}` : null;
  const nameSelector = el.name ? `${el.tagName.toLowerCase()}[name="${CSS.escape(el.name)}"]` : null;
  const selector = idSelector || nameSelector;
  if (!selector) return null;

  return {
    selector,
    value: 'value' in el ? el.value : null,
    selectionStart: typeof el.selectionStart === 'number' ? el.selectionStart : null,
    selectionEnd: typeof el.selectionEnd === 'number' ? el.selectionEnd : null
  };
}

function restoreFocusState(snapshot) {
  if (!snapshot?.selector) return;
  const el = document.querySelector(snapshot.selector);
  if (!el || !['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return;

  if (snapshot.value !== null && 'value' in el) {
    el.value = snapshot.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  el.focus({ preventScroll: true });
  if (
    snapshot.selectionStart !== null &&
    typeof el.setSelectionRange === 'function' &&
    ['text', 'search', 'tel', 'url', 'password', 'number', 'email', 'date', 'month'].includes(el.type || 'text') === false
  ) {
    return;
  }
  if (snapshot.selectionStart !== null && typeof el.setSelectionRange === 'function') {
    try {
      el.setSelectionRange(snapshot.selectionStart, snapshot.selectionEnd ?? snapshot.selectionStart);
    } catch (_) {
      // Some input types do not support selection ranges.
    }
  }
}

function isCashClosureViewActive(state = store.state) {
  return state.activeTab === 'ajustes' &&
    Array.isArray(state.settingsPath) &&
    state.settingsPath.length === 1 &&
    state.settingsPath[0] === 'cierre';
}

function isCatalogManagerViewActive(state = store.state) {
  return state.activeTab === 'ajustes' &&
    Array.isArray(state.settingsPath) &&
    ['articulos', 'menu-manager'].includes(state.settingsPath[0]);
}

function isEditableControlFocused() {
  const element = document.activeElement;
  if (!element) return false;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) ||
    element.isContentEditable === true;
}

function isExternalRenderMeta(meta = {}) {
  return [
    'realtime',
    'remote-refresh',
    'square-gift-card-event',
    'sales-realtime',
    'sales-broadcast',
    'background-fiscal'
  ].includes(meta.source);
}

function shouldDeferExternalRender(meta = {}) {
  if (cashClosureEditLocked && isCashClosureViewActive(store.state)) return true;
  if (!isExternalRenderMeta(meta)) return false;
  if (isEditableControlFocused()) return true;
  if (['sales-realtime', 'sales-broadcast'].includes(meta.source)) {
    const salesViewIsVisible = store.state.activeTab === 'transacciones' ||
      (store.state.activeTab === 'ajustes' &&
        ['informes', 'cierre'].includes(store.state.settingsPath?.[0]));
    if (!salesViewIsVisible) return true;
  }
  if (isCatalogManagerViewActive(store.state)) return true;
  return cashClosureEditLocked && isCashClosureViewActive(store.state);
}

// Master Shell Render Engine
function render(state = store.state) {
  const appRoot = document.getElementById('app-root');
  if (!appRoot) return;
  if (
    cashClosureEditLocked &&
    isCashClosureViewActive(state) &&
    appRoot.querySelector('#cash-closure-form')
  ) {
    return;
  }
  const scrollSnapshot = captureScrollState(state);
  const focusSnapshot = captureFocusState();

  const isDesktop = window.innerWidth >= 768;

  // Sync Theme CSS
  let isLight = false;
  if (state.theme === 'light') {
    isLight = true;
  } else if (state.theme === 'system') {
    isLight = window.matchMedia('(prefers-color-scheme: light)').matches;
  }
  if (isLight) {
    document.body.classList.add('light-theme');
  } else {
    document.body.classList.remove('light-theme');
  }

  if (!state.auth.profile) {
    appRoot.innerHTML = renderAuthView(state);
    setupAuthEventListeners(appRoot);
    if (kdsCheckoutTableId) {
      const back = document.createElement('button');
      back.className = 'btn btn-secondary';
      back.textContent = 'Volver al KDS';
      back.onclick = returnToKds;
      appRoot.append(back);
    }
    return;
  }

  if (kdsCheckoutTableId) {
    if (!appRoot.querySelector('#kds-checkout-status')) {
      appRoot.innerHTML = '<main style="padding:24px"><h1>Cuenta</h1><p id="kds-checkout-status">Comprobando cuenta...</p><button class="btn btn-secondary" id="kds-checkout-return">Volver al KDS</button></main>';
      appRoot.querySelector('#kds-checkout-return').onclick = () => {
        const cancel = document.querySelector('#payment-cancel-btn');
        if (cancel) cancel.click(); else if (!kdsCheckoutStarting) returnToKds();
      };
    }
    return;
  }

  // Workspace Area
  let workspaceHTML = '';
  if (state.activeTab === 'mesas') {
    workspaceHTML = renderTablesView(state);
  } else if (state.activeTab === 'inicio') {
    // POS View
    let posWorkspace = '';
    if (state.activePosTab === 'teclado') {
      posWorkspace = renderKeypadView();
    } else if (state.activePosTab === 'atajos') {
      posWorkspace = renderAtajosView(state);
    } else if (state.activePosTab === 'productos') {
      posWorkspace = renderProductsView(state);
    }

    if (isDesktop) {
      // Tablet side-by-side Split layout
      workspaceHTML = `
        <div class="pos-tablet-split">
          <div class="pos-split-grid">
            ${renderPosTabs(state)}
            <div style="flex-grow:1; overflow-y:auto; position:relative;">
              ${posWorkspace}
            </div>
          </div>
          <div class="pos-split-ticket">
            ${renderInlineTicketPanel()}
          </div>
        </div>
      `;
    } else {
      // Mobile layout
      workspaceHTML = `
        <div class="pos-grid-container" style="display:flex; flex-direction:column; height:100%; position:relative;">
          ${renderPosTabs(state)}
          <div style="flex-grow:1; overflow-y:auto; position:relative;">
            ${posWorkspace}
          </div>
          ${['atajos', 'productos'].includes(state.activePosTab) ? renderQuickPayBar() : ''}
        </div>
      `;
    }
  } else if (state.activeTab === 'transacciones') {
    workspaceHTML = renderTransaccionesView(state);
  } else if (state.activeTab === 'ajustes') {
    workspaceHTML = store.canAccessSettings() ? renderAjustesView(state) : renderTablesView(state);
  }

  // Draw full app structure
  appRoot.innerHTML = `
    <div class="app-shell">
      <div class="main-layout-container">
        ${renderHeader(state)}
        <div id="offline-banner-host">${renderOfflineBanner(state)}</div>
        <main class="app-workspace">
          ${workspaceHTML}
        </main>
      </div>
      ${renderNavbar(state)}
    </div>
  `;

  setupEventListeners(appRoot);
  refreshDrawerOverlay();
  restoreScrollState(scrollSnapshot, state);
  restoreFocusState(focusSnapshot);
}

function setupAuthEventListeners(container) {
  const form = container.querySelector('#staff-login-form');
  if (!form) return;
  const pinInput = container.querySelector('#staff-pin-input');

  const updatePinDots = () => {
    const length = pinInput?.value.length || 0;
    const dotsContainer = container.querySelector('.pin-dots');
    if (!dotsContainer) return;
    const totalDots = Math.max(4, length);
    let html = '';
    for (let i = 0; i < totalDots; i++) {
      if (i < length) {
        html += '<span class="is-filled"></span>';
      } else {
        html += '<span></span>';
      }
    }
    dotsContainer.innerHTML = html;
  };

  container.querySelectorAll('[data-pin-key]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!pinInput || pinInput.value.length >= 8) return;
      pinInput.value = `${pinInput.value}${btn.dataset.pinKey}`;
      updatePinDots();
    });
  });

  const clearBtn = container.querySelector('[data-pin-clear]');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (!pinInput) return;
      pinInput.value = '';
      updatePinDots();
    });
  }

  const backBtn = container.querySelector('[data-pin-back]');
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      if (!pinInput) return;
      pinInput.value = pinInput.value.slice(0, -1);
      updatePinDots();
    });
  }

  if (pinInput) {
    pinInput.addEventListener('input', () => {
      pinInput.value = pinInput.value.replace(/\D/g, '').slice(0, 8);
      updatePinDots();
    });
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const pinCode = pinInput?.value || '';
    if (pinCode.length < 4 || pinCode.length > 8) return;

    const submitBtn = container.querySelector('.auth-submit-btn');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Entrando...';
    }

    try {
      if (clubPinEnabled) void clubLogout().catch(() => {});
      const signedStaff = await store.signInWithPin(pinCode);
      if (clubPinEnabled) void clubLoginWithPin(pinCode, signedStaff.id).then(ok => {
        if (!ok && store.state.auth.profile?.id === signedStaff.id) showToast(`Fidelidad: ${clubPinBridge.loginError() || 'No se pudo iniciar la sesión. Puedes reconectar desde Cliente Club.'}`, 'warning');
      });
      dbStatus = 'loading';
      render(store.state);
      const loaded = await store.loadFromSupabase();
      dbStatus = loaded ? 'connected' : 'fallback';
      render(store.state);
      void startKdsCheckout();
    } catch (err) {
      showToast('Codigo incorrecto.', 'error');
      if (pinInput) {
        pinInput.value = '';
        updatePinDots();
      }
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = 'Entrar';
      }
    }
  });
}

// Add Shortcut Dialog Modal
function showAddShortcutModal(gridKey, slotIndex) {
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'add-shortcut-modal';
  
  // Get options
  const itemsOptions = store.state.menuItems.map(item => 
    `<option value="${item.id}">${item.name} (${item.price.toFixed(2)}€)</option>`
  ).join('');

  // Categories
  const categoriesOptions = store.state.categories.filter(c => c.type === 'category').map(c => 
    `<option value="${c.id}">${c.name}</option>`
  ).join('');

  // Subcategories
  const subcategoriesOptions = store.state.categories.filter(c => c.type === 'subcategory').map(c => {
    const parentName = store.state.categories.find(p => p.id === c.parentId)?.name || '';
    return `<option value="${c.id}">${parentName ? parentName + ' > ' : ''}${c.name}</option>`;
  }).join('');

  modal.innerHTML = `
    <div class="modal-dialog">
      <div class="modal-header">
        <h3>Añadir atajo a la cuadrícula</h3>
      </div>
      <div class="modal-body">
        <div class="editor-form-group" style="margin-bottom: 16px;">
          <label class="editor-form-label">Tipo de atajo</label>
          <select class="editor-form-select" id="shortcut-type-select" style="background-color: var(--bg-panel); border: 1px solid var(--border-color); color: var(--text-main); font-family: var(--font-family); padding: 10px; border-radius: var(--border-radius-md); outline:none; width: 100%;">
            <option value="article">Artículo del catálogo</option>
            <option value="category">Categoría principal</option>
            <option value="subcategory">Subcategoría</option>
          </select>
        </div>

        <div class="editor-form-group" id="group-select-article" style="margin-bottom: 16px;">
          <label class="editor-form-label">Seleccionar Artículo</label>
          <select class="editor-form-select" id="shortcut-article-select" style="background-color: var(--bg-panel); border: 1px solid var(--border-color); color: var(--text-main); font-family: var(--font-family); padding: 10px; border-radius: var(--border-radius-md); outline:none; width: 100%;">
            ${itemsOptions}
          </select>
        </div>

        <div class="editor-form-group" id="group-select-category" style="margin-bottom: 16px; display:none;">
          <label class="editor-form-label">Seleccionar Categoría</label>
          <select class="editor-form-select" id="shortcut-category-select" style="background-color: var(--bg-panel); border: 1px solid var(--border-color); color: var(--text-main); font-family: var(--font-family); padding: 10px; border-radius: var(--border-radius-md); outline:none; width: 100%;">
            ${categoriesOptions}
          </select>
        </div>

        <div class="editor-form-group" id="group-select-subcategory" style="margin-bottom: 16px; display:none;">
          <label class="editor-form-label">Seleccionar Subcategoría</label>
          <select class="editor-form-select" id="shortcut-subcategory-select" style="background-color: var(--bg-panel); border: 1px solid var(--border-color); color: var(--text-main); font-family: var(--font-family); padding: 10px; border-radius: var(--border-radius-md); outline:none; width: 100%;">
            ${subcategoriesOptions}
          </select>
        </div>
      </div>
      <div class="modal-footer" style="display:flex; justify-content:flex-end; gap:8px; margin-top:20px;">
        <button class="btn btn-secondary" id="modal-cancel-btn" style="height:36px; padding:0 16px; background-color: var(--bg-item); color: var(--text-main); border: 1px solid var(--border-color);">Cancelar</button>
        <button class="btn btn-primary" id="modal-save-btn" style="background-color: var(--secondary); height:36px; padding:0 16px; border-color: var(--secondary);">Añadir</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  // Modal events
  const typeSelect = modal.querySelector('#shortcut-type-select');
  const groupArticle = modal.querySelector('#group-select-article');
  const groupCategory = modal.querySelector('#group-select-category');
  const groupSubcategory = modal.querySelector('#group-select-subcategory');

  typeSelect.addEventListener('change', (e) => {
    const val = e.target.value;
    groupArticle.style.display = val === 'article' ? 'block' : 'none';
    groupCategory.style.display = val === 'category' ? 'block' : 'none';
    groupSubcategory.style.display = val === 'subcategory' ? 'block' : 'none';
  });

  modal.querySelector('#modal-cancel-btn').addEventListener('click', () => {
    modal.remove();
  });

  modal.querySelector('#modal-save-btn').addEventListener('click', () => {
    const type = typeSelect.value;
    let targetId = '';
    let name = '';
    let price = 0;
    let image = undefined;

    if (type === 'article') {
      const artId = modal.querySelector('#shortcut-article-select').value;
      const item = store.state.menuItems.find(i => i.id === artId);
      if (item) {
        targetId = artId;
        name = item.name;
        price = item.price;
        image = item.image;
      }
    } else if (type === 'category') {
      const catId = modal.querySelector('#shortcut-category-select').value;
      const cat = store.state.categories.find(c => c.id === catId);
      if (cat) {
        targetId = catId;
        name = cat.name;
      }
    } else if (type === 'subcategory') {
      const subcatId = modal.querySelector('#shortcut-subcategory-select').value;
      const subcat = store.state.categories.find(c => c.id === subcatId);
      if (subcat) {
        targetId = subcatId;
        name = subcat.name;
      }
    }

    if (targetId) {
      const shortcutData = {
        type,
        name
      };
      if (type === 'article') {
        shortcutData.itemId = targetId;
        shortcutData.price = price;
        if (image) shortcutData.image = image;
      } else {
        shortcutData.target = targetId;
        shortcutData.color = type === 'category' ? 'blue' : 'green';
      }

      store.addGridShortcut(gridKey, slotIndex, shortcutData);
      modal.remove();
    }
  });
}
// Modifier Selection Modal for customizing products in active ticket
function getModifiersForItem(itemId) {
  const item = store.state.menuItems.find(i => i.id === itemId);
  if (!item) return [];

  const modifierIds = new Set(item.modifiers || []);
  return store.state.modifiers.filter(mod => {
    const assignedItems = mod.assignedItems || [];
    return modifierIds.has(mod.id) || assignedItems.includes(itemId);
  });
}

function itemHasModifiers(itemId) {
  return getModifiersForItem(itemId).length > 0;
}

function showModifierSelectionModal(itemId, ticketItemId = null) {
  const item = store.state.menuItems.find(i => i.id === itemId);
  if (!item) return;
  const isEditingExistingItem = Boolean(ticketItemId);
  let itemQuantity = 1;
  let initialItemNote = '';

  // Find existing selected options if editing
  let initialSelectedOptions = [];
  if (ticketItemId) {
    const activeItems = store.getActiveItems();
    const existingItem = activeItems.find(i => i.ticketItemId === ticketItemId);
    if (existingItem) {
      initialSelectedOptions = existingItem.selectedOptions || [];
      initialItemNote = existingItem.note || '';
    }
  }

  // Find modifiers assigned to this item in either direction:
  // item.modifiers or modifier.assignedItems.
  const itemModifiers = getModifiersForItem(itemId);
  if (itemModifiers.length === 0) {
    if (!ticketItemId) store.addItemToActiveTicket(itemId);
    return;
  }

  // Local state of quantities: { optId: qty }
  const optionQuantities = {};
  // Initialize optionQuantities with current values
  initialSelectedOptions.forEach(opt => {
    optionQuantities[opt.id] = opt.qty;
  });

  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'modifier-selection-modal';
  modal.classList.add('modifier-selection-backdrop');

  // Render modifiers content
  let modifiersHTML = '';
  itemModifiers.forEach(mod => {
    let optionsHTML = '';
    (mod.options || []).forEach(opt => {
      const allowMultiple = !kitchenRule(item)?.optionIds.includes(opt.id) && opt.allowMultiple === true;
      const currentQty = allowMultiple
        ? (optionQuantities[opt.id] || 0)
        : Math.min(optionQuantities[opt.id] || 0, 1);
      optionQuantities[opt.id] = currentQty;
      const rowTag = allowMultiple ? 'div' : 'button';
      const singleSelectionAttributes = allowMultiple
        ? ''
        : `type="button" aria-pressed="${currentQty === 1}"`;
      optionsHTML += `
        <${rowTag} ${singleSelectionAttributes} class="modifier-option-row ${allowMultiple ? 'modifier-option-multiple' : 'modifier-option-single'} ${!allowMultiple && currentQty === 1 ? 'is-selected' : ''}" data-opt-id="${opt.id}" data-opt-name="${opt.name}" data-opt-price="${opt.price}" data-allow-multiple="${allowMultiple}">
          <div class="modifier-option-info">
            <span class="modifier-option-name">${opt.name}</span>
            <span class="modifier-option-price">
              ${opt.price > 0 ? '+' + opt.price.toFixed(2) + '€' : 'Gratis'}
              ${allowMultiple ? ' · admite varias' : ''}
            </span>
          </div>
          ${allowMultiple ? `
            <div class="modifier-qty-controls">
              <button class="modifier-qty-btn opt-minus" type="button" aria-label="Restar ${opt.name}">-</button>
              <span class="modifier-qty-val">${currentQty}</span>
              <button class="modifier-qty-btn opt-plus" type="button" aria-label="Sumar ${opt.name}">+</button>
            </div>
          ` : '<span class="modifier-single-check" aria-hidden="true">✓</span>'}
        </${rowTag}>
      `;
    });

    modifiersHTML += `
      <div class="modifier-group">
        <div class="modifier-group-title">${mod.name}${kitchenRule(item)?.groupId===mod.id?' · Elige un acabado':''}</div>
        <div class="modifier-options-list">
          ${optionsHTML || '<p style="font-size:0.85rem; color:var(--text-muted);">No hay opciones definidas</p>'}
        </div>
      </div>
    `;
  });

  // Calculate base total
  const updateModalTotal = () => {
    let optionsTotal = 0;
    itemModifiers.forEach(mod => {
      (mod.options || []).forEach(opt => {
        const qty = optionQuantities[opt.id] || 0;
        optionsTotal += opt.price * qty;
      });
    });
    const total = item.price + optionsTotal;
    const finalTotal = total * itemQuantity;
    const chosen=Object.entries(optionQuantities).filter(([,qty])=>qty>0).map(([id,qty])=>({id,qty}));
    const selectionError=kitchenSelectionError(item,chosen);
    const kitchenInfo=modal.querySelector('#kitchen-allergen-info');if(kitchenInfo)kitchenInfo.textContent=kitchenNotice(item,chosen);
    const saveBtn = modal.querySelector('#modifier-save-btn');
    const itemQtyVal = modal.querySelector('#modifier-item-qty-val');
    if (itemQtyVal) itemQtyVal.innerText = itemQuantity;
    if (saveBtn) {
      saveBtn.disabled=!!selectionError;
      saveBtn.title=selectionError;
      saveBtn.innerText = isEditingExistingItem
        ? 'Guardar Cambios' 
        : `Añadir ${itemQuantity} · ${finalTotal.toFixed(2)}€`;
    }
  };

  modal.innerHTML = `
    <div class="modal-dialog modifier-selection-dialog">
      <div class="modal-header">
        <h3 class="modifier-selection-title">
          ${ticketItemId ? 'Editar' : 'Personalizar'} ${item.name}
        </h3>
        <div class="modifier-selection-subtitle">
          Precio base: ${item.price.toFixed(2)}€
        </div>
      </div>
      ${!isEditingExistingItem ? `
        <div class="modifier-selection-quantitybar">
          <div class="modifier-item-quantity modifier-item-quantity-sticky">
            <div>
              <span class="modifier-item-quantity-label">Cantidad</span>
              <strong>${item.name}</strong>
            </div>
            <div class="modifier-item-quantity-controls">
              <button class="modifier-qty-btn" id="modifier-item-qty-minus" type="button" aria-label="Restar unidad">-</button>
              <span class="modifier-item-qty-val" id="modifier-item-qty-val">1</span>
              <button class="modifier-qty-btn" id="modifier-item-qty-plus" type="button" aria-label="Sumar unidad">+</button>
            </div>
          </div>
        </div>
      ` : ''}
      <div class="modal-body modifier-selection-body">
        ${modifiersHTML}
        ${kitchenRule(item)?'<p id="kitchen-allergen-info" role="status" class="kitchen-allergen-info"></p>':''}
        <div class="modifier-note-group">
          <label class="modifier-note-label" for="modifier-item-note">Nota para cocina</label>
          <textarea class="modifier-note-input" id="modifier-item-note" rows="3" maxlength="180" placeholder="Ej: sin nata, poco hecho, sacar al final...">${escapeHtml(initialItemNote)}</textarea>
        </div>
      </div>
      <div class="modal-footer modifier-selection-footer">
        <button class="btn btn-secondary modifier-selection-action modifier-selection-cancel" id="modifier-cancel-btn">Cancelar</button>
        <button class="btn btn-primary" id="modifier-save-btn" style="background-color: var(--secondary); border-color: var(--secondary); height:44px; padding:0 24px; border-radius: var(--border-radius-md); font-weight:600; cursor:pointer; color: white;">Añadir</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
  document.body.classList.add('modal-open');
  // Refresh only this public declaration. Ordering remains available if the lookup fails.
  if(kitchenRule(item)) {
    item.kitchen=null;
    loadKitchenPublication().then(payload=>{
      if(!modal.isConnected)return;
      item.kitchen=payload;updateModalTotal();
    });
  }
  updateModalTotal();

  if (!isEditingExistingItem) {
    const itemQtyMinus = modal.querySelector('#modifier-item-qty-minus');
    const itemQtyPlus = modal.querySelector('#modifier-item-qty-plus');

    itemQtyMinus?.addEventListener('click', () => {
      if (itemQuantity <= 1) return;
      itemQuantity--;
      updateModalTotal();
    });

    itemQtyPlus?.addEventListener('click', () => {
      itemQuantity++;
      updateModalTotal();
    });
  }

  // Attach button events
  modal.querySelectorAll('.modifier-option-row').forEach(row => {
    const optId = row.dataset.optId;
    const allowMultiple = row.dataset.allowMultiple === 'true';

    if (!allowMultiple) {
      row.addEventListener('click', () => {
        const exclusive=selectKitchenFinish(item,optId,optionQuantities);
        if(exclusive){
          Object.assign(optionQuantities,exclusive);
          modal.querySelectorAll('.modifier-option-single').forEach(el=>{const selected=optionQuantities[el.dataset.optId]===1;el.classList.toggle('is-selected',selected);el.setAttribute('aria-pressed',String(selected));});
          updateModalTotal();return;
        }
        const qty = (optionQuantities[optId] || 0) === 1 ? 0 : 1;
        optionQuantities[optId] = qty;
        row.classList.toggle('is-selected', qty === 1);
        row.setAttribute('aria-pressed', String(qty === 1));
        updateModalTotal();
      });
      return;
    }

    const minusBtn = row.querySelector('.opt-minus');
    const plusBtn = row.querySelector('.opt-plus');
    const valSpan = row.querySelector('.modifier-qty-val');

    const renderOptionQuantity = qty => {
      valSpan.innerText = qty;
    };

    minusBtn.addEventListener('click', () => {
      let qty = optionQuantities[optId] || 0;
      if (qty > 0) {
        qty--;
        optionQuantities[optId] = qty;
        renderOptionQuantity(qty);
        updateModalTotal();
      }
    });

    plusBtn.addEventListener('click', () => {
      let qty = optionQuantities[optId] || 0;
      qty++;
      optionQuantities[optId] = qty;
      renderOptionQuantity(qty);
      updateModalTotal();
    });
  });

  const closeModifierModal = () => {
    document.body.classList.remove('modal-open');
    modal.remove();
  };

  modal.querySelector('#modifier-cancel-btn').addEventListener('click', () => {
    closeModifierModal();
  });

  modal.querySelector('#modifier-save-btn').addEventListener('click', () => {
    // Collect all options with qty > 0
    const selectedOptions = [];
    itemModifiers.forEach(mod => {
      (mod.options || []).forEach(opt => {
        const qty = optionQuantities[opt.id] || 0;
        if (qty > 0) {
          selectedOptions.push({
            id: opt.id,
            name: opt.name,
            price: opt.price,
            qty: qty
          });
        }
      });
    });

    const selectionError=kitchenSelectionError(item,selectedOptions);
    if(selectionError){showToast(selectionError,'warning');return;}
    const itemNote = modal.querySelector('#modifier-item-note')?.value || '';

    if (ticketItemId) {
      if (store.updateTicketItemModifiers(ticketItemId, selectedOptions) === false) { showToast('Retira la promoción antes de modificar esta unidad.', 'warning'); return; }
      store.updateTicketItemNote(ticketItemId, itemNote);
    } else {
      store.addItemToActiveTicket(itemId, selectedOptions, itemQuantity, itemNote);
    }

    closeModifierModal();
  });
}

// Modal de confirmación estilizado
function showItemNoteModal(ticketItemId) {
  const item = store.getActiveItems().find(i => i.ticketItemId === ticketItemId);
  if (!item) return;

  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'item-note-modal';
  modal.innerHTML = `
    <div class="modal-dialog" style="max-width: 420px; width: 92%;">
      <div class="modal-header" style="border-bottom: 1px solid var(--border-color); padding-bottom: 12px; margin-bottom: 16px;">
        <h3 style="margin:0; font-size:1.15rem; font-weight:800;">Nota para ${escapeHtml(item.name)}</h3>
      </div>
      <div class="modal-body">
        <label class="modifier-note-label" for="ticket-item-note-input">Instruccion para cocina</label>
        <textarea class="modifier-note-input" id="ticket-item-note-input" rows="4" maxlength="180" placeholder="Ej: sin nata, sacar al final, poco hecho...">${escapeHtml(item.note || '')}</textarea>
      </div>
      <div class="modal-footer" style="display:flex; justify-content:flex-end; gap:12px; margin-top:18px; border-top: 1px solid var(--border-color); padding-top: 16px;">
        <button class="btn btn-secondary" id="item-note-clear-btn" style="height:44px; padding:0 18px; background-color: var(--bg-item); color: var(--text-main); border: 1px solid var(--border-color); border-radius: var(--border-radius-md); font-weight:700; cursor:pointer;">Borrar</button>
        <button class="btn btn-secondary" id="item-note-cancel-btn" style="height:44px; padding:0 18px; background-color: var(--bg-item); color: var(--text-main); border: 1px solid var(--border-color); border-radius: var(--border-radius-md); font-weight:700; cursor:pointer;">Cancelar</button>
        <button class="btn btn-primary" id="item-note-save-btn" style="height:44px; padding:0 22px; background-color: var(--secondary); color:white; border: 1px solid var(--secondary); border-radius: var(--border-radius-md); font-weight:800; cursor:pointer;">Guardar</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
  const input = modal.querySelector('#ticket-item-note-input');
  const save = () => {
    store.updateTicketItemNote(ticketItemId, input?.value || '');
    modal.remove();
  };

  modal.querySelector('#item-note-cancel-btn')?.addEventListener('click', () => modal.remove());
  modal.querySelector('#item-note-clear-btn')?.addEventListener('click', () => {
    store.updateTicketItemNote(ticketItemId, '');
    modal.remove();
  });
  modal.querySelector('#item-note-save-btn')?.addEventListener('click', save);
  input?.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') save();
  });
  setTimeout(() => input?.focus(), 30);
}

function showDiscountModal(preselectedTicketItemId = '') {
  const activeItems = store.getActiveItems();
  const items = activeItems.filter(canDiscountItem);
  if (activeItems.length && (!items.length || (preselectedTicketItemId && !items.some(item => item.ticketItemId === preselectedTicketItemId)))) {
    showToast('Solo un administrador puede aplicar descuentos a tarjetas regalo.', 'warning');
    return;
  }
  if (items.length === 0) {
    showToast('No hay articulos en la comanda.', 'warning');
    return;
  }

  document.querySelector('#db-toast.db-toast--success')?.remove();
  document.getElementById('ticket-discount-modal')?.remove();
  const preselectedItem = items.find(item => item.ticketItemId === preselectedTicketItemId)
    || (items.length === 1 && hasGiftArticle(items) ? items[0] : null);
  const initialPercent = Number(preselectedItem?.discountPercent || 0);
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'ticket-discount-modal';
  modal.innerHTML = `
    <div class="modal-dialog ticket-discount-dialog">
      <div class="modal-header ticket-discount-header">
        <div>
          <h3>Descuento / Invitación</h3>
          <p>${hasGiftArticle(items) ? 'El descuento reduce el cobro. La tarjeta conserva todo su saldo.' : 'Los artículos siguen en la comanda y en cocina.'}</p>
        </div>
        <button class="modal-close-btn" id="ticket-discount-close-btn" type="button" aria-label="Cerrar">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>

      <div class="ticket-discount-body">
        <label class="ticket-discount-select-all">
          <input type="checkbox" id="ticket-discount-select-all">
          <span>${items.length === activeItems.length ? 'Seleccionar toda la cuenta' : 'Seleccionar artículos disponibles'}</span>
        </label>

        <div class="ticket-discount-items">
          ${items.map(item => {
            const currentPercent = Number(item.discountPercent || 0);
            const currentLabel = currentPercent >= 100
              ? 'Invitado'
              : currentPercent > 0 ? `-${currentPercent}%` : '';
            const modifierSummary = (item.selectedOptions || []).length > 0
              ? item.selectedOptions.map(option => {
                  const optionQty = Math.max(1, Number(option.qty) || 1);
                  return `${escapeHtml(option.name)}${optionQty > 1 ? ` x${optionQty}` : ''}`;
                }).join(' · ')
              : 'Sin modificadores';
            return `
              <label class="ticket-discount-item">
                <input type="checkbox" value="${item.ticketItemId}" ${item === preselectedItem ? 'checked' : ''}>
                <span class="ticket-discount-item-copy">
                  <strong>${escapeHtml(item.name)} <small>x${item.qty}</small></strong>
                  <span class="ticket-discount-item-modifiers">${item.id === GIFT_ARTICLE_ID ? `Saldo por tarjeta ${formatGiftMoney(Math.round(item.price * 100))}` : modifierSummary}</span>
                  ${item.note ? `<span class="ticket-discount-item-note">Nota: ${escapeHtml(item.note)}</span>` : ''}
                  <span class="ticket-discount-item-price">${store.getItemGrossTotal(item).toFixed(2)}&euro;</span>
                </span>
                ${currentLabel ? `<span class="ticket-discount-current">${escapeHtml(currentLabel)}</span>` : ''}
              </label>
            `;
          }).join('')}
        </div>

        <div class="ticket-discount-section">
          <span class="ticket-discount-label">Porcentaje</span>
          <div class="ticket-discount-presets">
            ${[10, 20, 50, 100].map(percent => `
              <button type="button" class="ticket-discount-preset ${initialPercent === percent ? 'active' : ''}" data-discount-percent="${percent}">
                ${percent === 100 ? 'Invitar' : `${percent}%`}
              </button>
            `).join('')}
          </div>
          <div class="ticket-discount-custom">
            <input id="ticket-discount-percent" type="number" min="0" max="100" step="1" inputmode="decimal" value="${initialPercent || ''}" placeholder="Otro porcentaje">
            <span>%</span>
          </div>
        </div>

        <div class="ticket-discount-section">
          <label class="ticket-discount-label" for="ticket-discount-reason">Motivo</label>
          <select id="ticket-discount-reason">
            <option value="Descuento" ${preselectedItem?.discountReason !== 'Invitación' ? 'selected' : ''}>Descuento</option>
            <option value="Invitación" ${preselectedItem?.discountReason === 'Invitación' ? 'selected' : ''}>Invitación / cortesía</option>
          </select>
        </div>
      </div>

      <div class="ticket-discount-footer">
        <button class="btn btn-secondary" id="ticket-discount-remove-btn" type="button">Quitar descuento</button>
        <button class="btn btn-secondary" id="ticket-discount-cancel-btn" type="button">Cancelar</button>
        <button class="btn btn-primary" id="ticket-discount-apply-btn" type="button">Aplicar</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
  const itemCheckboxes = [...modal.querySelectorAll('.ticket-discount-item input[type="checkbox"]')];
  const selectAll = modal.querySelector('#ticket-discount-select-all');
  const percentInput = modal.querySelector('#ticket-discount-percent');
  const reasonInput = modal.querySelector('#ticket-discount-reason');
  const close = () => modal.remove();
  const getSelectedIds = () => itemCheckboxes.filter(input => input.checked).map(input => input.value);

  const updateGiftPreview = () => {
    const percent = Number(percentInput.value);
    itemCheckboxes.forEach((input, index) => {
      const item = items[index];
      if (item.id !== GIFT_ARTICLE_ID) return;
      const preview = input.checked && percent > 0 && percent <= 100 ? { ...item, discountPercent: percent } : item;
      const price = input.closest('label').querySelector('.ticket-discount-item-price');
      price.textContent = 'A cobrar ' + formatGiftMoney(Math.round(store.getItemTotal(preview) * 100));
    });
  };
  const syncSelectAll = () => {
    selectAll.checked = itemCheckboxes.length > 0 && itemCheckboxes.every(input => input.checked);
    selectAll.indeterminate = itemCheckboxes.some(input => input.checked) && !selectAll.checked;
    updateGiftPreview();
  };
  syncSelectAll();

  selectAll.addEventListener('change', () => {
    itemCheckboxes.forEach(input => { input.checked = selectAll.checked; });
    syncSelectAll();
  });
  itemCheckboxes.forEach(input => input.addEventListener('change', syncSelectAll));

  modal.querySelectorAll('.ticket-discount-preset').forEach(button => {
    button.addEventListener('click', () => {
      const percent = Number(button.dataset.discountPercent || 0);
      percentInput.value = String(percent);
      reasonInput.value = percent === 100 ? 'Invitación' : 'Descuento';
      updateGiftPreview();
      modal.querySelectorAll('.ticket-discount-preset').forEach(item => item.classList.toggle('active', item === button));
    });
  });
  percentInput.addEventListener('input', () => {
    modal.querySelectorAll('.ticket-discount-preset').forEach(button => {
      button.classList.toggle('active', Number(button.dataset.discountPercent) === Number(percentInput.value));
    });
    reasonInput.value = Number(percentInput.value) === 100 ? 'Invitación' : 'Descuento';
    updateGiftPreview();
  });

  const applyDiscount = (remove = false) => {
    const selectedIds = getSelectedIds();
    if (selectedIds.length === 0) {
      showToast('Selecciona al menos un artículo.', 'warning');
      return;
    }
    const percent = remove ? 0 : Number(percentInput.value);
    if (!remove && (!Number.isFinite(percent) || percent <= 0 || percent > 100)) {
      showToast('Introduce un porcentaje entre 1 y 100.', 'warning');
      return;
    }
    close();
    if (store.applyDiscountToItems(selectedIds, percent, reasonInput.value) === false) { showToast('Selecciona unidades sin promoción para aplicar el descuento.', 'warning'); return; }
    showToast(remove ? 'Descuento eliminado.' : (percent === 100 ? 'Invitación aplicada.' : `Descuento del ${percent}% aplicado.`), 'success');
  };

  modal.querySelector('#ticket-discount-close-btn').addEventListener('click', close);
  modal.querySelector('#ticket-discount-cancel-btn').addEventListener('click', close);
  modal.querySelector('#ticket-discount-remove-btn').addEventListener('click', () => applyDiscount(true));
  modal.querySelector('#ticket-discount-apply-btn').addEventListener('click', () => applyDiscount(false));
  modal.addEventListener('click', event => {
    if (event.target === modal) close();
  });
}

function showConfirm(title, message, onConfirm, onCancel = null, isDanger = false, confirmLabel = 'Aceptar') {
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'confirm-dialog-modal';
  
  const confirmBtnBg = isDanger ? 'var(--danger)' : 'var(--secondary)';

  modal.innerHTML = `
    <div class="modal-dialog" style="max-width: 400px; width: 90%; text-align: center; padding: 24px; border-radius: var(--border-radius-lg); background: var(--bg-panel); border: 1px solid var(--border-color); box-shadow: 0 10px 25px rgba(0, 0, 0, 0.5); animation: slideUp 0.2s ease;">
      <h3 style="margin: 0 0 10px 0; font-size: 1.25rem; font-weight: 700; color: var(--text-main);">${title}</h3>
      <p style="margin: 0 0 24px 0; font-size: 0.9rem; color: var(--text-muted); line-height: 1.45; word-break: break-word; white-space: pre-line;">${message}</p>
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
        <button class="btn btn-secondary" id="confirm-cancel-btn" style="height: 44px; font-weight: 600; border-radius: var(--border-radius-md); background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); cursor: pointer; font-size: 0.85rem; transition: background 0.2s;">Cancelar</button>
        <button class="btn btn-primary" id="confirm-ok-btn" style="height: 44px; font-weight: 600; border-radius: var(--border-radius-md); background: ${confirmBtnBg}; border: none; color: white; cursor: pointer; font-size: 0.85rem; transition: opacity 0.2s;">${escapeHtml(confirmLabel)}</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  modal.querySelector('#confirm-cancel-btn').addEventListener('click', () => {
    modal.remove();
    if (onCancel) onCancel();
  });

  modal.querySelector('#confirm-ok-btn').addEventListener('click', () => {
    modal.remove();
    if (onConfirm) onConfirm();
  });
}

// Modal para elegir en qué mesa guardar la comanda
function showAdminPinModal({ title = 'Confirmar administrador', onConfirm }) {
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'admin-pin-modal';
  modal.style.zIndex = '1200';

  modal.innerHTML = `
    <div class="modal-dialog" style="max-width: 360px; width: 92%; padding: 22px; text-align: center;">
      <h3 style="margin:0 0 8px; font-size:1.15rem; font-weight:800; color:var(--text-main);">${title}</h3>
      <p style="margin:0 0 16px; color:var(--text-muted); font-size:0.86rem; line-height:1.35;">Introduce el PIN de administrador para continuar.</p>
      <input id="admin-pin-input" class="search-input" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off" placeholder="PIN admin" style="margin:0 0 16px; text-align:center; font-size:1.25rem; font-weight:800; letter-spacing:0.12em;">
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
        <button class="btn btn-secondary" id="admin-pin-cancel-btn" style="height:42px; font-weight:700;">Cancelar</button>
        <button class="btn btn-primary" id="admin-pin-confirm-btn" style="height:42px; font-weight:700; background:var(--secondary); border-color:var(--secondary); color:white;">Aceptar</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  const input = modal.querySelector('#admin-pin-input');
  const close = () => modal.remove();
  const confirm = async () => {
    const pinCode = (input?.value || '').trim();
    if (!pinCode) return;
    const adminProfile = await store.verifyAdminPin(pinCode);
    if (!adminProfile) {
      showToast('PIN de administrador no valido.', 'error');
      return;
    }
    close();
    if (onConfirm) onConfirm(adminProfile);
  };

  modal.querySelector('#admin-pin-cancel-btn').addEventListener('click', close);
  modal.querySelector('#admin-pin-confirm-btn').addEventListener('click', confirm);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') confirm();
  });
  setTimeout(() => input.focus(), 30);
}

function showEmergencyPinModal(onConfirm) {
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'emergency-pin-modal';
  modal.style.zIndex = '1200';
  modal.innerHTML = `
    <div class="modal-dialog" style="max-width:360px; width:92%; padding:22px; text-align:center;">
      <h3 style="margin:0 0 8px; font-size:1.15rem; font-weight:800;">Activar modo de emergencia</h3>
      <p style="margin:0 0 16px; color:var(--text-muted); font-size:0.86rem; line-height:1.4;">Introduce el PIN de administrador o encargado.</p>
      <input id="emergency-pin-input" class="search-input" type="password" inputmode="numeric" maxlength="8" autocomplete="off" placeholder="PIN" style="margin:0 0 16px; text-align:center; font-size:1.25rem; font-weight:800;">
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
        <button class="btn btn-secondary" id="emergency-pin-cancel-btn">Cancelar</button>
        <button class="btn btn-primary" id="emergency-pin-confirm-btn">Activar</button>
      </div>
    </div>`;
  document.body.appendChild(modal);
  const input = modal.querySelector('#emergency-pin-input');
  const confirm = async () => {
    const profile = await store.verifyEmergencyPin((input?.value || '').trim());
    if (!profile) {
      showToast('PIN de administrador o encargado no válido.', 'error');
      return;
    }
    try {
      await store.activateEmergencyMode(profile);
      modal.remove();
      showToast('Modo de emergencia activado. Este es el único dispositivo autorizado para cobrar.', 'warning');
    } catch (error) {
      showToast(error.message || 'No se pudo activar el modo de emergencia.', 'error');
    }
  };
  modal.querySelector('#emergency-pin-cancel-btn').addEventListener('click', () => modal.remove());
  modal.querySelector('#emergency-pin-confirm-btn').addEventListener('click', confirm);
  input.addEventListener('keydown', event => { if (event.key === 'Enter') void confirm(); });
  setTimeout(() => input.focus(), 30);
}

function requestEmergencyActivation() {
  showConfirm(
    'Trabajar sin conexión',
    'Confirma que los demás móviles y el KDS han dejado de cobrar. Solo este dispositivo podrá registrar ventas hasta recuperar la conexión.',
    () => showEmergencyPinModal(),
    null,
    true,
    'Confirmar y continuar'
  );
}

function downloadEmergencyBackup() {
  void store.getEmergencyBackup().then(backup => {
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `respaldo-tpv-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    link.click();
    URL.revokeObjectURL(url);
    showToast('Respaldo local descargado.', 'success');
  }).catch(error => showToast(error.message || 'No se pudo exportar el respaldo.', 'error'));
}

function bindOfflineControls(container = document) {
  const activate = container.querySelector('#offline-settings-activate-btn');
  if (activate) activate.addEventListener('click', requestEmergencyActivation);

  const sync = container.querySelector('#offline-sync-now-btn, #offline-settings-sync-btn');
  if (sync) sync.addEventListener('click', async () => {
    sync.disabled = true;
    const completed = await store.syncPendingOperations();
    sync.disabled = false;
    showToast(completed ? 'Sincronización completada.' : 'La sincronización sigue pendiente.', completed ? 'success' : 'warning');
  });

  const designate = container.querySelector('#offline-designate-btn');
  if (designate) designate.addEventListener('click', () => {
    const nextValue = !store.state.offline.designated;
    showConfirm(
      nextValue ? 'Designar TPV de emergencia' : 'Quitar designación',
      nextValue
        ? 'Este será el único dispositivo autorizado para cobrar cuando no haya conexión.'
        : 'Este dispositivo dejará de poder trabajar durante una caída.',
      async () => {
        try {
          const saved = await store.setEmergencyDeviceDesignation(nextValue);
          showToast(saved ? 'Configuración de emergencia actualizada.' : 'Solo el administrador puede cambiar esta opción.', saved ? 'success' : 'error');
        } catch (error) {
          showToast(error.message || 'No se pudo cambiar el TPV de emergencia.', 'error');
        }
      }
    );
  });

  const exportBtn = container.querySelector('#offline-export-btn');
  if (exportBtn) exportBtn.addEventListener('click', downloadEmergencyBackup);
}

function updateConnectivityUi(state = store.state) {
  const currentBadge = document.querySelector('#connectivity-status-badge');
  if (currentBadge) {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = renderHeader(state);
    const nextBadge = wrapper.querySelector('#connectivity-status-badge');
    if (nextBadge) currentBadge.replaceWith(nextBadge);
  }
  const bannerHost = document.querySelector('#offline-banner-host');
  if (bannerHost) {
    bannerHost.innerHTML = renderOfflineBanner(state);
    bindOfflineControls(bannerHost);
  }
}

function showTableSelectionModal() {
  const activeItems = store.getActiveItems();
  if (activeItems.length === 0) {
    showToast('No hay artículos en la comanda para guardar.', 'warning');
    return;
  }

  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'table-selection-modal';

  const tables = store.state.tables;
  const diningTables = tables.filter(t => (t.type || 'table') === 'table');
  const takeawayTables = tables.filter(t => t.type === 'takeaway');

  const renderTableButtons = (tableList) => {
    return tableList.map(table => {
      const total = store.getTableTotal(table);
      const itemCount = table.items.reduce((sum, item) => sum + item.qty, 0);
      const isOccupied = itemCount > 0;
      const statusClass = isOccupied ? 'occupied' : 'available';

      return `
        <button class="modal-table-btn ${statusClass}" data-table-id="${table.id}">
          <span style="font-size: 0.95rem; font-weight: 700;">${table.name}</span>
          ${isOccupied 
            ? `<span class="table-badge" style="font-size: 0.7rem; font-weight: 700; color: var(--warning);">${total.toFixed(2)}€</span>` 
            : `<span class="table-badge" style="font-size: 0.7rem; font-weight: 600; color: var(--text-muted);">Libre</span>`
          }
        </button>
      `;
    }).join('');
  };

  modal.innerHTML = `
    <div class="modal-dialog" style="max-width: 520px; width:95%; max-height: 90vh; display:flex; flex-direction:column; padding: 20px;">
      <div class="modal-header" style="border-bottom: 1px solid var(--border-color); padding-bottom: 12px; margin-bottom: 16px; flex-shrink:0;">
        <h3 style="margin:0; font-size:1.2rem; font-weight:700;">Guardar en Mesa</h3>
      </div>
      <div class="modal-body" style="overflow-y:auto; flex:1; padding-right:2px; display:flex; flex-direction:column; gap:16px;">
        <div>
          <div style="font-size: 0.75rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px;">Sala</div>
          <div class="modal-table-grid">
            ${renderTableButtons(diningTables)}
          </div>
        </div>
        
        <div>
          <div style="font-size: 0.75rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px;">Para Llevar</div>
          <div class="modal-table-grid">
            ${renderTableButtons(takeawayTables)}
          </div>
        </div>
      </div>
      <div class="modal-footer" style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px; border-top: 1px solid var(--border-color); padding-top: 12px; flex-shrink:0;">
        <button class="btn btn-secondary" id="table-select-cancel-btn" style="height:40px; padding:0 16px; font-weight:600; border-radius:var(--border-radius-md); background:var(--bg-item); border:1px solid var(--border-color); color:var(--text-main); cursor:pointer; font-size:0.85rem;">Cancelar</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  // Bind cancel button
  modal.querySelector('#table-select-cancel-btn').addEventListener('click', () => {
    modal.remove();
  });

  // Bind table selection buttons
  modal.querySelectorAll('.modal-table-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tableId = parseInt(btn.dataset.tableId, 10);
      const table = store.state.tables.find(t => t.id === tableId);
      const isOccupied = table && table.items.length > 0;

      if (isOccupied) {
        showConfirm(
          'Mesa Ocupada',
          `La ${table.name} ya tiene una comanda activa.\n¿Deseas añadir estos artículos a la cuenta existente?`,
          () => {
            if (store.saveActiveOrderToTable(tableId) === false) { showToast('Las cuentas tienen clientes identificados distintos. Revisa la asignación antes de combinarlas.', 'warning'); return; }
            modal.remove();
            showToast(`Comanda añadida a la ${table.name}.`, 'success');
          }
        );
      } else {
        if (store.saveActiveOrderToTable(tableId) === false) { showToast('Las cuentas tienen clientes identificados distintos. Revisa la asignación antes de combinarlas.', 'warning'); return; }
        modal.remove();
        showToast(`Comanda guardada en la ${table.name}.`, 'success');
      }
    });
  });
}

// Modal para mover/reasignar comanda de mesa
function showReassignTableModal() {
  if (document.getElementById('table-reassign-modal')) return;

  const currentTable = store.getSelectedTable();
  if (!currentTable) {
    showToast('No hay ninguna mesa activa seleccionada.', 'warning');
    return;
  }

  const activeItems = store.getActiveItems();
  if (activeItems.length === 0) {
    showToast('No hay artículos en la comanda para mover.', 'warning');
    return;
  }

  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'table-reassign-modal';

  const tables = store.state.tables;
  const diningTables = tables.filter(t => (t.type || 'table') === 'table');
  const takeawayTables = tables.filter(t => t.type === 'takeaway');

  const renderTableButtons = (tableList) => {
    return tableList.map(table => {
      const total = store.getTableTotal(table);
      const itemCount = table.items.reduce((sum, item) => sum + item.qty, 0);
      const isOccupied = itemCount > 0;
      const isCurrent = currentTable.id === table.id;
      const statusClass = isCurrent ? 'current-table' : (isOccupied ? 'occupied' : 'available');
      const disabledAttr = isCurrent ? 'disabled style="opacity: 0.5; cursor: not-allowed;"' : '';

      return `
        <button class="modal-table-btn ${statusClass}" data-table-id="${table.id}" ${disabledAttr}>
          <span style="font-size: 0.95rem; font-weight: 700;">${table.name}</span>
          ${isCurrent 
            ? `<span class="table-badge" style="font-size: 0.7rem; font-weight: 700; color: var(--primary);">Actual</span>`
            : isOccupied 
              ? `<span class="table-badge" style="font-size: 0.7rem; font-weight: 700; color: var(--warning);">${total.toFixed(2)}€</span>` 
              : `<span class="table-badge" style="font-size: 0.7rem; font-weight: 600; color: var(--text-muted);">Libre</span>`
          }
        </button>
      `;
    }).join('');
  };

  modal.innerHTML = `
    <div class="modal-dialog" style="max-width: 520px; width:95%; max-height: 90vh; display:flex; flex-direction:column; padding: 20px;">
      <div class="modal-header" style="border-bottom: 1px solid var(--border-color); padding-bottom: 12px; margin-bottom: 16px; flex-shrink:0;">
        <h3 style="margin:0; font-size:1.2rem; font-weight:700;">Mover / Reasignar ${currentTable.name}</h3>
      </div>
      <div class="modal-body" style="overflow-y:auto; flex:1; padding-right:2px; display:flex; flex-direction:column; gap:16px;">
        <div>
          <div style="font-size: 0.75rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px;">Sala</div>
          <div class="modal-table-grid">
            ${renderTableButtons(diningTables)}
          </div>
        </div>
        
        <div>
          <div style="font-size: 0.75rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px;">Para Llevar</div>
          <div class="modal-table-grid">
            ${renderTableButtons(takeawayTables)}
          </div>
        </div>
      </div>
      <div class="modal-footer" style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px; border-top: 1px solid var(--border-color); padding-top: 12px; flex-shrink:0;">
        <button class="btn btn-secondary" id="reassign-cancel-btn" style="height:40px; padding:0 16px; font-weight:600; border-radius:var(--border-radius-md); background:var(--bg-item); border:1px solid var(--border-color); color:var(--text-main); cursor:pointer; font-size:0.85rem;">Cancelar</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  modal.querySelector('#reassign-cancel-btn').addEventListener('click', () => {
    modal.remove();
  });

  modal.querySelectorAll('.modal-table-btn').forEach(btn => {
    if (btn.hasAttribute('disabled')) return;
    btn.addEventListener('click', () => {
      const tableId = parseInt(btn.dataset.tableId, 10);
      const table = store.state.tables.find(t => t.id === tableId);
      const isOccupied = table && table.items.length > 0;

      if (isOccupied) {
        showConfirm(
          'Combinar Comandas',
          `La ${table.name} ya tiene una comanda activa.\n¿Deseas combinar la comanda de la ${currentTable.name} con la ${table.name}?`,
          () => {
            const moved = store.moveActiveOrderToTable(tableId);
            if (moved) {
              isDrawerOpen = false;
              modal.remove();
              showToast(`Comanda de la ${currentTable.name} combinada con la ${table.name}.`, 'success');
            } else {
              showToast('No se pudo mover la comanda. Vuelve a seleccionar la mesa e intentalo otra vez.', 'error');
            }
          }
        );
      } else {
        const moved = store.moveActiveOrderToTable(tableId);
        if (moved) {
          isDrawerOpen = false;
          modal.remove();
          showToast(`Comanda movida de la ${currentTable.name} a la ${table.name}.`, 'success');
        } else {
          showToast('No se pudo mover la comanda. Vuelve a seleccionar la mesa e intentalo otra vez.', 'error');
        }
      }
    });
  });
}

function confirmInvitation(items) {
  const reviewed = structuredClone(items);
  const gifts = reviewed.filter(item => item.id === GIFT_ARTICLE_ID);
  const count = gifts.reduce((sum, item) => sum + item.qty, 0);
  const value = gifts.reduce((sum, item) => sum + Math.round(item.price * 100) * item.qty, 0);
  const message = count
    ? `${count === 1 ? 'Se emitirá una tarjeta' : `Se emitirán ${count} tarjetas`} con ${formatGiftMoney(value)} de saldo real${count > 1 ? ' en total' : ''}.\nNo se cobrará nada.`
    : 'Toda la cuenta está invitada. Se guardará el ticket a 0,00 € sin registrar ningún cobro.';
  showConfirm('Cerrar invitación', message, async () => {
    if (store.paymentInFlight) return;
    if (!sameCheckoutItems(reviewed, store.getActiveItems()) || store.getActiveTicketTotal() > 0) {
      showToast('La comanda ha cambiado. Revisa la invitación.', 'warning');
      return;
    }
    try {
      const tx = await store.payActiveTicket('Invitación', { payments: [] });
      if (!tx) {
        showToast(store.state.clubPromotionError || 'No se pudo cerrar la invitación.', 'error');
        return;
      }
      isDrawerOpen = false;
      refreshDrawerOverlay();
      if (tx.giftOrderId) await openIssuedCards(tx.giftOrderId);
      else showToast('Invitación registrada a 0 €.', 'success');
      if (kdsCheckoutTableId) returnToKds();
    } catch (error) {
      showToast(error.message || 'No se pudo confirmar la invitación. Revisa Transacciones.', 'error');
    }
  }, kdsCheckoutTableId ? returnToKdsAccount : null, false, count ? 'Emitir sin cobro' : 'Aceptar');
}

// Modal de pago unificado y táctil
function showPaymentModal(totalAmount) {
  const issuingGift = hasGiftArticle(store.getActiveItems());
  if (issuingGift && (!store.canUseExternalServices() || !clubServerEnabled || clubPinBridge?.currentStaff() !== store.state.auth.profile?.id)) {
    showToast('Conecta el TPV e inicia sesión con tu PIN para emitir la tarjeta.', 'warning');
    return;
  }
  if (hasDiscountedGift(store.getActiveItems()) && store.state.auth.profile?.role !== 'admin') {
    showToast('Solo un administrador puede emitir tarjetas regalo con descuento.', 'warning');
    return;
  }
  if (store.getActiveItems().some(i => i.id === GIFT_ARTICLE_ID && i.clubPromotion)) {
    showToast('Retira la promoción del Club de la tarjeta regalo.', 'warning');
    return;
  }
  if (!store.canProcessSales()) {
    showToast('Sin conexión: activa el modo de emergencia en el dispositivo designado antes de cobrar.', 'warning');
    return;
  }
  if (totalAmount <= 0) {
    if (store.getActiveTicketDiscountTotal() <= 0) return;
    confirmInvitation(store.getActiveItems());
    return;
  }

  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'payment-modal';
  const clubPayment = clubEnabled ? createClubPayment({ ...clubTicketOptions(store), promotionStore:clubPinEnabled&&!kdsCheckoutTableId?store:null, onPromotion:()=>{modal.remove();showPaymentModal(store.getActiveTicketTotal());}, amount: totalAmount, canUse: () => store.canUseExternalServices() }) : null;
  // All existing close paths remove the payment modal, including split/gift flows.
  const clubCleanup = clubPayment ? new MutationObserver(() => {
    if (!modal.isConnected) { clubPayment.dispose(); clubCleanup.disconnect(); }
  }) : null;
  if (clubCleanup) clubCleanup.observe(document.body, { childList: true });

  let selectedMethod = 'Tarjeta'; // 'Tarjeta' | 'Efectivo' | 'Tarjeta Regalo' | 'Dividir'
  let splitType = 'iguales'; // 'iguales' | 'articulos' | 'libre'
  let cashReceived = totalAmount;
  let loyaltyRfidInput = '';
  let loyaltyCustomer = null;
  let loyaltyStatus = isLoyaltyConfigured ? '' : 'Configura fidelidad para activar RFID.';
  let loyaltyBusy = false;
  let loyaltyExpanded = false;
  let giftCardCodeInput = '';
  let giftCardLookup = null;
  let giftCardStatus = '';
  let giftCardBusy = false;
  let giftCardRemainderMethod = 'Tarjeta';
  let giftCardScannerActive = false;
  let giftCardScannerControls = null;
  let giftCardScannerReader = null;
  let cardTipAmount = 0;
  let cardChargeTotalInput = null;

  const getEstimatedLoyaltyPoints = () => {
    if (!loyaltyCustomer) return 0;
    if (store.getActiveLoyaltyAward()) return 0;
    return calculateLoyaltyPoints(totalAmount, loyaltyCustomer.tier);
  };

  const identifyLoyaltyCustomer = async () => {
    if (!store.canUseExternalServices()) {
      loyaltyStatus = 'Fidelidad no disponible durante la emergencia.';
      renderPaymentContent();
      return;
    }
    const cleanUid = normalizeRfidUid(loyaltyRfidInput);
    if (!cleanUid) {
      loyaltyStatus = 'Escanea o introduce un RFID.';
      renderPaymentContent();
      return;
    }
    if (!isLoyaltyConfigured) {
      loyaltyStatus = 'Falta conectar la base de fidelidad.';
      renderPaymentContent();
      return;
    }

    loyaltyBusy = true;
    loyaltyStatus = 'Buscando cliente...';
    renderPaymentContent();

    try {
      const customer = await findLoyaltyCustomerByRfid(cleanUid);
      loyaltyCustomer = customer;
      loyaltyStatus = customer ? '' : 'Llavero no encontrado.';
    } catch (error) {
      console.warn(error);
      loyaltyCustomer = null;
      loyaltyStatus = error.message || 'No se pudo buscar el cliente.';
    } finally {
      loyaltyBusy = false;
      renderPaymentContent();
    }
  };

  const clearLoyaltyCustomer = () => {
    loyaltyCustomer = null;
    loyaltyRfidInput = '';
    loyaltyStatus = '';
    renderPaymentContent();
  };

  const awardManualLoyalty = () => {
    if (!store.canUseExternalServices()) {
      showToast('Fidelidad no disponible durante la emergencia.', 'warning');
      return;
    }
    if (!loyaltyCustomer) {
      showToast('Identifica primero al cliente.', 'warning');
      return;
    }
    if (store.getActiveLoyaltyAward()) {
      showToast('Esta comanda ya tiene puntos asignados.', 'warning');
      return;
    }

    showAdminPinModal({
      title: 'Sumar puntos sin cobrar',
      onConfirm: async () => {
        try {
          const result = await addManualLoyaltyPointsWithoutPurchase({
            customer: loyaltyCustomer,
            amount: totalAmount
          });
          store.markActiveTicketLoyaltyAwarded({
            mode: 'manual',
            customerId: result.customerId,
            customerName: result.customerName,
            rfidUid: loyaltyCustomer.rfidUid,
            points: result.points,
            amount: totalAmount
          });
          modal.remove();
          showToast(`Puntos sumados a ${result.customerName}: +${result.points}. La comanda queda abierta.`, 'success');
        } catch (error) {
          console.warn(error);
          showToast(error.message || 'No se pudieron sumar los puntos.', 'error');
        }
      }
    });
  };

  const lookupGiftCard = async () => {
    if (!store.canUseExternalServices()) {
      giftCardStatus = 'Las tarjetas regalo requieren conexión.';
      renderPaymentContent();
      return;
    }
    const cleanCode = normalizeGiftCode(giftCardCodeInput);
    if (!cleanCode) {
      giftCardStatus = 'Escanea o introduce el codigo de la tarjeta regalo.';
      renderPaymentContent();
      return;
    }

    giftCardBusy = true;
    giftCardStatus = 'Consultando saldo...';
    giftCardLookup = null;
    renderPaymentContent();

    try {
      const result = cleanCode.startsWith('ES-')
        ? await callPosGiftCard(store.state.auth.profile?.id, { action: 'lookup', code: cleanCode })
        : await lookupSquareGiftCard(cleanCode);
      giftCardLookup = result.giftCard || null;
      if (!giftCardLookup) {
        giftCardStatus = 'No se encontro la tarjeta regalo.';
      } else if (giftCardLookup.state !== 'ACTIVE') {
        giftCardStatus = `Tarjeta ${giftCardLookup.state || 'no activa'}.`;
      } else {
        giftCardStatus = '';
      }
    } catch (error) {
      console.warn(error);
      giftCardLookup = null;
      giftCardStatus = error.message || 'No se pudo consultar la tarjeta regalo.';
    } finally {
      giftCardBusy = false;
      renderPaymentContent();
    }
  };

  const stopGiftCardScanner = () => {
    if (giftCardScannerControls) {
      giftCardScannerControls.stop();
      giftCardScannerControls = null;
    }
    giftCardScannerReader = null;
    giftCardScannerActive = false;
  };

  const startGiftCardScanner = async () => {
    if (!store.canUseExternalServices()) {
      giftCardStatus = 'Las tarjetas regalo requieren conexión.';
      renderPaymentContent();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      giftCardStatus = 'Este navegador no permite usar la camara desde aqui.';
      renderPaymentContent();
      return;
    }

    stopGiftCardScanner();
    giftCardScannerActive = true;
    giftCardStatus = 'Abriendo camara...';
    renderPaymentContent();

    try {
      renderPaymentContent();

      const video = modal.querySelector('#gift-card-scanner-video');
      if (!video) throw new Error('No se pudo preparar el lector.');

      const [
        { BrowserMultiFormatReader },
        { BarcodeFormat, DecodeHintType }
      ] = await Promise.all([
        import('@zxing/browser'),
        import('@zxing/library')
      ]);

      const hints = new Map();
      hints.set(DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.QR_CODE,
        BarcodeFormat.MICRO_QR_CODE,
        BarcodeFormat.CODE_128,
        BarcodeFormat.CODE_39,
        BarcodeFormat.CODE_93,
        BarcodeFormat.CODABAR,
        BarcodeFormat.EAN_13,
        BarcodeFormat.EAN_8,
        BarcodeFormat.UPC_A,
        BarcodeFormat.UPC_E,
        BarcodeFormat.ITF,
        BarcodeFormat.PDF_417,
        BarcodeFormat.DATA_MATRIX
      ]);
      hints.set(DecodeHintType.TRY_HARDER, true);

      giftCardScannerReader = new BrowserMultiFormatReader(hints, {
        delayBetweenScanAttempts: 120,
        delayBetweenScanSuccess: 250
      });

      giftCardScannerControls = await giftCardScannerReader.decodeFromConstraints({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 }
        },
        audio: false
      }, video, (result) => {
        if (!result) return;
        const rawValue = result.getText();
        const normalized = normalizeGiftCode(rawValue);
        if (!normalized) return;

        giftCardCodeInput = normalized;
        giftCardStatus = 'Codigo detectado. Consultando saldo...';
        giftCardLookup = null;
        stopGiftCardScanner();
        renderPaymentContent();
        void lookupGiftCard();
      });

      giftCardStatus = 'Apunta al QR o al código de barras de la tarjeta.';
    } catch (error) {
      console.warn(error);
      stopGiftCardScanner();
      giftCardStatus = error.name === 'NotAllowedError'
        ? 'Permiso de camara denegado. Revisa permisos del navegador.'
        : error.message || 'No se pudo abrir la camara.';
      renderPaymentContent();
    }
  };

  const payWithGiftCard = async () => {
    if (!store.canUseExternalServices()) {
      giftCardStatus = 'No se puede canjear una tarjeta regalo sin conexion.';
      renderPaymentContent();
      return;
    }
    if (giftCardBusy) return;
    const cleanCode = normalizeGiftCode(giftCardCodeInput);
    if (!cleanCode) {
      giftCardStatus = 'Escanea o introduce el codigo de la tarjeta regalo.';
      renderPaymentContent();
      return;
    }

    if (!giftCardLookup || giftCardLookup.gan !== cleanCode) {
      await lookupGiftCard();
      if (!giftCardLookup) return;
    }

    if (giftCardLookup.state !== 'ACTIVE') {
      giftCardStatus = 'La tarjeta regalo no esta activa.';
      renderPaymentContent();
      return;
    }

    const availableBalance = Number(giftCardLookup.balance || 0);
    const giftAmount = Number(Math.min(totalAmount, availableBalance).toFixed(2));
    const remainingAmount = Number(Math.max(0, totalAmount - giftAmount).toFixed(2));
    if (giftAmount <= 0) {
      giftCardStatus = 'La tarjeta regalo no tiene saldo disponible.';
      renderPaymentContent();
      return;
    }

    giftCardBusy = true;
    giftCardStatus = 'Canjeando tarjeta regalo...';
    renderPaymentContent();

    try {
      const referenceId = await giftCardOrderReference(store.kdsCheckout?.items || store.getActiveItems());
      const ownCard = cleanCode.startsWith('ES-');
      const result = ownCard ? await callPosGiftCard(store.state.auth.profile?.id, {
        action: 'authorize', code: cleanCode, cents: Math.round(giftAmount * 100),
        saleId: store.getOrCreateCheckoutAttemptId(createOrderFingerprint(store.getActiveItems()))
      }) : await redeemSquareGiftCard({
        code: cleanCode,
        amount: giftAmount,
        referenceId
      });
      const payments = [{
        method: 'Tarjeta Regalo',
        amount: giftAmount,
        provider: ownCard ? 'Esencia' : 'Square',
        externalRef: result.activityId || result.referenceId || referenceId,
        giftCardId: result.giftCard?.id || giftCardLookup.id,
        giftCardLast4: result.giftCard?.last4 || giftCardLookup.last4,
        balanceAfter: result.giftCard?.balance
      }];

      if (remainingAmount > 0) {
        payments.push({
          method: giftCardRemainderMethod,
          amount: remainingAmount,
          provider: giftCardRemainderMethod === 'Tarjeta' ? 'BBVA' : ''
        });
      }

      const methodText = remainingAmount > 0 ? 'Mixto (Tarjeta regalo)' : 'Tarjeta Regalo';
      const message = remainingAmount > 0
        ? `Tarjeta regalo canjeada por ${giftAmount.toFixed(2)} euros. Resto cobrado en ${giftCardRemainderMethod}.`
        : 'Pago con tarjeta regalo registrado correctamente.';
      const completed = await completePaidTicket(methodText, message, payments);
      if (!completed && modal.isConnected) {
        giftCardBusy = false;
        giftCardLookup = null;
        giftCardStatus = 'No se pudo confirmar el ticket. Revisa Transacciones y el saldo antes de repetir el cobro.';
        if (!kdsCheckoutTableId && !(ownCard && retryPayment)) renderPaymentContent();
      }
    } catch (error) {
      console.warn(error);
      giftCardStatus = error.message || 'No se pudo canjear la tarjeta regalo.';
      showToast(giftCardStatus, 'error');
      giftCardBusy = false;
      renderPaymentContent();
    }
  };

  const preparePaymentsWithCardTip = (paymentMethod, paymentBreakdown = null) => {
    const payments = (paymentBreakdown || [{
      method: paymentMethod,
      amount: totalAmount,
      provider: paymentMethod.toLowerCase().includes('regalo')
        ? 'Square'
        : paymentMethod.toLowerCase().includes('tarjeta') ? 'BBVA' : ''
    }]).map(payment => ({
      ...payment,
      amount: Number(payment.amount || 0),
      saleAmount: Number(payment.saleAmount ?? payment.amount ?? 0),
      tipAmount: Number(payment.tipAmount || 0)
    }));

    if (cardTipAmount <= 0) return payments;

    const cardPaymentIndex = payments.findIndex(payment => {
      const method = String(payment.method || '').toLowerCase();
      return (method.includes('tarjeta') || method.includes('card') || method.includes('bbva'))
        && !method.includes('regalo')
        && !method.includes('gift');
    });
    if (cardPaymentIndex === -1) return null;

    payments[cardPaymentIndex] = {
      ...payments[cardPaymentIndex],
      amount: Number((payments[cardPaymentIndex].amount + cardTipAmount).toFixed(2)),
      tipAmount: Number((payments[cardPaymentIndex].tipAmount + cardTipAmount).toFixed(2))
    };
    return payments;
  };

  let clubCompletingPayment = false;
  const completePaidTicket = async (paymentMethod, successMessage, paymentBreakdown = null) => {
    if (clubCompletingPayment) return null;
    clubCompletingPayment = true;
    try {
    if (cardChargeTotalInput !== null && cardChargeTotalInput < totalAmount - 0.009) {
      showToast('El total cobrado no puede ser inferior al total del ticket.', 'warning');
      return null;
    }
    const finalPayments = preparePaymentsWithCardTip(paymentMethod, paymentBreakdown);
    if (!finalPayments) {
      showToast('La propina debe asociarse al menos a un pago con tarjeta.', 'warning');
      return null;
    }
    const totalCharged = finalPayments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
    let loyaltySnapshot = loyaltyCustomer ? { ...loyaltyCustomer } : null;
    if (clubPayment) {
      try { loyaltySnapshot = await clubPayment.selection(); }
      catch (_) { loyaltySnapshot = null; showToast('No se pudo verificar Club. La venta continuará sin puntos.', 'warning'); }
    }
    const existingLoyaltyAward = clubEnabled ? null : store.getActiveLoyaltyAward();
    retryPayment = { paymentMethod, successMessage, paymentBreakdown };
    const transaction = await store.payActiveTicket(paymentMethod, loyaltySnapshot ? {
      loyaltyCustomer: {
        id: loyaltySnapshot.id,
        name: loyaltySnapshot.name,
        ...(clubEnabled ? { provider: 'club-esencia', actorId: loyaltySnapshot.actorId } : {}),
        rfidUid: loyaltySnapshot.rfidUid,
        tier: loyaltySnapshot.tier
      },
      payments: finalPayments,
      tipAmount: cardTipAmount,
      totalCharged
    } : {
      payments: finalPayments,
      tipAmount: cardTipAmount,
      totalCharged
    });

    if (transaction?.duplicatePrevented) {
      showToast('Esta comanda ya estaba cobrada. Se limpió la mesa sin registrar otra venta.', 'warning');
      isDrawerOpen = false;
      refreshDrawerOverlay();
      stopGiftCardScanner();
      modal.remove();
      if (transaction.giftOrderId) await openIssuedCards(transaction.giftOrderId);
      if (kdsCheckoutTableId) returnToKds();
      return transaction;
    }

    if (!transaction) {
      if (kdsCheckoutTableId && !store.kdsCheckout?.pendingTransaction && !hasPartialPayment() && !giftCardBusy) retryPayment = null;
      showToast(store.state.clubPromotionError || 'No se pudo confirmar y fiscalizar la venta. La comanda sigue abierta para reintentarlo.', 'error');
      return null;
    }

    if (clubEnabled && transaction && !transaction.giftOnly && loyaltySnapshot) {
      const clubResult = await clubAfterSale(transaction);
      showToast(clubResult.message, clubResult.type);
    } else if (!clubEnabled && transaction && loyaltySnapshot && !existingLoyaltyAward && store.canUseExternalServices()) {
      try {
        const result = await addLoyaltyPurchase({
          customer: loyaltySnapshot,
          amount: transaction.total,
          transactionId: transaction.id,
          paymentMethod
        });
        showToast(`${successMessage} +${result.points} puntos para ${result.customerName}.`, 'success');
      } catch (error) {
        console.warn(error);
        showToast('Venta cobrada, pero no se pudieron sumar los puntos.', 'warning');
      }
    } else if (transaction && existingLoyaltyAward) {
      showToast(`${successMessage} Puntos ya asignados anteriormente a ${existingLoyaltyAward.customerName}.`, 'success');
    } else {
      showToast(successMessage, 'success');
    }

    isDrawerOpen = false;
    refreshDrawerOverlay();
    stopGiftCardScanner();
    modal.remove();
    if (transaction.giftOrderId) await openIssuedCards(transaction.giftOrderId);
    if (kdsCheckoutTableId) returnToKds();
    return transaction;
    } catch (error) {
      showToast(error.message || 'No se pudo confirmar el pago. No vuelvas a cobrar al cliente.', 'error');
      return null;
    } finally {
      clubCompletingPayment = false;
      if (modal.isConnected && retryPayment && (kdsCheckoutTableId || retryPayment.paymentBreakdown?.some(p => p.provider === 'Esencia'))) {
        const footer = modal.querySelector('.modal-footer');
        const confirm = modal.querySelector('#payment-confirm-btn');
        if (confirm) confirm.hidden = true;
        if (footer) footer.style.flexWrap = 'wrap';
        let retry = modal.querySelector('#kds-payment-retry');
        if (!retry) {
          retry = document.createElement('button');
          retry.id = 'kds-payment-retry';
          retry.className = 'btn btn-primary';
          retry.textContent = 'Reintentar guardado';
          retry.style.minHeight = '44px';
          retry.style.flex = '1';
          footer?.append(retry);
        }
        retry.onclick = () => completePaidTicket(retryPayment.paymentMethod, retryPayment.successMessage, retryPayment.paymentBreakdown);
      }
    }
  };

  // ── 1. Estado Partes Iguales
  let numParts = 2;
  let parts = []; // { id, amount, status: 'pending'|'paid-card'|'paid-cash' }

  const initParts = () => {
    parts = [];
    const baseAmount = parseFloat((totalAmount / numParts).toFixed(2));
    let sum = 0;
    for (let i = 0; i < numParts - 1; i++) {
      parts.push({ id: i + 1, amount: baseAmount, status: 'pending' });
      sum += baseAmount;
    }
    const lastAmount = parseFloat((totalAmount - sum).toFixed(2));
    parts.push({ id: numParts, amount: lastAmount, status: 'pending' });
  };
  initParts();

  // ── 2. Estado División Libre
  const freePayments = []; // { id, amount, method: 'Tarjeta' | 'Efectivo' }
  let freeInputValue = null;

  const getFreeTotalPaid = () => {
    return freePayments.reduce((sum, p) => sum + p.amount, 0);
  };
  const getFreeRemaining = () => {
    return Math.max(0, parseFloat((totalAmount - getFreeTotalPaid()).toFixed(2)));
  };

  // ── 3. Estado Por Artículos
  const activeItems = store.getActiveItems();
  const articleStocks = activeItems.filter(item => !issuingGift || store.getItemTotal(item) > 0).map(item => {
    let displayName = item.name;
    if (item.selectedOptions && item.selectedOptions.length > 0) {
      const optsStr = item.selectedOptions.map(o => `${o.qty}x ${o.name}`).join(', ');
      displayName += ` (${optsStr})`;
    }
    
    // Obtener precio total unitario del artículo con sus modificadores
    const singleItemTotal = item.clubPromotion?.scope === 'cart' || item.id === GIFT_ARTICLE_ID
      ? store.getItemTotal(item) / item.qty : store.getItemTotal({ ...item, qty: 1 });
    
    return {
      ticketItemId: item.ticketItemId,
      id: item.id,
      name: displayName,
      price: singleItemTotal,
      totalQty: item.qty,
      qtyRemaining: item.qty
    };
  });

  const articleSelections = {};
  articleStocks.forEach(stock => {
    articleSelections[stock.ticketItemId] = 0;
  });
  
  const articlePayments = []; // { id, amount, method: 'Tarjeta'|'Efectivo', itemsText }
  let retryPayment = null;
  let checkingKdsPayment = false;
  let replayingKdsClick = false;
  const hasPartialPayment = () => parts.some(part => part.status !== 'pending') || freePayments.length > 0 || articlePayments.length > 0;
  const preventKdsExit = event => {
    if (!kdsCheckoutFinished && (clubCompletingPayment || giftCardBusy || checkingKdsPayment || hasPartialPayment() || retryPayment)) {
      event.preventDefault(); event.returnValue = '';
    }
  };
  if (kdsCheckoutTableId) {
    window.addEventListener('beforeunload', preventKdsExit);
    // Validate before recording each split portion or redeeming a Square card.
    modal.addEventListener('click', async event => {
      if (replayingKdsClick) return;
      const button = event.target.closest('button');
      if (!button) return;
      const paymentAction = button.matches('#payment-confirm-btn, .split-part-pay-btn, #art-pay-card-btn, #art-pay-cash-btn');
      const changesMode = button.matches('.payment-method-card, .split-tab-btn');
      if ((changesMode && (hasPartialPayment() || retryPayment)) || clubCompletingPayment || (giftCardBusy && button.id !== 'kds-payment-retry') || checkingKdsPayment) {
        event.preventDefault(); event.stopImmediatePropagation();
        showToast('Termina el cobro en curso antes de cambiar o salir.', 'warning');
        return;
      }
      if (!paymentAction) return;
      if (retryPayment) {
        event.preventDefault(); event.stopImmediatePropagation();
        showToast('Usa Reintentar guardar el cobro. No vuelvas a cobrar al cliente.', 'warning');
        return;
      }
      event.preventDefault(); event.stopImmediatePropagation();
      checkingKdsPayment = true;
      try {
        const table = await fetchCheckoutTable(supabase, store.kdsCheckout.tableId);
        if (!sameCheckoutItems(table.items, store.kdsCheckout.items)) throw new Error('La mesa ha cambiado. No confirmes el pago; revisa la cuenta.');
        replayingKdsClick = true;
        button.click();
      } catch (error) { showToast(error.message, 'error'); }
      finally { replayingKdsClick = false; checkingKdsPayment = false; }
    }, true);
    modal.addEventListener('change', event => {
      if (event.target.id === 'split-parts-count' && hasPartialPayment()) {
        event.stopImmediatePropagation(); event.target.value = String(numParts);
        showToast('Ya hay partes cobradas. Termina esta división.', 'warning');
      }
    }, true);
  }

  const getSelectedArticlesTotal = () => {
    let sum = 0;
    articleStocks.forEach(stock => {
      const qty = articleSelections[stock.ticketItemId] || 0;
      if (stock.id === GIFT_ARTICLE_ID) {
        // Allocate any uneven cent once when the units are paid separately.
        const remaining = Math.round(stock.price * stock.qtyRemaining * 100);
        const after = Math.round(stock.price * (stock.qtyRemaining - qty) * 100);
        sum += (remaining - after) / 100;
      } else {
        sum += stock.price * qty;
      }
    });
    return parseFloat(sum.toFixed(2));
  };

  // ── Helper de cambio en Efectivo directo
  const getChangeAmount = () => {
    return Math.max(0, cashReceived - totalAmount);
  };

  // ── Renderizador reactivo de contenido
  const renderPaymentContent = () => {
    const previousBody = modal.querySelector('.modal-body');
    const previousArticlesScroll = modal.querySelector('.split-articles-scroll');
    const previousScroll = previousBody ? {
      body: previousBody.scrollTop,
      articles: previousArticlesScroll?.scrollTop || 0
    } : null;
    const change = getChangeAmount();
    const isEfectivo = selectedMethod === 'Efectivo';
    const isDividir = selectedMethod === 'Dividir';
    const isGiftCard = selectedMethod === 'Tarjeta Regalo';
    const showsCardTip = selectedMethod === 'Tarjeta';
    const cardChargeTotal = cardChargeTotalInput === null
      ? Number(totalAmount.toFixed(2))
      : Number(cardChargeTotalInput.toFixed(2));
    const cardChargeIsValid = cardChargeTotalInput === null || cardChargeTotal >= totalAmount - 0.009;
    cardTipAmount = cardChargeIsValid
      ? Number(Math.max(0, cardChargeTotal - totalAmount).toFixed(2))
      : 0;
    const existingLoyaltyAward = store.getActiveLoyaltyAward();
    const loyaltyPoints = getEstimatedLoyaltyPoints();
    const giftCardBalance = Number(giftCardLookup?.balance || 0);
    const giftCardRedeemAmount = Number(Math.min(totalAmount, giftCardBalance).toFixed(2));
    const giftCardRemainingAmount = Number(Math.max(0, totalAmount - giftCardRedeemAmount).toFixed(2));
    const loyaltyHTML = clubEnabled ? '<div id="club-payment-root"></div>' : store.canUseExternalServices() ? `
      <div class="payment-loyalty-box payment-loyalty-box--compact ${loyaltyExpanded ? 'is-expanded' : ''}">
        <button type="button" class="payment-loyalty-toggle" id="loyalty-toggle-btn" aria-expanded="${loyaltyExpanded}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
            <path d="M20 21a8 8 0 0 0-16 0" />
            <circle cx="12" cy="7" r="4" />
          </svg>
          <span class="payment-loyalty-toggle-copy">
            <strong>Fidelidad</strong>
            <small>${loyaltyCustomer ? loyaltyCustomer.name : 'Asignar cliente'}</small>
          </span>
          ${loyaltyCustomer ? `<span class="payment-loyalty-toggle-points">+${loyaltyPoints} pts</span>` : ''}
          <svg class="payment-loyalty-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true">
            <path d="m9 18 6-6-6-6" />
          </svg>
        </button>
        ${loyaltyExpanded ? `
          <div class="payment-loyalty-panel">
            ${loyaltyCustomer ? `
              <div class="payment-loyalty-customer">
                <div>
                  <strong>${loyaltyCustomer.name}</strong>
                  <small>${loyaltyCustomer.tier} · ${loyaltyCustomer.points.toLocaleString('es-ES')} pts</small>
                </div>
                <button type="button" class="payment-loyalty-link" id="loyalty-clear-btn">Quitar</button>
              </div>
            ` : `
              <div class="payment-loyalty-search">
                <input type="text" class="search-input" id="loyalty-rfid-input" value="${loyaltyRfidInput}" placeholder="Escanear RFID" ${!isLoyaltyConfigured || loyaltyBusy ? 'disabled' : ''}>
                <button type="button" class="btn btn-secondary" id="loyalty-search-btn" ${!isLoyaltyConfigured || loyaltyBusy ? 'disabled' : ''}>
                  ${loyaltyBusy ? '...' : 'Buscar'}
                </button>
              </div>
              ${loyaltyStatus ? `<p class="payment-loyalty-status">${loyaltyStatus}</p>` : ''}
            `}
            ${existingLoyaltyAward ? `
              <p class="payment-loyalty-status payment-loyalty-status--awarded">
                Puntos ya asignados a ${existingLoyaltyAward.customerName}: +${existingLoyaltyAward.points}.
              </p>
            ` : ''}
            ${loyaltyCustomer || existingLoyaltyAward ? `
              <button type="button" class="payment-loyalty-manual-btn" id="loyalty-manual-award-btn" ${!loyaltyCustomer || existingLoyaltyAward ? 'disabled' : ''}>
                ${existingLoyaltyAward ? 'Puntos ya asignados en esta comanda' : 'Sumar puntos sin cobrar'}
              </button>
            ` : ''}
          </div>
        ` : ''}
      </div>
    ` : `
      <div class="payment-loyalty-box payment-loyalty-box--compact is-disabled">
        <div class="payment-loyalty-toggle">
          <span class="payment-loyalty-toggle-copy"><strong>Fidelidad</strong><small>No disponible durante la emergencia</small></span>
        </div>
      </div>
    `;
    const cardTipHTML = showsCardTip ? `
      <div class="payment-card-tip">
        <div class="payment-card-tip-header">
          <div>
            <strong>Total cobrado al cliente</strong>
            <span>Deja el campo vacío para cobrar exactamente el total del ticket.</span>
          </div>
          <strong class="payment-card-tip-value" id="card-tip-calculated">+${cardTipAmount.toFixed(2)}&euro;</strong>
        </div>
        <label class="payment-card-charge-field">
          <span>Total final cobrado</span>
          <div>
            <input id="card-charge-total-input" type="number" min="${totalAmount.toFixed(2)}" step="0.01" inputmode="decimal" value="${cardChargeTotalInput ?? ''}" placeholder="${totalAmount.toFixed(2)}">
            <strong>&euro;</strong>
          </div>
        </label>
        <div class="payment-card-tip-breakdown">
          <div>
            <span>Total del ticket</span>
            <strong>${totalAmount.toFixed(2)}&euro;</strong>
          </div>
          <div>
            <span>Propina calculada</span>
            <strong id="card-tip-breakdown-value">${cardTipAmount.toFixed(2)}&euro;</strong>
          </div>
          <div>
            <span>${isDividir ? 'Total conjunto cobrado' : 'Total a introducir en el datáfono'}</span>
            <strong id="card-charge-total-display">${cardChargeTotal.toFixed(2)}&euro;</strong>
          </div>
        </div>
        <p class="payment-card-charge-error" id="card-charge-error" ${cardChargeIsValid ? 'hidden' : ''}>
          El total cobrado no puede ser inferior al total del ticket.
        </p>
      </div>
    ` : '';

    let methodSpecificHTML = '';
    if (isEfectivo) {
      methodSpecificHTML = `
        <div class="payment-cash-section" style="margin-top: 16px; animation: fadeIn 0.2s ease;">
          <div class="editor-form-group">
            <label class="editor-form-label">Efectivo entregado por el cliente</label>
            <div style="display:flex; gap:8px; align-items:center;">
              <input type="text" class="search-input" id="cash-received-input" readonly placeholder="${totalAmount.toFixed(2)}" value="${(cashReceived === totalAmount || cashReceived === 0) ? '' : cashReceived.toFixed(2)}" style="font-size:1.3rem; text-align:right; font-weight:700; flex:1; height: 48px; padding-right:12px; background:var(--bg-panel); color:var(--text-main); border:1px solid var(--border-color); border-radius:var(--border-radius-md); cursor: pointer;">
              <span style="font-size:1.3rem; font-weight:700;">€</span>
            </div>
          </div>
          
          <div class="cash-quick-buttons" style="display:grid; grid-template-columns: repeat(4, 1fr); gap:8px; margin-top:12px;">
            <button class="cash-quick-btn" data-val="${totalAmount}">Exacto</button>
            <button class="cash-quick-btn" data-val="5">5€</button>
            <button class="cash-quick-btn" data-val="10">10€</button>
            <button class="cash-quick-btn" data-val="20">20€</button>
            <button class="cash-quick-btn" data-val="50">50€</button>
            <button class="cash-quick-btn" data-val="${Math.ceil(totalAmount / 5) * 5}">Próx 5</button>
            <button class="cash-quick-btn" data-val="${Math.ceil(totalAmount / 10) * 10}">Próx 10</button>
            <button class="cash-quick-btn" data-val="${Math.ceil(totalAmount / 20) * 20}">Próx 20</button>
          </div>

          <div class="payment-change-highlight" style="background: rgba(16, 185, 129, 0.1); border: 1px dashed var(--secondary); padding: 12px; border-radius: var(--border-radius-md); display:flex; justify-content:space-between; align-items:center; margin-top:16px;">
            <span style="font-weight:600; font-size:0.9rem; color:var(--text-muted);">Cambio a devolver:</span>
            <strong style="font-size:1.4rem; color:var(--secondary); font-weight:800;">${change.toFixed(2)}€</strong>
          </div>
        </div>
      `;
    } else if (selectedMethod === 'Tarjeta') {
      methodSpecificHTML = `
        <div class="payment-card-section" style="margin-top: 24px; text-align:center; padding: 16px 0; animation: fadeIn 0.2s ease;">
          <div class="loading-spinner" style="margin: 0 auto; width: 44px; height: 44px;"></div>
          <p style="margin-top:16px; font-weight:700; color:var(--text-main); font-size:1rem;">Cobrar <span id="card-terminal-total">${cardChargeTotal.toFixed(2)}&euro;</span> en el datáfono</p>
          <span style="font-size:0.75rem; color:var(--text-muted); display:block; margin-top:4px;">(Puedes pulsar "Confirmar Pago" para simular cobro exitoso)</span>
        </div>
      `;
    } else if (isGiftCard) {
      methodSpecificHTML = `
        <div class="payment-gift-card-section" style="margin-top: 16px; animation: fadeIn 0.2s ease;">
          <div class="editor-form-group">
            <label for="gift-card-code-input" class="editor-form-label">Código de tarjeta regalo Esencia o Square</label>
            <div style="display:flex; gap:8px; align-items:center;">
              <input type="text" class="search-input" id="gift-card-code-input" value="${escapeHtml(giftCardCodeInput)}" placeholder="Escanear QR o introducir código" ${giftCardBusy ? 'disabled' : ''} style="flex:1;">
              <button type="button" class="btn btn-secondary" id="gift-card-scan-btn" ${giftCardBusy ? 'disabled' : ''}>
                ${giftCardScannerActive ? 'Cerrar' : 'Camara'}
              </button>
              <button type="button" class="btn btn-secondary" id="gift-card-lookup-btn" ${giftCardBusy ? 'disabled' : ''}>
                ${giftCardBusy ? '...' : 'Saldo'}
              </button>
            </div>
          </div>

          ${giftCardStatus ? `<p class="payment-loyalty-status" style="margin-top:8px;">${escapeHtml(giftCardStatus)}</p>` : ''}

          ${giftCardScannerActive ? `
            <div style="position:relative; overflow:hidden; background:#000; border:1px solid var(--border-color); border-radius:var(--border-radius-md); margin-top:12px; aspect-ratio: 4 / 3;">
              <video id="gift-card-scanner-video" playsinline muted style="width:100%; height:100%; object-fit:cover;"></video>
              <div style="position:absolute; inset:18%; border:2px solid var(--secondary); border-radius:12px; box-shadow:0 0 0 999px rgba(0,0,0,0.35); pointer-events:none;"></div>
              <div style="position:absolute; left:12px; right:12px; bottom:10px; padding:8px 10px; border-radius:10px; background:rgba(0,0,0,0.58); color:white; font-weight:700; text-align:center; font-size:0.78rem;">
                Apunta al QR o al codigo de barras
              </div>
            </div>
          ` : ''}

          ${giftCardLookup ? `
            <div style="background:var(--bg-panel); border:1px solid var(--border-color); border-radius:var(--border-radius-md); padding:12px; margin-top:12px;">
              <div style="display:flex; justify-content:space-between; gap:12px; align-items:flex-start;">
                <div>
                  <div style="font-size:0.72rem; color:var(--text-muted); font-weight:700; text-transform:uppercase;">Tarjeta</div>
                  <strong style="display:block; margin-top:3px;">**** ${giftCardLookup.last4 || '----'}</strong>
                  <small style="color:var(--text-muted);">${giftCardLookup.state || 'Sin estado'}</small>
                </div>
                <div style="text-align:right;">
                  <div style="font-size:0.72rem; color:var(--text-muted); font-weight:700; text-transform:uppercase;">Saldo</div>
                  <strong style="display:block; margin-top:3px; font-size:1.25rem; color:var(--secondary);">${formatGiftCardBalance(giftCardBalance)}</strong>
                </div>
              </div>

              <div style="border-top:1px solid var(--border-color); margin-top:12px; padding-top:12px; display:grid; gap:8px;">
                <div style="display:flex; justify-content:space-between; color:var(--text-muted); font-weight:700;">
                  <span>Se canjea</span>
                  <span>${giftCardRedeemAmount.toFixed(2)}â‚¬</span>
                </div>
                ${giftCardRemainingAmount > 0 ? `
                  <div style="display:flex; justify-content:space-between; color:var(--text-main); font-weight:700;">
                    <span>Resto pendiente</span>
                    <span>${giftCardRemainingAmount.toFixed(2)}â‚¬</span>
                  </div>
                  <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:4px;">
                    <button type="button" class="split-part-pay-btn card-btn gift-remainder-btn ${giftCardRemainderMethod === 'Tarjeta' ? 'active' : ''}" data-method="Tarjeta">Resto tarjeta</button>
                    <button type="button" class="split-part-pay-btn cash-btn gift-remainder-btn ${giftCardRemainderMethod === 'Efectivo' ? 'active' : ''}" data-method="Efectivo">Resto efectivo</button>
                  </div>
                ` : ''}
              </div>
            </div>
          ` : `
            <div style="background:var(--bg-panel); border:1px dashed var(--border-color); border-radius:var(--border-radius-md); padding:12px; margin-top:12px; color:var(--text-muted); font-size:0.85rem;">
              Escanea el QR de la tarjeta regalo o pega el codigo para consultar el saldo antes de cobrar.
            </div>
          `}
        </div>
      `;
    } else if (isDividir) {
      let splitHTML = '';
      if (splitType === 'iguales') {
        splitHTML = `
          <div class="split-equal-section" style="animation: fadeIn 0.15s ease;">
            <div class="editor-form-group" style="margin-bottom: 12px; display:flex; flex-direction:column; gap:4px;">
              <label class="editor-form-label">Número de comensales</label>
              <select id="split-parts-count" class="editor-form-select" style="background-color: var(--bg-panel); border: 1px solid var(--border-color); color: var(--text-main); font-family: var(--font-family); padding: 10px; border-radius: var(--border-radius-md); outline:none;">
                ${[2,3,4,5,6,7,8].map(n => `<option value="${n}" ${n === numParts ? 'selected' : ''}>Dividir en ${n} partes</option>`).join('')}
              </select>
            </div>

            <div style="font-size: 0.75rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 8px; margin-top:14px;">Partes de la cuenta</div>
            <div class="split-parts-list">
              ${parts.map(p => {
                const isPaid = p.status !== 'pending';
                const rowClass = isPaid ? 'split-part-row pagado' : 'split-part-row';
                const statusText = p.status === 'paid-card' ? 'Pagado (Tarjeta)' : p.status === 'paid-cash' ? 'Pagado (Efectivo)' : 'Pendiente';
                const statusClass = p.status === 'paid-card' ? 'paid-card' : p.status === 'paid-cash' ? 'paid-cash' : 'pending';
                
                let actionsHTML = '';
                if (!isPaid) {
                  actionsHTML = `
                    <div class="split-part-actions">
                      <button class="split-part-pay-btn card-btn" data-part-id="${p.id}" data-pay-method="Tarjeta">Tarjeta</button>
                      <button class="split-part-pay-btn cash-btn" data-part-id="${p.id}" data-pay-method="Efectivo">Efectivo</button>
                    </div>
                  `;
                } else {
                  actionsHTML = `
                    <span style="color: #10b981; font-weight: bold; font-size: 1.1rem;">✓</span>
                  `;
                }

                return `
                  <div class="${rowClass}">
                    <div class="split-part-info">
                      <span class="split-part-title">Parte ${p.id}: ${p.amount.toFixed(2)}€</span>
                      <span class="split-part-status ${statusClass}">${statusText}</span>
                    </div>
                    ${actionsHTML}
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `;
      } else if (splitType === 'libre') {
        splitHTML = `
          <div class="split-free-section" style="animation: fadeIn 0.15s ease;">
            <div style="display:grid; grid-template-columns: repeat(3, 1fr); gap:8px; margin-bottom: 14px;">
              <div style="background:var(--bg-panel); border:1px solid var(--border-color); padding:8px; border-radius:var(--border-radius-md); text-align:center;">
                <div style="font-size:0.68rem; color:var(--text-muted); font-weight:700; text-transform:uppercase;">Total</div>
                <div style="font-size:1.1rem; font-weight:700; color:var(--text-main); margin-top:2px;">${totalAmount.toFixed(2)}€</div>
              </div>
              <div style="background:var(--bg-panel); border:1px solid var(--border-color); padding:8px; border-radius:var(--border-radius-md); text-align:center;">
                <div style="font-size:0.68rem; color:var(--text-muted); font-weight:700; text-transform:uppercase;">Cobrado</div>
                <div style="font-size:1.1rem; font-weight:700; color:#10b981; margin-top:2px;">${getFreeTotalPaid().toFixed(2)}€</div>
              </div>
              <div style="background:var(--bg-panel); border:1px solid var(--border-color); padding:8px; border-radius:var(--border-radius-md); text-align:center;">
                <div style="font-size:0.68rem; color:var(--text-muted); font-weight:700; text-transform:uppercase;">Restante</div>
                <div style="font-size:1.1rem; font-weight:700; color:#f59e0b; margin-top:2px;">${getFreeRemaining().toFixed(2)}€</div>
              </div>
            </div>

            <div class="editor-form-group" style="display:flex; flex-direction:column; gap:4px;">
              <label class="editor-form-label">Importe a cobrar</label>
              <div style="display:flex; gap:8px; align-items:center;">
                <input type="text" class="search-input" id="free-charge-amount" readonly placeholder="${getFreeRemaining().toFixed(2)}" value="${freeInputValue === null ? '' : freeInputValue.toFixed(2)}" style="font-size:1.2rem; text-align:right; font-weight:700; flex:1; height: 44px; padding-right:12px; background:var(--bg-panel); color:var(--text-main); border:1px solid var(--border-color); border-radius:var(--border-radius-md); cursor: pointer;">
                <span style="font-size:1.2rem; font-weight:700;">€</span>
              </div>
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-top:12px; margin-bottom:14px;">
              <button class="split-part-pay-btn card-btn" id="free-charge-card-btn" style="height:40px; font-size:0.85rem; font-weight:700;">Cobrar Tarjeta</button>
              <button class="split-part-pay-btn cash-btn" id="free-charge-cash-btn" style="height:40px; font-size:0.85rem; font-weight:700;">Cobrar Efectivo</button>
            </div>

            ${freePayments.length > 0 ? `
              <div style="font-size: 0.75rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 6px;">Cobros realizados</div>
              <div class="split-parts-list" style="max-height:110px;">
                ${freePayments.map((p, idx) => `
                  <div class="split-part-row pagado" style="padding: 8px 12px;">
                    <span class="split-part-title" style="font-size:0.85rem; font-weight:600;">Pago #${idx + 1}: ${p.amount.toFixed(2)}€</span>
                    <span style="font-size:0.75rem; font-weight:700; color:${p.method === 'Tarjeta' ? 'var(--secondary)' : '#10b981'}">${p.method}</span>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>
        `;
      } else if (splitType === 'articulos') {
        const isSelectedAny = getSelectedArticlesTotal() > 0;
        splitHTML = `
          <div class="split-articles-container" style="animation: fadeIn 0.15s ease;">
            <div style="font-size: 0.75rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 6px;">Selecciona lo que paga este cliente</div>
            <div class="split-articles-scroll">
              ${articleStocks.map(stock => {
                const qtySelected = articleSelections[stock.ticketItemId] || 0;
                const isAllPaid = stock.qtyRemaining === 0;
                const rowClass = isAllPaid ? 'split-article-row all-paid' : 'split-article-row';
                
                let selectorHTML = '';
                if (!isAllPaid) {
                  selectorHTML = `
                    <div class="split-article-selector">
                      <button class="split-article-qty-btn art-minus" data-id="${stock.ticketItemId}" ${qtySelected === 0 ? 'disabled' : ''}>-</button>
                      <span class="split-article-select-val">
                        <span class="selected-qty">${qtySelected}</span><span class="total-qty">/${stock.qtyRemaining}</span>
                      </span>
                      <button class="split-article-qty-btn art-plus" data-id="${stock.ticketItemId}" ${qtySelected === stock.qtyRemaining ? 'disabled' : ''}>+</button>
                    </div>
                  `;
                } else {
                  selectorHTML = `
                    <span style="font-size:0.72rem; color:#10b981; font-weight:700; text-transform:uppercase;">Pagado</span>
                  `;
                }

                return `
                  <div class="${rowClass}">
                    <div class="split-article-info">
                      <span class="split-article-name" style="word-break: break-all;">${stock.name}</span>
                      <span class="split-article-price-qty">${stock.price.toFixed(2)}€ c/u • Total: ${stock.totalQty}</span>
                    </div>
                    ${selectorHTML}
                  </div>
                `;
              }).join('')}
            </div>

            <div class="split-articles-actions">
              <div>
                <div style="font-size:0.7rem; color:var(--text-muted); font-weight:700; text-transform:uppercase;">Seleccionado</div>
                <strong id="split-selected-total" style="font-size:1.15rem; color:var(--secondary);">${getSelectedArticlesTotal().toFixed(2)}€</strong>
              </div>
              <div class="split-articles-actions-right">
                <button class="split-part-pay-btn card-btn" id="art-pay-card-btn" style="height:36px; padding:0 12px;" ${!isSelectedAny ? 'disabled' : ''}>Tarjeta</button>
                <button class="split-part-pay-btn cash-btn" id="art-pay-cash-btn" style="height:36px; padding:0 12px;" ${!isSelectedAny ? 'disabled' : ''}>Efectivo</button>
              </div>
            </div>

            ${articlePayments.length > 0 ? `
              <div style="font-size: 0.75rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 6px;">Historial de pagos parciales</div>
              <div class="split-parts-list" style="max-height:90px;">
                ${articlePayments.map((p, idx) => `
                  <div class="split-part-row pagado" style="padding: 6px 12px; flex-direction:column; align-items:flex-start; gap:2px;">
                    <div style="display:flex; justify-content:space-between; width:100%; font-size:0.8rem; font-weight:700;">
                      <span>Pago #${idx + 1}: ${p.amount.toFixed(2)}€</span>
                      <span style="color:${p.method === 'Tarjeta' ? 'var(--secondary)' : '#10b981'}">${p.method}</span>
                    </div>
                    <div style="font-size:0.68rem; color:var(--text-muted); line-height:1.2; word-break: break-all;">
                      ${p.itemsText}
                    </div>
                  </div>
                `).join('')}
              </div>
            ` : ''}
          </div>
        `;
      }

      methodSpecificHTML = `
        <div class="payment-split-section" style="margin-top: 14px;">
          <div class="split-tabs-list">
            <button class="split-tab-btn ${splitType === 'iguales' ? 'active' : ''}" data-split="iguales">Partes Iguales</button>
            <button class="split-tab-btn ${splitType === 'articulos' ? 'active' : ''}" data-split="articulos">Por Artículos</button>
            <button class="split-tab-btn ${splitType === 'libre' ? 'active' : ''}" data-split="libre">Cant. Libre</button>
          </div>
          ${splitHTML}
        </div>
      `;
    }

    modal.innerHTML = `
      <div class="modal-dialog" style="max-width: 500px; width:95%; max-height: 95vh; display:flex; flex-direction:column; padding: 20px;">
        <div class="modal-header" style="border-bottom: 1px solid var(--border-color); padding-bottom: 10px; margin-bottom: 12px; flex-shrink:0;">
          <h3 style="margin:0; font-size:1.2rem; font-weight:700;">${kdsCheckoutTableId ? `Cobrar ${escapeHtml(store.state.tables.find(t => String(t.id) === String(kdsCheckoutTableId))?.name || 'mesa')}` : 'Procesar Cobro'}</h3>
        </div>
        <div class="modal-body" style="overflow-y:auto; flex:1; padding-right:2px;">
          <div class="payment-amount-box" style="background: var(--bg-panel); border: 1px solid var(--border-color); border-radius: var(--border-radius-md); padding: 12px; text-align: center; margin-bottom: 14px;">
            <div style="font-size: 0.72rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 2px;">Total a Cobrar</div>
            <div style="font-size: 1.8rem; font-weight: 800; color: var(--secondary);">${totalAmount.toFixed(2)}€</div>
          </div>

          ${loyaltyHTML}
          <div style="font-size: 0.75rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 6px;">Método de Pago</div>

          <div class="payment-methods-grid" style="display:grid; grid-template-columns: repeat(4, 1fr); gap:8px;">
            <button class="payment-method-card ${selectedMethod === 'Tarjeta' ? 'active' : ''}" data-method="Tarjeta" style="background:var(--bg-item); border: 1px solid var(--border-color); border-radius:var(--border-radius-md); padding:12px 6px; display:flex; flex-direction:column; align-items:center; gap:6px; cursor:pointer; color:var(--text-main); font-family:var(--font-family); font-weight:600; font-size:0.8rem; transition:all 0.2s ease;">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:20px; height:20px; color:${selectedMethod === 'Tarjeta' ? 'var(--secondary)' : 'var(--text-muted)'};"><rect x="2" y="5" width="20" height="14" rx="2" /><line x1="2" y1="10" x2="22" y2="10" /></svg>
              <span>Tarjeta</span>
            </button>
            <button class="payment-method-card ${selectedMethod === 'Efectivo' ? 'active' : ''}" data-method="Efectivo" style="background:var(--bg-item); border: 1px solid var(--border-color); border-radius:var(--border-radius-md); padding:12px 6px; display:flex; flex-direction:column; align-items:center; gap:6px; cursor:pointer; color:var(--text-main); font-family:var(--font-family); font-weight:600; font-size:0.8rem; transition:all 0.2s ease;">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:20px; height:20px; color:${selectedMethod === 'Efectivo' ? '#10b981' : 'var(--text-muted)'};"><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2" /><path d="M6 12h.01M18 12h.01" /></svg>
              <span>Efectivo</span>
            </button>
            <button class="payment-method-card ${selectedMethod === 'Tarjeta Regalo' ? 'active' : ''}" data-method="Tarjeta Regalo" ${issuingGift ? 'disabled title="El saldo se carga en efectivo o con datáfono"' : !store.canUseExternalServices() ? 'disabled title="Requiere conexion"' : ''} style="background:var(--bg-item); border: 1px solid var(--border-color); border-radius:var(--border-radius-md); padding:12px 6px; display:flex; flex-direction:column; align-items:center; gap:6px; cursor:pointer; color:var(--text-main); font-family:var(--font-family); font-weight:600; font-size:0.72rem; transition:all 0.2s ease;">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:20px; height:20px; color:${selectedMethod === 'Tarjeta Regalo' ? 'var(--secondary)' : 'var(--text-muted)'};"><rect x="3" y="8" width="18" height="12" rx="2" /><path d="M12 8v12M3 12h18M7.5 8a2.5 2.5 0 1 1 4.5 0M16.5 8a2.5 2.5 0 1 0-4.5 0" /></svg>
              <span>Regalo</span>
            </button>
            <button class="payment-method-card ${selectedMethod === 'Dividir' ? 'active' : ''}" data-method="Dividir" style="background:var(--bg-item); border: 1px solid var(--border-color); border-radius:var(--border-radius-md); padding:12px 6px; display:flex; flex-direction:column; align-items:center; gap:6px; cursor:pointer; color:var(--text-main); font-family:var(--font-family); font-weight:600; font-size:0.8rem; transition:all 0.2s ease;">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:20px; height:20px; color:${selectedMethod === 'Dividir' ? '#f59e0b' : 'var(--text-muted)'};"><line x1="4" y1="21" x2="4" y2="14" /><line x1="4" y1="10" x2="4" y2="3" /><line x1="12" y1="21" x2="12" y2="12" /><line x1="12" y1="8" x2="12" y2="3" /><line x1="20" y1="21" x2="20" y2="16" /><line x1="20" y1="12" x2="20" y2="3" /><circle cx="4" cy="12" r="2" /><circle cx="12" cy="10" r="2" /><circle cx="20" cy="14" r="2" /></svg>
              <span>Dividir</span>
            </button>
          </div>

          ${cardTipHTML}
          ${methodSpecificHTML}
        </div>
        <div class="modal-footer" style="display:flex; justify-content:flex-end; gap:10px; margin-top:16px; border-top: 1px solid var(--border-color); padding-top: 12px; flex-shrink:0;">
          <button class="btn btn-secondary" id="payment-cancel-btn" style="height:40px; padding:0 16px; font-weight:600; border-radius:var(--border-radius-md); background:var(--bg-item); border:1px solid var(--border-color); color:var(--text-main); cursor:pointer; font-size:0.85rem;">Cancelar</button>
          ${!isDividir ? `<button class="btn btn-primary" id="payment-confirm-btn" ${giftCardBusy || !cardChargeIsValid ? 'disabled' : ''} style="height:40px; padding:0 20px; font-weight:600; border-radius:var(--border-radius-md); background:var(--secondary); border:none; color:white; cursor:pointer; font-size:0.85rem; ${giftCardBusy || !cardChargeIsValid ? 'opacity:0.65;' : ''}">${giftCardBusy ? 'Procesando...' : selectedMethod === 'Tarjeta' ? `Confirmar ${cardChargeTotal.toFixed(2)}&euro;` : 'Confirmar Pago'}</button>` : ''}
        </div>
      </div>
    `;

    // ── Enlazar Eventos Generales
    // Cambio de Método de Pago Principal
    modal.querySelectorAll('.payment-method-card').forEach(card => {
      card.addEventListener('click', () => {
        if (card.dataset.method !== 'Tarjeta Regalo') {
          stopGiftCardScanner();
        }
        selectedMethod = card.dataset.method;
        if (selectedMethod !== 'Tarjeta') {
          cardTipAmount = 0;
          cardChargeTotalInput = null;
        }
        if (selectedMethod === 'Efectivo') {
          cashReceived = totalAmount;
        }
        renderPaymentContent();
      });
    });

    // Botón de Cancelar
    modal.querySelector('#payment-cancel-btn').addEventListener('click', () => {
      if (clubCompletingPayment || giftCardBusy || checkingKdsPayment) return;
      if (kdsCheckoutTableId && (hasPartialPayment() || retryPayment)) {
        showToast('Hay pagos pendientes de guardar. Termina el cobro antes de volver al KDS.', 'warning');
        return;
      }
      stopGiftCardScanner();
      modal.remove();
      if (kdsCheckoutTableId) returnToKdsAccount();
    });

    if (clubPayment) clubPayment.mount(modal.querySelector('#club-payment-root'));
    const loyaltyToggleBtn = modal.querySelector('#loyalty-toggle-btn');
    if (loyaltyToggleBtn) {
      loyaltyToggleBtn.addEventListener('click', () => {
        loyaltyExpanded = !loyaltyExpanded;
        renderPaymentContent();
      });
    }

    const loyaltyInput = modal.querySelector('#loyalty-rfid-input');
    if (loyaltyInput) {
      loyaltyInput.addEventListener('input', (e) => {
        loyaltyRfidInput = e.target.value;
      });
      loyaltyInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') identifyLoyaltyCustomer();
      });
      setTimeout(() => {
        if (!loyaltyCustomer && isLoyaltyConfigured) loyaltyInput.focus({ preventScroll: true });
      }, 30);
    }

    const loyaltySearchBtn = modal.querySelector('#loyalty-search-btn');
    if (loyaltySearchBtn) {
      loyaltySearchBtn.addEventListener('click', identifyLoyaltyCustomer);
    }

    const loyaltyClearBtn = modal.querySelector('#loyalty-clear-btn');
    if (loyaltyClearBtn) {
      loyaltyClearBtn.addEventListener('click', clearLoyaltyCustomer);
    }

    const loyaltyManualBtn = modal.querySelector('#loyalty-manual-award-btn');
    if (loyaltyManualBtn) {
      loyaltyManualBtn.addEventListener('click', awardManualLoyalty);
    }

    const giftCardInput = modal.querySelector('#gift-card-code-input');
    if (giftCardInput) {
      giftCardInput.addEventListener('input', (e) => {
        giftCardCodeInput = e.target.value;
        giftCardLookup = null;
        giftCardStatus = '';
      });
      giftCardInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') lookupGiftCard();
      });
      setTimeout(() => giftCardInput.focus(), 30);
    }

    const giftCardLookupBtn = modal.querySelector('#gift-card-lookup-btn');
    if (giftCardLookupBtn) {
      giftCardLookupBtn.addEventListener('click', lookupGiftCard);
    }

    const giftCardScanBtn = modal.querySelector('#gift-card-scan-btn');
    if (giftCardScanBtn) {
      giftCardScanBtn.addEventListener('click', () => {
        if (giftCardScannerActive) {
          stopGiftCardScanner();
          giftCardStatus = '';
          renderPaymentContent();
        } else {
          void startGiftCardScanner();
        }
      });
    }

    modal.querySelectorAll('.gift-remainder-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        giftCardRemainderMethod = btn.dataset.method;
        renderPaymentContent();
      });
    });

    const cardChargeInput = modal.querySelector('#card-charge-total-input');
    if (cardChargeInput) {
      cardChargeInput.addEventListener('input', () => {
        const rawValue = cardChargeInput.value.trim();
        const parsedValue = Number(rawValue);
        cardChargeTotalInput = rawValue === '' || !Number.isFinite(parsedValue)
          ? null
          : Number(parsedValue.toFixed(2));

        const effectiveChargeTotal = cardChargeTotalInput === null ? totalAmount : cardChargeTotalInput;
        const isValid = cardChargeTotalInput === null || effectiveChargeTotal >= totalAmount - 0.009;
        cardTipAmount = isValid
          ? Number(Math.max(0, effectiveChargeTotal - totalAmount).toFixed(2))
          : 0;

        const tipHeader = modal.querySelector('#card-tip-calculated');
        const tipBreakdown = modal.querySelector('#card-tip-breakdown-value');
        const chargeDisplay = modal.querySelector('#card-charge-total-display');
        const terminalTotal = modal.querySelector('#card-terminal-total');
        const chargeError = modal.querySelector('#card-charge-error');
        const paymentConfirmBtn = modal.querySelector('#payment-confirm-btn');
        const formattedCharge = `${Number(effectiveChargeTotal || 0).toFixed(2)}€`;

        if (tipHeader) tipHeader.textContent = `+${cardTipAmount.toFixed(2)}€`;
        if (tipBreakdown) tipBreakdown.textContent = `${cardTipAmount.toFixed(2)}€`;
        if (chargeDisplay) chargeDisplay.textContent = formattedCharge;
        if (terminalTotal) terminalTotal.textContent = formattedCharge;
        if (chargeError) chargeError.hidden = isValid;
        if (paymentConfirmBtn) {
          paymentConfirmBtn.disabled = giftCardBusy || !isValid;
          paymentConfirmBtn.style.opacity = giftCardBusy || !isValid ? '0.65' : '1';
          if (!giftCardBusy && selectedMethod === 'Tarjeta') {
            paymentConfirmBtn.textContent = `Confirmar ${formattedCharge}`;
          }
        }
      });
    }

    // Botón Confirmar Pago Directo (no dividido)
    const confirmBtn = modal.querySelector('#payment-confirm-btn');
    if (confirmBtn) {
      confirmBtn.addEventListener('click', async () => {
        if (selectedMethod === 'Efectivo') {
          const change = getChangeAmount();
          await completePaidTicket('Efectivo', `Pago en efectivo registrado. Cambio: ${change.toFixed(2)} euros.`);
        } else if (selectedMethod === 'Tarjeta') {
          await completePaidTicket(
            'Tarjeta',
            cardTipAmount > 0
              ? `Pago registrado. Retira ${cardTipAmount.toFixed(2)} euros en efectivo del cajón para entregar la propina.`
              : 'Pago con tarjeta procesado correctamente.'
          );
        } else if (selectedMethod === 'Tarjeta Regalo') {
          await payWithGiftCard();
        }
      });
    }

    // ── Enlazar Eventos de Métodos Directos
    // Input de Efectivo entregado
    if (isEfectivo) {
      const cashInput = modal.querySelector('#cash-received-input');
      if (cashInput) {
        cashInput.addEventListener('click', () => {
          showNumericKeypadModal({
            title: 'Efectivo Entregado',
            placeholder: totalAmount,
            onSave: (val) => {
              cashReceived = val;
              renderPaymentContent();
            }
          });
        });
      }

      modal.querySelectorAll('.cash-quick-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const val = parseFloat(btn.dataset.val);
          cashReceived = val;
          renderPaymentContent();
        });
      });
    }

    // ── Enlazar Eventos de División
    if (isDividir) {
      // Cambio de Pestaña de División
      modal.querySelectorAll('.split-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          splitType = btn.dataset.split;
          renderPaymentContent();
        });
      });

      // ── Eventos de Partes Iguales
      if (splitType === 'iguales') {
        const partsSelect = modal.querySelector('#split-parts-count');
        partsSelect.addEventListener('change', (e) => {
          numParts = parseInt(e.target.value, 10);
          initParts();
          renderPaymentContent();
        });

        modal.querySelectorAll('.split-part-pay-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            const partId = parseInt(btn.dataset.partId, 10);
            const method = btn.dataset.payMethod;
            const partIndex = parts.findIndex(p => p.id === partId);
            if (partIndex > -1) {
              parts[partIndex].status = method === 'Tarjeta' ? 'paid-card' : 'paid-cash';
              if (
                cardTipAmount > 0 &&
                parts.every(part => part.status !== 'pending') &&
                !parts.some(part => part.status === 'paid-card')
              ) {
                parts[partIndex].status = 'pending';
                showToast('Para registrar la propina, al menos una parte debe cobrarse con tarjeta.', 'warning');
                renderPaymentContent();
                return;
              }
              
              // Verificar si ya se cobraron todas
              const complete = checkPartsComplete();
              if (!complete) {
                renderPaymentContent();
              }
            }
          });
        });
      }

      // ── Eventos de División Libre
      if (splitType === 'libre') {
        const freeInput = modal.querySelector('#free-charge-amount');
        if (freeInput) {
          freeInput.addEventListener('click', () => {
            showNumericKeypadModal({
              title: 'Importe a Cobrar',
              placeholder: getFreeRemaining(),
              onSave: (val) => {
                freeInputValue = val;
                renderPaymentContent();
              }
            });
          });
        }

        const cardBtn = modal.querySelector('#free-charge-card-btn');
        if (cardBtn) {
          cardBtn.addEventListener('click', () => {
            const amount = freeInputValue !== null ? freeInputValue : getFreeRemaining();
            addFreePayment(amount, 'Tarjeta');
          });
        }

        const cashBtn = modal.querySelector('#free-charge-cash-btn');
        if (cashBtn) {
          cashBtn.addEventListener('click', () => {
            const amount = freeInputValue !== null ? freeInputValue : getFreeRemaining();
            addFreePayment(amount, 'Efectivo');
          });
        }
      }

      // ── Eventos de División por Artículos
      if (splitType === 'articulos') {
        modal.querySelectorAll('.split-article-qty-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            const stockId = btn.dataset.id;
            const isPlus = btn.classList.contains('art-plus');
            const stock = articleStocks.find(s => s.ticketItemId === stockId);
            if (stock) {
              let selected = articleSelections[stockId] || 0;
              if (isPlus && selected < stock.qtyRemaining) {
                selected++;
              } else if (!isPlus && selected > 0) {
                selected--;
              }
              articleSelections[stockId] = selected;

              const selector = btn.closest('.split-article-selector');
              const minusBtn = selector?.querySelector('.art-minus');
              const plusBtn = selector?.querySelector('.art-plus');
              const selectedQty = selector?.querySelector('.selected-qty');
              if (minusBtn) minusBtn.disabled = selected === 0;
              if (plusBtn) plusBtn.disabled = selected === stock.qtyRemaining;
              if (selectedQty) selectedQty.textContent = String(selected);

              const selectedTotal = getSelectedArticlesTotal();
              const selectedTotalEl = modal.querySelector('#split-selected-total');
              const artCardBtn = modal.querySelector('#art-pay-card-btn');
              const artCashBtn = modal.querySelector('#art-pay-cash-btn');
              if (selectedTotalEl) selectedTotalEl.textContent = `${selectedTotal.toFixed(2)}€`;
              if (artCardBtn) artCardBtn.disabled = selectedTotal <= 0;
              if (artCashBtn) artCashBtn.disabled = selectedTotal <= 0;
            }
          });
        });

        // Cobrar artículos seleccionados en Tarjeta o Efectivo
        const artCardBtn = modal.querySelector('#art-pay-card-btn');
        if (artCardBtn) {
          artCardBtn.addEventListener('click', () => {
            paySelectedArticles('Tarjeta');
          });
        }

        const artCashBtn = modal.querySelector('#art-pay-cash-btn');
        if (artCashBtn) {
          artCashBtn.addEventListener('click', () => {
            paySelectedArticles('Efectivo');
          });
        }
      }
    }

    if (previousScroll) {
      const restoreScroll = () => {
        const body = modal.querySelector('.modal-body');
        const articlesScroll = modal.querySelector('.split-articles-scroll');
        if (body) body.scrollTop = previousScroll.body;
        if (articlesScroll) articlesScroll.scrollTop = previousScroll.articles;
      };
      restoreScroll();
      requestAnimationFrame(restoreScroll);
    }
  };

  // Ayudante de cierre de partes iguales
  const checkPartsComplete = () => {
    if (parts.every(p => p.status !== 'pending')) {
      const paymentMethodsUsed = [...new Set(parts.map(p => p.status === 'paid-card' ? 'Tarjeta' : 'Efectivo'))];
      const methodText = paymentMethodsUsed.length > 1 ? 'Mixto (Partes)' : paymentMethodsUsed[0];
      
      const breakdown = parts.map(part => ({
        method: part.status === 'paid-card' ? 'Tarjeta' : 'Efectivo',
        amount: part.amount,
        provider: part.status === 'paid-card' ? 'BBVA' : ''
      }));
      void completePaidTicket(methodText, 'Cobro por partes completado con exito.', breakdown);
      return true;
    }
    return false;
  };

  // Ayudante de cobro libre secuencial
  const addFreePayment = (amount, method) => {
    const remaining = getFreeRemaining();
    if (amount <= 0 || amount > remaining + 0.009) {
      showToast('Importe inválido o superior al restante.', 'error');
      return;
    }
    if (
      cardTipAmount > 0 &&
      amount >= remaining - 0.009 &&
      method !== 'Tarjeta' &&
      !freePayments.some(payment => payment.method === 'Tarjeta')
    ) {
      showToast('Para registrar la propina, al menos un pago debe hacerse con tarjeta.', 'warning');
      return;
    }
    
    freePayments.push({
      id: createUuid('payment'),
      amount: amount,
      method: method
    });
    
    freeInputValue = null;
    
    const newRemaining = getFreeRemaining();
    if (newRemaining <= 0.009) {
      const methodsUsed = [...new Set(freePayments.map(p => p.method))];
      const methodText = methodsUsed.length > 1 ? 'Mixto (Libre)' : methodsUsed[0];
      
      const breakdown = freePayments.map(payment => ({
        method: payment.method,
        amount: payment.amount,
        provider: payment.method === 'Tarjeta' ? 'BBVA' : ''
      }));
      void completePaidTicket(methodText, 'Cobro libre completado con exito.', breakdown);
    } else {
      renderPaymentContent();
    }
  };

  // Ayudante de cobro por selección de artículos
  const paySelectedArticles = (method) => {
    const selectedTotal = getSelectedArticlesTotal();
    if (selectedTotal <= 0) return;

    const remainingCountBeforePayment = articleStocks.reduce((sum, stock) => sum + stock.qtyRemaining, 0);
    const selectedCount = Object.values(articleSelections).reduce((sum, qty) => sum + Number(qty || 0), 0);
    if (
      cardTipAmount > 0 &&
      selectedCount >= remainingCountBeforePayment &&
      method !== 'Tarjeta' &&
      !articlePayments.some(payment => payment.method === 'Tarjeta')
    ) {
      showToast('Para registrar la propina, al menos un pago debe hacerse con tarjeta.', 'warning');
      return;
    }

    const paidItems = [];
    articleStocks.forEach(stock => {
      const qty = articleSelections[stock.ticketItemId] || 0;
      if (qty > 0) {
        stock.qtyRemaining -= qty;
        paidItems.push(`${qty}x ${stock.name}`);
        articleSelections[stock.ticketItemId] = 0;
      }
    });

    articlePayments.push({
      id: createUuid('payment'),
      amount: selectedTotal,
      method: method,
      itemsText: paidItems.join(', ')
    });

    const remainingCount = articleStocks.reduce((sum, s) => sum + s.qtyRemaining, 0);
    if (remainingCount === 0) {
      const methodsUsed = [...new Set(articlePayments.map(p => p.method))];
      const methodText = methodsUsed.length > 1 ? 'Mixto (Artículos)' : methodsUsed[0];
      
      const breakdown = articlePayments.map(payment => ({
        method: payment.method,
        amount: payment.amount,
        provider: payment.method === 'Tarjeta' ? 'BBVA' : '',
        itemsText: payment.itemsText
      }));
      void completePaidTicket(methodText, 'Cobro por articulos completado con exito.', breakdown);
    } else {
      renderPaymentContent();
    }
  };

  renderPaymentContent();
  document.body.appendChild(modal);
}

function downloadCashClosuresExcel(selectedMonth, closures, legal) {
  const sortedClosures = [...closures].sort((a, b) => String(a.businessDate).localeCompare(String(b.businessDate)));
  const totals = sortedClosures.reduce((acc, closure) => {
    acc.totalSales += Number(closure.totalSales || 0);
    acc.totalRefunds += Number(closure.totalRefunds || 0);
    acc.cashPayments += Number(closure.cashPayments || closure.payload?.cashPayments || 0);
    acc.totalTips += Number(closure.totalTips || closure.payload?.totalTips || 0);
    acc.expectedCash += Number(closure.expectedCash || 0);
    acc.countedCash += Number(closure.countedCash || 0);
    acc.cashDifference += Number(closure.cashDifference || 0);
    acc.expectedCard += Number(closure.expectedCard || 0);
    acc.bbvaTotal += Number(closure.bbvaTotal || 0);
    acc.cardDifference += Number(closure.cardDifference || 0);
    acc.squareGiftCardOnlineSales += Number(closure.squareGiftCardOnlineSales || closure.payload?.squareGiftCardOnlineSales || 0);
    acc.transactionsCount += Number(closure.transactionsCount || 0);
    return acc;
  }, {
    totalSales: 0,
    totalRefunds: 0,
    cashPayments: 0,
    totalTips: 0,
    expectedCash: 0,
    countedCash: 0,
    cashDifference: 0,
    expectedCard: 0,
    bbvaTotal: 0,
    cardDifference: 0,
    squareGiftCardOnlineSales: 0,
    transactionsCount: 0
  });

  const moneyCell = value => Number(value || 0).toFixed(2);
  const tableRows = sortedClosures.map(closure => `
    <tr>
      <td>${formatIsoDateEs(closure.businessDate)}</td>
      <td>${Number(closure.shiftNumber || 1)}</td>
      <td>${Number(closure.transactionsCount || 0)}</td>
      <td>${moneyCell(closure.totalSales)}</td>
      <td>${moneyCell(closure.totalRefunds)}</td>
      <td>${moneyCell(closure.openingCash)}</td>
      <td>${moneyCell(closure.cashPayments || closure.payload?.cashPayments || 0)}</td>
      <td>${moneyCell(closure.totalTips || closure.payload?.totalTips || 0)}</td>
      <td>${moneyCell(closure.expectedCash)}</td>
      <td>${moneyCell(closure.countedCash)}</td>
      <td>${moneyCell(closure.cashDifference)}</td>
      <td>${moneyCell(closure.expectedCard)}</td>
      <td>${moneyCell(closure.bbvaTotal)}</td>
      <td>${moneyCell(closure.cardDifference)}</td>
      <td>${moneyCell(closure.squareGiftCardOnlineSales || closure.payload?.squareGiftCardOnlineSales || 0)}</td>
      <td>${escapeHtml(closure.staffName || closure.staff?.name || '')}</td>
      <td>${closure.closedAt ? escapeHtml(new Date(closure.closedAt).toLocaleString('es-ES')) : ''}</td>
      <td>${escapeHtml(closure.notes || '')}</td>
    </tr>
  `).join('');

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: Arial, sans-serif; }
    table { border-collapse: collapse; width: 100%; }
    th, td { border: 1px solid #999; padding: 6px; }
    th { background: #e8e8e8; font-weight: bold; }
    .total-row td { font-weight: bold; background: #f5f5f5; }
  </style>
</head>
<body>
  <h1>Cierres de caja - ${escapeHtml(legal?.businessName || 'Datos fiscales no disponibles')}</h1>
  <p>Mes: ${escapeHtml(selectedMonth)}</p>
  <table>
    <thead>
      <tr>
        <th>Fecha</th>
        <th>Turno</th>
        <th>Tickets</th>
        <th>Ventas brutas</th>
        <th>Devoluciones</th>
        <th>Fondo inicial</th>
        <th>Ventas efectivo</th>
        <th>Propinas tarjeta retiradas</th>
        <th>Efectivo neto app</th>
        <th>Efectivo contado</th>
        <th>Diferencia efectivo</th>
        <th>Tarjeta app</th>
        <th>Total BBVA</th>
        <th>Diferencia BBVA</th>
        <th>Regalo online Square</th>
        <th>Usuario</th>
        <th>Guardado</th>
        <th>Notas</th>
      </tr>
    </thead>
    <tbody>
      ${tableRows}
      <tr class="total-row">
        <td>Total</td>
        <td></td>
        <td>${totals.transactionsCount}</td>
        <td>${moneyCell(totals.totalSales)}</td>
        <td>${moneyCell(totals.totalRefunds)}</td>
        <td></td>
        <td>${moneyCell(totals.cashPayments)}</td>
        <td>${moneyCell(totals.totalTips)}</td>
        <td>${moneyCell(totals.expectedCash)}</td>
        <td>${moneyCell(totals.countedCash)}</td>
        <td>${moneyCell(totals.cashDifference)}</td>
        <td>${moneyCell(totals.expectedCard)}</td>
        <td>${moneyCell(totals.bbvaTotal)}</td>
        <td>${moneyCell(totals.cardDifference)}</td>
        <td>${moneyCell(totals.squareGiftCardOnlineSales)}</td>
        <td></td>
        <td></td>
        <td></td>
      </tr>
    </tbody>
  </table>
</body>
</html>`;

  const blob = new Blob(['\ufeff' + html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', `cierres-caja-${selectedMonth}.xls`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function downloadMonthlySalesExcel(selectedMonth, transactions, legal) {
  const getTxDate = (tx) => {
    if (tx.createdAt) return new Date(tx.createdAt);
    if (tx.date) {
      const [datePart, timePart = '00:00'] = tx.date.split(', ');
      const [day, month, year] = datePart.split('/').map(Number);
      const [hour, minute] = timePart.split(':').map(Number);
      return new Date(year, month - 1, day, hour || 0, minute || 0);
    }
    return new Date();
  };
  const getLocalDateKey = (date) => {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  };

  const moneyCell = value => Number(value || 0).toFixed(2);
  const escapeCell = value => escapeHtml(value ?? '');

  const sortedTx = [...transactions].sort((a, b) => getTxDate(a) - getTxDate(b));
  const report = buildSalesReport(sortedTx, {
    getTransactionDate: getTxDate,
    getPayments: getPaymentBreakdown
  });
  const itemTotals = {};

  sortedTx.forEach(tx => {
    (tx.items || []).forEach(item => {
      const key = item.name || 'Articulo';
      if (!itemTotals[key]) itemTotals[key] = { name: key, qty: 0, total: 0 };
      itemTotals[key].qty += Number(item.qty || 0);
      itemTotals[key].total += Number(item.total ?? ((item.price || 0) * (item.qty || 0)));
    });
  });

  const dailyRows = report.days.map(day => `
    <tr>
      <td>${formatIsoDateEs(day.key)}</td>
      <td>${day.ticketCount}</td>
      <td>${moneyCell(day.grossSales)}</td>
      <td>${moneyCell(day.discounts)}</td>
      <td>${moneyCell(day.refunds)}</td>
      <td>${moneyCell(day.paymentMethods[REPORT_PAYMENT_METHODS.CASH])}</td>
      <td>${moneyCell(day.paymentMethods[REPORT_PAYMENT_METHODS.CARD])}</td>
      <td>${moneyCell(day.paymentMethods[REPORT_PAYMENT_METHODS.GIFT_CARD])}</td>
      <td>${moneyCell(day.tips)}</td>
      <td>${moneyCell(day.netSales)}</td>
    </tr>
  `).join('');

  const txRows = sortedTx.map(tx => {
    const d = getTxDate(tx);
    const payments = getPaymentBreakdown(tx);
    return `
      <tr>
        <td>${formatIsoDateEs(getLocalDateKey(d))}</td>
        <td>${escapeCell(d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }))}</td>
        <td>${escapeCell(tx.id)}</td>
        <td>${escapeCell(tx.table)}</td>
        <td>${escapeCell(tx.type === 'refund' ? 'Devolucion' : 'Venta')}</td>
        <td>${escapeCell(payments.map(payment => payment.method).join(' + '))}</td>
        <td>${escapeCell(payments.map(payment => payment.provider).filter(Boolean).join(' + '))}</td>
        <td>${Number(tx.itemsCount || 0)}</td>
        <td>${moneyCell(tx.grossTotal ?? (Number(tx.total || 0) + Number(tx.discountTotal || 0)))}</td>
        <td>${moneyCell(tx.discountTotal)}</td>
        <td>${moneyCell(tx.total)}</td>
        <td>${moneyCell(tx.tipAmount)}</td>
        <td>${moneyCell(tx.totalCharged ?? (Number(tx.total || 0) + Math.max(0, Number(tx.tipAmount || 0))))}</td>
        <td>${escapeCell(tx.staff?.name || tx.staffName || '')}</td>
      </tr>
    `;
  }).join('');

  const itemRows = Object.values(itemTotals)
    .sort((a, b) => b.total - a.total)
    .map(item => `
      <tr>
        <td>${escapeCell(item.name)}</td>
        <td>${moneyCell(item.qty)}</td>
        <td>${moneyCell(item.total)}</td>
      </tr>
    `).join('');

  const paymentRows = [
    REPORT_PAYMENT_METHODS.CASH,
    REPORT_PAYMENT_METHODS.CARD,
    REPORT_PAYMENT_METHODS.GIFT_CARD
  ]
    .map(method => [method, report.paymentMethods[method]])
    .map(([method, total]) => `
      <tr>
        <td>${escapeCell(method)}</td>
        <td>${moneyCell(total)}</td>
      </tr>
    `).join('');

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    body { font-family: Arial, sans-serif; }
    h1, h2 { margin-bottom: 8px; }
    table { border-collapse: collapse; width: 100%; margin-bottom: 24px; }
    th, td { border: 1px solid #999; padding: 6px; }
    th { background: #e8e8e8; font-weight: bold; }
    .total-row td { font-weight: bold; background: #f5f5f5; }
  </style>
</head>
<body>
  <h1>Ventas mensuales - ${escapeCell(legal?.businessName || 'Datos fiscales no disponibles')}</h1>
  <p>Mes: ${escapeCell(selectedMonth)}</p>

  <h2>Resumen</h2>
  <table>
    <tr><th>Tickets</th><th>Ventas brutas</th><th>Descuentos</th><th>Devoluciones</th><th>Ventas netas</th><th>Propinas tarjeta</th></tr>
    <tr><td>${report.ticketCount}</td><td>${moneyCell(report.grossSales)}</td><td>${moneyCell(report.discounts)}</td><td>${moneyCell(report.refunds)}</td><td>${moneyCell(report.netSales)}</td><td>${moneyCell(report.tips)}</td></tr>
  </table>

  <h2>Resumen por dia</h2>
  <table>
    <thead><tr><th>Fecha</th><th>Tickets</th><th>Ventas brutas</th><th>Descuentos</th><th>Devoluciones</th><th>Efectivo</th><th>Tarjeta bancaria</th><th>Tarjeta regalo</th><th>Propinas tarjeta</th><th>Neto</th></tr></thead>
    <tbody>${dailyRows || '<tr><td colspan="10">Sin ventas</td></tr>'}</tbody>
  </table>

  <h2>Metodos de pago</h2>
  <p>Tarjeta bancaria incluye propinas. Efectivo descuenta su retirada del cajon y no incluye el fondo inicial. Las propinas se desglosan como informacion, sin sumarlas de nuevo.</p>
  <table>
    <thead><tr><th>Metodo</th><th>Total</th></tr></thead>
    <tbody>${paymentRows || '<tr><td colspan="2">Sin pagos</td></tr>'}</tbody>
  </table>

  <h2>Articulos vendidos</h2>
  <table>
    <thead><tr><th>Articulo</th><th>Cantidad</th><th>Total</th></tr></thead>
    <tbody>${itemRows || '<tr><td colspan="3">Sin articulos</td></tr>'}</tbody>
  </table>

  <h2>Detalle de tickets</h2>
  <table>
    <thead><tr><th>Fecha</th><th>Hora</th><th>Ticket</th><th>Mesa</th><th>Tipo</th><th>Metodo</th><th>Proveedor pago</th><th>Articulos</th><th>Bruto</th><th>Descuento</th><th>Venta</th><th>Propina</th><th>Total cobrado</th><th>Usuario</th></tr></thead>
    <tbody>${txRows || '<tr><td colspan="14">Sin tickets</td></tr>'}</tbody>
  </table>
</body>
</html>`;

  const blob = new Blob(['\ufeff' + html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', `ventas-mensuales-${selectedMonth}.xls`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function downloadDailyReportPDF(selectedDate, dayTx, legal, filename) {
  try {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });

    const pageW = doc.internal.pageSize.getWidth();
    const margin = 15;
    const dateNow = new Date();
    const dateString = dateNow.toLocaleString('es-ES');

    // ── Header band ────────────────────────────────────────────────────────
    doc.setFillColor(15, 23, 42);           // #0f172a
    doc.rect(0, 0, pageW, 38, 'F');

    // ── Business name ──────────────────────────────────────────────────────
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(16);
    doc.setFont('helvetica', 'bold');
    doc.text(legal.businessName || 'Datos fiscales no disponibles', margin, 13);

    // ── Title ──────────────────────────────────────────────────────────────
    doc.setFontSize(10);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(148, 163, 184);        // slate-400
    doc.text(`INFORME DIARIO DE VENTAS — ${selectedDate}`, margin, 20);
    doc.text(`Generado el ${dateString}`, margin, 26);

    // ── Legal info ────────────────────────────────────────────────────────
    const rightX = pageW - margin;
    doc.setFontSize(8);
    doc.setTextColor(200, 210, 220);
    doc.text(legal.companyName || legal.businessName || 'Datos fiscales no disponibles', rightX, 12, { align: 'right' });
    doc.text(`NIF: ${legal.nif || 'No disponible'}`, rightX, 17, { align: 'right' });
    doc.text(legal.address || 'Direccion no disponible', rightX, 22, { align: 'right' });

    const report = buildSalesReport(dayTx, {
      getTransactionDate: getTransactionDateObject,
      getPayments: getPaymentBreakdown
    });
    const totalGross = report.grossSales;
    const totalRefunds = report.refunds;
    const totalDiscounts = report.discounts;
    const totalTips = report.tips;
    const totalNet = report.netSales;
    const paymentMethods = {
      Efectivo: report.paymentMethods[REPORT_PAYMENT_METHODS.CASH],
      Tarjeta: report.paymentMethods[REPORT_PAYMENT_METHODS.CARD],
      'Tarjeta Regalo': report.paymentMethods[REPORT_PAYMENT_METHODS.GIFT_CARD]
    };

    // Draw KPI Summary boxes
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    
    // Summary metrics rectangle
    doc.rect(margin, 44, 85, 30, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(9);
    doc.text('RESUMEN DE VENTAS', margin + 5, 49);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(`Ventas Brutas: ${totalGross.toFixed(2)} €`, margin + 5, 55);
    doc.text(`Devoluciones: -${totalRefunds.toFixed(2)} €`, margin + 5, 60);
    doc.text(`Descuentos: -${totalDiscounts.toFixed(2)} €`, margin + 5, 65);
    doc.setFont('helvetica', 'bold');
    doc.text(`VENTAS NETAS: ${totalNet.toFixed(2)} €`, margin + 5, 71);

    // Payment Methods rectangle
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    doc.rect(margin + 95, 44, 85, 30, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('COBROS Y CAJA (SIN FONDO INICIAL)', margin + 95 + 5, 49);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(`Efectivo tras propinas: ${paymentMethods['Efectivo'].toFixed(2)} €`, margin + 95 + 5, 55);
    doc.text(`Tarjeta con propinas: ${paymentMethods['Tarjeta'].toFixed(2)} €`, margin + 95 + 5, 60);
    doc.text(`Tarjeta Regalo: ${paymentMethods['Tarjeta Regalo'].toFixed(2)} €`, margin + 95 + 5, 65);
    doc.text(`Propinas retiradas (informativo): ${totalTips.toFixed(2)} €`, margin + 95 + 5, 70);

    // Draw transaction table
    const headers = ['Ticket ID', 'Hora', 'Mesa / Concepto', 'Método Pago', 'Artículos', 'Venta', 'Propina', 'Cobrado'];
    const tableBody = dayTx.map(tx => {
      const isRefund = tx.type === 'refund';
      return [
        tx.id,
        tx.date.split(', ')[1] || '',
        tx.table,
        summarizePayments(tx).summary,
        isRefund ? 'Devolución' : `${tx.itemsCount} art.`,
        isRefund ? `-${Math.abs(tx.total).toFixed(2)} €` : `${tx.total.toFixed(2)} €`,
        `${(isRefund ? 0 : Number(tx.tipAmount || 0)).toFixed(2)} €`,
        `${getTransactionChargedAmount(tx, getPaymentBreakdown(tx)).toFixed(2)} €`
      ];
    });

    // Add totals row
    tableBody.push([
      'TOTAL NETO',
      '',
      '',
      '',
      `${dayTx.filter(t => t.type !== 'refund').reduce((sum, t) => sum + t.itemsCount, 0)} art.`,
      `${totalNet.toFixed(2)} €`,
      `${totalTips.toFixed(2)} €`,
      `${dayTx.reduce((sum, tx) => sum + getTransactionChargedAmount(tx, getPaymentBreakdown(tx)), 0).toFixed(2)} €`
    ]);

    const totalRowIndex = tableBody.length - 1;

    doc.autoTable({
      startY: 80,
      head: [headers],
      body: tableBody,
      margin: { left: margin, right: margin },
      styles: {
        fontSize: 8,
        cellPadding: 2.5,
        lineColor: [226, 232, 240],
        lineWidth: 0.1
      },
      headStyles: {
        fillColor: [30, 41, 59],
        textColor: [248, 250, 252],
        fontStyle: 'bold',
        fontSize: 7.5
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252]
      },
      columnStyles: {
        0: { cellWidth: 28 },
        1: { halign: 'center', cellWidth: 14 },
        4: { halign: 'center', cellWidth: 18 },
        5: { halign: 'right', cellWidth: 21 },
        6: { halign: 'right', cellWidth: 18 },
        7: { halign: 'right', cellWidth: 21 }
      },
      didParseCell: (data) => {
        if (data.section === 'body' && data.row.index === totalRowIndex) {
          data.cell.styles.fontStyle = 'bold';
          data.cell.styles.fillColor = [241, 245, 249];
          if (data.column.index === 5) {
            data.cell.styles.textColor = totalNet >= 0 ? [5, 150, 105] : [220, 38, 38];
          } else {
            data.cell.styles.textColor = [15, 23, 42];
          }
        }
      }
    });

    const finalY = doc.lastAutoTable.finalY + 8;
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(margin, finalY, pageW - margin, finalY);
    doc.setFontSize(7);
    doc.setTextColor(148, 163, 184);
    doc.text('Esencia TPV — Sistema de Gestión de Ventas', margin, finalY + 5);
    doc.text('Generado en formato PDF', pageW - margin, finalY + 5, { align: 'right' });

    doc.save(filename);
    showToast('Informe Diario PDF descargado.', 'success');
  } catch (err) {
    console.error('Error generando PDF diario:', err);
    showToast('Error al generar el PDF: ' + err.message, 'error');
  }
}

function downloadMonthlyReportPDF(selectedMonth, report, legal, filename) {
  try {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });

    const pageW = doc.internal.pageSize.getWidth();
    const margin = 15;
    const dateNow = new Date();
    const dateString = dateNow.toLocaleString('es-ES');

    // ── Header band ────────────────────────────────────────────────────────
    doc.setFillColor(15, 23, 42);           // #0f172a
    doc.rect(0, 0, pageW, 38, 'F');

    // ── Business name ──────────────────────────────────────────────────────
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(16);
    doc.setFont('helvetica', 'bold');
    doc.text(legal.businessName || 'Datos fiscales no disponibles', margin, 13);

    // ── Title ──────────────────────────────────────────────────────────────
    doc.setFontSize(10);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(148, 163, 184);        // slate-400
    doc.text(`INFORME MENSUAL DE VENTAS — ${selectedMonth}`, margin, 20);
    doc.text(`Generado el ${dateString}`, margin, 26);

    // ── Legal info ────────────────────────────────────────────────────────
    const rightX = pageW - margin;
    doc.setFontSize(8);
    doc.setTextColor(200, 210, 220);
    doc.text(legal.companyName || legal.businessName || 'Datos fiscales no disponibles', rightX, 12, { align: 'right' });
    doc.text(`NIF: ${legal.nif || 'No disponible'}`, rightX, 17, { align: 'right' });
    doc.text(legal.address || 'Direccion no disponible', rightX, 22, { align: 'right' });

    const totalGross = report.grossSales;
    const totalRefunds = report.refunds;
    const totalDiscounts = report.discounts;
    const totalCash = report.paymentMethods[REPORT_PAYMENT_METHODS.CASH];
    const totalCard = report.paymentMethods[REPORT_PAYMENT_METHODS.CARD];
    const totalGiftCard = report.paymentMethods[REPORT_PAYMENT_METHODS.GIFT_CARD];
    const totalTips = report.tips;
    const totalOrders = report.ticketCount;
    const totalNet = report.netSales;

    // Draw KPI Summary boxes
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    
    // Summary metrics rectangle
    doc.rect(margin, 44, 85, 30, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(9);
    doc.text('RESUMEN DEL MES', margin + 5, 49);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(`Total Pedidos: ${totalOrders}`, margin + 5, 55);
    doc.text(`Ventas Brutas: ${totalGross.toFixed(2)} €`, margin + 5, 60);
    doc.setFontSize(7.5);
    doc.text(`Descuentos: -${totalDiscounts.toFixed(2)} € · Dev.: -${totalRefunds.toFixed(2)} €`, margin + 5, 65);
    doc.setFont('helvetica', 'bold');
    doc.text(`VENTAS NETAS: ${totalNet.toFixed(2)} €`, margin + 5, 71);

    // Payment Methods rectangle
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    doc.rect(margin + 95, 44, 85, 30, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('COBROS Y CAJA (SIN FONDO INICIAL)', margin + 95 + 5, 49);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.text(`Efectivo tras propinas: ${totalCash.toFixed(2)} €`, margin + 95 + 5, 55);
    doc.text(`Tarjeta con propinas: ${totalCard.toFixed(2)} €`, margin + 95 + 5, 60);
    doc.text(`Tarjeta Regalo: ${totalGiftCard.toFixed(2)} €`, margin + 95 + 5, 65);
    doc.text(`Propinas retiradas (informativo): ${totalTips.toFixed(2)} €`, margin + 95 + 5, 70);

    // Draw breakdown table
    const headers = ['Día', 'Pedidos', 'Efectivo', 'Tarjeta bancaria', 'Tarjeta regalo', 'Propinas', 'Devoluciones', 'Descuentos', 'Total Neto'];
    const tableBody = report.days.map(day => [
      day.date.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }),
      String(day.ticketCount),
      `${day.paymentMethods[REPORT_PAYMENT_METHODS.CASH].toFixed(2)}€`,
      `${day.paymentMethods[REPORT_PAYMENT_METHODS.CARD].toFixed(2)}€`,
      `${day.paymentMethods[REPORT_PAYMENT_METHODS.GIFT_CARD].toFixed(2)}€`,
      `${day.tips.toFixed(2)}€`,
      day.refunds > 0 ? `-${day.refunds.toFixed(2)}€` : '0.00€',
      day.discounts > 0 ? `-${day.discounts.toFixed(2)}€` : '0.00€',
      `${day.netSales.toFixed(2)}€`
    ]);

    // Add totals row
    tableBody.push([
      'TOTAL MENSUAL',
      String(totalOrders),
      `${totalCash.toFixed(2)}€`,
      `${totalCard.toFixed(2)}€`,
      `${totalGiftCard.toFixed(2)}€`,
      `${totalTips.toFixed(2)}€`,
      `-${totalRefunds.toFixed(2)}€`,
      `-${totalDiscounts.toFixed(2)}€`,
      `${totalNet.toFixed(2)}€`
    ]);

    const totalRowIndex = tableBody.length - 1;

    doc.autoTable({
      startY: 80,
      head: [headers],
      body: tableBody,
      margin: { left: margin, right: margin },
      styles: {
        fontSize: 8,
        cellPadding: 2.5,
        lineColor: [226, 232, 240],
        lineWidth: 0.1
      },
      headStyles: {
        fillColor: [30, 41, 59],
        textColor: [248, 250, 252],
        fontStyle: 'bold',
        fontSize: 7.5
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252]
      },
      columnStyles: {
        0: { cellWidth: 22 },
        1: { halign: 'right', cellWidth: 17 },
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right' },
        7: { halign: 'right' },
        8: { halign: 'right', cellWidth: 22 }
      },
      didParseCell: (data) => {
        if (data.section === 'body' && data.row.index === totalRowIndex) {
          data.cell.styles.fontStyle = 'bold';
          data.cell.styles.fillColor = [241, 245, 249];
          if (data.column.index === 8) {
            data.cell.styles.textColor = totalNet >= 0 ? [5, 150, 105] : [220, 38, 38];
          } else {
            data.cell.styles.textColor = [15, 23, 42];
          }
        }
      }
    });

    const finalY = doc.lastAutoTable.finalY + 8;
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(margin, finalY, pageW - margin, finalY);
    doc.setFontSize(7);
    doc.setTextColor(148, 163, 184);
    doc.text('Esencia TPV — Sistema de Gestión de Ventas', margin, finalY + 5);
    doc.text('Generado en formato PDF', pageW - margin, finalY + 5, { align: 'right' });

    doc.save(filename);
    showToast('Informe Mensual PDF descargado.', 'success');
  } catch (err) {
    console.error('Error generando PDF mensual:', err);
    showToast('Error al generar el PDF: ' + err.message, 'error');
  }
}

function downloadReportPDF(title, headers, rows, legal, filename) {
  // Use jsPDF directly (programmatic PDF, no html2canvas/DOM capture that could be blank)
  try {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait' });

    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const margin = 15;
    const dateNow = new Date();
    const dateString = dateNow.toLocaleString('es-ES');

    // ── Header background band ─────────────────────────────────────────────
    doc.setFillColor(15, 23, 42);           // #0f172a
    doc.rect(0, 0, pageW, 38, 'F');

    // ── Business name (top-left) ──────────────────────────────────────────
    doc.setTextColor(255, 255, 255);
    doc.setFontSize(16);
    doc.setFont('helvetica', 'bold');
    doc.text(legal.businessName || 'Datos fiscales no disponibles', margin, 13);

    // ── Report title (top-left, below business name) ──────────────────────
    doc.setFontSize(10);
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(148, 163, 184);        // slate-400
    doc.text(title, margin, 20);
    doc.text(`Generado el ${dateString}`, margin, 26);

    // ── Legal info (top-right) ────────────────────────────────────────────
    const rightX = pageW - margin;
    doc.setFontSize(8);
    doc.setTextColor(200, 210, 220);
    doc.text(legal.companyName || legal.businessName || 'Datos fiscales no disponibles', rightX, 12, { align: 'right' });
    doc.text(`NIF: ${legal.nif || 'No disponible'}`, rightX, 17, { align: 'right' });
    doc.text(legal.address || 'Direccion no disponible', rightX, 22, { align: 'right' });

    // ── Format helper ─────────────────────────────────────────────────────
    const fmtCurrency = (v) =>
      new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }).format(Number(v) || 0);
    const fmtInt = (v) => new Intl.NumberFormat('es-ES').format(Number(v) || 0);

    // ── Build autoTable body + totals row ─────────────────────────────────
    let totalCount = 0, totalBase = 0, totalTax = 0, totalCash = 0, totalCard = 0, totalRevenue = 0;
    const tableBody = rows.map((row, idx) => {
      totalCount   += Number(row[1] || 0);
      totalBase    += Number(row[2] || 0);
      totalTax     += Number(row[3] || 0);
      totalCash    += Number(row[4] || 0);
      totalCard    += Number(row[5] || 0);
      totalRevenue += Number(row[6] || 0);
      return [
        row[0],
        fmtInt(row[1]),
        fmtCurrency(row[2]),
        fmtCurrency(row[3]),
        fmtCurrency(row[4]),
        fmtCurrency(row[5]),
        fmtCurrency(row[6])
      ];
    });

    // Totals row appended as last body row (styled differently via didParseCell)
    tableBody.push([
      'TOTALES',
      fmtInt(totalCount),
      fmtCurrency(totalBase),
      fmtCurrency(totalTax),
      fmtCurrency(totalCash),
      fmtCurrency(totalCard),
      fmtCurrency(totalRevenue)
    ]);

    const totalRowIndex = tableBody.length - 1;

    doc.autoTable({
      startY: 44,
      head: [headers],
      body: tableBody,
      margin: { left: margin, right: margin },
      styles: {
        fontSize: 8,
        cellPadding: 3,
        overflow: 'linebreak',
        lineColor: [226, 232, 240],
        lineWidth: 0.1
      },
      headStyles: {
        fillColor: [30, 41, 59],       // slate-800
        textColor: [248, 250, 252],    // slate-50
        fontStyle: 'bold',
        fontSize: 7.5
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252]     // slate-50
      },
      columnStyles: {
        0: { cellWidth: 28 },
        1: { halign: 'right', cellWidth: 16 },
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
        6: { halign: 'right', textColor: [5, 150, 105] }  // emerald-600
      },
      didParseCell: (data) => {
        // Style the TOTALES row
        if (data.section === 'body' && data.row.index === totalRowIndex) {
          data.cell.styles.fontStyle = 'bold';
          data.cell.styles.fillColor = [241, 245, 249];  // slate-100
          if (data.column.index === 6) {
            data.cell.styles.textColor = [5, 150, 105];  // emerald-600
          } else {
            data.cell.styles.textColor = [15, 23, 42];   // slate-900
          }
        }
      }
    });

    // ── Footer ────────────────────────────────────────────────────────────
    const finalY = doc.lastAutoTable.finalY + 8;
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(margin, finalY, pageW - margin, finalY);
    doc.setFontSize(7);
    doc.setTextColor(148, 163, 184);
    doc.text('Esencia TPV — Sistema de Gestión de Ventas', margin, finalY + 5);
    doc.text('Generado en formato PDF', pageW - margin, finalY + 5, { align: 'right' });

    doc.save(filename);
    showToast('Informe PDF descargado correctamente.', 'success');
  } catch (err) {
    console.error('Error generando PDF:', err);
    showToast('Error al generar el PDF: ' + err.message, 'error');
  }
}

// Event bindings
function setupEventListeners(container) {
  bindOfflineControls(container);
  if (store.state.settingsPath?.[0] === 'menu-manager') {
    initMenuManager(() => store.notify(), showToast);
  }
  bindMenuManager(container, path => store.navigateSettings(path));

  const staffSessionBtn = container.querySelector('#staff-session-btn');
  if (staffSessionBtn) {
    staffSessionBtn.addEventListener('click', () => {
      showConfirm(
        'Cerrar sesion',
        '¿Quieres salir de esta cuenta de personal?',
        async () => { if (clubEnabled) { try { if (clubPinEnabled) void clubLogout().catch(() => {}); else await clubLogout(); } catch (_) {} } await store.signOut(); }
      );
    });
  }

  // Bottom Nav tabs
  container.querySelectorAll('.bottom-nav [data-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      if (tab) {
        if (tab === 'ajustes' && !store.canAccessSettings()) {
          showToast('Tu usuario no tiene acceso a Ajustes.', 'warning');
          return;
        }
        isDrawerOpen = false; // Reset drawer on tab switch
        cashClosureEditLocked = false;
        cashClosureDraft = null;
        store.state.settingsPath = []; // Always go to root of that section
        if (tab === 'inicio') {
          store.state.selectedTableId = null;
        }
        store.setActiveTab(tab);
      }
    });
  });

  container.querySelectorAll('[data-table-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      const tableId = parseInt(btn.dataset.tableId, 10);
      if (!Number.isNaN(tableId)) {
        isDrawerOpen = false;
        
        const currentTableId = store.state.selectedTableId;
        const activeItems = store.getActiveItems();
        const hasActiveItems = activeItems.length > 0;
        const table = store.state.tables.find(t => t.id === tableId);
        const isOccupied = table && table.items.length > 0;

        if (!isOccupied) {
          store.selectTable(null);
          return;
        }

        if (currentTableId === null && hasActiveItems) {
          showToast('La venta directa sigue activa. Usa Guardar Comanda para asignarla a una mesa.', 'warning');
          return;
        }
        
        if (hasActiveItems && tableId !== currentTableId) {
          if (isOccupied) {
            showConfirm(
              'Combinar Mesa y Comanda',
              `La ${table.name} ya tiene una comanda activa.\n¿Deseas combinar tu comanda actual con la cuenta de la mesa?`,
              () => {
                if (store.assignActiveOrderToTable(tableId) === false) { showToast('Las cuentas tienen clientes identificados distintos. Revisa la asignación antes de combinarlas.', 'warning'); return; }
                showToast(`Comanda combinada con la ${table.name}.`, 'success');
              }
            );
          } else {
            // Target table is empty
            if (currentTableId === null) {
              // Direct sale to empty table: move items automatically
              if (store.assignActiveOrderToTable(tableId) === false) { showToast('Las cuentas tienen clientes identificados distintos. Revisa la asignación antes de combinarlas.', 'warning'); return; }
              showToast(`Comanda asignada a la ${table.name}.`, 'success');
            } else {
              // Switch tables normally (leave items on the current table)
              store.selectTable(tableId);
            }
          }
        } else {
          // Normal selection when cart is empty or same table clicked
          store.selectTable(tableId);
        }
      }
    });
  });

  container.querySelector('#gift-register-open')?.addEventListener('click', () => {
    const profile = store.state.auth.profile;
    if (profile?.role !== 'admin') return;
    const allowed = () => store.state.auth.profile?.id === profile.id && store.state.auth.profile?.role === 'admin';
    const dialog = showGiftRegister(async input => {
      await clubPinBridge?.ready();
      if (!allowed()) throw Error('Vuelve a entrar con tu PIN de administrador.');
      if (input.action === 'send_from_register') return callGiftMail(profile.id, input);
      const result = await callPosGiftCard(profile.id, input);
      if (input.action === 'top_up') store.recordGiftCardIssue(result.payment);
      return result;
    });
    const unsubscribe = store.subscribe(() => { if (!allowed()) dialog.close(); });
    dialog.addEventListener('close', unsubscribe, {once:true});
  });
  container.querySelectorAll('[data-gift-order]').forEach(button => {
    button.onclick = () => openIssuedCards(button.dataset.giftOrder);
  });
  container.querySelectorAll('[data-transaction-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      showTransactionDetailModal(btn.dataset.transactionId);
    });
  });

  const txFilterToggle = container.querySelector('#tx-filter-toggle-btn');
  if (txFilterToggle) {
    txFilterToggle.addEventListener('click', () => {
      transactionsFiltersOpen = !transactionsFiltersOpen;
      render(store.state);
    });
  }

  container.querySelectorAll('[data-tx-payment-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      transactionsPaymentFilter = btn.dataset.txPaymentFilter || 'all';
      transactionsFiltersOpen = true;
      render(store.state);
    });
  });

  const txDateInput = container.querySelector('#tx-date-input');
  if (txDateInput) {
    txDateInput.addEventListener('change', () => {
      const date = txDateInput.value || getTransactionDayKey({ createdAt: new Date().toISOString() });
      void store.selectTransactionDate(date);
    });
  }

  const txDatePrev = container.querySelector('#tx-date-prev');
  if (txDatePrev) {
    txDatePrev.addEventListener('click', () => {
      const date = store.state.selectedTransactionDate || getTransactionDayKey({ createdAt: new Date().toISOString() });
      void store.selectTransactionDate(shiftIsoDateKey(date, -1));
    });
  }

  const txDateNext = container.querySelector('#tx-date-next');
  if (txDateNext) {
    txDateNext.addEventListener('click', () => {
      const today = getTransactionDayKey({ createdAt: new Date().toISOString() });
      const date = store.state.selectedTransactionDate || today;
      if (date < today) void store.selectTransactionDate(shiftIsoDateKey(date, 1));
    });
  }

  // TPV Subtabs switching
  container.querySelectorAll('[data-pos-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      const posTab = btn.dataset.posTab;
      if (posTab) store.setActivePosTab(posTab);
    });
  });

  // Edit shortcuts action (pencil button)
  const editBtn = container.querySelector('.pos-edit-btn');
  if (editBtn) {
    editBtn.addEventListener('click', () => {
      store.toggleEditingGrid();
    });
  }

  // Numeric Keypad digits
  container.querySelectorAll('.num-key').forEach(btn => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.val;
      if (keypadAmount === '0') {
        if (val !== '0' && val !== '00') {
          keypadAmount = val;
        }
      } else {
        if (keypadAmount.length < 6) { // Limit max amount
          keypadAmount += val;
        }
      }
      // Re-draw just the display for visual latency
      const display = container.querySelector('.keypad-display');
      if (display) {
        display.innerText = (parseInt(keypadAmount, 10) / 100).toFixed(2) + ' €';
      }
    });
  });

  // Keypad Clear
  const clearKey = container.querySelector('.clear-key');
  if (clearKey) {
    clearKey.addEventListener('click', () => {
      keypadAmount = '0';
      const display = container.querySelector('.keypad-display');
      if (display) {
        display.innerText = '0.00 €';
      }
    });
  }

  // Keypad Quick Sale submission
  const keypadAddBtn = container.querySelector('#keypad-add-btn');
  if (keypadAddBtn) {
    keypadAddBtn.addEventListener('click', () => {
      const cents = parseInt(keypadAmount, 10);
      if (cents > 0) {
        store.addItemToActiveTicket('espresso'); // fallback base
        // Custom override: let's inject custom item
        const activeItems = store.getActiveItems();
        const customPrice = cents / 100;
        
        // Add to active ticket
        if (store.state.selectedTableId !== null) {
          const tIdx = store.state.tables.findIndex(t => t.id === store.state.selectedTableId);
          if (tIdx > -1) {
            const table = store.state.tables[tIdx];
            const newItems = [...table.items];
            newItems.push({
              id: createUuid('quick-sale'),
              name: `Cargo Rápido (${customPrice.toFixed(2)}€)`,
              price: customPrice,
              qty: 1
            });
            store.state.tables[tIdx] = {
              ...table,
              items: newItems,
              status: table.status === 'available' ? 'occupied' : table.status
            };
          }
        } else {
          const newItems = [...store.state.directSaleTicket.items];
          newItems.push({
            id: createUuid('quick-sale'),
            name: `Cargo Rápido (${customPrice.toFixed(2)}€)`,
            price: customPrice,
            qty: 1
          });
          store.state.directSaleTicket.items = newItems;
        }

        keypadAmount = '0';
        store.notify(); // Re-trigger reactive sync
        showToast('Cargo rápido añadido al ticket!', 'success');
      }
    });
  }

  // Grid Category navigation
  container.querySelectorAll('.grid-card.category-card, .grid-card.subcategory-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (store.state.isEditingGrid) return;
      const target = card.dataset.target;
      if (target) {
        const newPath = [...store.state.gridPath, target];
        store.setGridPath(newPath);
      }
    });
  });

  // Grid Back button
  const gridBackBtn = container.querySelector('#grid-back-btn');
  if (gridBackBtn) {
    gridBackBtn.addEventListener('click', () => {
      if (store.state.isEditingGrid) return;
      store.goBackGrid();
    });
  }

  // Grid Article addition
  container.querySelectorAll('.grid-card.article-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (store.state.isEditingGrid) return;
      const itemId = card.dataset.itemId;
      if (itemId) addCatalogArticle(itemId);
    });
  });

  // Grid Customization overlays (Delete Shortcut & Add Shortcut)
  container.querySelectorAll('.shortcut-delete-badge').forEach(badge => {
    badge.addEventListener('click', (e) => {
      e.stopPropagation(); // prevent card click
      const slotIndex = parseInt(badge.dataset.deleteSlot, 10);
      const gridKey = badge.dataset.gridKey;
      showConfirm(
        'Quitar Atajo',
        '¿Seguro que deseas quitar este atajo de la cuadrícula?',
        () => {
          store.removeGridShortcut(gridKey, slotIndex);
        },
        null,
        true // isDanger
      );
    });
  });

  container.querySelectorAll('.editable-placeholder').forEach(placeholder => {
    placeholder.addEventListener('click', (e) => {
      e.stopPropagation();
      const slotIndex = parseInt(placeholder.dataset.addSlot, 10);
      const gridKey = placeholder.dataset.gridKey;
      showAddShortcutModal(gridKey, slotIndex);
    });
  });

  // Product Row List Addition
  container.querySelectorAll('.product-row-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const itemId = btn.dataset.itemId;
      if (itemId) addCatalogArticle(itemId, btn.querySelector('.product-row-name').innerText);
    });
  });

  // Search input typing
  const searchInput = container.querySelector('#prod-search-input');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      productSearchText = e.target.value;
      // Re-render sub-view without refreshing full layout to keep focus
      const scrollArea = container.querySelector('.products-scroll-area');
      if (scrollArea) {
        const filtered = store.state.menuItems.filter(item => 
          item.name.toLowerCase().includes(productSearchText.toLowerCase())
        ).sort((a,b) => a.name.localeCompare(b.name));
        
        scrollArea.innerHTML = filtered.map(item => `
          <button class="product-row-btn" data-item-id="${item.id}">
            <span class="product-row-name">${item.name}</span>
            <span class="product-row-price">${item.id === GIFT_ARTICLE_ID ? 'Importe libre' : item.price.toFixed(2) + '€'}</span>
          </button>
        `).join('') || '<p style="text-align:center; padding: 20px; color: var(--text-muted);">No se encontraron productos</p>';
        
        // Re-attach add listeners to new rows
        scrollArea.querySelectorAll('.product-row-btn').forEach(row => {
          row.addEventListener('click', () => {
            const itemId = row.dataset.itemId;
            if (itemId) addCatalogArticle(itemId, row.querySelector('.product-row-name').innerText);
          });
        });
      }
    });
  }

  // Floating pay trigger (Opens Drawer)
  const quickPayTrigger = container.querySelector('#quick-pay-trigger');
  if (quickPayTrigger) {
    quickPayTrigger.addEventListener('click', () => {
      isDrawerOpen = true;
      store.notify();
    });
  }

  // Close Drawer backdrop click
  const drawerBackdrop = container.querySelector('#drawer-backdrop');
  if (drawerBackdrop) {
    drawerBackdrop.addEventListener('click', (e) => {
      if (e.target.id === 'drawer-backdrop') {
        isDrawerOpen = false;
        store.notify();
      }
    });
  }

  // Close full-screen cart
  container.querySelectorAll('[data-remove-club-promotion]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await removeClubOffer(store,b.dataset.removeClubPromotion);}catch(e){showToast(e.message,'error');b.disabled=false;}});
  container.querySelectorAll('[data-club-identify]').forEach(b => b.onclick=()=>showClubTicketIdentity(store));
  const drawerClose = container.querySelector('#drawer-close-btn');
  if (drawerClose) {
    drawerClose.addEventListener('click', () => {
      isDrawerOpen = false;
      store.notify();
    });
  }

  // Drawer/Ticket item quantities
  container.querySelectorAll('.qty-minus-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ticketItemId = btn.dataset.ticketItemId;
      if (ticketItemId && store.updateItemQty(ticketItemId, -1) === false) showToast('Retira la promoción antes de modificar esta unidad.', 'warning');
    });
  });

  container.querySelectorAll('.qty-plus-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ticketItemId = btn.dataset.ticketItemId;
      if (ticketItemId && store.updateItemQty(ticketItemId, 1) === false) showToast('Retira la promoción antes de modificar esta unidad.', 'warning');
    });
  });

  container.querySelectorAll('.ticket-defer-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ticketItemId = btn.dataset.deferTicketItemId;
      if (ticketItemId) store.toggleTicketItemDeferred(ticketItemId);
    });
  });

  container.querySelectorAll('.ticket-note-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const ticketItemId = btn.dataset.noteTicketItemId;
      if (ticketItemId) showItemNoteModal(ticketItemId);
    });
  });

  container.querySelectorAll('.ticket-discount-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      showDiscountModal(btn.dataset.discountTicketItemId || '');
    });
  });

  // Ticket item click (edit modifiers)
  container.querySelectorAll('.ticket-item').forEach(row => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('.ticket-item-qty-actions')) return;
      if (e.target.closest('.ticket-defer-btn')) return;
      if (e.target.closest('.ticket-note-btn')) return;
      if (e.target.closest('.ticket-discount-btn')) return;
      const itemId = row.dataset.itemId;
      const ticketItemId = row.dataset.ticketItemId;
      if (itemHasModifiers(itemId) && ticketItemId) {
        showModifierSelectionModal(itemId, ticketItemId);
      }
    });
  });

  // Click on base price or total price to edit it
  container.querySelectorAll('.ticket-item-base-price, .ticket-item-total-price').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation(); // prevent triggering modifier selection modal!
      const row = el.closest('.ticket-item');
      if (row) {
        const ticketItemId = row.dataset.ticketItemId;
        const activeItems = store.getActiveItems();
        const item = activeItems.find(i => i.ticketItemId === ticketItemId);
        if (item) {
          showPriceEditModal(ticketItemId, item.price);
        }
      }
    });
  });

  // Drawer clear ticket
  const drawerClear = container.querySelector('#drawer-clear-btn');
  if (drawerClear) {
    drawerClear.addEventListener('click', () => {
      showConfirm(
        'Vaciar Pedido',
        '¿Seguro que deseas vaciar el pedido actual?',
        async () => {
          try {
            const clearResult = await (clubPinEnabled ? clearClubTicket(store, clubQueue, await clubActor()) : store.clearActiveTicket());
            showToast(clearResult?.review ? 'Pedido vaciado. Los puntos requieren revisión en Fidelidad.' : clearResult?.pointsQueued ? 'Pedido vaciado. Puntos guardados y cliente retirado.' : 'Pedido vaciado.', clearResult?.review ? 'warning' : 'success');
            isDrawerOpen = false;
          } catch (error) {
            console.error('[TPV] No se pudo confirmar el vaciado.', error);
            showToast(error?.message || 'No se pudo vaciar el pedido. Inténtalo de nuevo.', 'error');
          }
        },
        null,
        true // isDanger
      );
    });
  }

  // Drawer Print bill
  const drawerDiscount = container.querySelector('#drawer-discount-btn');
  if (drawerDiscount) {
    drawerDiscount.addEventListener('click', () => showDiscountModal());
  }

  const drawerPrint = container.querySelector('#drawer-print-btn');
  if (drawerPrint) {
    drawerPrint.addEventListener('click', () => {
      showToast('Imprimiendo pre-factura del ticket...', 'success');
      store.printBill();
      isDrawerOpen = false;
    });
  }

  // Drawer Payment direct modal
  const drawerPayBtn = container.querySelector('#drawer-pay-btn');
  if (drawerPayBtn) {
    drawerPayBtn.addEventListener('click', () => {
      showPaymentModal(store.getActiveTicketTotal());
    });
  }

  const drawerSaveOrder = container.querySelector('#drawer-save-order-btn');
  if (drawerSaveOrder) {
    drawerSaveOrder.addEventListener('click', () => {
      if (store.state.selectedTableId !== null) {
        store.saveActiveOrder();
        isDrawerOpen = false;
      } else {
        isDrawerOpen = false;
        showTableSelectionModal();
      }
    });
  }

  // Tablet Split ticket actions
  const splitClear = container.querySelector('#split-clear-btn');
  if (splitClear) {
    splitClear.addEventListener('click', () => {
      showConfirm(
        'Vaciar Pedido',
        '¿Seguro que deseas vaciar el pedido actual?',
        async () => {
          try {
            const clearResult = await (clubPinEnabled ? clearClubTicket(store, clubQueue, await clubActor()) : store.clearActiveTicket());
            showToast(clearResult?.review ? 'Pedido vaciado. Los puntos requieren revisión en Fidelidad.' : clearResult?.pointsQueued ? 'Pedido vaciado. Puntos guardados y cliente retirado.' : 'Pedido vaciado.', clearResult?.review ? 'warning' : 'success');
          } catch (error) {
            console.error('[TPV] No se pudo confirmar el vaciado.', error);
            showToast(error?.message || 'No se pudo vaciar el pedido. Inténtalo de nuevo.', 'error');
          }
        },
        null,
        true // isDanger
      );
    });
  }

  const splitDiscount = container.querySelector('#split-discount-btn');
  if (splitDiscount) {
    splitDiscount.addEventListener('click', () => showDiscountModal());
  }

  const splitPrint = container.querySelector('#split-print-btn');
  if (splitPrint) {
    splitPrint.addEventListener('click', () => {
      showToast('Imprimiendo pre-factura...', 'success');
      store.printBill();
    });
  }

  // Tablet Payment direct modal
  const splitPayBtn = container.querySelector('#split-pay-btn');
  if (splitPayBtn) {
    splitPayBtn.addEventListener('click', () => {
      showPaymentModal(store.getActiveTicketTotal());
    });
  }

  const splitSaveOrder = container.querySelector('#split-save-order-btn');
  if (splitSaveOrder) {
    splitSaveOrder.addEventListener('click', () => {
      if (store.state.selectedTableId !== null) {
        store.saveActiveOrder();
      } else {
        showTableSelectionModal();
      }
    });
  }

  // Reassign table action
  container.querySelectorAll('.ticket-reassign-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      showReassignTableModal();
    });
  });

  // Settings active table selection
  const settingTableSelect = container.querySelector('#settings-table-select');
  if (settingTableSelect) {
    settingTableSelect.addEventListener('change', (e) => {
      const val = e.target.value;
      const currentTableId = store.state.selectedTableId;
      if (val === 'direct') {
        store.selectTable(null);
      } else {
        const tableId = parseInt(val, 10);
        const activeItems = store.getActiveItems();
        const hasActiveItems = activeItems.length > 0;
        
        if (hasActiveItems && tableId !== currentTableId) {
          const table = store.state.tables.find(t => t.id === tableId);
          const isOccupied = table && table.items.length > 0;
          
          if (isOccupied) {
            showConfirm(
              'Combinar Mesa y Comanda',
              `La ${table.name} ya tiene una comanda activa.\n¿Deseas combinar tu comanda actual con la cuenta de la mesa?`,
              () => {
                if (store.assignActiveOrderToTable(tableId) === false) { showToast('Las cuentas tienen clientes identificados distintos. Revisa la asignación antes de combinarlas.', 'warning'); return; }
                showToast(`Comanda combinada con la ${table.name}.`, 'success');
              },
              () => {
                settingTableSelect.value = currentTableId === null ? 'direct' : currentTableId;
              }
            );
          } else {
            // Target table is empty
            if (currentTableId === null) {
              // Direct sale to empty table: move items automatically
              if (store.assignActiveOrderToTable(tableId) === false) { showToast('Las cuentas tienen clientes identificados distintos. Revisa la asignación antes de combinarlas.', 'warning'); return; }
              showToast(`Comanda asignada a la ${table.name}.`, 'success');
            } else {
              // Switch tables normally (leave items on the current table)
              store.selectTable(tableId);
            }
          }
        } else {
          // Normal selection when cart is empty or same table clicked
          store.selectTable(tableId);
        }
      }
    });
  }

  // Settings Theme button group listeners
  container.querySelectorAll('.theme-btn-opt').forEach(btn => {
    btn.addEventListener('click', () => {
      const selectedTheme = btn.dataset.theme;
      store.setTheme(selectedTheme);
    });
  });

  // Settings TPV Data Reset
  const settingsReset = container.querySelector('#settings-reset-btn');
  if (settingsReset) {
    settingsReset.addEventListener('click', () => {
      if (!store.canResetTerminal()) {
        showToast('Solo el administrador puede restablecer el terminal.', 'error');
        return;
      }
      showConfirm(
        '¡Restablecer de Fábrica!',
        '¿CUIDADO!\n¿Deseas restablecer de fábrica todo el TPV?\nSe borrará el historial de ventas y los tickets de las mesas.',
        () => {
          store.state.transactions = [];
          store.state.tables.forEach(t => {
            t.status = 'available';
            t.items = [];
            t.loyaltyAwarded = undefined;
          });
          store.state.directSaleTicket = { items: [] };
          store.selectTable(null);
          store.navigateSettings([]); // reset settings view too
          showToast('TPV Restablecido.', 'success');
        },
        null,
        true // isDanger
      );
    });
  }

  // Settings Tree drill-down navigation
  const toArticulosBtn = container.querySelector('#settings-to-articulos');
  if (toArticulosBtn) {
    toArticulosBtn.addEventListener('click', () => {
      store.navigateSettings(['articulos']);
    });
  }

  const toLegalBtn = container.querySelector('#settings-to-legal');
  if (toLegalBtn) {
    toLegalBtn.addEventListener('click', () => {
      store.navigateSettings(['legal']);
    });
  }

  const legalForm = container.querySelector('#settings-legal-form');
  if (legalForm) {
    legalForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const businessName = (container.querySelector('#legal-business-name')?.value || '').trim();
      const companyName = (container.querySelector('#legal-company-name')?.value || '').trim();
      const nif = (container.querySelector('#legal-nif')?.value || '').trim();
      const address = (container.querySelector('#legal-address')?.value || '').trim();
      const taxName = (container.querySelector('#legal-tax-name')?.value || '').trim();
      const taxRate = parseFloat(container.querySelector('#legal-tax-rate')?.value || '0');

      if (!businessName || !companyName || !nif || !address || !taxName || isNaN(taxRate)) {
        showToast('Por favor, rellena todos los campos correctamente.', 'error');
        return;
      }

      const saved = store.updateLegalSettings({
        businessName,
        companyName,
        nif,
        address,
        taxName,
        taxRate
      });

      if (!saved) {
        showToast('Solo el administrador puede modificar los datos fiscales.', 'error');
        return;
      }

      store.navigateSettings([]);
      showToast('Datos fiscales guardados y sincronizados.', 'success');
    });
  }

  const toInformesBtn = container.querySelector('#settings-to-informes');
  if (toInformesBtn) {
    toInformesBtn.addEventListener('click', () => {
      store.navigateSettings(['informes']);
    });
  }

  const toCierreBtn = container.querySelector('#settings-to-cierre');
  if (toCierreBtn) {
    toCierreBtn.addEventListener('click', async () => {
      cashClosureEditLocked = false;
      cashClosureDraft = null;
      toCierreBtn.disabled = true;
      const month = store.state.selectedReportMonth || getTransactionDayKey({ createdAt: new Date().toISOString() }).slice(0, 7);
      const loaded = await store.loadSalesForMonth(month, { notify: false, requireGiftIssues: true });
      if (!loaded) {
        toCierreBtn.disabled = false;
        showToast('No se pudieron cargar las ventas y tarjetas del mes. Revisa la conexión y la sesión de caja.', 'error');
        return;
      }
      store.navigateSettings(['cierre']);
    });
  }

  const toMenuManagerBtn = container.querySelector('#settings-to-menu-manager');
  if (toMenuManagerBtn) {
    toMenuManagerBtn.addEventListener('click', () => {
      store.navigateSettings(['menu-manager']);
    });
  }

  const openAccountingBtn = container.querySelector('#settings-open-accounting');
  if (openAccountingBtn) {
    openAccountingBtn.addEventListener('click', async () => {
      const adminPin = window.prompt('Confirma el PIN de administrador para vincular Contabilidad:');
      if (!adminPin) return;
      openAccountingBtn.disabled = true;
      try {
        const { data: pairingCode, error } = await supabase.rpc('accounting_create_pairing_code', {
          p_admin_pin: adminPin
        });
        if (error) throw error;
        const target = new URL('accounting.html', document.baseURI);
        target.searchParams.set('pair', pairingCode);
        window.open(target.toString(), '_blank', 'noopener');
        showToast('Código de Contabilidad creado. Caduca en 10 minutos.', 'success');
      } catch (error) {
        const migrationMissing = ['PGRST202', '42883'].includes(error?.code);
        showToast(
          migrationMissing
            ? 'Activa primero sql/accounting_app_migration.sql en Supabase.'
            : (error?.message || 'No se pudo abrir Contabilidad.'),
          'error'
        );
      } finally {
        openAccountingBtn.disabled = false;
      }
    });
  }

  const pendingClosureBtn = container.querySelector('[data-open-cash-closure-date]');
  if (pendingClosureBtn) {
    pendingClosureBtn.addEventListener('click', async () => {
      cashClosureEditLocked = false;
      cashClosureDraft = null;
      const date = pendingClosureBtn.dataset.openCashClosureDate || new Date().toISOString().slice(0, 10);
      pendingClosureBtn.disabled = true;
      const loaded = await store.loadSalesForMonth(date.slice(0, 7), { notify: false });
      if (!loaded) {
        pendingClosureBtn.disabled = false;
        showToast('No se pudieron cargar las ventas pendientes de cierre.', 'error');
        return;
      }
      store.state.selectedReportDate = date;
      store.state.selectedReportMonth = date.slice(0, 7);
      store.state.activeTab = 'ajustes';
      store.state.settingsPath = ['cierre'];
      store.notify();
    });
  }

  const toFidelidadBtn = container.querySelector('#settings-to-fidelidad');
  container.querySelector('#settings-invoice-customers')?.addEventListener('click', () => openInvoiceDirectory(invoiceAccess()));
  container.querySelector('#settings-gift-mail')?.addEventListener('click', async () => {
    const staffId = store.state.auth.profile?.id;
    await clubPinBridge?.ready();
    configureGiftMail(input => callGiftMail(staffId, input));
  });

  container.querySelector('#club-courtesy')?.addEventListener('click', showClubCourtesy);
  container.querySelector('#club-open-team')?.addEventListener('click', showClubPanel);
  if (toFidelidadBtn) {
    toFidelidadBtn.addEventListener('click', () => {
      store.navigateSettings(['fidelidad']);
      if (!clubEnabled && isLoyaltyConfigured) {
        refreshLoyaltyAdminCurrentTab({ keepSelection: false });
      }
    });
  }

  container.querySelectorAll('[data-loyalty-admin-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      loyaltyAdminTab = btn.dataset.loyaltyAdminTab || 'resumen';
      refreshLoyaltyAdminCurrentTab({ keepSelection: true });
    });
  });

  const loyaltyAdminSearchInput = container.querySelector('#loyalty-admin-search-input');
  if (loyaltyAdminSearchInput) {
    loyaltyAdminSearchInput.addEventListener('input', (e) => {
      loyaltyAdminQuery = e.target.value;
    });
    loyaltyAdminSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        loadLoyaltyAdminCustomers({ keepSelection: false });
      }
    });
  }

  const loyaltyAdminSearchBtn = container.querySelector('#loyalty-admin-search-btn');
  if (loyaltyAdminSearchBtn) {
    loyaltyAdminSearchBtn.addEventListener('click', () => {
      loadLoyaltyAdminCustomers({ keepSelection: false });
    });
  }

  const loyaltyAdminRefreshBtn = container.querySelector('#loyalty-admin-refresh-btn');
  if (loyaltyAdminRefreshBtn) {
    loyaltyAdminRefreshBtn.addEventListener('click', () => {
      refreshLoyaltyAdminCurrentTab({ keepSelection: true });
    });
  }

  const loyaltyAdminCreateBtn = container.querySelector('#loyalty-admin-create-btn');
  if (loyaltyAdminCreateBtn) {
    loyaltyAdminCreateBtn.addEventListener('click', () => {
      showCreateLoyaltyCustomerModal();
    });
  }

  const loyaltyAdminEditCustomerBtn = container.querySelector('#loyalty-admin-edit-customer-btn');
  if (loyaltyAdminEditCustomerBtn) {
    loyaltyAdminEditCustomerBtn.addEventListener('click', () => {
      showEditLoyaltyCustomerModal(loyaltyAdminSelectedCustomer);
    });
  }

  const loyaltyAdminCreatePromoBtn = container.querySelector('#loyalty-admin-create-promo-btn');
  if (loyaltyAdminCreatePromoBtn) {
    loyaltyAdminCreatePromoBtn.addEventListener('click', () => {
      showLoyaltyPromoModal();
    });
  }

  container.querySelectorAll('[data-loyalty-customer-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      selectLoyaltyAdminCustomer(btn.dataset.loyaltyCustomerId);
    });
  });

  container.querySelectorAll('[data-loyalty-promo-edit-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      const promo = loyaltyAdminPromos.find(item => String(item.id) === String(btn.dataset.loyaltyPromoEditId));
      showLoyaltyPromoModal(promo);
    });
  });

  container.querySelectorAll('[data-loyalty-promo-toggle-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await setLoyaltyPromoActive(btn.dataset.loyaltyPromoToggleId, btn.dataset.nextActive === 'true');
        await loadLoyaltyAdminPromos();
        showToast('Promo actualizada.', 'success');
      } catch (error) {
        console.error('[Fidelidad] Error actualizando promo', error);
        showToast(error.message || 'No se pudo actualizar la promo.', 'error');
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll('[data-loyalty-voucher-use-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await updateLoyaltyVoucherStatus(btn.dataset.loyaltyVoucherUseId, 'used');
        await loadLoyaltyAdminVouchers();
        showToast('Canje marcado como usado.', 'success');
      } catch (error) {
        console.error('[Fidelidad] Error usando canje', error);
        showToast(error.message || 'No se pudo actualizar el canje.', 'error');
        btn.disabled = false;
      }
    });
  });

  container.querySelectorAll('[data-loyalty-voucher-cancel-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('¿Cancelar este canje y devolver los puntos al cliente?')) return;
      btn.disabled = true;
      try {
        await updateLoyaltyVoucherStatus(btn.dataset.loyaltyVoucherCancelId, 'cancelled');
        await loadLoyaltyAdminVouchers();
        showToast('Canje cancelado y puntos devueltos.', 'success');
      } catch (error) {
        console.error('[Fidelidad] Error cancelando canje', error);
        showToast(error.message || 'No se pudo cancelar el canje.', 'error');
        btn.disabled = false;
      }
    });
  });

  const closureExportMonthInput = container.querySelector('#cash-closure-export-month-input');
  if (closureExportMonthInput) {
    closureExportMonthInput.addEventListener('change', async (e) => {
      store.state.selectedReportMonth = e.target.value || new Date().toISOString().slice(0, 7);
      await store.loadSalesForMonth(store.state.selectedReportMonth, {
        notify: true,
        showLoading: true,
        source: 'sales-range'
      });
    });
  }

  const closureExportBtn = container.querySelector('#cash-closure-export-btn');
  if (closureExportBtn) {
    closureExportBtn.addEventListener('click', () => {
      const selectedMonth = store.state.selectedReportMonth || new Date().toISOString().slice(0, 7);
      const closures = store.state.cashClosures.filter(item => String(item.businessDate || '').startsWith(selectedMonth));
      if (!closures.length) {
        showToast('No hay cierres guardados en ese mes para exportar.', 'warning');
        return;
      }
      downloadCashClosuresExcel(selectedMonth, closures, store.state.legal);
    });
  }

  const closureDateInput = container.querySelector('#cash-closure-date-input');
  if (closureDateInput) {
    closureDateInput.addEventListener('change', async (e) => {
      cashClosureEditLocked = false;
      cashClosureDraft = null;
      store.state.selectedReportDate = e.target.value || new Date().toISOString().slice(0, 10);
      store.state.selectedReportMonth = store.state.selectedReportDate.slice(0, 7);
      await store.loadSalesForDate(store.state.selectedReportDate, {
        notify: true,
        showLoading: true,
        source: 'sales-range'
      });
    });
  }

  const cashClosureForm = container.querySelector('#cash-closure-form');
  if (cashClosureForm) {
    const saveCashClosureDraft = () => {
      cashClosureDraft = {
        businessDate: container.querySelector('#cash-closure-date-input')?.value ||
          store.state.selectedReportDate ||
          new Date().toISOString().slice(0, 10),
        openingCash: container.querySelector('#closure-opening-cash')?.value ?? '',
        countedCash: container.querySelector('#closure-counted-cash')?.value ?? '',
        bbvaTotal: container.querySelector('#closure-bbva-total')?.value ?? '',
        notes: container.querySelector('#closure-notes')?.value ?? ''
      };
    };

    cashClosureForm.addEventListener('focusin', () => {
      cashClosureEditLocked = true;
      saveCashClosureDraft();
    });
    cashClosureForm.addEventListener('input', () => {
      cashClosureEditLocked = true;
      saveCashClosureDraft();
    });

    const calcClosure = () => {
      const preview = container.querySelector('#closure-live-preview');
      if (!preview) return;
      const expectedCash = parseFloat(preview.dataset.expectedCash || '0');
      const cashPayments = parseFloat(preview.dataset.cashPayments || '0');
      const totalTips = parseFloat(preview.dataset.totalTips || '0');
      const expectedCard = parseFloat(preview.dataset.expectedCard || '0');
      const squareOnline = parseFloat(preview.dataset.squareOnline || '0');
      const openingCash = parseFloat(container.querySelector('#closure-opening-cash')?.value || '0');
      const countedCash = parseFloat(container.querySelector('#closure-counted-cash')?.value || '0');
      const bbvaTotal = parseFloat(container.querySelector('#closure-bbva-total')?.value || '0');
      const expectedDrawer = openingCash + expectedCash;
      const cashDifference = countedCash - expectedDrawer;
      const cardDifference = bbvaTotal - expectedCard;
      const cashColor = Math.abs(cashDifference) > 0.009 ? 'var(--danger)' : 'var(--secondary)';
      const cardColor = Math.abs(cardDifference) > 0.009 ? 'var(--danger)' : 'var(--secondary)';
      preview.innerHTML = `
        <div style="display:grid; gap:6px;">
          <span>Cajón esperado: <strong>${expectedDrawer.toFixed(2)}€</strong> = fondo ${openingCash.toFixed(2)}€ + ventas efectivo ${cashPayments.toFixed(2)}€ - propinas retiradas ${totalTips.toFixed(2)}€</span>
          <span>Diferencia efectivo: <strong style="color:${cashColor};">${cashDifference.toFixed(2)}€</strong></span>
          <span>Diferencia BBVA: <strong style="color:${cardColor};">${cardDifference.toFixed(2)}€</strong></span>
          ${squareOnline > 0 ? `<span>Square online tarjetas regalo: <strong>${squareOnline.toFixed(2)}€</strong> aparte del cajon y del BBVA.</span>` : ''}
        </div>
      `;
    };

    const calcBtn = container.querySelector('#closure-calc-btn');
    if (calcBtn) {
      calcBtn.addEventListener('click', calcClosure);
    }

    ['#closure-opening-cash', '#closure-counted-cash', '#closure-bbva-total'].forEach(selector => {
      const input = container.querySelector(selector);
      if (input) input.addEventListener('input', calcClosure);
    });

    cashClosureForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (document.querySelector('#confirm-dialog-modal')) return;

      const businessDate = container.querySelector('#cash-closure-date-input')?.value || new Date().toISOString().slice(0, 10);
      const closureData = {
        businessDate,
        openingCash: parseFloat(container.querySelector('#closure-opening-cash')?.value || '0'),
        countedCash: parseFloat(container.querySelector('#closure-counted-cash')?.value || '0'),
        bbvaTotal: parseFloat(container.querySelector('#closure-bbva-total')?.value || '0'),
        notes: container.querySelector('#closure-notes')?.value || ''
      };
      const latestClosure = store.getLatestCashClosure(businessDate);
      const sinceTime = latestClosure?.closedAt ? new Date(latestClosure.closedAt).getTime() : 0;
      const summary = store.getCashClosureSummary(businessDate, { sinceTime });
      const shiftNumber = store.getNextCashClosureShiftNumber(businessDate);
      const submitBtn = cashClosureForm.querySelector('button[type="submit"]');
      const confirmationMessage = [
        `Se guardara el cierre del turno ${shiftNumber} del ${formatIsoDateEs(businessDate)}.`,
        '',
        `Ventas netas: ${summary.netTotal.toFixed(2)}€`,
        `Efectivo contado: ${closureData.countedCash.toFixed(2)}€`,
        `Cierre BBVA: ${closureData.bbvaTotal.toFixed(2)}€`,
        '',
        'Al confirmar se cerrara este turno y comenzara uno nuevo automaticamente.'
      ].join('\n');

      showConfirm(
        'Confirmar cierre de turno',
        confirmationMessage,
        async () => {
          if (submitBtn) submitBtn.disabled = true;
          cashClosureEditLocked = true;
          try {
            const saved = await store.saveCashClosure(closureData);
            if (!saved) {
              cashClosureEditLocked = true;
              if (submitBtn) submitBtn.disabled = false;
            } else {
              cashClosureDraft = null;
              cashClosureEditLocked = false;
              store.emitChange({ source: 'closure-saved' });
            }
            showToast(saved ? 'Cierre guardado. El nuevo turno empieza automaticamente.' : 'No se pudo guardar el cierre. Puede estar ya cerrado o faltar la migracion de Supabase.', saved ? 'success' : 'warning');
          } catch (error) {
            cashClosureEditLocked = true;
            if (submitBtn) submitBtn.disabled = false;
            console.error('[Cierre] No se pudo guardar el cierre.', error);
            showToast('No se pudo guardar el cierre.', 'error');
          }
        },
        () => {
          cashClosureEditLocked = true;
        },
        false,
        'Guardar cierre'
      );
    });
  }

  const toStaffBtn = container.querySelector('#settings-to-staff');
  if (toStaffBtn) {
    toStaffBtn.addEventListener('click', () => {
      store.navigateSettings(['staff']);
    });
  }

  const createStaffBtn = container.querySelector('#settings-create-staff-btn');
  if (createStaffBtn) {
    createStaffBtn.addEventListener('click', () => {
      store.navigateSettings(['staff', 'nuevo']);
    });
  }

  const rolePermissionsBtn = container.querySelector('#settings-to-role-permissions');
  if (rolePermissionsBtn) {
    rolePermissionsBtn.addEventListener('click', () => {
      store.navigateSettings(['staff', 'permisos']);
    });
  }

  container.querySelectorAll('.role-permission-input').forEach(input => {
    input.addEventListener('change', () => {
      const role = input.dataset.role;
      const permission = input.dataset.permission;
      const current = store.state.rolePermissions?.[role] || {};
      const saved = store.updateRolePermissions(role, {
        ...current,
        [permission]: input.checked
      });
      showToast(saved ? 'Permisos actualizados.' : 'No tienes permiso para cambiar permisos.', saved ? 'success' : 'error');
    });
  });

  container.querySelectorAll('[data-edit-staff-id]').forEach(btn => {
    btn.addEventListener('click', () => {
      store.navigateSettings(['staff', btn.dataset.editStaffId]);
    });
  });

  const staffForm = container.querySelector('#settings-staff-form');
  if (staffForm) {
    staffForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = staffForm.dataset.staffId || undefined;
      const displayName = (container.querySelector('#staff-display-name')?.value || '').trim();
      const role = container.querySelector('#staff-role')?.value || 'staff';
      const pinCode = (container.querySelector('#staff-pin-code')?.value || '').trim();
      const active = container.querySelector('#staff-active')?.checked !== false;

      if (!displayName || !/^\d{4,8}$/.test(pinCode)) {
        showToast('El nombre es obligatorio y el PIN debe tener entre 4 y 8 digitos.', 'error');
        return;
      }

      const pinExists = store.state.staffProfiles.some(profile => profile.id !== id && profile.pin_code === pinCode);
      if (pinExists) {
        showToast('Ese PIN ya lo usa otro empleado.', 'error');
        return;
      }

      const saved = await store.saveStaffProfile({ id, displayName, role, pinCode, active });
      if (saved) {
        store.navigateSettings(['staff']);
        showToast('Empleado guardado.', 'success');
      } else {
        showToast('No tienes permiso para gestionar personal.', 'error');
      }
    });
  }

  const deleteStaffBtn = container.querySelector('#settings-delete-staff-btn');
  if (deleteStaffBtn) {
    deleteStaffBtn.addEventListener('click', () => {
      const id = container.querySelector('#settings-staff-form')?.dataset.staffId;
      if (!id) return;
      showConfirm(
        'Eliminar empleado',
        'Este PIN dejara de funcionar. ¿Quieres continuar?',
        async () => {
          const deleted = await store.deleteStaffProfile(id);
          if (deleted) {
            store.navigateSettings(['staff']);
            showToast('Empleado eliminado.', 'success');
          } else {
            showToast('No puedes eliminar tu propio usuario activo.', 'error');
          }
        },
        null,
        true
      );
    });
  }

  const toDiarioBtn = container.querySelector('#settings-to-informes-diario');
  if (toDiarioBtn) {
    toDiarioBtn.addEventListener('click', async () => {
      toDiarioBtn.disabled = true;
      const date = store.state.selectedReportDate || getTransactionDayKey({ createdAt: new Date().toISOString() });
      const loaded = await store.loadSalesForDate(date, { notify: false });
      if (!loaded) {
        toDiarioBtn.disabled = false;
        showToast('No se pudieron cargar las ventas del dia.', 'error');
        return;
      }
      store.navigateSettings(['informes', 'diario']);
    });
  }

  const toMensualBtn = container.querySelector('#settings-to-informes-mensual');
  if (toMensualBtn) {
    toMensualBtn.addEventListener('click', async () => {
      toMensualBtn.disabled = true;
      const month = store.state.selectedReportMonth || getTransactionDayKey({ createdAt: new Date().toISOString() }).slice(0, 7);
      const loaded = await store.loadSalesForMonth(month, { notify: false });
      if (!loaded) {
        toMensualBtn.disabled = false;
        showToast('No se pudieron cargar las ventas del mes.', 'error');
        return;
      }
      store.navigateSettings(['informes', 'mensual']);
    });
  }

  // Date picker events
  const dateInput = container.querySelector('#report-date-input');
  if (dateInput) {
    dateInput.addEventListener('change', async (e) => {
      store.state.selectedReportDate = e.target.value;
      await store.loadSalesForDate(store.state.selectedReportDate, {
        notify: true,
        showLoading: true,
        source: 'sales-range'
      });
    });
  }

  const datePrev = container.querySelector('#report-date-prev');
  if (datePrev) {
    datePrev.addEventListener('click', async () => {
      const parts = store.state.selectedReportDate.split('-');
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10) - 1;
      const d = parseInt(parts[2], 10);
      const dateObj = new Date(y, m, d);
      dateObj.setDate(dateObj.getDate() - 1);
      
      const resY = dateObj.getFullYear();
      const resM = String(dateObj.getMonth() + 1).padStart(2, '0');
      const resD = String(dateObj.getDate()).padStart(2, '0');
      
      store.state.selectedReportDate = `${resY}-${resM}-${resD}`;
      await store.loadSalesForDate(store.state.selectedReportDate, {
        notify: true,
        showLoading: true,
        source: 'sales-range'
      });
    });
  }

  const dateNext = container.querySelector('#report-date-next');
  if (dateNext) {
    dateNext.addEventListener('click', async () => {
      const parts = store.state.selectedReportDate.split('-');
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10) - 1;
      const d = parseInt(parts[2], 10);
      const dateObj = new Date(y, m, d);
      dateObj.setDate(dateObj.getDate() + 1);
      
      const resY = dateObj.getFullYear();
      const resM = String(dateObj.getMonth() + 1).padStart(2, '0');
      const resD = String(dateObj.getDate()).padStart(2, '0');
      
      store.state.selectedReportDate = `${resY}-${resM}-${resD}`;
      await store.loadSalesForDate(store.state.selectedReportDate, {
        notify: true,
        showLoading: true,
        source: 'sales-range'
      });
    });
  }

  // Month picker events
  const monthInput = container.querySelector('#report-month-input');
  if (monthInput) {
    monthInput.addEventListener('change', async (e) => {
      store.state.selectedReportMonth = e.target.value;
      await store.loadSalesForMonth(store.state.selectedReportMonth, {
        notify: true,
        showLoading: true,
        source: 'sales-range'
      });
    });
  }

  const monthPrev = container.querySelector('#report-month-prev');
  if (monthPrev) {
    monthPrev.addEventListener('click', async () => {
      const parts = store.state.selectedReportMonth.split('-');
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10) - 1;
      const dateObj = new Date(y, m, 1);
      dateObj.setMonth(dateObj.getMonth() - 1);
      
      const resY = dateObj.getFullYear();
      const resM = String(dateObj.getMonth() + 1).padStart(2, '0');
      
      store.state.selectedReportMonth = `${resY}-${resM}`;
      await store.loadSalesForMonth(store.state.selectedReportMonth, {
        notify: true,
        showLoading: true,
        source: 'sales-range'
      });
    });
  }

  const monthNext = container.querySelector('#report-month-next');
  if (monthNext) {
    monthNext.addEventListener('click', async () => {
      const parts = store.state.selectedReportMonth.split('-');
      const y = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10) - 1;
      const dateObj = new Date(y, m, 1);
      dateObj.setMonth(dateObj.getMonth() + 1);
      
      const resY = dateObj.getFullYear();
      const resM = String(dateObj.getMonth() + 1).padStart(2, '0');
      
      store.state.selectedReportMonth = `${resY}-${resM}`;
      await store.loadSalesForMonth(store.state.selectedReportMonth, {
        notify: true,
        showLoading: true,
        source: 'sales-range'
      });
    });
  }

  // Export buttons
  const btnExportDiario = container.querySelector('#btn-export-diario');
  if (btnExportDiario) {
    btnExportDiario.addEventListener('click', () => {
      const getTxDate = (tx) => {
        if (tx.createdAt) return new Date(tx.createdAt);
        if (tx.date) {
          const [datePart, timePart] = tx.date.split(', ');
          const [day, month, year] = datePart.split('/').map(Number);
          const [hour, minute] = timePart.split(':').map(Number);
          return new Date(year, month - 1, day, hour, minute);
        }
        return new Date();
      };

      const getTxDateKey = (tx) => {
        const d = getTxDate(tx);
        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        return `${yyyy}-${mm}-${dd}`;
      };

      const selectedDate = store.state.selectedReportDate || new Date().toISOString().slice(0, 10);
      const dayTx = store.state.transactions.filter(tx => getTxDateKey(tx) === selectedDate);
      const filename = `Informe-Diario-${selectedDate}.pdf`;

      downloadDailyReportPDF(selectedDate, dayTx, store.state.legal, filename);
    });
  }

  const btnExportMensual = container.querySelector('#btn-export-mensual');
  if (btnExportMensual) {
    btnExportMensual.addEventListener('click', () => {
      const getTxDate = (tx) => {
        if (tx.createdAt) return new Date(tx.createdAt);
        if (tx.date) {
          const [datePart, timePart] = tx.date.split(', ');
          const [day, month, year] = datePart.split('/').map(Number);
          const [hour, minute] = timePart.split(':').map(Number);
          return new Date(year, month - 1, day, hour, minute);
        }
        return new Date();
      };

      const getTxMonthKey = (tx) => {
        const d = getTxDate(tx);
        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        return `${yyyy}-${mm}`;
      };

      const selectedMonth = store.state.selectedReportMonth || new Date().toISOString().slice(0, 7);
      const monthTx = store.state.transactions.filter(tx => getTxMonthKey(tx) === selectedMonth);

      const report = buildSalesReport(monthTx, {
        getTransactionDate: getTxDate,
        getPayments: getPaymentBreakdown
      });
      const filename = `Informe-Mensual-${selectedMonth}.pdf`;

      downloadMonthlyReportPDF(selectedMonth, report, store.state.legal, filename);
    });
  }

  const btnExportMensualExcel = container.querySelector('#btn-export-mensual-excel');
  if (btnExportMensualExcel) {
    btnExportMensualExcel.addEventListener('click', () => {
      const getTxDate = (tx) => {
        if (tx.createdAt) return new Date(tx.createdAt);
        if (tx.date) {
          const [datePart, timePart = '00:00'] = tx.date.split(', ');
          const [day, month, year] = datePart.split('/').map(Number);
          const [hour, minute] = timePart.split(':').map(Number);
          return new Date(year, month - 1, day, hour || 0, minute || 0);
        }
        return new Date();
      };

      const selectedMonth = store.state.selectedReportMonth || new Date().toISOString().slice(0, 7);
      const monthTx = store.state.transactions.filter(tx => {
        const d = getTxDate(tx);
        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        return `${yyyy}-${mm}` === selectedMonth;
      });

      if (!monthTx.length) {
        showToast('No hay ventas en ese mes para exportar.', 'warning');
        return;
      }

      downloadMonthlySalesExcel(selectedMonth, monthTx, store.state.legal);
    });
  }

  const toTodosArticulosBtn = container.querySelector('#settings-to-todos-articulos');
  if (toTodosArticulosBtn) {
    toTodosArticulosBtn.addEventListener('click', () => {
      store.navigateSettings(['articulos', 'todos']);
    });
  }

  const backSettingsBtn = container.querySelector('#settings-back-btn');
  if (backSettingsBtn) {
    backSettingsBtn.addEventListener('click', () => {
      // Clear article search when leaving the list
      store.state.articleSearchQuery = '';
      cashClosureEditLocked = false;
      cashClosureDraft = null;
      store.goBackSettings();
    });
  }

  // Create Article button
  const createArticleBtn = container.querySelector('#settings-create-article-btn');
  if (createArticleBtn) {
    createArticleBtn.addEventListener('click', () => {
      store.navigateSettings(['articulos', 'todos', 'new']);
    });
  }

  // Article live search
  const articleSearchInput = container.querySelector('#article-search-input');
  if (articleSearchInput) {
    articleSearchInput.addEventListener('input', (e) => {
      store.state.articleSearchQuery = e.target.value;
      const query = e.target.value.toLowerCase().trim();
      let visibleItemsCount = 0;

      container.querySelectorAll('[data-edit-item-id]').forEach(row => {
        const name = row.querySelector('.product-manager-name')?.textContent || '';
        const category = row.querySelector('.product-manager-meta')?.textContent || '';
        const matchesQuery = !query || `${name} ${category}`.toLowerCase().includes(query);
        row.hidden = !matchesQuery;
        if (matchesQuery) visibleItemsCount += 1;
      });

      const emptyState = container.querySelector('#article-search-empty');
      if (emptyState) emptyState.hidden = visibleItemsCount > 0;
    });
  }

  // Create Article form actions
  const createArticleCancelBtn = container.querySelector('#create-article-cancel-btn');
  if (createArticleCancelBtn) {
    createArticleCancelBtn.addEventListener('click', () => store.goBackSettings());
  }

  const createArticleSaveBtn = container.querySelector('#create-article-save-btn');
  if (createArticleSaveBtn) {
    createArticleSaveBtn.addEventListener('click', () => {
      const name = (container.querySelector('#create-article-name')?.value || '').trim();
      const priceRaw = container.querySelector('#create-article-price')?.value;
      const price = parseFloat(priceRaw);
      const category = container.querySelector('#create-article-category')?.value || '';
      const image = container.querySelector('#article-image-preview')?.dataset.imageBase64 || null;

      if (!name) { showToast('El nombre no puede estar vacío.', 'error'); return; }
      if (isNaN(price) || price < 0) { showToast('El precio debe ser un número válido mayor o igual a 0.', 'error'); return; }
      if (!category) { showToast('Selecciona una categoría.', 'error'); return; }

      const modifiers = Array.from(container.querySelectorAll('#create-article-modifiers-checklist .assign-checkbox-card.assigned'))
        .map(card => card.dataset.createModifierId);

      store.addMenuItem({ name, price, category, modifiers, image });
      store.navigateSettings(['articulos', 'todos']);
      showToast('Artículo creado correctamente.', 'success');
    });
  }

  // Create Article modifiers checklist toggling
  container.querySelectorAll('#create-article-modifiers-checklist .assign-checkbox-card').forEach(card => {
    card.addEventListener('click', () => {
      const isAssigned = card.classList.toggle('assigned');
      const chk = card.querySelector('input[type="checkbox"]');
      if (chk) chk.checked = isAssigned;
    });
  });

  // Edit item selection click
  container.querySelectorAll('[data-edit-item-id]').forEach(row => {
    row.addEventListener('click', () => {
      const itemId = row.dataset.editItemId;
      if (itemId) {
        store.navigateSettings(['articulos', 'todos', itemId]);
      }
    });
  });

  // Edit item form actions
  const editCancelBtn = container.querySelector('#edit-item-cancel-btn');
  if (editCancelBtn) {
    editCancelBtn.addEventListener('click', () => {
      store.goBackSettings();
    });
  }

  const editSaveBtn = container.querySelector('#edit-item-save-btn');
  if (editSaveBtn) {
    editSaveBtn.addEventListener('click', () => {
      const itemId = editSaveBtn.dataset.saveItemId;
      const name = container.querySelector('#edit-item-name').value.trim();
      const price = parseFloat(container.querySelector('#edit-item-price').value);
      const category = container.querySelector('#edit-item-category').value;
      const image = container.querySelector('#article-image-preview')?.dataset.imageBase64 || null;

      if (!name) {
        showToast('El nombre no puede estar vacío.', 'error');
        return;
      }
      if (isNaN(price) || price < 0) {
        showToast('El precio debe ser un número válido mayor o igual a 0.', 'error');
        return;
      }

      // Collect selected modifier IDs
      const modifiers = Array.from(container.querySelectorAll('#article-modifiers-checklist .assign-checkbox-card.assigned'))
        .map(card => card.dataset.articleModifierId);

      store.updateMenuItem(itemId, { name, price, category, modifiers, image });
      store.goBackSettings();
      showToast('Artículo actualizado correctamente.', 'success');
    });
  }

  // Article Image Picker (For both Create and Edit Article)
  const btnSelectImage = container.querySelector('#btn-select-article-image');
  const btnRemoveImage = container.querySelector('#btn-remove-article-image');
  const fileInput = container.querySelector('#article-image-file-input');
  const previewEl = container.querySelector('#article-image-preview');

  if (btnSelectImage && fileInput) {
    btnSelectImage.addEventListener('click', () => {
      fileInput.click();
    });
  }

  if (fileInput && previewEl) {
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) {
        // Show loading state on preview briefly
        previewEl.innerHTML = '<span style="font-size:0.8rem; color:var(--text-muted);">...</span>';
        
        const reader = new FileReader();
        reader.onload = function(event) {
          const img = new Image();
          img.onload = function() {
            const canvas = document.createElement('canvas');
            let width = img.width;
            let height = img.height;
            const maxDim = 300; // max size

            if (width > height) {
              if (width > maxDim) {
                height = Math.round((height * maxDim) / width);
                width = maxDim;
              }
            } else {
              if (height > maxDim) {
                width = Math.round((width * maxDim) / height);
                height = maxDim;
              }
            }

            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, width, height);

            const dataUrl = canvas.toDataURL('image/jpeg', 0.7);
            previewEl.dataset.imageBase64 = dataUrl;
            previewEl.style.backgroundImage = `url('${dataUrl}')`;
            previewEl.innerHTML = '';
            
            if (btnRemoveImage) btnRemoveImage.style.display = 'inline-block';
          };
          img.src = event.target.result;
        };
        reader.readAsDataURL(file);
      }
    });
  }

  if (btnRemoveImage && previewEl && fileInput) {
    btnRemoveImage.addEventListener('click', () => {
      previewEl.dataset.imageBase64 = '';
      previewEl.style.backgroundImage = 'none';
      previewEl.innerHTML = '<span style="font-size: 1.5rem; color: var(--text-muted);">📷</span>';
      fileInput.value = '';
      btnRemoveImage.style.display = 'none';
    });
  }

  // Categories navigation & actions
  const toCategoriasBtn = container.querySelector('#settings-to-categorias');
  if (toCategoriasBtn) {
    toCategoriasBtn.addEventListener('click', () => {
      store.navigateSettings(['articulos', 'categorias']);
    });
  }

  // 1. Root list actions
  const createCategoryBtn = container.querySelector('#settings-create-category-btn');
  if (createCategoryBtn) {
    createCategoryBtn.addEventListener('click', () => {
      store.navigateSettings(['articulos', 'categorias', 'new']);
    });
  }

  container.querySelectorAll('[data-category-id]').forEach(row => {
    row.addEventListener('click', () => {
      const catId = row.dataset.categoryId;
      if (catId) {
        store.navigateSettings(['articulos', 'categorias', catId]);
      }
    });
  });

  // 2. Create Parent Category actions
  const createCatCancelBtn = container.querySelector('#create-cat-cancel-btn');
  if (createCatCancelBtn) {
    createCatCancelBtn.addEventListener('click', () => {
      store.goBackSettings();
    });
  }

  const createCatSaveBtn = container.querySelector('#create-cat-save-btn');
  if (createCatSaveBtn) {
    createCatSaveBtn.addEventListener('click', () => {
      const nameInput = container.querySelector('#create-cat-name');
      const name = nameInput ? nameInput.value.trim() : '';

      if (!name) {
        showToast('El nombre de la categoría no puede estar vacío.', 'error');
        return;
      }

      store.addCategory({ name, type: 'category' });
      store.goBackSettings();
      showToast('Categoría creada correctamente.', 'success');
    });
  }

  // 3. Category Detail (Subcategories list) actions
  const editParentCategoryBtn = container.querySelector('#settings-edit-parent-category-btn');
  if (editParentCategoryBtn) {
    editParentCategoryBtn.addEventListener('click', () => {
      const catId = editParentCategoryBtn.dataset.parentCatId;
      if (catId) {
        store.navigateSettings(['articulos', 'categorias', catId, 'edit']);
      }
    });
  }

  const createSubcategoryBtn = container.querySelector('#settings-create-subcategory-btn');
  if (createSubcategoryBtn) {
    createSubcategoryBtn.addEventListener('click', () => {
      const catId = createSubcategoryBtn.dataset.parentCatId;
      if (catId) {
        store.navigateSettings(['articulos', 'categorias', catId, 'new']);
      }
    });
  }

  container.querySelectorAll('[data-subcategory-id]').forEach(row => {
    row.addEventListener('click', () => {
      const subcatId = row.dataset.subcategoryId;
      const parentId = store.state.settingsPath[2];
      if (subcatId && parentId) {
        store.navigateSettings(['articulos', 'categorias', parentId, subcatId]);
      }
    });
  });

  // 4. Create Subcategory actions
  const createSubcatCancelBtn = container.querySelector('#create-subcat-cancel-btn');
  if (createSubcatCancelBtn) {
    createSubcatCancelBtn.addEventListener('click', () => {
      store.goBackSettings();
    });
  }

  const createSubcatSaveBtn = container.querySelector('#create-subcat-save-btn');
  if (createSubcatSaveBtn) {
    createSubcatSaveBtn.addEventListener('click', () => {
      const nameInput = container.querySelector('#create-subcat-name');
      const name = nameInput ? nameInput.value.trim() : '';
      const parentId = createSubcatSaveBtn.dataset.parentId;

      if (!name) {
        showToast('El nombre de la subcategoría no puede estar vacío.', 'error');
        return;
      }

      store.addCategory({ name, type: 'subcategory', parentId });
      store.goBackSettings();
      showToast('Subcategoría creada correctamente.', 'success');
    });
  }

  // 5. Edit Parent Category actions
  const editParentCatCancelBtn = container.querySelector('#edit-parent-cat-cancel-btn');
  if (editParentCatCancelBtn) {
    editParentCatCancelBtn.addEventListener('click', () => {
      store.goBackSettings();
    });
  }

  const editParentCatSaveBtn = container.querySelector('#edit-parent-cat-save-btn');
  if (editParentCatSaveBtn) {
    editParentCatSaveBtn.addEventListener('click', () => {
      const catId = editParentCatSaveBtn.dataset.saveCatId;
      const nameInput = container.querySelector('#edit-parent-cat-name');
      const name = nameInput ? nameInput.value.trim() : '';

      if (!name) {
        showToast('El nombre de la categoría no puede estar vacío.', 'error');
        return;
      }

      store.updateCategory(catId, { name, type: 'category' });
      store.goBackSettings();
      showToast('Categoría actualizada correctamente.', 'success');
    });
  }

  const editParentCatDeleteBtn = container.querySelector('#edit-parent-cat-delete-btn');
  if (editParentCatDeleteBtn) {
    editParentCatDeleteBtn.addEventListener('click', () => {
      const catId = editParentCatDeleteBtn.dataset.deleteCatId;
      if (!catId) return;

      showConfirm(
        'Eliminar Categoría',
        '¿Seguro que deseas eliminar esta categoría? Se borrarán de forma recursiva todas sus subcategorías y sus atajos del grid.',
        () => {
          store.deleteCategory(catId);
          store.navigateSettings(['articulos', 'categorias']);
          showToast('Categoría eliminada correctamente.', 'success');
        },
        null,
        true // isDanger
      );
    });
  }

  // 6. Edit Subcategory actions
  const editSubcatCancelBtn = container.querySelector('#edit-subcat-cancel-btn');
  if (editSubcatCancelBtn) {
    editSubcatCancelBtn.addEventListener('click', () => {
      store.goBackSettings();
    });
  }

  const editSubcatSaveBtn = container.querySelector('#edit-subcat-save-btn');
  if (editSubcatSaveBtn) {
    editSubcatSaveBtn.addEventListener('click', () => {
      const subcatId = editSubcatSaveBtn.dataset.saveSubcatId;
      const nameInput = container.querySelector('#edit-subcat-name');
      const name = nameInput ? nameInput.value.trim() : '';
      const parentId = store.state.settingsPath[2];

      if (!name) {
        showToast('El nombre de la subcategoría no puede estar vacío.', 'error');
        return;
      }

      store.updateCategory(subcatId, { name, type: 'subcategory', parentId });
      store.goBackSettings();
      showToast('Subcategoría actualizada correctamente.', 'success');
    });
  }

  const editSubcatDeleteBtn = container.querySelector('#edit-subcat-delete-btn');
  if (editSubcatDeleteBtn) {
    editSubcatDeleteBtn.addEventListener('click', () => {
      const subcatId = editSubcatDeleteBtn.dataset.deleteSubcatId;
      if (!subcatId) return;

      showConfirm(
        'Eliminar Subcategoría',
        '¿Seguro que deseas eliminar esta subcategoría? Se borrará su atajo del grid.',
        () => {
          store.deleteCategory(subcatId);
          store.goBackSettings();
          showToast('Subcategoría eliminada correctamente.', 'success');
        },
        null,
        true // isDanger
      );
    });
  }

  // ----------------------------------------------------
  // Modificadores navigation & actions
  // ----------------------------------------------------

  // 1. Settings Submenu click
  const toModificadoresBtn = container.querySelector('#settings-to-modificadores');
  if (toModificadoresBtn) {
    toModificadoresBtn.addEventListener('click', () => {
      store.navigateSettings(['articulos', 'modificadores']);
    });
  }

  // 2. Modifiers List View actions
  const createModifierBtn = container.querySelector('#settings-create-modifier-btn');
  if (createModifierBtn) {
    createModifierBtn.addEventListener('click', () => {
      store.navigateSettings(['articulos', 'modificadores', 'new']);
    });
  }

  container.querySelectorAll('[data-modifier-id]').forEach(row => {
    row.addEventListener('click', () => {
      const modId = row.dataset.modifierId;
      if (modId) {
        store.navigateSettings(['articulos', 'modificadores', modId]);
      }
    });
  });

  // 3. Create Modifier Form actions
  const createModCancelBtn = container.querySelector('#create-mod-cancel-btn');
  if (createModCancelBtn) {
    createModCancelBtn.addEventListener('click', () => {
      store.goBackSettings();
    });
  }

  const createModSaveBtn = container.querySelector('#create-mod-save-btn');
  if (createModSaveBtn) {
    createModSaveBtn.addEventListener('click', () => {
      const nameInput = container.querySelector('#create-mod-name');
      const name = nameInput ? nameInput.value.trim() : '';

      if (!name) {
        showToast('El nombre del modificador no puede estar vacío.', 'error');
        return;
      }

      const newMod = store.addModifier({ name });
      store.navigateSettings(['articulos', 'modificadores', newMod.id]);
      showToast('Modificador creado. Añada opciones y asigne artículos.', 'success');
    });
  }

  // 4. Edit Modifier Form actions
  const editModCancelBtn = container.querySelector('#edit-mod-cancel-btn');
  if (editModCancelBtn) {
    editModCancelBtn.addEventListener('click', () => {
      store.goBackSettings();
    });
  }

  const editModSaveBtn = container.querySelector('#edit-mod-save-btn');
  if (editModSaveBtn) {
    editModSaveBtn.addEventListener('click', () => {
      const modId = editModSaveBtn.dataset.saveModId;
      const nameInput = container.querySelector('#edit-mod-name');
      const name = nameInput ? nameInput.value.trim() : '';

      if (!name) {
        showToast('El nombre del grupo no puede estar vacío.', 'error');
        return;
      }

      store.updateModifier(modId, { name });
      store.goBackSettings();
      showToast('Modificador guardado correctamente.', 'success');
    });
  }

  const editModDeleteBtn = container.querySelector('#edit-mod-delete-btn');
  if (editModDeleteBtn) {
    editModDeleteBtn.addEventListener('click', () => {
      const modId = editModDeleteBtn.dataset.deleteModId;
      if (modId) {
        showConfirm(
          'Eliminar Modificador',
          '¿Seguro que deseas eliminar este modificador?',
          () => {
            store.deleteModifier(modId);
            store.navigateSettings(['articulos', 'modificadores']);
            showToast('Modificador eliminado correctamente.', 'success');
          },
          null,
          true // isDanger
        );
      }
    });
  }

  // Toggle assigned articles panel in Modifier Editor
  const toggleAssignedBtn = container.querySelector('#toggle-assigned-items-btn');
  if (toggleAssignedBtn) {
    toggleAssignedBtn.addEventListener('click', () => {
      const panel = container.querySelector('#assigned-items-panel');
      const icon = container.querySelector('#assigned-toggle-icon');
      if (panel) {
        const isHidden = window.getComputedStyle(panel).display === 'none';
        panel.style.display = isHidden ? 'block' : 'none';
        if (icon) {
          icon.style.transform = isHidden ? 'rotate(180deg)' : 'rotate(0deg)';
        }
      }
    });
  }

  // Inline Option Add / Edit inside Edit Modifier Form
  const btnAddModOption = container.querySelector('#btn-add-mod-option');
  if (btnAddModOption) {
    btnAddModOption.addEventListener('click', () => {
      const modId = store.state.settingsPath[2];
      const optNameInput = container.querySelector('#new-opt-name');
      const optPriceInput = container.querySelector('#new-opt-price');
      const optAllowMultipleInput = container.querySelector('#new-opt-allow-multiple');
      const editOptIndexInput = container.querySelector('#edit-opt-index');
      const optionFormLabel = container.querySelector('#option-form-label');
      const cancelBtn = container.querySelector('#btn-cancel-edit-option');
      
      const name = optNameInput ? optNameInput.value.trim() : '';
      const price = optPriceInput ? parseFloat(optPriceInput.value) : 0;
      const allowMultiple = optAllowMultipleInput?.checked === true;
      const editIndexRaw = editOptIndexInput ? editOptIndexInput.value : '';

      if (!name) {
        showToast('El nombre de la opción no puede estar vacío.', 'error');
        return;
      }
      if (isNaN(price) || price < 0) {
        showToast('El precio debe ser un número válido mayor o igual a 0.', 'error');
        return;
      }

      const mod = store.state.modifiers.find(m => m.id === modId);
      if (mod) {
        let newOptions = [...(mod.options || [])];
        if (editIndexRaw !== '') {
          // Edit existing option
          const idx = parseInt(editIndexRaw, 10);
          if (!isNaN(idx) && idx >= 0 && idx < newOptions.length) {
            newOptions[idx] = {
              ...newOptions[idx],
              name,
              price,
              allowMultiple
            };
            showToast('Opción actualizada correctamente.', 'success');
          }
        } else {
          // Add new option
          const newOption = {
            id: 'opt-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') + '-' + Date.now(),
            name,
            price,
            allowMultiple
          };
          newOptions.push(newOption);
          showToast('Opción añadida correctamente.', 'success');
        }

        store.updateModifier(modId, { options: newOptions });

        // Reset form
        if (optNameInput) optNameInput.value = '';
        if (optPriceInput) optPriceInput.value = '';
        if (optAllowMultipleInput) optAllowMultipleInput.checked = false;
        if (editOptIndexInput) editOptIndexInput.value = '';
        if (optionFormLabel) optionFormLabel.innerText = 'Nueva opción';
        if (cancelBtn) cancelBtn.style.display = 'none';
      }
    });
  }

  // Cancel edit option mode button
  const btnCancelEditOption = container.querySelector('#btn-cancel-edit-option');
  if (btnCancelEditOption) {
    btnCancelEditOption.addEventListener('click', () => {
      const optNameInput = container.querySelector('#new-opt-name');
      const optPriceInput = container.querySelector('#new-opt-price');
      const optAllowMultipleInput = container.querySelector('#new-opt-allow-multiple');
      const editOptIndexInput = container.querySelector('#edit-opt-index');
      const optionFormLabel = container.querySelector('#option-form-label');

      if (optNameInput) optNameInput.value = '';
      if (optPriceInput) optPriceInput.value = '';
      if (optAllowMultipleInput) optAllowMultipleInput.checked = false;
      if (editOptIndexInput) editOptIndexInput.value = '';
      if (optionFormLabel) optionFormLabel.innerText = 'Nueva opción';
      btnCancelEditOption.style.display = 'none';
    });
  }

  // Inline Option Edit button trigger inside Edit Modifier Form
  container.querySelectorAll('.btn-edit-option').forEach(btn => {
    btn.addEventListener('click', () => {
      const modId = store.state.settingsPath[2];
      const optIndex = parseInt(btn.dataset.optionIndex, 10);
      const mod = store.state.modifiers.find(m => m.id === modId);
      if (mod && !isNaN(optIndex) && optIndex >= 0 && optIndex < (mod.options || []).length) {
        const opt = mod.options[optIndex];
        const optNameInput = container.querySelector('#new-opt-name');
        const optPriceInput = container.querySelector('#new-opt-price');
        const optAllowMultipleInput = container.querySelector('#new-opt-allow-multiple');
        const editOptIndexInput = container.querySelector('#edit-opt-index');
        const optionFormLabel = container.querySelector('#option-form-label');
        const cancelBtn = container.querySelector('#btn-cancel-edit-option');

        if (optNameInput) optNameInput.value = opt.name;
        if (optPriceInput) optPriceInput.value = opt.price.toFixed(2);
        if (optAllowMultipleInput) optAllowMultipleInput.checked = opt.allowMultiple === true;
        if (editOptIndexInput) editOptIndexInput.value = optIndex;
        if (optionFormLabel) optionFormLabel.innerText = 'Editar opción';
        if (cancelBtn) cancelBtn.style.display = 'inline-block';
        if (optNameInput) optNameInput.focus();
      }
    });
  });

  // Inline Option Move Up inside Edit Modifier Form
  container.querySelectorAll('.btn-move-up-option').forEach(btn => {
    btn.addEventListener('click', () => {
      const modId = store.state.settingsPath[2];
      const optIndex = parseInt(btn.dataset.optionIndex, 10);
      const mod = store.state.modifiers.find(m => m.id === modId);
      if (mod && !isNaN(optIndex) && optIndex > 0) {
        const newOptions = [...(mod.options || [])];
        const temp = newOptions[optIndex];
        newOptions[optIndex] = newOptions[optIndex - 1];
        newOptions[optIndex - 1] = temp;
        store.updateModifier(modId, { options: newOptions });
      }
    });
  });

  // Inline Option Move Down inside Edit Modifier Form
  container.querySelectorAll('.btn-move-down-option').forEach(btn => {
    btn.addEventListener('click', () => {
      const modId = store.state.settingsPath[2];
      const optIndex = parseInt(btn.dataset.optionIndex, 10);
      const mod = store.state.modifiers.find(m => m.id === modId);
      if (mod && !isNaN(optIndex) && optIndex < (mod.options || []).length - 1) {
        const newOptions = [...(mod.options || [])];
        const temp = newOptions[optIndex];
        newOptions[optIndex] = newOptions[optIndex + 1];
        newOptions[optIndex + 1] = temp;
        store.updateModifier(modId, { options: newOptions });
      }
    });
  });

  // Inline Option Delete inside Edit Modifier Form
  container.querySelectorAll('.btn-delete-option').forEach(btn => {
    btn.addEventListener('click', () => {
      const modId = store.state.settingsPath[2];
      const optIndex = parseInt(btn.dataset.optionIndex, 10);
      const mod = store.state.modifiers.find(m => m.id === modId);
      if (mod && !isNaN(optIndex)) {
        const newOptions = [...(mod.options || [])];
        newOptions.splice(optIndex, 1);
        store.updateModifier(modId, { options: newOptions });
      }
    });
  });

  // Assigned articles checkbox cards toggling inside Edit Modifier Form
  container.querySelectorAll('#edit-mod-assignment-grid .assign-checkbox-card').forEach(card => {
    card.addEventListener('click', () => {
      const modId = store.state.settingsPath[2];
      const itemId = card.dataset.assignItemId;
      const mod = store.state.modifiers.find(m => m.id === modId);
      if (mod && itemId) {
        const isAssigned = (mod.assignedItems || []).includes(itemId);
        let newAssigned;
        if (isAssigned) {
          newAssigned = (mod.assignedItems || []).filter(id => id !== itemId);
        } else {
          newAssigned = [...(mod.assignedItems || []), itemId];
        }
        store.updateModifier(modId, { assignedItems: newAssigned });
      }
    });
  });

  // Article Editor modifiers checklist toggling
  container.querySelectorAll('#article-modifiers-checklist .assign-checkbox-card').forEach(card => {
    card.addEventListener('click', () => {
      const isAssigned = card.classList.toggle('assigned');
      const chk = card.querySelector('input[type="checkbox"]');
      if (chk) chk.checked = isAssigned;
    });
  });

  // Article Editor Delete Button trigger
  const editItemDeleteBtn = container.querySelector('#edit-item-delete-btn');
  if (editItemDeleteBtn) {
    editItemDeleteBtn.addEventListener('click', () => {
      const itemId = editItemDeleteBtn.dataset.deleteItemId;
      if (itemId) {
        showConfirm(
          'Eliminar Artículo',
          '¿Seguro que deseas eliminar este artículo? Esto lo quitará del menú y de todos los atajos de pantalla.',
          () => {
            store.deleteMenuItem(itemId);
            store.navigateSettings(['articulos', 'todos']);
            showToast('Artículo eliminado correctamente.', 'success');
          },
          null,
          true // isDanger
        );
      }
    });
  }
}

// Generic Numeric Keypad Modal for Cash Payments / Split Payments
function showNumericKeypadModal({ title, placeholder, onSave }) {
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'generic-keypad-modal';
  modal.style.zIndex = '1100'; // Sits above payment modal (which has z-index 1000)

  modal.innerHTML = `
    <div class="modal-dialog" style="max-width: 320px;">
      <div class="modal-header" style="border-bottom: none; padding-bottom: 0;">
        <h3 style="margin-bottom: 0; font-weight: 700; text-align: center; color: var(--text-main);">${title}</h3>
      </div>
      <div class="modal-body" style="padding: 10px 0;">
        <div class="keypad-display" id="generic-modal-keypad-display" style="font-size: 2.2rem; text-align: center; font-weight: 700; margin-bottom: 12px; color: var(--secondary); padding: 8px; background: var(--bg-item); border-radius: var(--border-radius-sm); border: 1px solid var(--border-color); min-height: 52px; display: flex; align-items: center; justify-content: center;">0.00 €</div>
        
        <div class="keypad-grid" style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; padding: 0 4px;">
          <button class="keypad-btn generic-modal-num-key" data-val="1" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">1</button>
          <button class="keypad-btn generic-modal-num-key" data-val="2" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">2</button>
          <button class="keypad-btn generic-modal-num-key" data-val="3" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">3</button>
          <button class="keypad-btn generic-modal-num-key" data-val="4" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">4</button>
          <button class="keypad-btn generic-modal-num-key" data-val="5" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">5</button>
          <button class="keypad-btn generic-modal-num-key" data-val="6" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">6</button>
          <button class="keypad-btn generic-modal-num-key" data-val="7" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">7</button>
          <button class="keypad-btn generic-modal-num-key" data-val="8" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">8</button>
          <button class="keypad-btn generic-modal-num-key" data-val="9" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">9</button>
          <button class="keypad-btn generic-modal-clear-key" style="height: 48px; font-size: 1.1rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--danger); border-radius: var(--border-radius-sm); cursor: pointer;">C</button>
          <button class="keypad-btn generic-modal-num-key" data-val="0" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">0</button>
          <button class="keypad-btn generic-modal-backspace-key" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-muted); border-radius: var(--border-radius-sm); cursor: pointer;">⌫</button>
        </div>
      </div>
      <div class="modal-footer" style="display:flex; justify-content:space-between; gap:12px; border-top: 1px solid var(--border-color); padding-top: 14px; margin-top: 8px;">
        <button class="btn btn-secondary" id="generic-modal-cancel-btn" style="height:40px; flex: 1; font-weight:600;">Cancelar</button>
        <button class="btn btn-primary" id="generic-modal-save-btn" style="background-color: var(--secondary); border-color: var(--secondary); height:40px; flex: 1; color: white; font-weight:600;">Aceptar</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  let currentCents = 0;
  const displayEl = modal.querySelector('#generic-modal-keypad-display');

  const updateDisplay = () => {
    if (displayEl) {
      if (currentCents === 0 && placeholder !== undefined) {
        displayEl.innerText = `${placeholder.toFixed(2)} €`;
        displayEl.style.color = 'var(--text-muted)';
        displayEl.style.opacity = '0.6';
      } else {
        displayEl.innerText = `${(currentCents / 100).toFixed(2)} €`;
        displayEl.style.color = 'var(--secondary)';
        displayEl.style.opacity = '1';
      }
    }
  };

  updateDisplay();

  modal.querySelectorAll('.generic-modal-num-key').forEach(btn => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.val;
      if (String(currentCents).length < 7) {
        if (currentCents === 0) {
          currentCents = parseInt(val, 10);
        } else {
          currentCents = parseInt(String(currentCents) + val, 10);
        }
        updateDisplay();
      }
    });
  });

  const clearBtn = modal.querySelector('.generic-modal-clear-key');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      currentCents = 0;
      updateDisplay();
    });
  }

  const backspaceBtn = modal.querySelector('.generic-modal-backspace-key');
  if (backspaceBtn) {
    backspaceBtn.addEventListener('click', () => {
      if (currentCents > 0) {
        const str = String(currentCents);
        if (str.length > 1) {
          currentCents = parseInt(str.substring(0, str.length - 1), 10);
        } else {
          currentCents = 0;
        }
        updateDisplay();
      }
    });
  }

  const handleKeyDown = (e) => {
    if (e.key >= '0' && e.key <= '9') {
      if (String(currentCents).length < 7) {
        if (currentCents === 0) {
          currentCents = parseInt(e.key, 10);
        } else {
          currentCents = parseInt(String(currentCents) + e.key, 10);
        }
        updateDisplay();
      }
    } else if (e.key === 'Backspace') {
      if (currentCents > 0) {
        const str = String(currentCents);
        if (str.length > 1) {
          currentCents = parseInt(str.substring(0, str.length - 1), 10);
        } else {
          currentCents = 0;
        }
        updateDisplay();
      }
    } else if (e.key === 'Escape') {
      closeModal();
    } else if (e.key === 'Enter') {
      saveValue();
    }
  };

  window.addEventListener('keydown', handleKeyDown);

  const closeModal = () => {
    window.removeEventListener('keydown', handleKeyDown);
    modal.remove();
  };

  const saveValue = () => {
    const finalAmount = currentCents === 0 && placeholder !== undefined ? placeholder : (currentCents / 100);
    onSave(finalAmount);
    closeModal();
  };

  modal.querySelector('#generic-modal-cancel-btn').addEventListener('click', closeModal);
  modal.querySelector('#generic-modal-save-btn').addEventListener('click', saveValue);
}

// Price Edit Modal Dialog
function showPriceEditModal(ticketItemId, currentPrice) {
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.id = 'price-edit-modal';

  modal.innerHTML = `
    <div class="modal-dialog" style="max-width: 320px;">
      <div class="modal-header" style="border-bottom: none; padding-bottom: 0;">
        <h3 style="margin-bottom: 0; font-weight: 700; text-align: center;">Editar Precio Base</h3>
      </div>
      <div class="modal-body" style="padding: 10px 0;">
        <div class="keypad-display" id="modal-keypad-display" style="font-size: 2.2rem; text-align: center; font-weight: 700; margin-bottom: 12px; color: var(--secondary); padding: 8px; background: var(--bg-item); border-radius: var(--border-radius-sm); border: 1px solid var(--border-color);">0.00 €</div>
        
        <div class="keypad-grid" style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; padding: 0 4px;">
          <button class="keypad-btn modal-num-key" data-val="1" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">1</button>
          <button class="keypad-btn modal-num-key" data-val="2" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">2</button>
          <button class="keypad-btn modal-num-key" data-val="3" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">3</button>
          <button class="keypad-btn modal-num-key" data-val="4" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">4</button>
          <button class="keypad-btn modal-num-key" data-val="5" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">5</button>
          <button class="keypad-btn modal-num-key" data-val="6" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">6</button>
          <button class="keypad-btn modal-num-key" data-val="7" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">7</button>
          <button class="keypad-btn modal-num-key" data-val="8" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">8</button>
          <button class="keypad-btn modal-num-key" data-val="9" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">9</button>
          <button class="keypad-btn modal-clear-key" style="height: 48px; font-size: 1.1rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--danger); border-radius: var(--border-radius-sm); cursor: pointer;">C</button>
          <button class="keypad-btn modal-num-key" data-val="0" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-main); border-radius: var(--border-radius-sm); cursor: pointer;">0</button>
          <button class="keypad-btn modal-backspace-key" style="height: 48px; font-size: 1.25rem; font-weight:600; background: var(--bg-item); border: 1px solid var(--border-color); color: var(--text-muted); border-radius: var(--border-radius-sm); cursor: pointer;">⌫</button>
        </div>
      </div>
      <div class="modal-footer" style="display:flex; justify-content:space-between; gap:12px; border-top: 1px solid var(--border-color); padding-top: 14px; margin-top: 8px;">
        <button class="btn btn-secondary" id="price-edit-cancel-btn" style="height:40px; flex: 1; font-weight:600;">Cancelar</button>
        <button class="btn btn-primary" id="price-edit-save-btn" style="background-color: var(--secondary); border-color: var(--secondary); height:40px; flex: 1; color: white; font-weight:600;">Guardar</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);
  
  let currentCents = Math.round(currentPrice * 100);
  const displayEl = modal.querySelector('#modal-keypad-display');
  
  const updateDisplay = () => {
    if (displayEl) {
      displayEl.innerText = `${(currentCents / 100).toFixed(2)} €`;
    }
  };
  
  updateDisplay();

  modal.querySelectorAll('.modal-num-key').forEach(btn => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.val;
      if (String(currentCents).length < 7) {
        if (currentCents === 0) {
          currentCents = parseInt(val, 10);
        } else {
          currentCents = parseInt(String(currentCents) + val, 10);
        }
        updateDisplay();
      }
    });
  });

  modal.querySelector('.modal-clear-key').addEventListener('click', () => {
    currentCents = 0;
    updateDisplay();
  });

  modal.querySelector('.modal-backspace-key').addEventListener('click', () => {
    let s = String(currentCents);
    s = s.slice(0, -1);
    if (!s || s === '0') {
      currentCents = 0;
    } else {
      currentCents = parseInt(s, 10);
    }
    updateDisplay();
  });

  modal.querySelector('#price-edit-cancel-btn').addEventListener('click', () => {
    modal.remove();
  });

  modal.querySelector('#price-edit-save-btn').addEventListener('click', () => {
    const val = currentCents / 100;
    if (store.updateItemBasePrice(ticketItemId, val) === false) { showToast('Retira la promoción antes de modificar esta unidad.', 'warning'); return; }
    modal.remove();
  });

  const keydownHandler = (e) => {
    if (e.key >= '0' && e.key <= '9') {
      if (String(currentCents).length < 7) {
        if (currentCents === 0) currentCents = parseInt(e.key, 10);
        else currentCents = parseInt(String(currentCents) + e.key, 10);
        updateDisplay();
      }
    } else if (e.key === 'Backspace') {
      let s = String(currentCents);
      s = s.slice(0, -1);
      currentCents = (!s || s === '0') ? 0 : parseInt(s, 10);
      updateDisplay();
    } else if (e.key === 'Escape') {
      modal.querySelector('#price-edit-cancel-btn').click();
    } else if (e.key === 'Enter') {
      modal.querySelector('#price-edit-save-btn').click();
    }
  };
  
  document.addEventListener('keydown', keydownHandler);
  
  const originalRemove = modal.remove;
  modal.remove = function() {
    document.removeEventListener('keydown', keydownHandler);
    originalRemove.call(modal);
  };
}

// Bootstrapper
document.addEventListener('DOMContentLoaded', async () => {
  // Show loading overlay while fetching from Supabase
  const loadingEl = document.getElementById('app-loading-overlay');
  let pendingRenderState = null;
  let pendingRenderFrame = null;
  let deferredExternalRenderState = null;

  const scheduleRender = (state = store.state) => {
    const scrollSnapshot = captureScrollState(store.state);
    const focusSnapshot = captureFocusState();
    pendingRenderState = state;
    if (pendingRenderFrame) return;

    pendingRenderFrame = requestAnimationFrame(() => {
      pendingRenderFrame = null;
      const nextState = pendingRenderState || store.state;
      if (cashClosureEditLocked && isCashClosureViewActive(nextState)) {
        deferredExternalRenderState = nextState;
        pendingRenderState = null;
        return;
      }
      render(nextState);
      restoreScrollState(scrollSnapshot, nextState);
      restoreFocusState(focusSnapshot);
      pendingRenderState = null;
    });
  };

  const scheduleBackgroundRender = (state = store.state) => {
    if (
      isEditableControlFocused() ||
      isCatalogManagerViewActive(store.state) ||
      (cashClosureEditLocked && isCashClosureViewActive(store.state))
    ) {
      deferredExternalRenderState = state;
      return;
    }
    scheduleRender(state);
  };

  // Listen for DB write errors and show toast
  window.addEventListener('db-error', (e) => {
    const { operation, message } = e.detail;
    const isConnectivityFailure = navigator.onLine === false || /fetch|network|timeout|connection/i.test(message || '');
    if (isConnectivityFailure) {
      dbStatus = 'fallback';
      store.syncCoordinator.reportFailure(new Error(message || 'Sin conexión'));
      updateConnectivityUi(store.state);
      return;
    }
    dbStatus = 'error';
    // Detect the most common cause and give actionable advice
    let userMsg = `Error guardando en Supabase (${operation})`;
    if (message.includes('permission denied') || message.includes('row-level security') || message.includes('RLS')) {
      userMsg = 'Sin permisos en Supabase \u2014 ejecuta fix_permissions.sql';
    } else if (message.includes('does not exist') || message.includes('relation')) {
      userMsg = 'Tablas no encontradas \u2014 ejecuta schema.sql y seed.sql';
    }
    showToast(userMsg, 'error');
    scheduleBackgroundRender(store.state); // refresh header dot color without resetting open forms
  });

  window.addEventListener('table-sync-conflict', (event) => {
    const tableNames = event.detail?.tableNames || [];
    const label = tableNames.length > 0 ? tableNames.join(', ') : 'una mesa';
    console.info(`[Sync] Se conservó la versión más reciente de Supabase para ${label}.`);
  });

  // Bind store event reactive updates
  store.subscribe((state, meta = {}) => {
    if (meta.renderScope === 'status') {
      updateConnectivityUi(state);
      return;
    }
    if (shouldDeferExternalRender(meta)) {
      deferredExternalRenderState = state;
      return;
    }
    deferredExternalRenderState = null;
    if (meta.renderScope === 'ticket' && renderTicketOnly()) {
      return;
    }
    scheduleRender(state);
  });

  document.addEventListener('focusout', () => {
    queueMicrotask(() => {
      if (!deferredExternalRenderState || isEditableControlFocused()) return;
      if (isCatalogManagerViewActive(store.state)) return;
      if (cashClosureEditLocked && isCashClosureViewActive(store.state)) return;
      const nextState = deferredExternalRenderState;
      deferredExternalRenderState = null;
      scheduleRender(nextState);
    });
  });

  // Watch system theme changes for System theme mode
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (store.state.theme === 'system') {
      scheduleBackgroundRender(store.state);
    }
  });

  await store.initializeLocalPersistence();
  await store.loadAuthSession();

  let loaded = false;
  if (store.state.auth.profile) {
    loaded = await store.loadFromSupabase();
    dbStatus = loaded ? 'connected' : 'fallback';
  } else {
    dbStatus = 'fallback';
  }

  if (loadingEl) {
    if (store.state.auth.profile && !loaded) {
      // Show fallback warning briefly
      const msgEl = loadingEl.querySelector('.loading-message');
      if (msgEl) {
        msgEl.textContent = 'Sin conexión a Supabase \u2014 ejecuta schema.sql y seed.sql';
        msgEl.style.color = '#f59e0b';
      }
      await new Promise(r => setTimeout(r, 2000));
    }
    loadingEl.classList.add('fade-out');
    setTimeout(() => loadingEl.remove(), 400);
  }

  // First paint
  render(store.state);
  if(clubPinEnabled) initializePromotionFlow(store,{chooseClear:choosePromotionClear});
  initializeClub({
    getStaff: () => store.state.auth.profile,
    canSend: () => Boolean(store.state.auth.profile) && store.canUseExternalServices(),
    loadSale: loadSaleById,
    transactions: () => store.state.transactions,
    onError: message => console.warn(message),
  });
  void startKdsCheckout();

  // Re-render only when the responsive layout actually changes. Mobile keyboards
  // also emit resize events and must never rebuild the active form.
  const tabletLayoutQuery = window.matchMedia('(min-width: 768px)');
  tabletLayoutQuery.addEventListener('change', () => {
    scheduleBackgroundRender(store.state);
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker
      .register(new URL('sw.js', document.baseURI), { scope: './' })
      .then(registration => registration.update())
      .catch((error) => {
        console.warn('No se pudo registrar el service worker:', error);
      });
  }
});
