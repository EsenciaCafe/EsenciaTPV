import QRCode from 'qrcode';
import './posGiftCard.css';

const money = cents => (cents / 100).toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });

export function openGiftCardSale({ staffId, issue, onIssued }) {
  if (document.querySelector('.gift-sale')) return;
  const key = 'tpv-gift-issue-v1-' + staffId;
  const read = suffix => JSON.parse(localStorage.getItem(key + suffix) || 'null');
  const dialog = document.createElement('dialog');
  dialog.className = 'gift-sale';
  dialog.setAttribute('aria-labelledby', 'gift-heading');
  document.body.append(dialog);
  let busy = false;
  function close() { if (!busy) dialog.close(); }
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.innerHTML = `
    <header><h2 id="gift-heading">Vender tarjeta regalo</h2><button class="btn btn-secondary" data-close aria-label="Cerrar">×</button></header>
    <form>
      <label>Importe en euros<input name="amount" class="editor-form-input" type="number" step="0.01" min="0.01" required inputmode="decimal" autofocus></label>
      <label>Medio de cobro<select name="tender" class="editor-form-input"><option>Efectivo</option><option>SumUp</option><option>BBVA</option></select></label>
      <p data-hint></p>
      <button class="btn btn-primary" type="submit">Confirmar cobro y emitir</button>
      <button class="btn btn-secondary" data-last type="button" hidden>Ver última tarjeta emitida</button>
    </form>
    <section data-receipt hidden aria-label="Tarjeta emitida">
      <div class="gift-paper"><b>Esencia Café</b><span>Tarjeta regalo</span><strong data-value></strong>
        <canvas aria-hidden="true"></canvas><code></code><small>Presenta este código al pagar en Esencia.</small>
        <small data-date></small></div>
      <button class="btn btn-secondary" data-print>Imprimir tarjeta</button>
      <button class="btn btn-primary" data-done>Tarjeta entregada</button>
    </section>
    <p role="status" aria-live="polite"></p>`;
  const get = selector => dialog.querySelector(selector);
  const form = get('form'), status = get('[role=status]'), submit = get('[type=submit]');
  let pending = read('-pending');
  const last = read('-last');
  function showForm() {
    if (pending) {
      form.amount.value = (pending.cents / 100).toFixed(2);
      form.tender.value = pending.tender;
    }
    form.amount.disabled = form.tender.disabled = !!pending;
    get('[data-hint]').textContent = pending
      ? 'Cobro ya confirmado. Recupera la misma emisión sin volver a cobrar.'
      : form.tender.value === 'Efectivo' ? 'Confirma cuando hayas recibido el efectivo.' : 'Cobra el importe en el datáfono y confirma aquí cuando aparezca el pago aprobado.';
    submit.textContent = pending ? 'Recuperar tarjeta' : 'Confirmar cobro y emitir';
    get('[data-last]').hidden = !last || !!pending;
  }
  async function deliver(request) {
    if (busy) return;
    busy = true;
    for (const button of dialog.querySelectorAll('button')) button.disabled = true;
    status.textContent = 'Consultando la emisión…';
    try {
      const card = await issue(request);
      get('code').textContent = card.code;
      get('[data-value]').textContent = money(card.cents);
      get('[data-date]').textContent = new Date(card.createdAt).toLocaleDateString('es-ES') + ' · ' + card.tender;
      const canvas = get('canvas');
      try { await QRCode.toCanvas(canvas, card.code, { width: 160, margin: 3 }); }
      catch { canvas.hidden = true; }
      form.hidden = true;
      get('[data-receipt]').hidden = false;
      get('h2').textContent = 'Tarjeta emitida';
      localStorage.setItem(key + '-last', JSON.stringify(request));
      status.textContent = '';
      onIssued({ id: request.requestId, cents: card.cents, tender: card.tender, created_at: card.createdAt });
    } catch (error) {
      status.textContent = error.message || 'No se ha podido confirmar la emisión. Reintenta.';
    } finally {
      busy = false;
      for (const button of dialog.querySelectorAll('button')) button.disabled = false;
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (busy) return;
    if (!pending) {
      const cents = Math.round(form.amount.valueAsNumber * 100);
      if (!Number.isSafeInteger(cents) || cents < 1 || cents > 2147483647) { status.textContent = 'Introduce un importe válido.'; return; }
      const request = { requestId: crypto.randomUUID(), cents, tender: form.tender.value };
      try { localStorage.setItem(key + '-pending', JSON.stringify(request)); }
      catch { status.textContent = 'No se pudo guardar la referencia del cobro en este terminal.'; return; }
      pending = request;
      showForm();
    }
    void deliver(pending);
  };
  form.tender.onchange = showForm;
  get('[data-close]').onclick = close;
  get('[data-done]').onclick = () => { localStorage.removeItem(key + '-pending'); close(); };
  get('[data-print]').onclick = () => window.print();
  get('[data-last]').onclick = () => deliver(last);
  showForm();
  dialog.showModal();
  if (pending) void deliver(pending);
}
