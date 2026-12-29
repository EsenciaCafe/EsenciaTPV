const labels = {
  issue: ['Regalo inicial','gift'],
  redemption: ['Pago en Esencia','cup'],
  top_up: ['Recarga','add']
};
// The service has already converted each date to the day in the Canary Islands.
const dayFormat = new Intl.DateTimeFormat('es-ES',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});

function row({kind,day,cents,balanceAfter},money) {
  const [label,icon] = labels[kind];
  const item = document.createElement('li');
  item.dataset.kind = kind;
  item.innerHTML = `<span class="entry-icon"><svg aria-hidden="true"><use href="#${icon}"/></svg></span>
    <span><b></b><time></time></span><span><strong></strong><small></small></span>`;
  item.querySelector('b').textContent = label;
  const time = item.querySelector('time');
  time.dateTime = day;
  time.textContent = dayFormat.format(new Date(day+'T00:00:00Z'));
  item.querySelector('strong').textContent = (cents>0 ? '+' : '−')+money(Math.abs(cents));
  item.querySelector('small').textContent = 'Saldo '+money(balanceAfter);
  return item;
}

export function setupMovements({read,money,onClose}) {
  const dialog = document.querySelector('#movements');
  const info = dialog.querySelector('#movements-info');
  const retry = dialog.querySelector('#movements-retry');
  const summary = dialog.querySelector('dl');
  const list = dialog.querySelector('ol');
  let request, snapshot;

  async function load() {
    request?.abort();
    const current = request = new AbortController();
    const timer = setTimeout(()=>current.abort(),14000);
    snapshot = null;
    retry.hidden = summary.hidden = list.hidden = true;
    info.textContent = 'Consultando movimientos…';
    try {
      const data = await read(current.signal);
      if (request!==current || !dialog.open) return;
      if (data.state==='voided' || data.state==='invalid') {
        snapshot = {state:data.state};
        dialog.close();
        return;
      }
      if (!data.movements?.length || !Number.isInteger(data.balance)) throw Error();
      const total = type => data.movements.reduce((sum,m)=>m.kind===type ? sum+Math.abs(m.cents) : sum,0);
      summary.querySelector('#available').textContent = money(data.balance);
      summary.querySelector('#spent').textContent = money(total('redemption'));
      summary.querySelector('#reloaded').textContent = money(total('top_up'));
      list.replaceChildren(...data.movements.map(entry=>row(entry,money)));
      info.textContent = '';
      summary.hidden = list.hidden = false;
      list.scrollTop = 0;
      list.tabIndex = list.scrollHeight>list.clientHeight ? 0 : -1;
      snapshot = {state:data.state,balance:data.balance};
    } catch {
      if (request===current && dialog.open) {
        info.textContent = 'No se pudieron consultar los movimientos. Comprueba tu conexión y vuelve a intentarlo.';
        retry.hidden = false;
      }
    } finally {
      clearTimeout(timer);
      if (request===current) request = null;
    }
  }

  for (const button of document.querySelectorAll('[aria-controls="movements"]')) {
    button.onclick = () => {
      if (dialog.open) return;
      dialog.showModal();
      void load();
    };
  }
  retry.onclick = load;
  dialog.querySelector('.close').onclick = () => dialog.close();
  dialog.onclick = event => {
    if (event.target!==dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientY<box.top || event.clientY>box.bottom ||
        event.clientX<box.left || event.clientX>box.right) dialog.close();
  };
  dialog.onclose = () => {
    if (dialog.open) return;
    request?.abort();
    request = null;
    list.replaceChildren();
    for (const value of summary.querySelectorAll('dd')) value.textContent = '';
    onClose(snapshot);
    snapshot = null;
  };
  return dialog;
}
