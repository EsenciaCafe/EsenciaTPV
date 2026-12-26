import { formatGiftMoney as money, recipientForm } from './posGiftCardUi.js';
import './giftRegister.css';

const dateTime = new Intl.DateTimeFormat('es-ES', {
  timeZone: 'Atlantic/Canary', day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit'
});
const date = value => dateTime.format(new Date(value));
const kind = card => card.discount === 100 ? 'Invitación' : card.discount ? 'Descuento del ' + card.discount + ' %' : 'Venta';
const status = card => card.voidedAt ? 'Anulada' : card.balance ? 'Activa' : 'Agotada';
const deliveryLabels = {sent:'Enviada',sending:'En curso',failed:'Envío fallido',unknown:'Sin confirmar'};

function renderMailSummary(row, card) {
  const history = card.deliveries || [];
  const sent = history.filter(entry => entry.state === 'sent');
  const recipient = sent[0]?.recipient;
  const others = new Set(sent.map(entry => entry.recipient?.toLowerCase()).filter(Boolean)).size - 1;
  const summary = row.querySelector('.gr-mail');
  const label = summary.querySelector('span');
  if (sent.length) {
    label.textContent = recipient ? 'Enviada a ' + recipient + (others > 0 ? ' y ' + others + ' más' : '') : 'Enviada · Dirección no guardada';
  } else {
    label.textContent = history.length ? deliveryLabels[history[0].state] : 'Sin enviar';
  }
  const action = summary.querySelector('b');
  action.textContent = sent.length ? 'Reenviar' : 'Enviar';
  action.hidden = !card.balance || !!card.voidedAt;
}
const message = error => error instanceof TypeError || error.name === 'TimeoutError'
  ? 'Se perdió la conexión. Actualiza la lista para comprobar el saldo.' : error.message;

export function showGiftRegister(call) {
  const dialog = document.createElement('dialog');
  dialog.className = 'gift-register';
  dialog.setAttribute('aria-labelledby', 'gift-register-title');
  dialog.innerHTML = `
    <header>
      <h2 id="gift-register-title">Tarjetas regalo</h2>
      <button class="btn btn-secondary" type="button" aria-label="Cerrar" data-close>×</button>
    </header>
    <section data-list>
      <div class="gr-tools">
        <input type="search" placeholder="Código o correo" aria-label="Buscar por código o correo" maxlength="254" autocomplete="off" spellcheck="false">
        <select aria-label="Filtrar tarjetas">
          <option value="all">Todas</option><option value="available">Con saldo</option>
          <option value="invited">Invitaciones</option><option value="spent">Agotadas</option>
          <option value="voided">Anuladas</option>
        </select>
        <button type="button" class="btn btn-secondary" data-refresh aria-label="Actualizar lista" title="Actualizar lista">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M20 5v6h-6M20 11a8 8 0 1 0-2 7"/>
          </svg>
        </button>
      </div>
      <div class="gr-summary" hidden><span data-count></span><span>Saldo pendiente <strong></strong></span></div>
      <p class="gr-notice" role="status"></p>
      <div class="gr-rows"></div>
      <footer hidden>
        <button class="btn btn-secondary" data-prev>Anterior</button>
        <span></span>
        <button class="btn btn-secondary" data-next>Siguiente</button>
      </footer>
    </section>
    <section data-detail hidden>
      <button type="button" class="btn btn-secondary" data-back>‹ Volver a la lista</button>
      <h3></h3><p data-info></p><dl></dl>
      <p data-voided></p>
      <div class="gr-delivery">
        <div data-send></div>
        <details><summary></summary><div data-deliveries></div></details>
      </div>
      <button type="button" class="btn gr-void" data-start>Anular como prueba</button>
      <form class="gr-void-form" hidden>
        <p data-warning></p>
        <label>Escribe los 4 últimos caracteres del código
          <input required maxlength="4" pattern="[0-9A-Fa-f]{4}" autocomplete="off" autocapitalize="characters" spellcheck="false">
        </label>
        <p role="alert"></p>
        <div><button type="button" class="btn btn-secondary" data-cancel>Cancelar</button>
        <button type="submit" class="btn gr-confirm" disabled>Confirmar anulación</button></div>
      </form>
    </section>`;
  const get = selector => dialog.querySelector(selector);
  const list = get('[data-list]'), detail = get('[data-detail]'), rows = get('.gr-rows');
  const search = get('[type=search]'), filter = get('select'), notice = get('[role=status]');
  const form = get('.gr-void-form'), confirm = get('.gr-confirm'), last4 = form.querySelector('input'), back = get('[data-back]');
  let page = 0, request = 0, timer, busy = false, selected, previousRow;

  function showList() {
    detail.hidden = true;
    list.hidden = false;
    previousRow?.focus({preventScroll:true});
  }

  function showDeliveryHistory(card) {
    const history = card.deliveries;
    get('details').hidden = !history.length;
    get('summary').textContent = 'Historial de envíos (' + history.length + ')';
    const entries = get('[data-deliveries]');
    entries.replaceChildren();
    for (const entry of history) {
      const line = document.createElement('div');
      const text = document.createElement('span');
      text.textContent = entry.recipient || 'Dirección no guardada';
      const when = document.createElement('small');
      when.textContent = deliveryLabels[entry.state] + ' · ' + date(entry.createdAt);
      text.append(when);
      line.append(text);
      if (card.balance && !card.voidedAt && entry.recipient) {
        const choose = document.createElement('button');
        choose.className = 'btn btn-secondary';
        choose.textContent = 'Usar';
        choose.setAttribute('aria-label','Usar ' + entry.recipient);
        choose.onclick = () => {
          if (busy) return;
          const input = get('[data-send] input');
          input.value = entry.recipient;
          input.dispatchEvent(new Event('input'));
          input.focus();
        };
        line.append(choose);
      }
      entries.append(line);
    }
  }

  function showMail(card, row) {
    const pane = get('.gr-delivery'), send = get('[data-send]');
    card.deliveries ||= [];
    pane.hidden = false;
    send.replaceChildren();
    get('details').open = !card.balance || !!card.voidedAt;
    showDeliveryHistory(card);
    if (!card.balance || card.voidedAt) return;
    send.append(recipientForm(card, async ({to,requestId,repeatOf,design,dedication}) => {
      busy = back.disabled = get('[data-start]').disabled = true;
      try {
        const result = await call({action:'send_from_register',cardId:card.id,to,requestId,repeatOf,design,dedication});
        if (dialog.open && result.createdAt) {
          const entry = {recipient:to,attemptId:result.attemptId,createdAt:result.createdAt,state:result.state,
            design:result.design, dedication:result.dedication};
          const index = card.deliveries.findIndex(item => item.attemptId === result.attemptId);
          if (index >= 0) card.deliveries[index] = entry;
          else card.deliveries.unshift(entry);
          showDeliveryHistory(card);
          renderMailSummary(row,card);
        }
        return result;
      } finally {
        busy = back.disabled = get('[data-start]').disabled = false;
      }
    }));
  }

  function showDetail(card, button) {
    selected = card;
    previousRow = button;
    list.hidden = true;
    detail.hidden = false;
    form.hidden = true;
    get('h3').textContent = '•••• ' + card.ending + ' · ' + status(card);
    get('[data-info]').textContent = kind(card) + ' · ' + date(card.createdAt);
    const breakdown = [
      ['Saldo inicial',card.cents], ['Canjeado',card.cents - card.balance - card.voidedCents],
      ...(card.voidedAt ? [['Anulado',card.voidedCents]] : []), ['Saldo disponible',card.balance]
    ];
    const dl = get('dl');
    dl.replaceChildren();
    for (const [label, cents] of breakdown) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = label;
      dd.textContent = money(cents);
      dl.append(dt,dd);
    }
    get('[data-voided]').textContent = card.voidedAt ? 'Anulada como prueba el ' + date(card.voidedAt) + '.' : '';
    get('[data-start]').hidden = !card.balance || !!card.voidedAt;
    showMail(card,button);
    detail.scrollTop = 0;
    back.focus();
  }

  function renderRow(card) {
    const row = document.createElement('button');
    row.className = 'gr-row';
    row.innerHTML = `<span><b></b><small></small></span><span class="gr-state"></span>
      <span class="gr-initial"></span><strong></strong>
      <span class="gr-mail"><span></span><b></b></span><span aria-hidden="true">›</span>`;
    row.querySelector('b').textContent = '•••• ' + card.ending;
    row.querySelector('small').textContent = date(card.createdAt) + ' · ' + kind(card);
    row.querySelector('.gr-state').textContent = status(card);
    row.dataset.state = status(card);
    row.querySelector('.gr-initial').textContent = 'Inicial ' + money(card.cents);
    row.querySelector('strong').textContent = money(card.balance);
    row.querySelector('strong').setAttribute('aria-label','Saldo ' + money(card.balance));
    renderMailSummary(row,card);
    row.onclick = () => showDetail(card,row);
    rows.append(row);
  }

  async function load(nextPage = 0, feedback = '') {
    clearTimeout(timer);
    const current = ++request;
    get('.gr-summary').hidden = get('footer').hidden = true;
    rows.replaceChildren();
    notice.textContent = 'Consultando saldos…';
    try {
      const result = await call({action:'list_cards', page:nextPage, filter:filter.value, search:search.value.trim()});
      if (!dialog.open || request !== current) return;
      if (!result.cards.length && nextPage) return load(0,feedback);
      page = nextPage;
      get('.gr-summary').hidden = false;
      get('[data-count]').textContent = result.count === 1 ? '1 tarjeta' : result.count + ' tarjetas';
      get('.gr-summary strong').textContent = money(result.outstanding);
      notice.textContent = feedback || (result.count ? '' : search.value || filter.value !== 'all'
        ? 'No hay tarjetas que coincidan con la búsqueda.' : 'Todavía no se han emitido tarjetas.');
      result.cards.forEach(renderRow);
      rows.scrollTop = 0;
      const pages = Math.ceil(result.count / result.pageSize);
      get('footer').hidden = pages <= 1;
      get('footer span').textContent = (page + 1) + ' de ' + pages;
      get('[data-prev]').disabled = page === 0;
      get('[data-next]').disabled = page + 1 >= pages;
    } catch (error) {
      if (current === request) notice.textContent = feedback + ' ' + message(error);
    }
  }

  search.oninput = () => {
    request++;
    rows.replaceChildren();
    get('.gr-summary').hidden = get('footer').hidden = true;
    notice.textContent = 'Buscando…';
    clearTimeout(timer);
    timer = setTimeout(() => load(),250);
  };
  filter.onchange = () => load();
  get('[data-refresh]').onclick = () => load(page);
  get('[data-prev]').onclick = () => load(page - 1);
  get('[data-next]').onclick = () => load(page + 1);
  get('[data-close]').onclick = () => dialog.close();
  back.onclick = showList;
  get('[data-start]').onclick = () => {
    get('.gr-delivery').hidden = true;
    get('[data-start]').hidden = true;
    form.hidden = false;
    get('[data-warning]').textContent = 'Se anularán ' + money(selected.balance) +
      ' de saldo y el código dejará de funcionar. Es irreversible. Los cobros y canjes anteriores se conservan.';
    get('[role=alert]').textContent = '';
    last4.value = '';
    confirm.disabled = true;
    last4.focus();
  };
  get('[data-cancel]').onclick = () => {
    get('.gr-delivery').hidden = false;
    form.hidden = true;
    get('[data-start]').hidden = false;
    get('[data-start]').focus();
  };
  last4.oninput = () => {
    const match = last4.value.toUpperCase() === selected.ending.slice(-4);
    confirm.disabled = !match;
    get('[role=alert]').textContent = !match && last4.value.length === 4 ? 'Los caracteres no coinciden.' : '';
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || confirm.disabled || form.hidden) return;
    busy = true;
    confirm.disabled = back.disabled = last4.disabled = get('[data-cancel]').disabled = true;
    let feedback;
    try {
      const result = await call({action:'void_test',cardId:selected.id,last4:last4.value,expectedBalance:selected.balance});
      feedback = result.alreadyVoided ? 'La tarjeta ya estaba anulada.' : 'Tarjeta ' + selected.ending + ' anulada. Saldo retirado ' + money(result.voidedCents) + '.';
    } catch (error) {
      feedback = message(error);
    } finally {
      busy = back.disabled = last4.disabled = get('[data-cancel]').disabled = false;
    }
    if (!dialog.open) return;
    showList();
    get('[data-refresh]').focus();
    await load(page,feedback);
  };
  dialog.onclose = () => { clearTimeout(timer); dialog.remove(); };
  document.body.append(dialog);
  dialog.showModal();
  void load();
  return dialog;
}
