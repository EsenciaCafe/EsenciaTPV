import { validGiftStyle } from './giftDesign.js';
import { mountDesigns } from './giftPreview.js';
import './giftPreview.css';
import { GIFT_SENDER } from './giftCardEmail.js';
import './posGiftCard.css';

export const formatGiftMoney = cents => (cents / 100).toLocaleString('es-ES', { style: 'currency', currency: 'EUR' });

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

export function recipientForm(card, send, paper = null) {
  const form = document.createElement('form');
  form.className = 'gift-email-form';
  form.autocomplete = 'off';
  form.innerHTML = `<fieldset class="gift-options"><legend>Elige el diseño</legend></fieldset>
    <label>Correo del destinatario<input name="recipient" class="editor-form-input"
    type="email" placeholder="nombre@ejemplo.com" maxlength="254" inputmode="email" autocapitalize="none" spellcheck="false" required></label>
    <label>Dedicatoria (opcional)<textarea name="dedication" maxlength="180" rows="2" placeholder="Para ese desayuno que tenemos pendiente…"></textarea></label>
    <button class="btn btn-primary" type="submit">Enviar por correo</button><p role="status" aria-live="polite"></p>`;
  const recipient = form.elements.recipient, button = form.querySelector('[type=submit]'), status = form.querySelector('[role=status]');
  const history = card.deliveries || [];
  const sent = history.find(entry => entry.state === 'sent' && entry.recipient);
  const options = form.querySelector('fieldset'), note = form.elements.dedication;
  let requestId, repeatOf, design;
  const previousStyle = sent?.design || history[0]?.design || card.design;
  const preview = mountDesigns(options, {
    style:validGiftStyle(previousStyle) ? previousStyle : 'matcha',
    cents:card.cents, code:card.code,
    onChange:key=>{design=key;}
  });
  if (paper) paper.prepend(preview.picture,preview.printQR);
  note.value=sent?.dedication || '';
  const selectRecipient = () => {
    requestId = repeatOf = undefined;
    status.textContent = '';
    button.textContent = 'Enviar por correo';
    const address = recipient.value.trim().toLowerCase();
    const previous = history.find(entry => entry.recipient?.toLowerCase() === address);
    if (previous?.state === 'sending') {
      requestId = previous.attemptId;
      button.textContent = 'Consultar envío';
      status.textContent = 'Envío en curso.';
    } else if (previous?.state === 'sent' || previous?.state === 'unknown') {
      repeatOf = previous.attemptId;
      button.textContent = 'Reenviar por correo';
      if (previous.state === 'unknown') status.textContent = 'Gmail no confirmó el último envío. Comprueba si llegó antes de reenviar.';
    } else if (address && sent && !history.some(entry => entry.state === 'sent' && entry.recipient?.toLowerCase() === address)) {
      status.textContent = 'Enviarás el mismo código a otra dirección. El destinatario anterior podrá seguir usándolo.';
    }
  };
  recipient.oninput = selectRecipient;
  recipient.value = sent?.recipient || history[0]?.recipient || '';
  selectRecipient();
  form.onsubmit = async event => {
    event.preventDefault();
    if (button.disabled) return;
    const to = recipient.value.trim();
    button.disabled = recipient.disabled = options.disabled = note.disabled = true;
    status.textContent = 'Consultando el envío…';
    requestId ||= crypto.randomUUID();
    try {
      const result = await send({ code: card.code, to, requestId, repeatOf, design, dedication:note.value.trim() });
      if (result.state === 'sent' || result.state === 'unknown') {
        status.textContent = result.state === 'sent'
          ? (result.alreadySent ? `Ya se había enviado a ${to}. No se ha duplicado el envío.` : `Enviada a ${to}.`)
          : 'Gmail no confirmó el resultado. Comprueba si el destinatario la ha recibido antes de reenviarla.';
        repeatOf = result.attemptId;
        requestId = undefined;
        button.textContent = 'Reenviar por correo';
      } else if (result.state === 'sending') {
        status.textContent = 'Envío en curso. Puedes consultar su estado.';
        button.textContent = 'Consultar envío';
      } else {
        status.textContent = 'Gmail no aceptó el envío. Revisa la dirección y la conexión de correo en Ajustes.';
        requestId = repeatOf = undefined;
        button.textContent = 'Reintentar envío';
      }
    } catch (error) {
      status.textContent = error instanceof TypeError || error.name === 'TimeoutError'
        ? 'Se perdió la conexión. Consulta el envío con la misma dirección.' : error.message;
      button.textContent = 'Volver a intentar';
    } finally { button.disabled = recipient.disabled = options.disabled = note.disabled = false; }
  };
  return form;
}

export async function showGiftReceipt(load, send) {
  if (document.querySelector('.gift-sale')) return;
  const dialog = giftDialog('Tarjeta regalo', `<p role="status" aria-live="polite">Buscando la tarjeta emitida…</p>
    <section data-cards></section><button class="btn btn-secondary" data-retry hidden>Volver a consultar</button>
    <button class="btn btn-secondary" data-print hidden>Imprimir</button>`);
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
        paper.innerHTML = '<strong></strong><code></code>';
        paper.querySelector('strong').textContent = formatGiftMoney(card.cents);
        paper.querySelector('code').textContent = card.code;
        const group = document.createElement('div');
        group.className = 'gift-delivery';
        group.append(paper, recipientForm(card, send, paper));
        get('[data-cards]').append(group);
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

export async function configureGiftMail(call) {
  if (document.querySelector('.gift-sale')) return;
  const dialog = giftDialog('Correo de tarjetas regalo', `<form autocomplete="off">
    <p>Remitente<br><strong>${GIFT_SENDER}</strong></p>
    <label>Contraseña de aplicación de Google<input class="editor-form-input" type="password" name="password"
      required maxlength="32" autocomplete="new-password" spellcheck="false"></label>
    <a target="_blank" rel="noopener noreferrer" href="https://myaccount.google.com/apppasswords?authuser=${encodeURIComponent(GIFT_SENDER)}">Crear contraseña de aplicación en Google</a>
    <button type="submit" class="btn btn-primary">Conectar Gmail</button><p role="status" aria-live="polite"></p></form>`);
  const form = dialog.querySelector('form'), button = form.querySelector('button'), status = form.querySelector('[role=status]');
  let edited = false;
  form.onsubmit = async event => {
    event.preventDefault();
    if (button.disabled) return;
    edited = true;
    button.disabled = true;
    status.textContent = 'Verificando la conexión con Gmail…';
    const password = form.elements.password.value;
    form.elements.password.value = '';
    try {
      await call({ action: 'configure', password });
      status.textContent = 'Cuenta conectada. Ya puedes enviar las tarjetas desde caja.';
      button.textContent = 'Actualizar conexión';
    } catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  };
  try {
    const { connected } = await call({ action: 'status' });
    if (!edited) {
      status.textContent = connected ? 'Cuenta configurada.' : 'Pendiente de conectar.';
      if (connected) button.textContent = 'Actualizar conexión';
    }
  } catch (error) { if (!edited) status.textContent = error.message; }
}
