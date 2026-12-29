import test from 'node:test';
import assert from 'node:assert/strict';
import { renderSettingsHome, renderOfflineSettings } from '../src/settingsHome.js';

function setup(role = 'admin') {
  const admin = () => role === 'admin';
  const store = {
    state: {
      auth: { role, profile: { role } },
      offline: { mode: 'online', available: true, hasCatalog: true, hasStaff: true, hasOperationalSnapshot: true },
      tables: [], selectedTableId: null, theme: 'dark'
    },
    canManageCatalog: admin, canManageStaff: admin, canResetTerminal: admin, canManageAccounting: admin,
    canManageLoyalty: () => true, canCloseCash: () => true, canViewReports: () => true,
    hasValidLegalProfile: () => true, getActiveShiftSummary: () => ({ net: 9.5, tickets: 1 })
  };
  return {
    store,
    home: (options = {}) => renderSettingsHome({
      store, club: true, giftService: true, invoices: true, online: true, ...options
    })
  };
}

test('Ajustes agrupa el listado y el correo de tarjetas sin duplicar controles', () => {
  const {home} = setup();
  const html = home();
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.match(html, /id="group-customers"[^]*?id="gift-register-open"[^]*?id="settings-gift-mail"/);
  for (const id of ['settings-to-cierre','settings-to-informes','settings-to-articulos','settings-to-menu-manager',
    'settings-to-staff','settings-invoice-customers','settings-to-legal','settings-open-accounting',
    'settings-to-fidelidad','settings-to-offline','settings-table-select','offline-export-btn','settings-reset-btn']) {
    assert.ok(ids.includes(id), id);
  }
  assert.match(html, /9,50\s*€/);
  assert.match(html, /1&nbsp;ticket</);
  assert.doesNotMatch(html, /offline-readiness-grid/);
  assert.doesNotMatch(home({giftService:false, invoices:false}), /gift-register-open|settings-gift-mail|settings-invoice-customers/);
});

test('El encargado conserva sus accesos y no recibe los controles de administración', () => {
  const {store, home} = setup('manager');
  assert.doesNotMatch(home(), /gift-register-open|settings-gift-mail|settings-reset-btn|settings-to-staff|settings-to-articulos|settings-to-legal/);
  assert.match(home(), /settings-to-fidelidad/);
  assert.match(home(), /settings-to-cierre/);
  assert.doesNotMatch(renderOfflineSettings(store, '', true), /offline-designate-btn/);
  store.canManageLoyalty = () => false;
  assert.doesNotMatch(home(), /group-shop|group-customers/);
});

test('Emergencia y sincronización se ofrecen en Ajustes según el estado del terminal', () => {
  const {store, home} = setup();
  const {offline} = store.state;
  const actions = /offline-settings-activate-btn|offline-settings-sync-btn/;
  assert.doesNotMatch(home(), actions);
  Object.assign(offline, {degraded:true, pending:2});
  assert.doesNotMatch(home({online:false}), actions);
  offline.designated = true;
  assert.match(home({online:false}), /offline-settings-activate-btn/);
  assert.match(home(), /offline-settings-sync-btn/);
  const panel = renderOfflineSettings(store, '', true);
  assert.match(panel, /offline-designate-btn/);
  assert.match(panel, /offline-settings-activate-btn/);
  assert.match(panel, /offline-readiness-grid/);
  offline.mode = 'emergency';
  // During an emergency, the app-wide banner already provides the sync button.
  assert.doesNotMatch(home(), actions);
});
