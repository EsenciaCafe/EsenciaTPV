import QRCode from 'qrcode';
import './posGiftCard.css';

const money = cents => (cents / 100).toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });

function giftDialog(title, body) {
  const dialog = document.createElement('dialog');
  dialog.className = 'gift-sale';
  dialog.setAttribute('aria-labelledby', 'gift-heading');
  dialog.innerHTML = `<header><h2 id="gift-heading">${title}</h2><button class="btn btn-secondary" data-close aria-label="Cerrar">×</button></header>${body}`;
  dialog.addEventListener('close', () => dialog.remove());
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export function selectGiftAmount(onAdd) {
  if (document.querySelector('.gift-sale')) return;
  const dialog = giftDialog('Tarjeta regalo', `<form>
    <label>Importe en euros<input name="amount" class="editor-form-input" type="number" step="0.01"
      min="0.01" max="21474836.47" required inputmode="decimal" autofocus></label>
    <button class="btn btn-primary" type="submit">Añadir a la comanda</button></form>`);
  const form = dialog.querySelector('form');
  form.amount.focus();
  form.onsubmit = event => {
    event.preventDefault();
    const cents = Math.round(form.amount.valueAsNumber * 100);
    if (!Number.isSafeInteger(cents) || cents < 1 || cents > 2147483647) return;
    onAdd(cents);
    dialog.close();
  };
}

export async function showGiftReceipt(load) {
  if (document.querySelector('.gift-sale')) return;
  const dialog = giftDialog('Tarjeta regalo', `<p role="status" aria-live="polite">Buscando la tarjeta emitida…</p>
    <section data-cards></section><button class="btn btn-secondary" data-retry hidden>Volver a consultar</button>
    <button class="btn btn-primary" data-print hidden>Imprimir</button>`);
  const get = selector => dialog.querySelector(selector);
  const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
  async function fetchCards() {
    get('[data-retry]').hidden = true;
    try {
      const cards = await load();
      if (!dialog.open) return;
      get('[data-cards]').replaceChildren();
      for (const card of cards) {
        const paper = document.createElement('div');
        paper.className = 'gift-paper';
        paper.innerHTML = '<b>Esencia Café</b><span>Tarjeta regalo</span><strong></strong><canvas aria-hidden="true"></canvas><code></code><small>Presenta este código al pagar en Esencia.</small>';
        paper.querySelector('strong').textContent = money(card.cents);
        paper.querySelector('code').textContent = card.code;
        get('[data-cards]').append(paper);
        try { await QRCode.toCanvas(paper.querySelector('canvas'), card.code, { width: 160, margin: 3 }); }
        catch { paper.querySelector('canvas').hidden = true; }
      }
      get('h2').textContent = cards.length === 1 ? 'Tarjeta emitida' : 'Tarjetas emitidas';
      get('[role=status]').textContent = '';
      get('[data-print]').hidden = false;
    } catch (error) {
      get('[role=status]').textContent = error.message || 'El cobro está registrado. Vuelve a consultar la tarjeta.';
      get('[data-retry]').hidden = false;
    }
  }
  get('[data-print]').onclick = () => window.print();
  get('[data-retry]').onclick = fetchCards;
  void fetchCards();
  await closed;
}
