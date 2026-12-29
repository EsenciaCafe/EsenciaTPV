import { formatGiftMoney as money } from './posGiftCardUi.js';

function amountInCents(value, balance) {
  const parts = /^(\d{1,8})(?:[,.](\d{1,2}))?$/.exec(value.trim());
  if (!parts) return null;
  const cents = Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2,'0'));
  return cents > 0 && balance + cents <= 2147483647 ? cents : null;
}

export function showTopUp(pane, card, {register, cancel, refresh}) {
  const form = document.createElement('form');
  form.className = 'gr-topup';
  form.autocomplete = 'off';
  form.innerHTML = `
    <h4>Recargar tarjeta</h4>
    <fieldset data-edit>
      <label for="gr-amount">Importe de la recarga (€)</label>
      <input id="gr-amount" name="amount" inputmode="decimal" maxlength="11" placeholder="0,00" required>
      <div class="gr-amounts">
        ${[10,20,30,50].map(n=>'<button type="button" class="btn btn-secondary" data-amount="'+n+'">'+n+' €</button>').join('')}
      </div>
      <p class="gr-invalid" role="alert"></p>
      <fieldset class="gr-methods">
        <legend>Medio de cobro</legend>
        ${['Efectivo','BBVA','SumUp'].map(method=>'<label><input type="radio" name="tender" value="'+method+'" required><span>'+method+'</span></label>').join('')}
      </fieldset>
    </fieldset>
    <div class="gr-collect" hidden><span></span><strong></strong></div>
    <div class="gr-projection"><span>Saldo después de recargar</span><strong>—</strong></div>
    <p class="gr-shared">El QR no cambia. Quien tenga una copia o un enlace anterior podrá usar el nuevo saldo.</p>
    <p class="gr-instruction"></p>
    <p class="gr-problem" role="alert"></p>
    <button class="btn btn-primary" type="submit" disabled>Revisar recarga</button>
    <button class="btn btn-secondary" type="button" data-dismiss>Cancelar</button>`;
  pane.replaceChildren(form);
  const get = selector => form.querySelector(selector);
  const amount = form.elements.amount, edit = get('[data-edit]'), collect = get('.gr-collect');
  const submit = get('[type=submit]'), dismiss = get('[data-dismiss]'), problem = get('.gr-problem');
  let pending = false, attempt = null, attempted = false;

  function update() {
    const cents = amountInCents(amount.value,card.balance);
    get('.gr-projection strong').textContent = cents ? money(card.balance+cents) : '—';
    const invalid = !!amount.value && !cents;
    amount.setAttribute('aria-invalid',String(invalid));
    get('.gr-invalid').textContent = invalid ? 'Escribe un importe positivo con un máximo de dos decimales.' : '';
    for (const button of form.querySelectorAll('[data-amount]')) {
      button.setAttribute('aria-pressed',String(cents === Number(button.dataset.amount)*100));
    }
    submit.disabled = !cents || !form.elements.tender.value;
  }
  form.oninput = update;
  for (const button of form.querySelectorAll('[data-amount]')) {
    button.onclick = () => { amount.value=button.dataset.amount; update(); };
  }
  dismiss.onclick = () => {
    if (pending) return;
    if (attempted) return refresh();
    if (!attempt) return cancel();
    attempt = null;
    edit.hidden = edit.disabled = false;
    collect.hidden = true;
    get('.gr-instruction').textContent = '';
    submit.textContent = 'Revisar recarga';
    dismiss.textContent = 'Cancelar';
    update();
    amount.focus();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (pending || submit.disabled) return;
    if (!attempt) {
      const cents = amountInCents(amount.value,card.balance), tender = form.elements.tender.value;
      if (!cents || !tender) return;
      attempt = {action:'top_up',cardId:card.id,requestId:crypto.randomUUID(),cents,tender,
        expectedBalance:card.balance,expectedVersion:card.movements.length};
      edit.hidden = edit.disabled = true;
      collect.hidden = false;
      get('.gr-collect span').textContent = '•••• ' + card.ending + ' · ' + tender;
      get('.gr-collect strong').textContent = money(cents);
      get('.gr-instruction').textContent = tender === 'Efectivo' ? 'Confirma cuando hayas recibido el efectivo.'
        : 'Cobra primero en el datáfono de ' + tender + '. Confirma aquí solo cuando el pago esté aprobado.';
      submit.textContent = 'Ya he cobrado ' + money(cents);
      dismiss.textContent = 'Modificar';
      dismiss.focus();
      return;
    }
    pending = attempted = submit.disabled = dismiss.disabled = true;
    problem.textContent = '';
    submit.textContent = 'Registrando recarga…';
    try {
      await register(attempt);
    } catch (error) {
      // The response can disappear after commit. Keep the exact same request
      // id, amount, version and payment method for every retry.
      const uncertain = error instanceof TypeError || ['AbortError','TimeoutError','SyntaxError'].includes(error.name);
      problem.textContent = (uncertain ? 'No se pudo confirmar la recarga.' : error.message) +
        ' No vuelvas a cobrar. Comprueba los movimientos o reintenta el registro.';
      submit.textContent = 'Reintentar registro';
      dismiss.textContent = 'Ver movimientos';
      pending = submit.disabled = dismiss.disabled = false;
      dismiss.focus();
    }
  };
  update();
  amount.focus();
}
