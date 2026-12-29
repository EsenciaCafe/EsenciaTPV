const symbols = {
  shift: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  cash: '<path d="M4 13l1.5-6h13l1.5 6M8 3h7v4M7.5 10H9m3 0h1.5M10 17h4"/><rect x="2.5" y="13" width="19" height="8" rx="2"/>',
  sales: '<path d="M3 3v16a2 2 0 0 0 2 2h16M8 15v-4m5 4V5m5 10V8"/>',
  gift: '<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M2 12h20M10 5v14M10 12C2 12 7 5 10 12c3-7 8 0 0 0Z"/>',
  mail: '<rect x="2.5" y="4.5" width="19" height="15" rx="2.5"/><path d="m3.5 6 8.5 6 8.5-6"/>',
  club: '<path d="M12 20.5 4 13a5.6 5.6 0 0 1 8-8 5.6 5.6 0 0 1 8 8Z"/>',
  items: '<path d="m3.5 7 8.5-5 8.5 5v10L12 22l-8.5-5ZM4 7l8 5 8-5M12 12v10m-4-17.5 8 5"/>',
  menu: '<path d="M12 6C9 4 6 4 2 4.5v15C6 19 9 19 12 21c3-2 6-2 10-1.5v-15C18 4 15 4 12 6Zm0 0v15"/>',
  staff: '<circle cx="9" cy="8" r="3.5"/><path d="M2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1m0-15a3.5 3.5 0 0 1 0 6.5m2 3a5 5 0 0 1 4 5"/>',
  customers: '<rect x="5" y="3" width="15" height="18" rx="2"/><path d="M3 7h3m-3 5h3m-3 5h3m3.5-1a3.5 3 0 0 1 7 0"/><circle cx="13" cy="9" r="2"/>',
  fiscal: '<path d="M5 4a2 2 0 0 1 2-2h7l5 5v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Zm9-2v5h5M9 12h6m-6 4h4"/>',
  accounting: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M8 7h8m-8 5h.2m3.8 0h.2m3.8 0h.2M8 16h.2m3.8 0h.2m3.8 0h.2"/>',
  table: '<path d="M3 10h18M5 10V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v3M6 10l-2 9m14-9 2 9M6 14h12"/>',
  display: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" stroke="none"/>',
  printer: '<path d="M6 8V3h12v5M6 17H3a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-3M17 11h1"/><rect x="6" y="14" width="12" height="7" rx="1"/>',
  offline: '<path d="M6 18a5 5 0 0 1-.7-9.9A7 7 0 0 1 19 10a4 4 0 0 1-1 8M9 16l2.5 2.5L16 14"/>',
  export: '<path d="M12 3v12m-5-5 5 5 5-5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4"/>',
  reset: '<path d="M3 4v6h6m-6 0a9 9 0 1 1 1 7"/>',
  arrow: '<path d="m9 6 6 6-6 6"/>',
  external: '<path d="M6 18 18 6M7 6h11v11"/>'
};

function icon(name) {
  return `<svg class="settings-symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${symbols[name]}</svg>`;
}

function group(key, title, ...rows) {
  const content = rows.filter(Boolean).join('');
  return content ? `<section class="settings-group" aria-labelledby="group-${key}">
    <h2 id="group-${key}">${title}</h2><div class="settings-group-list">${content}</div>
  </section>` : '';
}

function action(id, symbol, label, { hint, value, end = 'arrow' } = {}) {
  return `<button class="settings-entry" id="${id}" type="button" aria-label="${label}"${hint ? ` aria-describedby="${id}-hint"` : ''}>
    ${icon(symbol)}
    <span class="settings-caption">${label}${hint ? `<small id="${id}-hint">${hint}</small>` : ''}</span>
    ${value ? `<span class="settings-value">${value}</span>` : ''}
    ${end ? icon(end) : ''}
  </button>`;
}

const money = new Intl.NumberFormat('es-ES', {style:'currency', currency:'EUR'});
function shiftRow(shift) {
  const since = shift.lastClosure?.closedAt
    ? 'Desde las ' + new Date(shift.lastClosure.closedAt).toLocaleTimeString('es-ES', { hour:'2-digit', minute:'2-digit' })
    : 'Hoy';
  return `<div class="settings-entry">
    ${icon('shift')}
    <span class="settings-caption">Turno actual<small>${since} · ${shift.tickets}&nbsp;${shift.tickets === 1 ? 'ticket' : 'tickets'}</small></span>
    <strong class="settings-net">${money.format(shift.net)}</strong>
  </div>`;
}

function deviceRows(state, escapeHtml) {
  const options = state.tables.map(table => {
    const status = table.status === 'occupied' ? 'Ocupada' : table.status === 'pending-bill' ? 'Cuenta' : 'Libre';
    return `<option value="${escapeHtml(table.id)}" ${state.selectedTableId === table.id ? 'selected' : ''}>${escapeHtml(table.name)} (${status})</option>`;
  }).join('');
  const themes = [['light','Claro'],['dark','Oscuro'],['system','Sistema']].map(([key, label]) => {
    const active = state.theme === key;
    return `<button type="button" class="theme-btn-opt${active ? ' active' : ''}" data-theme="${key}" aria-pressed="${active}">${label}</button>`;
  }).join('');
  return `<div class="settings-entry settings-table">
      ${icon('table')}<label for="settings-table-select">Mesa activa</label>
      <select id="settings-table-select">
        <option value="direct" ${state.selectedTableId === null ? 'selected' : ''}>Venta directa</option>
        ${options}
      </select>
    </div>
    <div class="settings-entry settings-theme">
      ${icon('display')}<span id="settings-theme-label">Tema</span>
      <div class="theme-select-group" role="group" aria-labelledby="settings-theme-label">${themes}</div>
    </div>
    <div class="settings-entry">${icon('printer')}<span class="settings-caption">Impresoras</span>
      <span class="settings-value">Sin vincular</span>
    </div>`;
}

function isReady(offline, legal) {
  return offline.available && offline.hasCatalog && offline.hasOperationalSnapshot && offline.hasStaff && legal;
}

// Keep time-sensitive actions on the first screen even when diagnostics are closed.
function offlineActions(offline, online) {
  const emergency = offline.designated && offline.degraded && offline.mode !== 'emergency';
  const count = Number(offline.pending || 0);
  const conflicts = Number(offline.conflicts || 0);
  const sync = online && offline.mode !== 'emergency' && count > 0;
  if (!emergency && !sync && !conflicts) return '';
  const message = [
    count && `${count} ${count === 1 ? 'operación pendiente' : 'operaciones pendientes'}`,
    conflicts && `${conflicts} ${conflicts === 1 ? 'conflicto' : 'conflictos'}`
  ].filter(Boolean).join(' · ');
  return `<div class="settings-attention">
    ${message ? `<strong>${message}</strong>` : ''}
    ${emergency ? '<button type="button" class="btn btn-primary" id="offline-settings-activate-btn">Activar emergencia</button>' : ''}
    ${sync ? `<button type="button" class="btn btn-secondary" id="offline-settings-sync-btn" ${offline.syncing ? 'disabled' : ''}>${offline.syncing ? 'Sincronizando…' : 'Sincronizar ahora'}</button>` : ''}
  </div>`;
}

export function renderSettingsHome({store, giftService, invoices, club, escapeHtml, online}) {
  const {state} = store;
  const {offline} = state;
  const gifts = giftService && state.auth.profile?.role === 'admin';
  const catalog = store.canManageCatalog();
  const staff = store.canManageStaff();
  const loyalty = store.canManageLoyalty();
  return `<div class="settings-home">
    <div class="settings-grid">
      <div id="settings-connectivity">${offlineActions(offline, online)}</div>
      ${group('cash', 'Caja y ventas',
        shiftRow(store.getActiveShiftSummary()),
        store.canCloseCash() && action('settings-to-cierre','cash','Cierre de caja'),
        store.canViewReports() && action('settings-to-informes','sales','Informes de ventas'))}
      ${group('customers', gifts ? (loyalty ? 'Tarjetas y fidelidad' : 'Tarjetas regalo') : 'Fidelidad',
        gifts && action('gift-register-open','gift','Tarjetas regalo',{hint:'Saldos, movimientos y recargas'}),
        gifts && action('settings-gift-mail','mail','Correo de tarjetas regalo'),
        loyalty && action('settings-to-fidelidad','club',club ? 'Club Esencia' : 'Fidelidad'))}
      ${group('shop', catalog ? (staff ? 'Catálogo y equipo' : 'Catálogo') : 'Equipo',
        catalog && action('settings-to-articulos','items','Artículos'),
        catalog && action('settings-to-menu-manager','menu','Menú de clientes',{hint:'Disponibilidad y promociones'}),
        staff && action('settings-to-staff','staff','Personal y PIN'))}
      ${group('billing', 'Facturación',
        invoices && action('settings-invoice-customers','customers','Clientes de facturación'),
        store.canManageAccounting() && action('settings-to-legal','fiscal','Datos fiscales'),
        action('settings-open-accounting','accounting','Contabilidad',{hint:'Requiere PIN de administrador',end:'external'}))}
      ${group('device', 'Este dispositivo', deviceRows(state, escapeHtml))}
      ${group('maintenance','Mantenimiento',
        action('settings-to-offline','offline','Trabajo sin conexión',{value:readinessLabel(store)}),
        action('offline-export-btn','export','Exportar respaldo',{end:null}),
        store.canResetTerminal() && action('settings-reset-btn','reset','Restablecer terminal',{hint:'Borra los tickets y las transacciones',end:null}))}
    </div>
  </div>`;
}

function readinessLabel(store) {
  return isReady(store.state.offline, store.hasValidLegalProfile()) ? 'Preparado' : 'Incompleto';
}

function diagnostics(store, online) {
  const {offline, auth} = store.state;
  const legal = store.hasValidLegalProfile();
  const ready = isReady(offline, legal);
  return `${offlineActions(offline, online)}
      <section class="offline-readiness-card">
        <div class="offline-readiness-card__head">
          <div>
            <strong>${offline.designated ? 'TPV de emergencia' : 'Dispositivo sin designar'}</strong>
            <span>Solo el TPV de emergencia puede cobrar sin conexión.</span>
          </div>
          <span class="offline-readiness-pill ${ready ? 'is-ready' : ''}">${ready ? 'Preparado' : 'Incompleto'}</span>
        </div>
        <div class="offline-readiness-grid">
          <span>Base local <strong>${offline.available ? 'Disponible' : 'No disponible'}</strong></span>
          <span>Almacenamiento <strong>${offline.persistent ? 'Persistente' : 'Estándar'}</strong></span>
          <span>Espacio local <strong>${offline.storageQuota ? `${(Number(offline.storageUsage || 0) / 1048576).toFixed(1)} MB usados` : 'No disponible'}</strong></span>
          <span>Perfil fiscal <strong>${legal ? 'Válido' : 'Incompleto'}</strong></span>
          <span>Pendientes <strong>${Number(offline.pending || 0)}</strong></span>
          <span>Conflictos <strong>${Number(offline.conflicts || 0)}</strong></span>
        </div>
        <small>${offline.lastSyncAt ? 'Última sincronización el ' + new Date(offline.lastSyncAt).toLocaleString('es-ES') : 'Aún no se ha registrado ninguna sincronización.'}</small>
        ${auth.role === 'admin' ? `<div class="offline-readiness-actions">
          <button type="button" class="btn btn-secondary" id="offline-designate-btn">${offline.designated ? 'Quitar designación' : 'Designar este TPV'}</button>
        </div>` : ''}
      </section>`;
}

export function renderOfflineSettings(store, backArrow, online) {
  return `<div class="view-container">
    <div class="settings-nav-header">
      <button type="button" class="settings-back-arrow-btn" id="settings-back-btn">${backArrow} Ajustes</button>
    </div>
    <h2 class="settings-nav-title">Trabajo sin conexión</h2>
    <div class="settings-editor-container settings-offline" id="settings-connectivity">${diagnostics(store, online)}</div>
  </div>`;
}

// Status events do not redraw the app. Keep the table selector, scroll and current focus intact.
export function updateSettingsConnectivity(store, online, bindControls) {
  const panel = document.getElementById('settings-connectivity');
  if (!panel) return;
  const badge = document.querySelector('#settings-to-offline .settings-value');
  if (badge) badge.textContent = readinessLabel(store);
  const next = panel.cloneNode(false);
  next.innerHTML = badge ? offlineActions(store.state.offline, online) : diagnostics(store, online);
  if (panel.isEqualNode(next)) return;
  panel.replaceChildren(...next.childNodes);
  bindControls(panel);
}
