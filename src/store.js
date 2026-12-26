import { kitchenSelectionError, kitchenSnapshot, isLinkedKitchenOption } from './kitchenCatalog.js';
import { fetchCheckoutTable, sameCheckoutItems, checkoutSnapshot } from './kdsCheckout.js';
import { promotionDiscount } from './clubPromotionMath.js';
import { buildPaymentCorrection, paymentCorrectionSnapshot } from './paymentCorrection.js';
import {clubServerEnabled, serverClubAction} from './clubServerTransport.js';
import { GIFT_ARTICLE_ID, giftDiscountCents, hasDiscountedGift, hasGiftArticle } from './giftArticle.js';
import { callPosGiftCard } from './posGiftCards.js';
import {
  loadCatalog,
  upsertCategory,
  deleteCategory as dbDeleteCategory,
  upsertMenuItem,
  upsertModifier,
  deleteModifier as dbDeleteModifier,
  upsertGridItems,
  deleteGridItems,
  loadTPVState,
  saveTPVState,
  upsertReceiptTicket,
  upsertSaleRecord,
  correctSalePayments,
  finalizeOnlineSale,
  mapFiscalDocument,
  loadSalesByDateRange,
  loadSaleById,
  loadCashClosures,
  upsertCashClosure,
  loadSquareGiftCardEvents,
  setOfflineDeviceDesignation,
  loadStaffProfiles,
  findStaffByPin,
  upsertStaffProfile,
  deleteStaffProfile as dbDeleteStaffProfile
} from './db.js';
import { supabase } from './supabase.js';
import { notifyTelegramTicketCleared } from './telegramEmptyOrders.js';
import { notifyTelegramCashClosure } from './telegramCashClosures.js';
import {
  getSignedChargedPaymentAmount,
  getSignedPaymentAmount
} from './paymentAccounting.js';
import { createOrderFingerprint } from './orderIdentity.js';
import {
  activateEmergencySession,
  cacheCatalogSnapshot,
  cacheClosuresSnapshot,
  cacheOperationalSnapshot,
  cacheStaffSnapshot,
  completeEmergencySession,
  createEmergencyFiscalDocument,
  createUuid,
  exportEmergencyBackup,
  findCachedStaffByPin,
  getLocalReadiness,
  initializeLocalDatabase,
  loadCachedBootstrap,
  persistClosureLocally,
  persistSaleLocally,
  queueSharedState,
  setEmergencyDesignation
} from './localDb.js';
import { SyncCoordinator } from './syncCoordinator.js';


const DINING_STATE_STORAGE_KEY = 'tpv-dining-state-v1';
const STAFF_SESSION_STORAGE_KEY = 'tpv-staff-session-v1';
const SYNC_CLIENT_STORAGE_KEY = 'tpv-sync-client-id-v1';

const wait = (delay) => new Promise(resolve => setTimeout(resolve, delay));

function formatLocalDateKey(date = new Date()) {
  const value = new Date(date);
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function shiftDateKey(dateKey, days) {
  const [year, month, day] = String(dateKey || '').split('-').map(Number);
  const value = new Date(year, (month || 1) - 1, (day || 1) + days, 12, 0, 0, 0);
  return formatLocalDateKey(value);
}

const DEFAULT_ROLE_PERMISSIONS = {
  admin: {
    accessSettings: true,
    manageCatalog: true,
    manageAccounting: true,
    viewReports: true,
    closeCash: true,
    issueRefunds: true,
    resetTerminal: true,
    manageStaff: true,
    managePermissions: true,
    manageLoyalty: true
  },
  manager: {
    accessSettings: true,
    manageCatalog: false,
    manageAccounting: false,
    viewReports: true,
    closeCash: true,
    issueRefunds: true,
    resetTerminal: false,
    manageStaff: false,
    managePermissions: false,
    manageLoyalty: true
  },
  staff: {
    accessSettings: false,
    manageCatalog: false,
    manageAccounting: false,
    viewReports: false,
    closeCash: false,
    issueRefunds: false,
    resetTerminal: false,
    manageStaff: false,
    managePermissions: false,
    manageLoyalty: false
  }
};

const createInitialTables = () => [
  ...Array.from({ length: 12 }, (_, i) => ({
  id: i + 1,
  name: `Mesa ${i + 1}`,
  type: 'table',
  status: 'available', // 'available' | 'occupied' | 'pending-bill'
  items: []
  })),
  ...Array.from({ length: 8 }, (_, i) => ({
    id: 101 + i,
    name: `Take Away ${i + 1}`,
    type: 'takeaway',
    status: 'available',
    items: []
  }))
];

// simple pub/sub store for state management
class Store {
  constructor() {
    let initialTheme = 'system';
    if (typeof window !== 'undefined' && window.localStorage) {
      initialTheme = window.localStorage.getItem('tpv-theme') || 'system';
    }

    // Initial State — catalog data will be replaced by Supabase on loadFromSupabase()
    this.state = {
      theme: initialTheme,
      activeTab: 'inicio',           // 'mesas' | 'inicio' | 'transacciones' | 'ajustes'
      activePosTab: 'atajos',       // 'teclado' | 'atajos' | 'productos'
      selectedTableId: null,        // null = Venta Directa (Bar)
      gridPath: ['root'],          // Navigation path for the 3x3 grid
      settingsPath: [],            // Nested settings tree path
      isEditingGrid: false,        // Grid shortcut editing mode
      
      // 12 tables for our cafe
      tables: createInitialTables(),
      kdsState: {},
      
      // Direct Sale (Venta Directa) ticket when no table is selected
      directSaleTicket: {
        items: []
      },

      // Completed transactions loaded for the operational or selected date ranges.
      transactions: [],
      selectedTransactionDate: formatLocalDateKey(),
      salesHistoryLoading: false,

      // Fiscal / Legal Details (Default to Tenerife IGIC 7%)
      legal: {
        businessName: "",
        companyName: "",
        nif: "",
        address: "",
        taxName: "IGIC",
        taxRate: 7
      },

      // ── CATALOG DATA (loaded from Supabase) ─────────────────
      categories: [],
      modifiers: [],
      menuItems: [],
      gridItems: {},
      staffProfiles: [],
      cashClosures: [],
      squareGiftCardEvents: [],
      posGiftIssues: [],
      rolePermissions: JSON.parse(JSON.stringify(DEFAULT_ROLE_PERMISSIONS)),

      // ── REPORT NAVIGATION ─────────────────────────────────────
      // ISO date string YYYY-MM-DD (default = today)
      selectedReportDate: formatLocalDateKey(),
      // Month string YYYY-MM (default = current month)
      selectedReportMonth: new Date().toISOString().slice(0, 7),

      auth: {
        profile: null,
        role: null,
        isLoading: true
      },
      offline: {
        available: false,
        persistent: false,
        designated: false,
        mode: 'online',
        degraded: false,
        syncing: false,
        pending: 0,
        conflicts: 0,
        lastSyncAt: null,
        deviceId: null,
        sessionId: null,
        error: null
      }
    };
    
    this.restoreDiningState();
    this.salesPersistenceReady = false;
    this.cashClosurePersistenceReady = false;
    this.syncClientId = this.getSyncClientId();
    this.tableSyncFingerprints = new Map();
    this.refreshTableSyncFingerprints();
    this.lastLocalPersistSnapshot = '';
    this.lastRemotePersistSnapshot = '';
    this.pendingRemotePersist = null;
    this.remotePersistTimer = null;
    this.remotePersistInFlight = false;
    this.resumeSyncTimer = null;
    this.resumeSyncNeedsSales = false;
    this.realtimeReconnectTimer = null;
    this.salesRefreshTimer = null;
    this.saleRefreshTimers = new Map();
    this.pendingSaleWrites = new Map();
    this.salesRangeRequests = new Map();
    this.loadedSalesRanges = [];
    this.salesRangeLoadCount = 0;
    this.realtimeStatus = 'CLOSED';
    this.listeners = [];
    this.syncCoordinator = new SyncCoordinator({
      onStatusChange: status => this.handleOfflineStatusChange(status)
    });
    this.setupResumeSync();
  }

  async initializeLocalPersistence() {
    try {
      const initialized = await initializeLocalDatabase();
      const cached = initialized.available ? await loadCachedBootstrap() : null;
      this.state.offline = {
        ...this.state.offline,
        available: initialized.available,
        persistent: initialized.persistent,
        designated: cached?.device?.designated === true,
        deviceId: cached?.device?.id || null,
        mode: cached?.offlineStatus?.mode || 'online',
        sessionId: cached?.offlineStatus?.sessionId || null,
        lastSyncAt: cached?.offlineStatus?.lastSyncAt || null,
        pending: Number(cached?.pending || 0)
      };

      if (cached?.catalog) {
        this.state.categories = cached.catalog.categories || [];
        this.state.menuItems = cached.catalog.menuItems || [];
        this.state.modifiers = cached.catalog.modifiers || [];
        this.state.gridItems = cached.catalog.gridItems || {};
      }
      if (Array.isArray(cached?.staff)) this.state.staffProfiles = cached.staff;
      if (Array.isArray(cached?.closures)) {
        this.state.cashClosures = cached.closures;
        this.cashClosurePersistenceReady = true;
      }
      if (cached?.operational) this.applyCachedOperationalState(cached.operational);
      if (Array.isArray(cached?.transactions) && cached.transactions.length > 0) {
        const merged = new Map(this.state.transactions.map(transaction => [transaction.id, transaction]));
        cached.transactions.forEach(transaction => merged.set(transaction.id, transaction));
        this.state.transactions = this.sortTransactions([...merged.values()]);
      }

      await this.refreshOfflineReadiness({ notify: false });
      return initialized.available;
    } catch (error) {
      console.warn('[Offline] No se pudo iniciar IndexedDB.', error);
      this.state.offline = { ...this.state.offline, available: false, error: error.message };
      return false;
    }
  }

  applyCachedOperationalState(snapshot = {}) {
    if (Array.isArray(snapshot.tables) && snapshot.tables.length > 0) {
      this.state.tables = snapshot.tables.map(table => ({
        ...table,
        items: this.sortTicketItemsForService(table.items || [])
      }));
      this.refreshTableSyncFingerprints();
    }
    if (snapshot.directSaleTicket && Array.isArray(snapshot.directSaleTicket.items)) {
      this.state.directSaleTicket = snapshot.directSaleTicket;
    }
    if (Array.isArray(snapshot.transactions)) this.state.transactions = this.sortTransactions(snapshot.transactions);
    if (Array.isArray(snapshot.posGiftIssues)) this.state.posGiftIssues = snapshot.posGiftIssues;
    if (snapshot.legal && typeof snapshot.legal === 'object') this.state.legal = { ...this.state.legal, ...snapshot.legal };
    if (snapshot.rolePermissions) this.state.rolePermissions = this.mergeRolePermissions(snapshot.rolePermissions);
    if (snapshot.kdsState && typeof snapshot.kdsState === 'object') this.state.kdsState = snapshot.kdsState;
  }

  handleOfflineStatusChange(status = {}) {
    const wasEmergency = this.state.offline.mode === 'emergency';
    this.state.offline = {
      ...this.state.offline,
      ...(status.readiness || {}),
      ...(typeof status.degraded === 'boolean' ? { degraded: status.degraded } : {}),
      ...(typeof status.syncing === 'boolean' ? { syncing: status.syncing } : {}),
      ...(Number.isFinite(status.pending) ? { pending: status.pending } : {}),
      ...(status.error ? { error: status.error } : {})
    };
    this.emitChange({ source: 'offline-status', renderScope: 'status' });
    if (wasEmergency && this.state.offline.mode === 'online' && Number(this.state.offline.pending || 0) === 0) {
      void this.reconcileAfterEmergencySync();
    }
  }

  async reconcileAfterEmergencySync() {
    try {
      await this.refreshSharedStateFromSupabase({ silent: true });
      const endDate = shiftDateKey(formatLocalDateKey(), 1);
      const startDate = shiftDateKey(endDate, -30);
      await this.loadSalesRange(startDate, endDate, {
        force: true,
        notify: false,
        replaceAll: true,
        source: 'offline-reconciled'
      });
      const offlineTickets = this.state.transactions.filter(transaction => (
        transaction.offlineSessionId && transaction.receiptToken
      ));
      await Promise.all(offlineTickets.map(transaction => this.publishReceiptTicket(transaction)));
      await cacheOperationalSnapshot(this.getPersistPayload());
      this.emitChange({ source: 'offline-reconciled' });
    } catch (error) {
      console.warn('[Offline] No se pudo descargar el estado definitivo.', error);
    }
  }

  async refreshOfflineReadiness({ notify = true } = {}) {
    const readiness = await getLocalReadiness();
    this.state.offline = { ...this.state.offline, ...readiness };
    if (notify) this.emitChange({ source: 'offline-status', renderScope: 'status' });
    return readiness;
  }

  isEmergencyMode() {
    return this.state.offline.mode === 'emergency';
  }

  hasValidLegalProfile() {
    const legal = this.state.legal || {};
    return Boolean(legal.businessName && legal.companyName && legal.nif && legal.address && legal.taxName);
  }

  canUseExternalServices() {
    return !this.isEmergencyMode()
      && !this.state.offline.degraded
      && typeof navigator !== 'undefined'
      && navigator.onLine !== false;
  }

  canProcessSales() {
    if (this.isEmergencyMode()) {
      return this.state.offline.designated && this.hasValidLegalProfile();
    }
    if (this.state.offline.degraded) return false;
    return typeof navigator === 'undefined' || navigator.onLine !== false;
  }

  async setEmergencyDeviceDesignation(designated) {
    if (this.state.auth.role !== 'admin') return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('La designacion inicial debe hacerse con conexion.');
    }
    await setOfflineDeviceDesignation(this.state.offline.deviceId, designated);
    const device = await setEmergencyDesignation(designated);
    if (!device) return false;
    await this.refreshOfflineReadiness({ notify: false });
    this.emitChange({ source: 'offline-settings' });
    return true;
  }

  async verifyEmergencyPin(pinCode) {
    if (typeof navigator !== 'undefined' && navigator.onLine !== false) {
      try {
        const profile = await findStaffByPin(pinCode);
        if (profile && ['admin', 'manager'].includes(profile.role)) return profile;
      } catch (_) {
        // Fall through to the cached directory.
      }
    }
    return findCachedStaffByPin(pinCode, ['admin', 'manager']);
  }

  async activateEmergencyMode(profile) {
    const readiness = await getLocalReadiness();
    if (!readiness.designated) throw new Error('Este no es el dispositivo de emergencia.');
    if (!readiness.hasCatalog || !readiness.hasOperationalSnapshot || !readiness.hasStaff) {
      throw new Error('La copia local no esta completa. Conecta el dispositivo y sincronizalo antes.');
    }
    if (!this.hasValidLegalProfile()) throw new Error('Faltan los datos fiscales reales en la copia local.');
    const status = await activateEmergencySession(profile);
    this.state.offline = {
      ...this.state.offline,
      mode: status.mode,
      sessionId: status.sessionId,
      degraded: true,
      error: null
    };
    this.emitChange({ source: 'offline-status' });
    return true;
  }

  async leaveEmergencyMode() {
    const readiness = await getLocalReadiness();
    if (readiness.pending > 0 || readiness.conflicts > 0) return false;
    await completeEmergencySession();
    await this.refreshOfflineReadiness();
    return true;
  }

  syncPendingOperations() {
    return this.syncCoordinator.flush();
  }

  getEmergencyBackup() {
    return exportEmergencyBackup();
  }

  restoreDiningState() {
    if (typeof window === 'undefined' || !window.localStorage) return;

    try {
      const rawState = window.localStorage.getItem(DINING_STATE_STORAGE_KEY);
      if (!rawState) return;

      const savedState = JSON.parse(rawState);
      if (Array.isArray(savedState.tables)) {
        const savedTables = new Map(savedState.tables.map(table => [Number(table.id), table]));
        this.state.tables = this.state.tables.map(defaultTable => {
          const savedTable = savedTables.get(defaultTable.id);
          if (!savedTable) return defaultTable;

          const items = Array.isArray(savedTable.items) ? savedTable.items : [];
          const savedStatus = ['available', 'occupied', 'pending-bill'].includes(savedTable.status)
            ? savedTable.status
            : 'available';
          const status = items.length === 0
            ? 'available'
            : savedStatus === 'available' ? 'occupied' : savedStatus;

          return {
            ...defaultTable,
            name: savedTable.name || defaultTable.name,
            type: savedTable.type || defaultTable.type || 'table',
            status,
            items,
            ...(items.length && savedTable.checkoutAttempt ? { checkoutAttempt: savedTable.checkoutAttempt } : {}),
            ...(items.length > 0 && savedTable.clubContext ? { clubContext: savedTable.clubContext } : {}),
            ...(items.length > 0 && savedTable.loyaltyAwarded ? { loyaltyAwarded: savedTable.loyaltyAwarded } : {})
          };
        });
      }

      if (savedState.directSaleTicket && Array.isArray(savedState.directSaleTicket.items)) {
        this.state.directSaleTicket = {
          items: savedState.directSaleTicket.items,
          ...(savedState.directSaleTicket.items.length && savedState.directSaleTicket.checkoutAttempt ? { checkoutAttempt: savedState.directSaleTicket.checkoutAttempt } : {}),
          ...(savedState.directSaleTicket.items.length > 0 && savedState.directSaleTicket.clubContext ? { clubContext: savedState.directSaleTicket.clubContext } : {}),
          ...(savedState.directSaleTicket.items.length > 0 && savedState.directSaleTicket.loyaltyAwarded
            ? { loyaltyAwarded: savedState.directSaleTicket.loyaltyAwarded }
            : {})
        };
      }

      if (Array.isArray(savedState.transactions)) {
        this.state.posGiftIssues = savedState.posGiftIssues || [];
        this.state.transactions = savedState.transactions;
      }

      if (savedState.legal) {
        this.state.legal = { ...this.state.legal, ...savedState.legal };
      }
      if (savedState.rolePermissions) {
        this.state.rolePermissions = this.mergeRolePermissions(savedState.rolePermissions);
      }
      if (savedState.kdsState && typeof savedState.kdsState === 'object') {
        this.state.kdsState = savedState.kdsState;
      }
    } catch (err) {
      console.warn('[Store] No se pudo restaurar el estado de mesas.', err);
    }
  }

  getSyncClientId() {
    if (typeof window === 'undefined' || !window.localStorage) {
      return `client-${Math.random().toString(36).slice(2)}`;
    }

    let clientId = window.localStorage.getItem(SYNC_CLIENT_STORAGE_KEY);
    if (!clientId) {
      clientId = `client-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      window.localStorage.setItem(SYNC_CLIENT_STORAGE_KEY, clientId);
    }
    return clientId;
  }

  getTableSyncFingerprint(table = {}) {
    const { syncRevision, syncUpdatedAt, syncClientId, ...stableTable } = table;
    return JSON.stringify(stableTable);
  }

  ensureTableSyncMetadata(tables = this.state.tables) {
    return tables.map(table => ({
      ...table,
      syncRevision: Number(table.syncRevision || 0),
      syncClientId: table.syncClientId || this.syncClientId
    }));
  }

  refreshTableSyncFingerprints(tables = this.state.tables) {
    this.tableSyncFingerprints = new Map(
      tables.map(table => [table.id, this.getTableSyncFingerprint(table)])
    );
  }

  getPersistPayload() {
    return {
      tables: this.state.tables,
      kdsState: this.state.kdsState,
      directSaleTicket: this.state.directSaleTicket,
      transactions: this.state.transactions,
      posGiftIssues: this.state.posGiftIssues,
      legal: this.state.legal,
      rolePermissions: this.state.rolePermissions
    };
  }

  getRemotePersistPayload() {
    this.state.tables = this.ensureTableSyncMetadata(this.state.tables);
    return {
      tables: this.state.tables,
      kdsState: null,
      directSaleTicket: { items: [] },
      transactions: [],
      legal: this.state.legal,
      rolePermissions: this.state.rolePermissions
    };
  }

  async flushRemotePersist() {
    if (!this.pendingRemotePersist || this.remotePersistInFlight) return;
    if (this.isEmergencyMode() || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      const pending = this.pendingRemotePersist;
      this.pendingRemotePersist = null;
      await queueSharedState(pending.payload, {
        deviceId: this.state.offline.deviceId,
        sessionId: this.state.offline.sessionId
      });
      await this.refreshOfflineReadiness({ notify: false });
      return;
    }
    if (this.remotePersistTimer) {
      clearTimeout(this.remotePersistTimer);
      this.remotePersistTimer = null;
    }

    const { payload, snapshot } = this.pendingRemotePersist;
    this.pendingRemotePersist = null;
    this.remotePersistInFlight = true;
    let queuedForOfflineSync = false;

    try {
      const savedState = await saveTPVState(
        payload.tables,
        payload.directSaleTicket,
        payload.transactions,
        payload.legal,
        payload.rolePermissions,
        payload.kdsState
      );
      this.syncCoordinator.reportSuccess();
      const reconciliation = this.reconcilePersistedTables(payload.tables, savedState?.tables || []);
      const savedPayload = {
        ...payload,
        tables: savedState?.tables || payload.tables
      };
      this.lastRemotePersistSnapshot = JSON.stringify(savedPayload);

      if (reconciliation.changed) {
        this.persistDiningState({ remote: false });
        this.emitChange({ source: 'remote-save', silent: true });
      }
      if (reconciliation.conflicts.length > 0 && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('table-sync-conflict', {
          detail: { tableNames: reconciliation.conflicts }
        }));
      }
    } catch (err) {
      console.warn('[Store] No se pudo guardar el estado en Supabase.', err);
      this.syncCoordinator.reportFailure(err);
      this.lastRemotePersistSnapshot = '';
      await queueSharedState(payload, {
        deviceId: this.state.offline.deviceId,
        sessionId: this.state.offline.sessionId
      });
      queuedForOfflineSync = true;
      this.pendingRemotePersist = null;
    } finally {
      this.remotePersistInFlight = false;
      const currentPayload = this.getRemotePersistPayload();
      const currentSnapshot = JSON.stringify(currentPayload);
      if (!queuedForOfflineSync && currentSnapshot !== this.lastRemotePersistSnapshot) {
        this.pendingRemotePersist = { payload: currentPayload, snapshot: currentSnapshot };
      }
      if (this.pendingRemotePersist) {
        if (this.remotePersistTimer) clearTimeout(this.remotePersistTimer);
        this.remotePersistTimer = setTimeout(() => {
          this.remotePersistTimer = null;
          void this.flushRemotePersist();
        }, 120);
      }
    }
  }

  reconcilePersistedTables(sentTables = [], savedTables = []) {
    const sentById = new Map(sentTables.map(table => [Number(table.id), table]));
    const savedById = new Map(savedTables.map(table => [Number(table.id), table]));
    const conflicts = [];
    let changed = false;

    this.state.tables = this.state.tables.map(localTable => {
      const sentTable = sentById.get(Number(localTable.id));
      const savedTable = savedById.get(Number(localTable.id));
      if (!sentTable || !savedTable) return localTable;

      const localFingerprint = this.getTableSyncFingerprint(localTable);
      const sentFingerprint = this.getTableSyncFingerprint(sentTable);
      const savedFingerprint = this.getTableSyncFingerprint(savedTable);
      const sentRevision = Number(sentTable.syncRevision || 0);
      const savedRevision = Number(savedTable.syncRevision || 0);
      this.tableSyncFingerprints.set(localTable.id, savedFingerprint);

      if (savedFingerprint !== sentFingerprint && savedRevision > sentRevision) {
        conflicts.push(savedTable.name || localTable.name || `Mesa ${localTable.id}`);
        changed = true;
        return {
          ...savedTable,
          items: this.sortTicketItemsForService(savedTable.items || [])
        };
      }

      if (localFingerprint === sentFingerprint) {
        if (JSON.stringify(localTable) !== JSON.stringify(savedTable)) changed = true;
        return {
          ...savedTable,
          items: this.sortTicketItemsForService(savedTable.items || [])
        };
      }

      changed = true;
      return {
        ...localTable,
        syncRevision: savedRevision,
        syncUpdatedAt: savedTable.syncUpdatedAt,
        syncClientId: savedTable.syncClientId
      };
    });

    return { changed, conflicts };
  }

  persistDiningState({ remote = true } = {}) {
    this.state.tables = this.ensureTableSyncMetadata(this.state.tables);
    const localPayload = this.getPersistPayload();
    const localSnapshot = JSON.stringify(localPayload);

    // 1. Save to LocalStorage fallback
    if (localSnapshot !== this.lastLocalPersistSnapshot && typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(DINING_STATE_STORAGE_KEY, localSnapshot);
        this.lastLocalPersistSnapshot = localSnapshot;
      } catch (err) {
        console.warn('[Store] No se pudo guardar el estado de mesas en LocalStorage.', err);
      }
    }
    void cacheOperationalSnapshot(localPayload);

    // 2. Save to Supabase (Realtime Sync)
    const remotePayload = this.getRemotePersistPayload();
    const remoteSnapshot = JSON.stringify(remotePayload);
    if (!remote || remoteSnapshot === this.lastRemotePersistSnapshot) return;

    if (this.isEmergencyMode()) {
      void queueSharedState(remotePayload, {
        deviceId: this.state.offline.deviceId,
        sessionId: this.state.offline.sessionId
      }).then(() => this.refreshOfflineReadiness({ notify: false }));
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    this.pendingRemotePersist = { payload: remotePayload, snapshot: remoteSnapshot };
    if (this.remotePersistTimer) clearTimeout(this.remotePersistTimer);
    this.remotePersistTimer = setTimeout(() => {
      this.remotePersistTimer = null;
      void this.flushRemotePersist();
    }, 180);
  }

  // Subscribe components
  subscribe(listener) {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter(l => l !== listener);
    };
  }

  emitChange(meta = {}) {
    this.listeners.forEach(listener => listener(this.state, meta));
  }

  notify(options = {}) {
    this.persistDiningState(options);
    if (options.flushRemote) void this.flushRemotePersist();
    this.emitChange(options);
  }

  getRoleLabel(role = this.state.auth.role) {
    const labels = {
      admin: 'Administrador',
      manager: 'Encargado',
      staff: 'Staff'
    };
    return labels[role] || 'Sin rol';
  }

  mergeRolePermissions(source = {}) {
    const merged = JSON.parse(JSON.stringify(DEFAULT_ROLE_PERMISSIONS));
    ['manager', 'staff'].forEach(role => {
      if (source[role]) {
        merged[role] = { ...merged[role], ...source[role] };
      }
    });
    return merged;
  }

  hasPermission(permission, role = this.state.auth.role) {
    if (role === 'admin') return true;
    return this.state.rolePermissions?.[role]?.[permission] === true;
  }

  updateRolePermissions(role, permissions = {}) {
    if (!this.hasPermission('managePermissions') || role === 'admin') return false;
    this.state.rolePermissions = this.mergeRolePermissions({
      ...this.state.rolePermissions,
      [role]: {
        ...(this.state.rolePermissions?.[role] || {}),
        ...permissions
      }
    });
    this.notify();
    return true;
  }

  canAccessSettings() {
    return this.hasPermission('accessSettings') ||
      this.canManageCatalog() ||
      this.canManageAccounting() ||
      this.canViewReports() ||
      this.canCloseCash() ||
      this.canManageStaff() ||
      this.canManageLoyalty();
  }

  canManageCatalog() {
    return this.hasPermission('manageCatalog');
  }

  canManageAccounting() {
    return this.hasPermission('manageAccounting');
  }

  canViewReports() {
    return this.hasPermission('viewReports');
  }

  canCloseCash() {
    return this.hasPermission('closeCash');
  }

  canIssueRefunds() {
    return this.hasPermission('issueRefunds');
  }

  canResetTerminal() {
    return this.hasPermission('resetTerminal');
  }

  canManageStaff() {
    return this.hasPermission('manageStaff');
  }

  canManageLoyalty() {
    return this.hasPermission('manageLoyalty');
  }

  setStaffSession(profile) {
    const authProfile = profile ? {
      id: profile.id,
      display_name: profile.display_name,
      role: profile.role,
      active: profile.active !== false
    } : null;

    this.state.auth = {
      profile: authProfile,
      role: authProfile?.role || null,
      isLoading: false
    };

    if (typeof window !== 'undefined' && window.localStorage) {
      if (authProfile) {
        window.localStorage.setItem(STAFF_SESSION_STORAGE_KEY, JSON.stringify(authProfile));
      } else {
        window.localStorage.removeItem(STAFF_SESSION_STORAGE_KEY);
      }
    }

    if (!this.canAccessSettings() && this.state.activeTab === 'ajustes') {
      this.state.activeTab = 'mesas';
      this.state.settingsPath = [];
    }

    this.listeners.forEach(listener => listener(this.state));
  }

  async loadStaffDirectory() {
    const profiles = await loadStaffProfiles();
    if (Array.isArray(profiles) && profiles.length > 0) {
      this.state.staffProfiles = profiles;
      await cacheStaffSnapshot(profiles);
    }
    return this.state.staffProfiles;
  }

  async loadCashClosures() {
    const closures = await loadCashClosures();
    this.cashClosurePersistenceReady = Array.isArray(closures);
    if (Array.isArray(closures)) {
      this.state.cashClosures = closures;
      await cacheClosuresSnapshot(closures);
    }
  }

  scheduleSalesRefresh(delay = 250, saleId = null) {
    if (saleId) {
      const currentTimer = this.saleRefreshTimers.get(saleId);
      if (currentTimer) clearTimeout(currentTimer);
      const timer = setTimeout(async () => {
        this.saleRefreshTimers.delete(saleId);
        await this.refreshSaleFromSupabase(saleId);
      }, delay);
      this.saleRefreshTimers.set(saleId, timer);
      return;
    }

    if (this.salesRefreshTimer) clearTimeout(this.salesRefreshTimer);
    this.salesRefreshTimer = setTimeout(async () => {
      this.salesRefreshTimer = null;
      await this.refreshSalesFromSupabase();
    }, delay);
  }

  sortTransactions(transactions = []) {
    return [...transactions].sort((a, b) => (
      new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
    ));
  }

  preserveCompleteTransaction(current, incoming) {
    if (!current) return incoming;
    const currentItems = Array.isArray(current.items) ? current.items : [];
    const incomingItems = Array.isArray(incoming?.items) ? incoming.items : [];
    const currentPayments = Array.isArray(current.payments) ? current.payments : [];
    const incomingPayments = Array.isArray(incoming?.payments) ? incoming.payments : [];

    return {
      ...incoming,
      items: incomingItems.length > 0 ? incomingItems : currentItems,
      payments: incomingPayments.length > 0 ? incomingPayments : currentPayments
    };
  }

  upsertSyncedTransaction(transaction, source = 'sales-realtime') {
    if (!transaction?.id) return false;

    const currentIndex = this.state.transactions.findIndex(tx => tx.id === transaction.id);
    const current = currentIndex >= 0 ? this.state.transactions[currentIndex] : null;
    const nextTransaction = this.preserveCompleteTransaction(current, transaction);
    if (current && JSON.stringify(current) === JSON.stringify(nextTransaction)) return false;

    const nextTransactions = currentIndex >= 0
      ? this.state.transactions.map(tx => tx.id === transaction.id ? nextTransaction : tx)
      : [nextTransaction, ...this.state.transactions];

    this.state.transactions = this.sortTransactions(nextTransactions);
    this.persistDiningState({ remote: false });
    this.emitChange({ source });
    return true;
  }

  async refreshSaleFromSupabase(saleId) {
    if (!this.salesPersistenceReady || !saleId) return false;
    if (this.pendingSaleWrites.has(saleId)) {
      this.scheduleSalesRefresh(300, saleId);
      return false;
    }

    try {
      const transaction = await loadSaleById(saleId);
      if (!transaction) {
        return this.removeSyncedTransaction(saleId);
      }
      return this.upsertSyncedTransaction(transaction);
    } catch (err) {
      console.warn(`[Store] No se pudo refrescar la venta ${saleId}.`, err);
      this.scheduleSalesRefresh(500);
      return false;
    }
  }

  removeSyncedTransaction(saleId) {
    const nextTransactions = this.state.transactions.filter(transaction => transaction.id !== saleId);
    if (nextTransactions.length === this.state.transactions.length) return false;
    this.state.transactions = nextTransactions;
    this.persistDiningState({ remote: false });
    this.emitChange({ source: 'sales-realtime' });
    return true;
  }

  getOperationalSalesRange(referenceDate = new Date()) {
    const today = formatLocalDateKey(referenceDate);
    return {
      startDate: shiftDateKey(today, -1),
      endDate: shiftDateKey(today, 1)
    };
  }

  isSalesRangeLoaded(startDate, endDate) {
    return this.loadedSalesRanges.some(range => (
      range.startDate <= startDate && range.endDate >= endDate
    ));
  }

  markSalesRangeLoaded(startDate, endDate) {
    let mergedStart = startDate;
    let mergedEnd = endDate;
    const separateRanges = this.loadedSalesRanges.filter(range => {
      const isSeparate = range.endDate < mergedStart || range.startDate > mergedEnd;
      if (!isSeparate) {
        mergedStart = range.startDate < mergedStart ? range.startDate : mergedStart;
        mergedEnd = range.endDate > mergedEnd ? range.endDate : mergedEnd;
      }
      return isSeparate;
    });
    this.loadedSalesRanges = [...separateRanges, {
      startDate: mergedStart,
      endDate: mergedEnd
    }].sort((a, b) => a.startDate.localeCompare(b.startDate));
  }

  replaceSalesRange(normalizedSales, startDate, endDate, { replaceAll = false } = {}) {
    const currentSales = new Map(this.state.transactions.map(transaction => [transaction.id, transaction]));
    const nextSales = new Map();

    if (!replaceAll) {
      this.state.transactions.forEach(transaction => {
        const dateKey = this.getTransactionDateKey(transaction);
        if (dateKey < startDate || dateKey >= endDate || this.pendingSaleWrites.has(transaction.id)) {
          nextSales.set(transaction.id, transaction);
        }
      });
    }

    normalizedSales.forEach(transaction => {
      nextSales.set(
        transaction.id,
        this.preserveCompleteTransaction(currentSales.get(transaction.id), transaction)
      );
    });

    this.state.transactions.forEach(transaction => {
      if (this.pendingSaleWrites.has(transaction.id)) {
        nextSales.set(transaction.id, transaction);
      }
    });

    const nextTransactions = this.sortTransactions([...nextSales.values()]);
    if (JSON.stringify(this.state.transactions) === JSON.stringify(nextTransactions)) return false;
    this.state.transactions = nextTransactions;
    return true;
  }

  async loadSalesRange(startDate, endDate, options = {}) {
    const {
      force = false,
      notify = true,
      showLoading = false,
      replaceAll = false,
      source = 'sales-range'
    } = options;
    if (!startDate || !endDate || startDate >= endDate) return false;
    if (this.isEmergencyMode() || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
      if (notify) this.emitChange({ source: 'offline-cache' });
      return Array.isArray(this.state.transactions);
    }
    if (!force && !options.requireGiftIssues && this.isSalesRangeLoaded(startDate, endDate)) {
      if (notify) this.emitChange({ source });
      return true;
    }

    const requestKey = `${startDate}:${endDate}:${!!options.requireGiftIssues}`;
    if (this.salesRangeRequests.has(requestKey)) {
      return this.salesRangeRequests.get(requestKey);
    }

    const request = (async () => {
      this.salesRangeLoadCount += 1;
      if (showLoading) {
        this.state.salesHistoryLoading = true;
        if (notify) this.emitChange({ source: 'sales-range-loading' });
      }

      let loaded = false;
      let changed = false;
      try {
        const issues = this.refreshGiftIssues(startDate, endDate);
        const [normalizedSales] = await Promise.all([loadSalesByDateRange(startDate, endDate),
          options.requireGiftIssues ? issues : issues.catch(error => console.warn(error.message))]);
        if (!Array.isArray(normalizedSales)) return false;
        changed = this.replaceSalesRange(normalizedSales, startDate, endDate, { replaceAll });
        this.markSalesRangeLoaded(startDate, endDate);
        this.salesPersistenceReady = true;
        loaded = true;
        if (changed) this.persistDiningState({ remote: false });
        return true;
      } catch (err) {
        console.warn(`[Store] No se pudieron cargar las ventas entre ${startDate} y ${endDate}.`, err);
        return false;
      } finally {
        this.salesRangeLoadCount = Math.max(0, this.salesRangeLoadCount - 1);
        this.state.salesHistoryLoading = this.salesRangeLoadCount > 0;
        if (notify && (loaded || showLoading || changed)) {
          this.emitChange({ source });
        }
      }
    })();

    this.salesRangeRequests.set(requestKey, request);
    try {
      return await request;
    } finally {
      this.salesRangeRequests.delete(requestKey);
    }
  }

  loadSalesForDate(date, options = {}) {
    return this.loadSalesRange(date, shiftDateKey(date, 1), options);
  }

  async refreshGiftIssues(startDate, endDate) {
    if (!clubServerEnabled) return;
    const boundary = date => new Date(date + 'T00:00:00').toISOString();
    const rows = await callPosGiftCard(this.state.auth.profile?.id, { action: 'report', from: boundary(startDate), to: boundary(endDate) });
    const issues = new Map(this.state.posGiftIssues.map(row => [row.id, row]));
    for (const row of rows) issues.set(row.id, row);
    this.state.posGiftIssues = [...issues.values()];
  }

  recordGiftCardIssue(row) {
    if (this.state.posGiftIssues.some(issue => issue.id === row.id)) return;
    this.state.posGiftIssues.push(row);
    this.persistDiningState({ remote: false });
    this.emitChange({ source: 'gift-card-issue' });
  }

  loadSalesForMonth(month, options = {}) {
    const [year, monthNumber] = String(month || '').split('-').map(Number);
    if (!year || !monthNumber) return Promise.resolve(false);
    const startDate = `${year}-${String(monthNumber).padStart(2, '0')}-01`;
    const nextMonth = new Date(year, monthNumber, 1, 12, 0, 0, 0);
    const endDate = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, '0')}-01`;
    return this.loadSalesRange(startDate, endDate, options);
  }

  async selectTransactionDate(date) {
    if (!date) return false;
    this.state.selectedTransactionDate = date;
    return this.loadSalesForDate(date, {
      notify: true,
      showLoading: true,
      source: 'sales-range'
    });
  }

  async refreshSalesFromSupabase() {
    if (!this.salesPersistenceReady) return false;
    const { startDate, endDate } = this.getOperationalSalesRange();
    return this.loadSalesRange(startDate, endDate, {
      force: true,
      notify: true,
      source: 'sales-realtime'
    });
  }

  async loadSquareGiftCardEvents() {
    this.state.squareGiftCardEvents = await loadSquareGiftCardEvents();
  }

  mapSquareGiftCardEventRow(row = {}) {
    return {
      id: row.id,
      saleId: row.sale_id || '',
      eventType: row.event_type || '',
      giftCardId: row.gift_card_id || '',
      giftCardGanLast4: row.gift_card_gan_last4 || '',
      squareActivityId: row.square_activity_id || '',
      referenceId: row.reference_id || '',
      amount: parseFloat(row.amount || 0),
      currency: row.currency || 'EUR',
      rawPayload: row.raw_payload || {},
      createdAt: row.created_at
    };
  }

  async loadAuthSession() {
    this.state.auth.isLoading = true;
    try {
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        await this.loadStaffDirectory();
      }
      let savedProfile = null;

      if (typeof window !== 'undefined' && window.localStorage) {
        const rawSession = window.localStorage.getItem(STAFF_SESSION_STORAGE_KEY);
        if (rawSession) {
          const parsed = JSON.parse(rawSession);
          savedProfile = this.state.staffProfiles.find(profile => profile.id === parsed.id && profile.active !== false) || null;
        }
      }

      this.setStaffSession(savedProfile);
    } catch (err) {
      console.warn('[Store] No se pudo cargar la sesion.', err);
      this.state.auth = {
        profile: null,
        role: null,
        isLoading: false
      };
      this.emitChange();
    }
  }

  async signInWithPin(pinCode) {
    if(clubServerEnabled && import.meta.env.VITE_CLUB_LOCAL_DEMO === 'true'){
      const {clubPinBridge}=await import('./clubRuntime.js');
      if(!clubPinBridge||!await clubPinBridge.login(pinCode,null)||!clubPinBridge.profile())throw new Error('No se pudo validar el PIN con el servidor del TPV.');
      const profile=clubPinBridge.profile();this.setStaffSession(profile);return profile;
    }
    let profile = null;
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      try {
        profile = await findStaffByPin(pinCode);
      } catch (_) {
        profile = null;
      }
    }
    if (!profile) profile = await findCachedStaffByPin(pinCode);
    if (!profile) {
      throw new Error('PIN no valido');
    }
    this.setStaffSession(profile);
    return profile;
  }

  async verifyAdminPin(pinCode) {
    let profile = null;
    if (typeof navigator === 'undefined' || navigator.onLine !== false) {
      try {
        profile = await findStaffByPin(pinCode);
      } catch (_) {
        profile = null;
      }
    }
    if (!profile) profile = await findCachedStaffByPin(pinCode, ['admin']);
    return profile?.role === 'admin' ? profile : null;
  }

  async signOut() {
    this.setStaffSession(null);
    this.state.activeTab = 'inicio';
    this.state.selectedTableId = null;
    this.emitChange();
  }

  async saveStaffProfile(profileData) {
    if (!this.canManageStaff()) return false;
    await upsertStaffProfile(profileData);
    await this.loadStaffDirectory();
    this.notify();
    return true;
  }

  async deleteStaffProfile(id) {
    if (!this.canManageStaff()) return false;
    if (this.state.auth.profile?.id === id) return false;
    await dbDeleteStaffProfile(id);
    await this.loadStaffDirectory();
    this.notify();
    return true;
  }

  createReceiptToken() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
      return crypto.randomUUID().replace(/-/g, '');
    }
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  }

  publishReceiptTicket(transaction) {
    return upsertReceiptTicket(transaction).catch(err => {
      console.warn('[Store] No se pudo publicar el ticket público.', err);
      return false;
    });
  }

  persistSaleRecord(transaction) {
    if (!transaction?.id) return Promise.resolve(null);

    const transactionId = transaction.id;
    const snapshot = typeof structuredClone === 'function'
      ? structuredClone(transaction)
      : JSON.parse(JSON.stringify(transaction));
    const useEmergencyPersistence = this.isEmergencyMode();
    const previousWrite = this.pendingSaleWrites.get(transactionId) || Promise.resolve();
    const write = previousWrite
      .catch(() => null)
      .then(() => {
        if (useEmergencyPersistence) {
          return persistSaleLocally(snapshot, {
            deviceId: this.state.offline.deviceId,
            sessionId: this.state.offline.sessionId
          });
        }
        if (!this.salesPersistenceReady) return null;
        return upsertSaleRecord(snapshot);
      })
      .then(result => {
        const persistedId = useEmergencyPersistence ? (result?.id || transactionId) : result;
        if (persistedId && !useEmergencyPersistence) this.broadcastSaleChange(snapshot);
        return persistedId;
      })
      .catch(err => {
        console.error(`[Store] No se pudo guardar la venta ${useEmergencyPersistence ? 'localmente' : 'en Supabase'}.`, err);
        return null;
      });

    this.pendingSaleWrites.set(transactionId, write);
    void write.finally(() => {
      if (this.pendingSaleWrites.get(transactionId) !== write) return;
      this.pendingSaleWrites.delete(transactionId);
      if (useEmergencyPersistence) {
        void this.refreshOfflineReadiness({ notify: false });
        if (typeof navigator === 'undefined' || navigator.onLine !== false) {
          this.syncCoordinator.schedule(50);
        }
      } else {
        this.scheduleSalesRefresh(120, transactionId);
      }
    });
    return write;
  }

  broadcastSaleChange(transaction) {
    if (!transaction?.id || !this.realtimeChannel || this.realtimeStatus !== 'SUBSCRIBED') return;
    void this.realtimeChannel.send({
      type: 'broadcast',
      event: 'sale-upserted',
      payload: { transaction }
    }).catch(err => {
      console.warn('[Store] No se pudo emitir la venta por Realtime Broadcast.', err);
    });
  }

  async ensureFiscalDocument(transactionId) {
    if (this.isEmergencyMode()) {
      return this.state.transactions.find(tx => tx.id === transactionId)?.fiscalData || null;
    }

    const txIndex = this.state.transactions.findIndex(tx => tx.id === transactionId);
    if (txIndex === -1) return null;

    const currentTx = this.state.transactions[txIndex];
    if (currentTx.fiscalData?.fiscalNumber) return currentTx.fiscalData;

    const fiscalData = await this.finalizeOnlineSaleWithRetry(currentTx);
    if (!fiscalData?.fiscalNumber) return null;

    const updatedTx = {
      ...this.state.transactions[txIndex],
      fiscalData
    };
    this.state.transactions[txIndex] = updatedTx;

    if (updatedTx.receiptToken) {
      this.publishReceiptTicket(updatedTx);
    }

    this.notify({ source: 'background-fiscal' });
    return fiscalData;
  }

  async finalizeOnlineSaleWithRetry(transaction, attempts = 3) {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const fiscalData = await finalizeOnlineSale(transaction);
      if (fiscalData?.fiscalNumber) return fiscalData;
      if (attempt < attempts) await wait(250 * (2 ** (attempt - 1)));
    }
    return null;
  }

  getOrCreateCheckoutAttemptId(orderFingerprint) {
    const target = this.state.selectedTableId !== null
      ? this.state.tables.find(table => table.id === this.state.selectedTableId)
      : this.state.directSaleTicket;
    const existing = target?.checkoutAttempt;
    if (existing?.orderFingerprint === orderFingerprint && existing?.transactionId) {
      return existing.transactionId;
    }

    const checkoutAttempt = {
      transactionId: createUuid('TX'),
      orderFingerprint,
      createdAt: new Date().toISOString()
    };
    if (target) target.checkoutAttempt = checkoutAttempt;
    this.persistDiningState({ remote: false });
    return checkoutAttempt.transactionId;
  }

  ensureTransactionReceiptToken(transactionId) {
    const txIndex = this.state.transactions.findIndex(tx => tx.id === transactionId);
    if (txIndex === -1) return null;

    if (!this.state.transactions[txIndex].receiptToken) {
      this.state.transactions[txIndex] = {
        ...this.state.transactions[txIndex],
        receiptToken: this.createReceiptToken()
      };
      this.notify();
    }

    this.publishReceiptTicket(this.state.transactions[txIndex]);

    return this.state.transactions[txIndex];
  }

  // ─────────────────────────────────────────
  // Supabase: Load catalog from DB
  // ─────────────────────────────────────────
  async loadFromSupabase() {
    try {
      const catalog = await loadCatalog();
      
      this.state.categories = catalog.categories;
      this.state.menuItems = catalog.menuItems;
      this.state.modifiers = catalog.modifiers;
      this.state.gridItems = catalog.gridItems;
      await this.loadStaffDirectory();
      await cacheCatalogSnapshot({
        categories: catalog.categories,
        menuItems: catalog.menuItems,
        modifiers: catalog.modifiers,
        gridItems: catalog.gridItems
      });
      
      console.log('[Store] Catálogo cargado desde Supabase:', {
        categorias: catalog.categories.length,
        articulos: catalog.menuItems.length,
        modificadores: catalog.modifiers.length,
        grids: Object.keys(catalog.gridItems).length
      });
      
      // Cargar el estado del TPV desde Supabase
      try {
        const tpvState = await loadTPVState();
        if (tpvState) {
          if (Array.isArray(tpvState.tables) && tpvState.tables.length > 0) {
            this.state.tables = tpvState.tables.map(table => ({
              ...table,
              items: this.sortTicketItemsForService(table.items || [])
            }));
            this.refreshTableSyncFingerprints();
          }
          // Restore direct sale ticket (but keep legal_data separate)
          if (tpvState.direct_sale) {
            // Merge legal from direct_sale.legal_data (embedded fallback)
            if (tpvState.direct_sale.legal_data && Object.keys(tpvState.direct_sale.legal_data).length > 0) {
              this.state.legal = { ...this.state.legal, ...tpvState.direct_sale.legal_data };
            }
            // Store directSaleTicket without legal_data inside it
            if (tpvState.direct_sale.role_permissions) {
              this.state.rolePermissions = this.mergeRolePermissions(tpvState.direct_sale.role_permissions);
            }
            if (tpvState.direct_sale.kds_state && typeof tpvState.direct_sale.kds_state === 'object') {
              this.state.kdsState = tpvState.direct_sale.kds_state;
            }
          }
          if (Array.isArray(tpvState.transactions)) {
            this.state.transactions = tpvState.transactions;
          }
          // Top-level legal_data column (if the column exists in Supabase)
          if (tpvState.legal_data && Object.keys(tpvState.legal_data).length > 0) {
            this.state.legal = { ...this.state.legal, ...tpvState.legal_data };
          }
          if (tpvState.role_permissions) {
            this.state.rolePermissions = this.mergeRolePermissions(tpvState.role_permissions);
          }
        }
      } catch (err) {
        console.warn('[Store] No se pudo cargar el estado del TPV desde la BD, usando local.', err);
      }

      try {
        const { startDate, endDate } = this.getOperationalSalesRange();
        const loaded = await this.loadSalesRange(startDate, endDate, {
          notify: false,
          replaceAll: true
        });
        this.salesPersistenceReady = loaded;
        if (loaded) {
          this.resumeSyncNeedsSales = false;
        }
      } catch (err) {
        this.salesPersistenceReady = false;
        console.warn('[Store] No se pudieron cargar las ventas normalizadas.', err);
      }

      try {
        await this.loadCashClosures();
      } catch (err) {
        this.cashClosurePersistenceReady = false;
        console.warn('[Store] No se pudieron cargar los cierres de caja.', err);
      }

      try {
        await this.loadSquareGiftCardEvents();
      } catch (err) {
        console.warn('[Store] No se pudieron cargar los eventos de tarjetas regalo Square.', err);
      }

      // Suscribirse a cambios en tiempo real
      this.subscribeToRealtime();
      
      this.lastLocalPersistSnapshot = JSON.stringify(this.getPersistPayload());
      this.lastRemotePersistSnapshot = JSON.stringify(this.getRemotePersistPayload());
      await cacheOperationalSnapshot(this.getPersistPayload());
      await this.refreshOfflineReadiness({ notify: false });
      this.syncCoordinator.reportSuccess();
      this.syncCoordinator.schedule(50);
      this.emitChange();
      return true;
    } catch (err) {
      console.warn('[Store] No se pudo conectar a Supabase, usando datos locales como fallback.', err.message);
      this.syncCoordinator.reportFailure(err);
      await this.refreshOfflineReadiness({ notify: false });
      return false;
    }
  }

  applyRemoteSharedState(newState) {
    if (!newState) return false;
    if (this.isEmergencyMode() || Number(this.state.offline.pending || 0) > 0) return false;

    let changed = false;

    if (Array.isArray(newState.tables) && newState.tables.length > 0) {
      const remoteTables = new Map(newState.tables.map(table => [Number(table.id), table]));
      const acceptedFingerprints = new Map();
      const mergedTables = this.state.tables.map(localTable => {
        const remoteTable = remoteTables.get(Number(localTable.id));
        if (!remoteTable) return localTable;

        const localRevision = Number(localTable.syncRevision || 0);
        const remoteRevision = Number(remoteTable.syncRevision || 0);
        const localFingerprint = this.getTableSyncFingerprint(localTable);
        const syncedFingerprint = this.tableSyncFingerprints.get(localTable.id);
        const hasLocalChanges = syncedFingerprint !== undefined && syncedFingerprint !== localFingerprint;
        const shouldAcceptRemote = !this.remotePersistInFlight && (
          remoteRevision > localRevision ||
          (!hasLocalChanges && remoteRevision === localRevision && localFingerprint !== this.getTableSyncFingerprint(remoteTable))
        );

        if (!shouldAcceptRemote) return localTable;
        acceptedFingerprints.set(localTable.id, this.getTableSyncFingerprint(remoteTable));
        return {
          ...remoteTable,
          items: this.sortTicketItemsForService(remoteTable.items || [])
        };
      });

      if (JSON.stringify(this.state.tables) !== JSON.stringify(mergedTables)) {
        this.state.tables = mergedTables;
        acceptedFingerprints.forEach((fingerprint, id) => this.tableSyncFingerprints.set(id, fingerprint));
        changed = true;
      }
    }

    if (newState.direct_sale) {
      const { role_permissions: rolePermissions } = newState.direct_sale;
      const nextKdsState = newState.direct_sale.kds_state && typeof newState.direct_sale.kds_state === 'object'
        ? newState.direct_sale.kds_state
        : {};
      if (newState.direct_sale.legal_data && JSON.stringify(this.state.legal) !== JSON.stringify(newState.direct_sale.legal_data)) {
        this.state.legal = newState.direct_sale.legal_data;
        changed = true;
      }
      if (JSON.stringify(this.state.kdsState || {}) !== JSON.stringify(nextKdsState)) {
        this.state.kdsState = nextKdsState;
        changed = true;
      }
      if (rolePermissions) {
        const mergedPermissions = this.mergeRolePermissions(rolePermissions);
        if (JSON.stringify(this.state.rolePermissions) !== JSON.stringify(mergedPermissions)) {
          this.state.rolePermissions = mergedPermissions;
          changed = true;
        }
      }
    }

    // Do not merge transactions from tpv_state. Sales are persisted in the normalized
    // sales tables; the legacy snapshot can be stale and can resurrect or hide tickets.

    if (newState.legal_data && JSON.stringify(this.state.legal) !== JSON.stringify(newState.legal_data)) {
      this.state.legal = newState.legal_data;
      changed = true;
    }

    if (newState.role_permissions && JSON.stringify(this.state.rolePermissions) !== JSON.stringify(newState.role_permissions)) {
      this.state.rolePermissions = this.mergeRolePermissions(newState.role_permissions);
      changed = true;
    }

    return changed;
  }

  persistRemoteSnapshotLocally() {
    const remoteSnapshot = JSON.stringify(this.getRemotePersistPayload());
    const localSnapshot = JSON.stringify(this.getPersistPayload());
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        window.localStorage.setItem(DINING_STATE_STORAGE_KEY, localSnapshot);
      } catch (err) {
        console.warn('[Store] No se pudo guardar el estado remoto en LocalStorage.', err);
      }
    }
    this.lastLocalPersistSnapshot = localSnapshot;
    this.lastRemotePersistSnapshot = remoteSnapshot;
  }

  async refreshSharedStateFromSupabase({ silent = true } = {}) {
    if (this.isEmergencyMode() || (typeof navigator !== 'undefined' && navigator.onLine === false)) return false;
    if (this.pendingRemotePersist || this.remotePersistInFlight) return false;

    try {
      const tpvState = await loadTPVState();
      const changed = this.applyRemoteSharedState(tpvState);
      if (changed) {
        this.persistRemoteSnapshotLocally();
        this.emitChange({ source: 'remote-refresh', silent });
      }
      return changed;
    } catch (err) {
      console.warn('[Store] No se pudo refrescar el estado compartido.', err);
      return false;
    }
  }

  scheduleResumeSync(delay = 250, { refreshSales = false } = {}) {
    if (typeof window === 'undefined') return;
    this.resumeSyncNeedsSales = this.resumeSyncNeedsSales || refreshSales;
    if (this.resumeSyncTimer) clearTimeout(this.resumeSyncTimer);
    this.resumeSyncTimer = setTimeout(() => {
      this.resumeSyncTimer = null;
      const shouldRefreshSales = this.resumeSyncNeedsSales;
      this.resumeSyncNeedsSales = false;
      void this.refreshSharedStateFromSupabase();
      if (shouldRefreshSales) {
        this.scheduleSalesRefresh(50);
      }
    }, delay);
  }

  setupResumeSync() {
    if (typeof window === 'undefined') return;

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.scheduleResumeSync(150, { refreshSales: true });
      }
    });
    window.addEventListener('online', () => {
      this.resumeSyncNeedsSales = true;
      this.subscribeToRealtime();
      this.state.offline = { ...this.state.offline, degraded: false, error: null };
      this.syncCoordinator.schedule(100);
      this.scheduleResumeSync(250, { refreshSales: true });
    });
    window.addEventListener('offline', () => {
      this.state.offline = {
        ...this.state.offline,
        degraded: true,
        error: 'No hay conexion con el servidor.'
      };
      this.emitChange({ source: 'offline-status', renderScope: 'status' });
    });
  }

  subscribeToRealtime() {
    if (this.realtimeChannel && ['CONNECTING', 'SUBSCRIBED'].includes(this.realtimeStatus)) {
      return;
    }

    if (this.realtimeReconnectTimer) {
      clearTimeout(this.realtimeReconnectTimer);
      this.realtimeReconnectTimer = null;
    }

    const previousChannel = this.realtimeChannel;
    this.realtimeChannel = null;
    this.realtimeStatus = 'CONNECTING';
    if (previousChannel) {
      void supabase.removeChannel(previousChannel);
    }

    const channel = supabase
      .channel('tpv-state-changes')
      .on(
        'broadcast',
        { event: 'sale-upserted' },
        (message) => {
          const transaction = message?.payload?.transaction;
          if (!transaction?.id || this.pendingSaleWrites.has(transaction.id)) return;
          this.upsertSyncedTransaction(transaction, 'sales-broadcast');
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'tpv_state',
          filter: 'id=eq.global'
        },
        (payload) => {
          if (this.applyRemoteSharedState(payload.new)) {
            this.persistRemoteSnapshotLocally();
            this.emitChange({ source: 'realtime' });
          }
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'square_gift_card_events'
        },
        (payload) => {
          const event = this.mapSquareGiftCardEventRow(payload.new || {});
          if (!event.id || this.state.squareGiftCardEvents.some(item => item.id === event.id)) return;
          this.state.squareGiftCardEvents = [event, ...this.state.squareGiftCardEvents].slice(0, 1000);
          this.emitChange({ source: 'square-gift-card-event' });
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'sales'
        },
        (payload) => {
          const saleId = payload.new?.id || payload.old?.id;
          if (!saleId) return;
          if (payload.eventType === 'DELETE') {
            this.removeSyncedTransaction(saleId);
            return;
          }
          this.scheduleSalesRefresh(220, saleId);
        }
      );

    this.realtimeChannel = channel;
    channel.subscribe((status) => {
      if (this.realtimeChannel !== channel) return;
      this.realtimeStatus = status;
      if (status === 'SUBSCRIBED') {
        this.syncCoordinator.reportSuccess();
        if (this.realtimeReconnectTimer) {
          clearTimeout(this.realtimeReconnectTimer);
          this.realtimeReconnectTimer = null;
        }
        if (this.resumeSyncNeedsSales) {
          this.scheduleResumeSync(50, { refreshSales: true });
        }
        return;
      }

      if (['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) {
        this.syncCoordinator.reportFailure(new Error(`Realtime ${status}`));
        this.resumeSyncNeedsSales = true;
        if (this.realtimeReconnectTimer) clearTimeout(this.realtimeReconnectTimer);
        this.realtimeReconnectTimer = setTimeout(() => {
          if (this.realtimeChannel !== channel) return;
          this.realtimeReconnectTimer = null;
          this.subscribeToRealtime();
        }, 2000);
      }
    });
  }

  // Action Methods
  setTheme(theme) {
    this.state.theme = theme;
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem('tpv-theme', theme);
    }
    this.notify();
  }

  updateLegalSettings(legalData) {
    if (!this.canManageAccounting()) return false;
    this.state.legal = {
      ...this.state.legal,
      ...legalData,
      taxRate: parseFloat(legalData.taxRate || 0)
    };
    this.notify();
    return true;
  }

  setActiveTab(tab) {
    if (tab === 'ajustes' && !this.canAccessSettings()) {
      tab = 'mesas';
    }
    this.state.activeTab = tab;
    if (tab === 'mesas') {
      this.scheduleResumeSync(50);
    }
    if (tab === 'inicio') {
      this.state.gridPath = ['root'];
    }
    if (tab === 'transacciones') {
      this.state.selectedTransactionDate = this.state.selectedTransactionDate || formatLocalDateKey();
      void this.loadSalesForDate(this.state.selectedTransactionDate, {
        notify: true,
        showLoading: true,
        source: 'sales-range'
      });
    }
    this.state.settingsPath = [];
    this.notify();
  }

  getTransactionDateKey(tx) {
    return this.toLocalDateKey(this.getTransactionDate(tx));
  }

  toLocalDateKey(date) {
    const d = new Date(date);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  getTransactionDate(tx) {
    if (tx.createdAt) return new Date(tx.createdAt);
    if (tx.date) {
      const [datePart, timePart = '00:00'] = tx.date.split(', ');
      const [day, month, year] = datePart.split('/').map(Number);
      const [hour, minute] = timePart.split(':').map(Number);
      return new Date(year, month - 1, day, hour || 0, minute || 0);
    }
    return new Date();
  }

  getLatestCashClosure(date = null) {
    return [...this.state.cashClosures]
      .filter(closure => (!date || closure.businessDate === date) && (closure.closedAt || closure.businessDate))
      .sort((a, b) => {
        const aTime = new Date(a.closedAt || `${a.businessDate}T23:59:59`).getTime();
        const bTime = new Date(b.closedAt || `${b.businessDate}T23:59:59`).getTime();
        return bTime - aTime;
      })[0] || null;
  }

  getPendingPreviousDayClosure(referenceDate = new Date()) {
    const reference = referenceDate instanceof Date
      ? new Date(referenceDate)
      : new Date(`${String(referenceDate).slice(0, 10)}T12:00:00`);
    if (Number.isNaN(reference.getTime())) return null;

    reference.setHours(12, 0, 0, 0);
    const refYyyy = reference.getFullYear();
    const refMm = String(reference.getMonth() + 1).padStart(2, '0');
    const refDd = String(reference.getDate()).padStart(2, '0');
    const referenceKey = `${refYyyy}-${refMm}-${refDd}`;
    const paidIssues = this.state.posGiftIssues.filter(row => row.tender);
    const giftDates = paidIssues.map(row => this.toLocalDateKey(new Date(row.created_at)));
    const salesDates = [...new Set(this.state.transactions
      .filter(tx => tx.type !== 'refund')
      .map(tx => this.getTransactionDateKey(tx))
      .concat(giftDates)
      .filter(date => date < referenceKey))]
      .sort()
      .reverse();

    for (const businessDate of salesDates) {
      const daySales = this.state.transactions.filter(tx =>
        this.getTransactionDateKey(tx) === businessDate &&
        tx.type !== 'refund'
      );

      const issueTimes = paidIssues.filter((row, i) => giftDates[i] === businessDate).map(row => Date.parse(row.created_at));
      const latestSaleTime = Math.max(...daySales.map(tx => this.getTransactionDate(tx).getTime()), ...issueTimes);
      const latestClosure = this.getLatestCashClosure(businessDate);
      const latestClosureTime = latestClosure
        ? new Date(latestClosure.closedAt || `${businessDate}T23:59:59`).getTime()
        : 0;

      if (latestClosure && latestClosureTime >= latestSaleTime) continue;

      const totalSales = daySales.reduce((sum, tx) => sum + Number(tx.total || 0), 0);
      return {
        businessDate,
        transactionsCount: daySales.length,
        totalSales: Number(totalSales.toFixed(2)),
        latestSaleAt: new Date(latestSaleTime).toISOString()
      };
    }

    return null;
  }

  getNextCashClosureShiftNumber(date) {
    const shifts = this.state.cashClosures
      .filter(closure => closure.businessDate === date)
      .map(closure => Number(closure.shiftNumber || 1));
    return shifts.length ? Math.max(...shifts) + 1 : 1;
  }

  getActiveShiftSummary() {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const businessDate = `${yyyy}-${mm}-${dd}`;
    const lastClosure = this.getLatestCashClosure(businessDate);
    const lastClosureTime = lastClosure ? new Date(lastClosure.closedAt || `${businessDate}T23:59:59`).getTime() : 0;
    const transactions = this.state.transactions.filter(tx =>
      this.getTransactionDateKey(tx) === businessDate &&
      this.getTransactionDate(tx).getTime() > lastClosureTime
    );

    return transactions.reduce((acc, tx) => {
      const total = Number(tx.total || 0);
      if (tx.type === 'refund') {
        acc.refunds += Math.abs(total);
      } else {
        acc.sales += total;
        acc.tickets += 1;
      }
      acc.net += total;
      return acc;
    }, {
      lastClosure,
      businessDate,
      transactions,
      tickets: 0,
      sales: 0,
      refunds: 0,
      net: 0
    });
  }

  getPaymentBreakdownForTransaction(tx) {
    if (Array.isArray(tx.payments) && tx.payments.length > 0) {
      return tx.payments.map(payment => ({
        method: payment.method || tx.paymentMethod || '',
        amount: Number(payment.amount || 0),
        saleAmount: Number(payment.saleAmount ?? payment.amount ?? 0),
        tipAmount: Number(payment.tipAmount || 0),
        provider: payment.provider || ''
      }));
    }
    return [{
      method: tx.paymentMethod || '',
      amount: Number(tx.totalCharged ?? (Number(tx.total || 0) + Math.max(0, Number(tx.tipAmount || 0)))),
      saleAmount: Number(tx.total || 0),
      tipAmount: Math.max(0, Number(tx.tipAmount || 0)),
      provider: String(tx.paymentMethod || '').toLowerCase().includes('tarjeta') ? 'BBVA' : ''
    }];
  }

  getRefundsForTransaction(transactionId) {
    return this.state.transactions.filter(transaction => (
      transaction.type === 'refund' && transaction.parentId === transactionId
    ));
  }

  getRefundedAmountForTransaction(transactionId) {
    const linkedRefunds = this.getRefundsForTransaction(transactionId);
    if (linkedRefunds.length > 0) {
      return Number(linkedRefunds.reduce((sum, refund) => (
        sum + Math.abs(Number(refund.total || 0))
      ), 0).toFixed(2));
    }
    const transaction = this.state.transactions.find(item => item.id === transactionId);
    return Number(Math.abs(Number(transaction?.refundAmount || 0)).toFixed(2));
  }

  hasRefundForTransaction(transactionId) {
    const transaction = this.state.transactions.find(item => item.id === transactionId);
    return transaction?.hasRefund === true || this.getRefundsForTransaction(transactionId).length > 0;
  }

  canRefundTransaction(transaction) {
    return Boolean(transaction) &&
      !transaction.payments?.some(payment => payment.provider === 'Esencia') &&
      transaction.type !== 'refund' &&
      !this.hasRefundForTransaction(transaction.id);
  }

  isTransactionPaymentCorrectionLocked(transaction) {
    if (!transaction) return true;
    const businessDate = this.getTransactionDateKey(transaction);
    const transactionTime = this.getTransactionDate(transaction).getTime();
    return this.state.cashClosures.some(closure => {
      if (closure.businessDate !== businessDate) return false;
      const closureTime = new Date(closure.closedAt || `${businessDate}T23:59:59`).getTime();
      return closureTime >= transactionTime;
    });
  }

  canCorrectTransactionPayment(transaction) {
    if (!transaction || transaction.type === 'refund' || this.hasRefundForTransaction(transaction.id)) return false;
    const payments = this.getPaymentBreakdownForTransaction(transaction);
    const hasExternalGiftCardPayment = payments.some(payment => {
      const method = String(payment.method || '').toLowerCase();
      const provider = String(payment.provider || '').toLowerCase();
      return method.includes('regalo') || method.includes('gift') || provider.includes('square');
    });
    return (this.salesPersistenceReady || this.isEmergencyMode()) &&
      payments.length > 0 &&
      !hasExternalGiftCardPayment &&
      !this.isTransactionPaymentCorrectionLocked(transaction);
  }

  async correctTransactionPayments(transactionId, draft, { expectedTransaction, requestId } = {}) {
    this.paymentCorrectionsInFlight ||= new Set();
    if (this.paymentCorrectionsInFlight.has(transactionId)) throw new Error('Ya se está guardando este cobro.');
    const current = this.state.transactions.find(tx => tx.id === transactionId);
    if (!this.canCorrectTransactionPayment(current)) throw new Error('El turno está cerrado, hay una devolución o el cobro no admite correcciones.');
    const expected = expectedTransaction || current;
    const snapshot = paymentCorrectionSnapshot(expected);
    let patch = buildPaymentCorrection(expected, draft);
    this.paymentCorrectionsInFlight.add(transactionId);
    try {
      await this.pendingSaleWrites.get(transactionId);
      if (this.isEmergencyMode()) {
        if (JSON.stringify(snapshot) !== JSON.stringify(paymentCorrectionSnapshot(current))) throw new Error('El cobro ha cambiado. Vuelve a abrir el ticket.');
        if (!await this.persistSaleRecord({...current, ...patch})) throw new Error('No se pudo guardar la corrección local.');
      } else {
        patch = await correctSalePayments(transactionId, snapshot, patch.payments, requestId || createUuid());
      }
      // Re-find after awaiting: realtime may have reordered the list or added detail.
      const index = this.state.transactions.findIndex(tx => tx.id === transactionId);
      const updated = {...(index >= 0 ? this.state.transactions[index] : current), ...patch};
      if (index >= 0) this.state.transactions[index] = updated;
      if (!this.isEmergencyMode()) this.broadcastSaleChange(updated);
      this.emitChange({source: 'payment-correction'});
      return updated;
    } finally {
      this.paymentCorrectionsInFlight.delete(transactionId);
    }
  }

  getSquareGiftCardOnlineSalesSummary(date = new Date().toISOString().slice(0, 10), options = {}) {
    const sinceTime = Number(options.sinceTime || 0);
    const events = (this.state.squareGiftCardEvents || []).filter(event => {
      const eventTime = event.createdAt ? new Date(event.createdAt).getTime() : 0;
      return event.eventType === 'activate' &&
        this.toLocalDateKey(new Date(event.createdAt || Date.now())) === date &&
        eventTime > sinceTime && eventTime <= (options.untilTime ?? Infinity);
    });

    const total = events.reduce((sum, event) => sum + Number(event.amount || 0), 0);
    return {
      count: events.length,
      total: Number(total.toFixed(2))
    };
  }

  getCashClosureSummary(date = new Date().toISOString().slice(0, 10), options = {}) {
    const sinceTime = Number(options.sinceTime || 0);
    const dayTx = this.state.transactions.filter(tx =>
      this.getTransactionDateKey(tx) === date &&
      this.getTransactionDate(tx).getTime() > sinceTime && this.getTransactionDate(tx).getTime() <= (options.untilTime ?? Infinity)
    );
    const summary = dayTx.reduce((acc, tx) => {
      const total = Number(tx.total || 0);
      const tipAmount = tx.type === 'refund' ? 0 : Math.max(0, Number(tx.tipAmount || 0));
      if (tx.type === 'refund') {
        acc.totalRefunds += Math.abs(total);
      } else {
        acc.totalSales += total;
        acc.totalTips += tipAmount;
      }
      acc.netTotal += total;
      acc.transactionsCount += tx.type === 'refund' ? 0 : 1;

      this.getPaymentBreakdownForTransaction(tx).forEach(payment => {
        const method = (payment.method || '').toLowerCase();
        const saleAmount = getSignedPaymentAmount(tx, payment);
        if (method.includes('regalo') || method.includes('gift')) {
          acc.otherPayments += saleAmount;
        } else if (method.includes('efectivo')) {
          acc.cashPayments += saleAmount;
          acc.expectedCash += saleAmount;
        } else if (method.includes('tarjeta')) {
          acc.expectedCard += getSignedChargedPaymentAmount(tx, payment);
        } else {
          acc.otherPayments += saleAmount;
        }
      });
      acc.expectedCash -= tipAmount;
      return acc;
    }, {
      businessDate: date,
      transactionsCount: 0,
      totalSales: 0,
      totalRefunds: 0,
      netTotal: 0,
      totalTips: 0,
      cashPayments: 0,
      expectedCash: 0,
      expectedCard: 0,
      otherPayments: 0
    });

    const giftCents = { Efectivo: 0, SumUp: 0, BBVA: 0 };
    for (const row of this.state.posGiftIssues) {
      if (!row.tender) continue;
      const when = new Date(row.created_at);
      if (this.toLocalDateKey(when) === date && when.getTime() > sinceTime && when.getTime() <= (options.untilTime ?? Infinity)) {
        giftCents[row.tender] += row.cents;
        const tip = Number(row.tip_cents || 0) / 100;
        summary.totalTips += tip;
        summary.expectedCard += tip;
        summary.expectedCash -= tip;
      }
    }
    summary.giftIssueCash = giftCents.Efectivo / 100;
    summary.giftIssueBBVA = giftCents.BBVA / 100;
    summary.giftIssueSumUp = giftCents.SumUp / 100;
    summary.giftIssueTotal = (giftCents.Efectivo + giftCents.BBVA + giftCents.SumUp) / 100;
    summary.cashPayments += summary.giftIssueCash;
    summary.expectedCash += summary.giftIssueCash;
    summary.expectedCard += summary.giftIssueBBVA;
    const squareGiftCardOnlineSales = this.getSquareGiftCardOnlineSalesSummary(date, options);
    summary.squareGiftCardOnlineSales = squareGiftCardOnlineSales.total;
    summary.squareGiftCardOnlineSalesCount = squareGiftCardOnlineSales.count;

    Object.keys(summary).forEach(key => {
      if (typeof summary[key] === 'number') summary[key] = Number(summary[key].toFixed(2));
    });
    return summary;
  }

  async saveCashClosure(data) {
    if (!this.canCloseCash() || !this.cashClosurePersistenceReady) return false;
    const closedAt = new Date().toISOString();
    if (!this.isEmergencyMode()) {
      const salesLoaded = await this.loadSalesForDate(data.businessDate, {
        force: true,
        requireGiftIssues: true,
        notify: false
      });
      if (!salesLoaded) return false;
    }
    const lastClosure = this.getLatestCashClosure(data.businessDate);
    const shiftStartAt = lastClosure?.closedAt || null;
    const sinceTime = shiftStartAt ? new Date(shiftStartAt).getTime() : 0;
    const shiftNumber = this.getNextCashClosureShiftNumber(data.businessDate);
    const summary = this.getCashClosureSummary(data.businessDate, { sinceTime, untilTime: Date.parse(closedAt) });
    const countedCash = Number(data.countedCash || 0);
    const openingCash = Number(data.openingCash || 0);
    const bbvaTotal = Number(data.bbvaTotal || 0);
    const closure = {
      id: `closure-${data.businessDate}-shift-${shiftNumber}`,
      ...summary,
      shiftNumber,
      shiftStartAt,
      openingCash,
      countedCash,
      cashDifference: Number((countedCash - openingCash - summary.expectedCash).toFixed(2)),
      bbvaTotal,
      cardDifference: Number((bbvaTotal - summary.expectedCard).toFixed(2)),
      notes: data.notes || '',
      staff: this.state.auth.profile ? {
        id: this.state.auth.profile.id,
        name: this.state.auth.profile.display_name,
        role: this.state.auth.profile.role
      } : null,
      closedAt
    };

    if (this.isEmergencyMode()) {
      await persistClosureLocally(closure, {
        deviceId: this.state.offline.deviceId,
        sessionId: this.state.offline.sessionId
      });
      const closureIndex = this.state.cashClosures.findIndex(item => item.id === closure.id);
      if (closureIndex >= 0) this.state.cashClosures[closureIndex] = closure;
      else this.state.cashClosures.unshift(closure);
      await cacheClosuresSnapshot(this.state.cashClosures);
      await this.refreshOfflineReadiness({ notify: false });
      this.syncCoordinator.schedule(50);
    } else {
      if (!this.canUseExternalServices()) return false;
      const closureId = await upsertCashClosure(closure);
      if (!closureId) return false;
      await this.loadCashClosures();
      try {
        await notifyTelegramCashClosure(closure);
      } catch (error) {
        console.warn('[Cierre] Guardado, pero no se pudo enviar el resumen privado.', error);
      }
    }
    this.notify();
    return true;
  }

  setActivePosTab(tab) {
    this.state.activePosTab = tab;
    this.notify();
  }

  setGridPath(path) {
    this.state.gridPath = path;
    this.notify();
  }

  goBackGrid() {
    if (this.state.gridPath.length > 1) {
      this.state.gridPath.pop();
      this.notify();
    }
  }

  selectTable(tableId) {
    this.state.selectedTableId = tableId;
    this.state.activeTab = 'inicio';
    this.state.activePosTab = 'atajos';
    this.state.gridPath = ['root'];
    this.state.settingsPath = [];
    this.notify();
  }

  navigateSettings(path) {
    this.state.settingsPath = path;
    this.notify();
  }

  goBackSettings() {
    if (this.state.settingsPath.length > 0) {
      this.state.settingsPath.pop();
      this.notify();
    }
  }

  addMenuItem({ name, price, category, modifiers = [], image = null }) {
    if (!this.canManageCatalog()) return null;

    // Generate unique ID from name
    let id = name.toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // remove accents
      .replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    if (!id || this.state.menuItems.some(m => m.id === id)) {
      id = `${id || 'item'}-${Date.now()}`;
    }

    const newItem = { id, name, price: parseFloat(price), category, image, modifiers };
    this.state.menuItems.push(newItem);

    // Sync modifiers bidirectional associations
    modifiers.forEach(modId => {
      const modIdx = this.state.modifiers.findIndex(m => m.id === modId);
      if (modIdx > -1 && !(this.state.modifiers[modIdx].assignedItems || []).includes(id)) {
        this.state.modifiers[modIdx].assignedItems = [...(this.state.modifiers[modIdx].assignedItems || []), id];
        upsertModifier(this.state.modifiers[modIdx]);
      }
    });

    // Place in category grid (first empty slot)
    if (category && this.state.gridItems[category]) {
      const grid = this.state.gridItems[category];
      const emptyIdx = grid.indexOf(null);
      if (emptyIdx > -1) {
        grid[emptyIdx] = { type: 'article', itemId: id, name, price: parseFloat(price), ...(image ? { image } : {}) };
        upsertGridItems(category, grid);
      }
    }

    // Persist to Supabase
    upsertMenuItem(newItem);
    this.notify();
    return newItem;
  }

  updateMenuItem(itemId, updatedData) {
    if (!this.canManageCatalog()) return false;

    const itemIndex = this.state.menuItems.findIndex(item => item.id === itemId);
    if (itemIndex > -1) {
      const oldItem = this.state.menuItems[itemIndex];
      this.state.menuItems[itemIndex] = { ...oldItem, ...updatedData };
      
      // Sync modifiers bidirectional associations
      if (updatedData.modifiers !== undefined) {
        this.state.modifiers.forEach((mod, idx) => {
          const shouldBeAssigned = updatedData.modifiers.includes(mod.id);
          const isCurrentlyAssigned = (mod.assignedItems || []).includes(itemId);
          if (shouldBeAssigned && !isCurrentlyAssigned) {
            this.state.modifiers[idx].assignedItems = [...(mod.assignedItems || []), itemId];
          } else if (!shouldBeAssigned && isCurrentlyAssigned) {
            this.state.modifiers[idx].assignedItems = (mod.assignedItems || []).filter(id => id !== itemId);
          }
        });
      }
      
      // If category changed, move grid shortcut card
      if (updatedData.category && updatedData.category !== oldItem.category) {
        const oldGridKey = oldItem.category;
        if (oldGridKey && this.state.gridItems[oldGridKey]) {
          const oldGrid = this.state.gridItems[oldGridKey];
          const oldIdx = oldGrid.findIndex(g => g && g.type === 'article' && g.itemId === itemId);
          if (oldIdx > -1) oldGrid[oldIdx] = null;
        }
        
        const newGridKey = updatedData.category;
        if (newGridKey) {
          if (!this.state.gridItems[newGridKey]) {
            this.state.gridItems[newGridKey] = Array(8).fill(null);
          }
          const newGrid = this.state.gridItems[newGridKey];
          const emptySlotIdx = newGrid.indexOf(null);
          if (emptySlotIdx > -1) {
            newGrid[emptySlotIdx] = {
              type: 'article',
              itemId: itemId,
              name: updatedData.name || oldItem.name,
              price: updatedData.price !== undefined ? parseFloat(updatedData.price) : oldItem.price,
              image: updatedData.image !== undefined ? updatedData.image : oldItem.image
            };
          }
        }
        
        if (oldItem.category && this.state.gridItems[oldItem.category]) {
          upsertGridItems(oldItem.category, this.state.gridItems[oldItem.category]);
        }
        if (updatedData.category && this.state.gridItems[updatedData.category]) {
          upsertGridItems(updatedData.category, this.state.gridItems[updatedData.category]);
        }
      } else {
        const affectedGridKeys = [];
        Object.keys(this.state.gridItems).forEach(key => {
          this.state.gridItems[key].forEach((gridItem, idx) => {
            if (gridItem && gridItem.type === 'article' && gridItem.itemId === itemId) {
              this.state.gridItems[key][idx] = {
                ...gridItem,
                name: updatedData.name || gridItem.name,
                price: updatedData.price !== undefined ? parseFloat(updatedData.price) : gridItem.price,
                image: updatedData.image !== undefined ? updatedData.image : gridItem.image
              };
              if (!affectedGridKeys.includes(key)) affectedGridKeys.push(key);
            }
          });
        });
        affectedGridKeys.forEach(key => upsertGridItems(key, this.state.gridItems[key]));
      }
      
      upsertMenuItem(this.state.menuItems[itemIndex]);
      if (updatedData.modifiers !== undefined) {
        this.state.modifiers.forEach(mod => upsertModifier(mod));
      }
      this.notify();
      return true;
    }
    return false;
  }

  toggleEditingGrid() {
    if (!this.canManageCatalog()) return;
    this.state.isEditingGrid = !this.state.isEditingGrid;
    this.notify();
  }

  deleteMenuItem(itemId) {
    if (!this.canManageCatalog()) return false;

    // Remove from menuItems
    this.state.menuItems = this.state.menuItems.filter(i => i.id !== itemId);

    // Remove from all grid slots
    Object.keys(this.state.gridItems).forEach(key => {
      this.state.gridItems[key] = this.state.gridItems[key].map(slot =>
        slot && slot.type === 'article' && slot.itemId === itemId ? null : slot
      );
      upsertGridItems(key, this.state.gridItems[key]);
    });

    // Remove from all modifier assignedItems
    this.state.modifiers.forEach((mod, idx) => {
      if ((mod.assignedItems || []).includes(itemId)) {
        this.state.modifiers[idx].assignedItems = mod.assignedItems.filter(id => id !== itemId);
        upsertModifier(this.state.modifiers[idx]);
      }
    });

    // Delete from DB
    import('./db.js').then(db => {
      if (db.deleteMenuItem) db.deleteMenuItem(itemId);
    });

    this.notify();
    return true;
  }


  addGridShortcut(gridKey, slotIndex, shortcutData) {
    if (!this.canManageCatalog()) return;

    if (this.state.gridItems[gridKey]) {
      this.state.gridItems[gridKey][slotIndex] = shortcutData;
      upsertGridItems(gridKey, this.state.gridItems[gridKey]);

      if ((shortcutData.type === 'category' || shortcutData.type === 'subcategory') && shortcutData.target) {
        this.rebuildCategoryGridTree(shortcutData.target);
      }

      this.notify();
    }
  }

  createCategoryGridShortcut(category) {
    return {
      type: category.type,
      target: category.id,
      name: category.name,
      color: category.type === 'category' ? 'blue' : 'green'
    };
  }

  createArticleGridShortcut(item) {
    return {
      type: 'article',
      itemId: item.id,
      name: item.name,
      price: item.price,
      ...(item.image ? { image: item.image } : {})
    };
  }

  buildDefaultCategoryGrid(categoryId) {
    const category = this.state.categories.find(c => c.id === categoryId);
    if (!category) return [];

    const childShortcuts = [
      ...this.state.menuItems
        .filter(item => item.category === categoryId)
        .map(item => this.createArticleGridShortcut(item)),
      ...this.state.categories
        .filter(c => c.type === 'subcategory' && c.parentId === categoryId)
        .map(c => this.createCategoryGridShortcut(c))
    ];

    return childShortcuts;
  }

  rebuildCategoryGridTree(categoryId, visited = new Set()) {
    if (visited.has(categoryId)) return;
    visited.add(categoryId);

    const category = this.state.categories.find(c => c.id === categoryId);
    if (!category) return;

    const grid = this.buildDefaultCategoryGrid(categoryId);
    this.state.gridItems[categoryId] = grid;
    upsertGridItems(categoryId, grid);

    this.state.categories
      .filter(c => c.type === 'subcategory' && c.parentId === categoryId)
      .forEach(child => this.rebuildCategoryGridTree(child.id, visited));
  }

  removeGridShortcut(gridKey, slotIndex) {
    if (!this.canManageCatalog()) return;

    if (this.state.gridItems[gridKey]) {
      this.state.gridItems[gridKey][slotIndex] = null;
      upsertGridItems(gridKey, this.state.gridItems[gridKey]);
      this.notify();
    }
  }

  addCategory({ name, type, parentId = null }) {
    if (!this.canManageCatalog()) return null;

    let id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    if (!id || this.state.categories.some(c => c.id === id)) {
      id = `${id}-${Date.now()}`;
    }
    
    const newCategory = { id, name, type };
    if (type === 'subcategory') {
      newCategory.parentId = parentId;
    }
    this.state.categories.push(newCategory);
    
    const targetGridKey = type === 'category' ? 'root' : parentId;
    if (targetGridKey && this.state.gridItems[targetGridKey]) {
      const grid = this.state.gridItems[targetGridKey];
      const emptySlotIdx = grid.indexOf(null);
      if (emptySlotIdx > -1) {
        grid[emptySlotIdx] = {
          type: type,
          target: id,
          name: name,
          color: type === 'category' ? 'blue' : 'green'
        };
      }
    }
    
    this.state.gridItems[id] = Array(8).fill(null);
    
    upsertCategory(newCategory);
    if (targetGridKey && this.state.gridItems[targetGridKey]) {
      upsertGridItems(targetGridKey, this.state.gridItems[targetGridKey]);
    }
    upsertGridItems(id, this.state.gridItems[id]);
    
    this.notify();
    return newCategory;
  }

  updateCategory(id, { name, type, parentId = null }) {
    if (!this.canManageCatalog()) return false;

    const catIndex = this.state.categories.findIndex(c => c.id === id);
    if (catIndex > -1) {
      const oldCategory = this.state.categories[catIndex];
      this.state.categories[catIndex] = {
        ...oldCategory,
        name,
        type,
        parentId: type === 'subcategory' ? parentId : undefined
      };
      
      const targetGridKey = type === 'category' ? 'root' : parentId;
      const oldGridKey = oldCategory.type === 'category' ? 'root' : oldCategory.parentId;
      
      if (oldGridKey !== targetGridKey) {
        if (oldGridKey && this.state.gridItems[oldGridKey]) {
          const oldGrid = this.state.gridItems[oldGridKey];
          const oldIdx = oldGrid.findIndex(g => g && g.target === id);
          if (oldIdx > -1) oldGrid[oldIdx] = null;
        }
        if (targetGridKey && this.state.gridItems[targetGridKey]) {
          const newGrid = this.state.gridItems[targetGridKey];
          const emptyIdx = newGrid.indexOf(null);
          if (emptyIdx > -1) {
            newGrid[emptyIdx] = { type, target: id, name, color: type === 'category' ? 'blue' : 'green' };
          }
        }
      } else {
        if (targetGridKey && this.state.gridItems[targetGridKey]) {
          const grid = this.state.gridItems[targetGridKey];
          grid.forEach((gridItem, idx) => {
            if (gridItem && gridItem.target === id) {
              grid[idx] = { ...gridItem, name, type, color: type === 'category' ? 'blue' : 'green' };
            }
          });
        }
      }
      
      upsertCategory(this.state.categories[catIndex]);
      if (oldGridKey && this.state.gridItems[oldGridKey]) upsertGridItems(oldGridKey, this.state.gridItems[oldGridKey]);
      if (targetGridKey && targetGridKey !== oldGridKey && this.state.gridItems[targetGridKey]) {
        upsertGridItems(targetGridKey, this.state.gridItems[targetGridKey]);
      }
      
      this.notify();
      return true;
    }
    return false;
  }

  deleteCategory(id) {
    if (!this.canManageCatalog()) return false;

    const catToDelete = this.state.categories.find(c => c.id === id);
    if (!catToDelete) return;
    
    const isMainCategory = catToDelete.type === 'category';
    
    if (isMainCategory) {
      const childSubcategories = this.state.categories.filter(c => c.type === 'subcategory' && c.parentId === id);
      childSubcategories.forEach(child => {
        this.deleteCategory(child.id);
      });
    }
    
    this.state.categories = this.state.categories.filter(c => c.id !== id);
    
    const parentGridKey = isMainCategory ? 'root' : catToDelete.parentId;
    if (parentGridKey && this.state.gridItems[parentGridKey]) {
      const grid = this.state.gridItems[parentGridKey];
      grid.forEach((gridItem, idx) => {
        if (gridItem && gridItem.target === id) grid[idx] = null;
      });
    }
    
    delete this.state.gridItems[id];
    
    const remainingCats = this.state.categories.filter(c => c.id !== id);
    const fallbackCategory = remainingCats.length > 0 ? remainingCats[0].id : 'drinks';
    this.state.menuItems.forEach((item, idx) => {
      if (item.category === id) this.state.menuItems[idx].category = fallbackCategory;
    });
    
    dbDeleteCategory(id);
    deleteGridItems(id);
    if (parentGridKey && this.state.gridItems[parentGridKey]) {
      upsertGridItems(parentGridKey, this.state.gridItems[parentGridKey]);
    }
    
    this.notify();
    return true;
  }

  getActiveItems() {
    if (this.state.selectedTableId !== null) {
      const table = this.state.tables.find(t => t.id === this.state.selectedTableId);
      return table ? this.sortTicketItemsForService(table.items) : [];
    } else {
      return this.sortTicketItemsForService(this.state.directSaleTicket.items);
    }
  }

  normalizeServiceText(value = '') {
    return String(value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  getCategoryTrailText(categoryId) {
    const names = [];
    let currentId = categoryId;
    const visited = new Set();

    while (currentId && !visited.has(currentId)) {
      visited.add(currentId);
      const category = this.state.categories.find(c => c.id === currentId);
      if (!category) break;
      names.push(category.name || '');
      currentId = category.parentId || null;
    }

    return names.join(' ');
  }

  getTicketItemServiceGroup(ticketItem = {}) {
    const menuItem = this.state.menuItems.find(item => item.id === ticketItem.id) || null;
    const text = this.normalizeServiceText([
      ticketItem.name,
      menuItem?.name,
      menuItem?.category,
      this.getCategoryTrailText(menuItem?.category)
    ].filter(Boolean).join(' '));

    const drinkPattern = /\b(bebida|bebidas|cafe|cafes|te|tes|matcha|latte|leche|cappuccino|capuccino|espresso|americano|cortado|zumo|smoothie|batido|refresco|agua|cerveza|vino|infusion|chai|cola|fanta|sprite|tonica)\b/;
    const foodPattern = /\b(comida|comidas|alimento|alimentos|pancake|pancakes|minipancake|minipancakes|tostada|tostadas|bocadillo|sandwich|bagel|croissant|galleta|dulce|salado|ensalada|postre|tarta|brownie|arepa|pan|bolleria)\b/;

    if (drinkPattern.test(text)) return 0;
    if (foodPattern.test(text)) return 1;
    return 2;
  }

  sortTicketItemsForService(items = []) {
    return [...items]
      .map((item, index) => ({
        item,
        index,
        group: this.getTicketItemServiceGroup(item)
      }))
      .sort((a, b) => (a.group - b.group) || (a.index - b.index))
      .map(entry => entry.item);
  }

  getActiveLoyaltyAward() {
    if (this.state.selectedTableId !== null) {
      const table = this.state.tables.find(t => t.id === this.state.selectedTableId);
      return table?.loyaltyAwarded || null;
    }
    return this.state.directSaleTicket.loyaltyAwarded || null;
  }

  markActiveTicketLoyaltyAwarded(award) {
    const loyaltyAwarded = {
      ...award,
      awardedAt: award.awardedAt || new Date().toISOString()
    };

    if (this.state.selectedTableId !== null) {
      const tableIndex = this.state.tables.findIndex(t => t.id === this.state.selectedTableId);
      if (tableIndex === -1) return false;
      this.state.tables[tableIndex] = {
        ...this.state.tables[tableIndex],
        loyaltyAwarded
      };
    } else {
      this.state.directSaleTicket = {
        ...this.state.directSaleTicket,
        loyaltyAwarded
      };
    }

    this.notify();
    return true;
  }

  addItemToActiveTicket(itemId, selectedOptions = [], quantity = 1, note = '', giftCents = null) {
    const menuItem = this.state.menuItems.find(item => item.id === itemId);
    if (!menuItem) return;
    if (itemId === GIFT_ARTICLE_ID && (!Number.isInteger(giftCents) || giftCents < 1 || giftCents > 2147483647)) return false;
    const price = itemId === GIFT_ARTICLE_ID ? giftCents / 100 : menuItem.price;
    if(kitchenSelectionError(menuItem,selectedOptions))return false;

    const itemQuantity = Math.max(1, Math.floor(Number(quantity) || 1));
    const sortedOptions = [...selectedOptions].sort((a, b) => a.id.localeCompare(b.id));
    const itemNote = String(note || '').trim();
    const ticketItemId = createUuid('line');

    if (this.state.selectedTableId !== null) {
      const tableIndex = this.state.tables.findIndex(t => t.id === this.state.selectedTableId);
      if (tableIndex === -1) return;
      const table = this.state.tables[tableIndex];
      const newItems = [...table.items];
      
      const existingIdx = newItems.findIndex(i => 
        !i.clubPromotion && i.id === itemId && (itemId !== GIFT_ARTICLE_ID || i.price === price) &&
        (i.deferUntilLater === true) === false &&
        Number(i.discountPercent || 0) === 0 &&
        JSON.stringify(i.selectedOptions || []) === JSON.stringify(sortedOptions) &&
        String(i.note || '').trim() === itemNote
      );
      
      if (existingIdx > -1) {
        newItems[existingIdx] = { ...newItems[existingIdx], qty: newItems[existingIdx].qty + itemQuantity };
      } else {
        newItems.push({ ticketItemId, id: menuItem.id, name: menuItem.name, price, qty: itemQuantity, selectedOptions: sortedOptions, ...(kitchenSnapshot(menuItem,sortedOptions)?{kitchenSnapshot:kitchenSnapshot(menuItem,sortedOptions)}:{}), deferUntilLater: false, note: itemNote });
      }

      this.state.tables[tableIndex] = {
        ...table,
        items: this.sortTicketItemsForService(newItems),
        status: table.status === 'available' ? 'occupied' : table.status
      };
    } else {
      const newItems = [...this.state.directSaleTicket.items];
      const existingIdx = newItems.findIndex(i => 
        !i.clubPromotion && i.id === itemId && (itemId !== GIFT_ARTICLE_ID || i.price === price) &&
        (i.deferUntilLater === true) === false &&
        Number(i.discountPercent || 0) === 0 &&
        JSON.stringify(i.selectedOptions || []) === JSON.stringify(sortedOptions) &&
        String(i.note || '').trim() === itemNote
      );

      if (existingIdx > -1) {
        newItems[existingIdx] = { ...newItems[existingIdx], qty: newItems[existingIdx].qty + itemQuantity };
      } else {
        newItems.push({ ticketItemId, id: menuItem.id, name: menuItem.name, price, qty: itemQuantity, selectedOptions: sortedOptions, ...(kitchenSnapshot(menuItem,sortedOptions)?{kitchenSnapshot:kitchenSnapshot(menuItem,sortedOptions)}:{}), deferUntilLater: false, note: itemNote });
      }
      this.state.directSaleTicket.items = this.sortTicketItemsForService(newItems);
    }

    this.notify({ renderScope: 'ticket' });
  }

  updateTicketItemNote(ticketItemId, note = '') {
    if (!ticketItemId) return false;
    const cleanNote = String(note || '').trim();

    const updateInItems = (items = []) => {
      const idx = items.findIndex(i => i.ticketItemId === ticketItemId);
      if (idx === -1) return { items, changed: false };

      const nextItems = [...items];
      nextItems[idx] = { ...nextItems[idx], note: cleanNote };
      const target = nextItems[idx];
      const identicalIdx = nextItems.findIndex((item, i) =>
        i !== idx &&
        !item.clubPromotion && !target.clubPromotion && item.id === target.id && (item.id !== GIFT_ARTICLE_ID || item.price === target.price) &&
        (item.deferUntilLater === true) === (target.deferUntilLater === true) &&
        Number(item.discountPercent || 0) === Number(target.discountPercent || 0) &&
        String(item.discountReason || '') === String(target.discountReason || '') &&
        JSON.stringify(item.selectedOptions || []) === JSON.stringify(target.selectedOptions || []) &&
        String(item.note || '').trim() === cleanNote
      );

      if (identicalIdx > -1) {
        nextItems[identicalIdx] = {
          ...nextItems[identicalIdx],
          qty: nextItems[identicalIdx].qty + target.qty
        };
        nextItems.splice(idx, 1);
      }

      return { items: nextItems, changed: true };
    };

    if (this.state.selectedTableId !== null) {
      const tableIndex = this.state.tables.findIndex(t => t.id === this.state.selectedTableId);
      if (tableIndex === -1) return false;
      const result = updateInItems(this.state.tables[tableIndex].items);
      if (!result.changed) return false;
      this.state.tables[tableIndex] = {
        ...this.state.tables[tableIndex],
        items: this.sortTicketItemsForService(result.items)
      };
    } else {
      const result = updateInItems(this.state.directSaleTicket.items);
      if (!result.changed) return false;
      this.state.directSaleTicket = {
        ...this.state.directSaleTicket,
        items: this.sortTicketItemsForService(result.items)
      };
    }

    this.notify({ renderScope: 'ticket' });
    return true;
  }

  toggleTicketItemDeferred(ticketItemId) {
    if (!ticketItemId) return false;

    const toggleInItems = (items = []) => {
      const idx = items.findIndex(i => i.ticketItemId === ticketItemId);
      if (idx === -1) return { items, changed: false };
      const nextItems = [...items];
      nextItems[idx] = {
        ...nextItems[idx],
        deferUntilLater: nextItems[idx].deferUntilLater !== true
      };
      return { items: nextItems, changed: true };
    };

    if (this.state.selectedTableId !== null) {
      const tableIndex = this.state.tables.findIndex(t => t.id === this.state.selectedTableId);
      if (tableIndex === -1) return false;
      const result = toggleInItems(this.state.tables[tableIndex].items);
      if (!result.changed) return false;
      this.state.tables[tableIndex] = {
        ...this.state.tables[tableIndex],
        items: this.sortTicketItemsForService(result.items)
      };
    } else {
      const result = toggleInItems(this.state.directSaleTicket.items);
      if (!result.changed) return false;
      this.state.directSaleTicket = {
        ...this.state.directSaleTicket,
        items: this.sortTicketItemsForService(result.items)
      };
    }

    this.notify({ renderScope: 'ticket' });
    return true;
  }

  updateItemBasePrice(ticketItemId, newPrice) {
    if(this.getActiveItems().some(i=>i.ticketItemId===ticketItemId && i.clubPromotion))return false;
    if (this.state.selectedTableId !== null) {
      const tableIndex = this.state.tables.findIndex(t => t.id === this.state.selectedTableId);
      if (tableIndex === -1) return;
      const table = this.state.tables[tableIndex];
      const newItems = [...table.items];
      const idx = newItems.findIndex(i => i.ticketItemId === ticketItemId);
      if (idx > -1) {
        newItems[idx] = { ...newItems[idx], price: parseFloat(newPrice) };
        this.state.tables[tableIndex] = { ...table, items: newItems };
      }
    } else {
      const newItems = [...this.state.directSaleTicket.items];
      const idx = newItems.findIndex(i => i.ticketItemId === ticketItemId);
      if (idx > -1) {
        newItems[idx] = { ...newItems[idx], price: parseFloat(newPrice) };
        this.state.directSaleTicket.items = newItems;
      }
    }
    this.notify({ renderScope: 'ticket' });
  }

  updateItemQty(ticketItemId, change) {
    if(this.getActiveItems().some(i=>i.ticketItemId===ticketItemId && i.clubPromotion))return false;
    if (this.state.selectedTableId !== null) {
      const tableIndex = this.state.tables.findIndex(t => t.id === this.state.selectedTableId);
      if (tableIndex === -1) return;
      const table = this.state.tables[tableIndex];
      const newItems = [...table.items];
      const existingIdx = newItems.findIndex(i => i.ticketItemId === ticketItemId);
      if (existingIdx === -1) return;

      const newQty = newItems[existingIdx].qty + change;
      if (newQty <= 0) {
        newItems.splice(existingIdx, 1);
      } else {
        newItems[existingIdx] = { ...newItems[existingIdx], qty: newQty };
      }

      let newStatus = table.status;
      if (newItems.length === 0) newStatus = 'available';

      this.state.tables[tableIndex] = {
        ...table,
        items: this.sortTicketItemsForService(newItems),
        clubContext: newItems.length ? table.clubContext : undefined,
        status: newStatus,
        ...(newItems.length > 0 && table.loyaltyAwarded ? { loyaltyAwarded: table.loyaltyAwarded } : { loyaltyAwarded: undefined })
      };
    } else {
      const newItems = [...this.state.directSaleTicket.items];
      const existingIdx = newItems.findIndex(i => i.ticketItemId === ticketItemId);
      if (existingIdx === -1) return;

      const newQty = newItems[existingIdx].qty + change;
      if (newQty <= 0) {
        newItems.splice(existingIdx, 1);
      } else {
        newItems[existingIdx] = { ...newItems[existingIdx], qty: newQty };
      }
      this.state.directSaleTicket = {
        ...this.state.directSaleTicket,
        items: this.sortTicketItemsForService(newItems),
        clubContext: newItems.length ? this.state.directSaleTicket.clubContext : undefined,
        ...(newItems.length > 0 && this.state.directSaleTicket.loyaltyAwarded
          ? { loyaltyAwarded: this.state.directSaleTicket.loyaltyAwarded }
          : { loyaltyAwarded: undefined })
      };
    }
    this.notify({ renderScope: 'ticket' });
  }

  updateTicketItemModifiers(ticketItemId, selectedOptions) {
    const activeItem=this.getActiveItems().find(i=>i.ticketItemId===ticketItemId);
    const menuItem=this.state.menuItems.find(i=>i.id===activeItem?.id);
    if(kitchenSelectionError(menuItem||activeItem,selectedOptions))return false;
    if(this.getActiveItems().some(i=>i.ticketItemId===ticketItemId && i.clubPromotion))return false;
    const sortedOptions = [...selectedOptions].sort((a, b) => a.id.localeCompare(b.id));

    if (this.state.selectedTableId !== null) {
      const tableIndex = this.state.tables.findIndex(t => t.id === this.state.selectedTableId);
      if (tableIndex === -1) return;
      const table = this.state.tables[tableIndex];
      const newItems = [...table.items];
      const idx = newItems.findIndex(i => i.ticketItemId === ticketItemId);
      if (idx > -1) {
        newItems[idx] = { ...newItems[idx], selectedOptions: sortedOptions, ...(kitchenSnapshot(menuItem||activeItem,sortedOptions)?{kitchenSnapshot:kitchenSnapshot(menuItem||activeItem,sortedOptions)}:{}) };
        
        const targetId = newItems[idx].id;
        const currentQty = newItems[idx].qty;
        const identicalIdx = newItems.findIndex((item, i) => 
          i !== idx && !item.clubPromotion && item.id === targetId && (item.id !== GIFT_ARTICLE_ID || item.price === newItems[idx].price) &&
          Number(item.discountPercent || 0) === Number(newItems[idx].discountPercent || 0) &&
          String(item.discountReason || '') === String(newItems[idx].discountReason || '') &&
          JSON.stringify(item.selectedOptions || []) === JSON.stringify(sortedOptions) &&
          String(item.note || '').trim() === String(newItems[idx].note || '').trim()
        );
        
        if (identicalIdx > -1) {
          newItems[identicalIdx] = { ...newItems[identicalIdx], qty: newItems[identicalIdx].qty + currentQty };
          newItems.splice(idx, 1);
        }
        
        this.state.tables[tableIndex] = { ...table, items: this.sortTicketItemsForService(newItems) };
      }
    } else {
      const newItems = [...this.state.directSaleTicket.items];
      const idx = newItems.findIndex(i => i.ticketItemId === ticketItemId);
      if (idx > -1) {
        newItems[idx] = { ...newItems[idx], selectedOptions: sortedOptions, ...(kitchenSnapshot(menuItem||activeItem,sortedOptions)?{kitchenSnapshot:kitchenSnapshot(menuItem||activeItem,sortedOptions)}:{}) };
        
        const targetId = newItems[idx].id;
        const currentQty = newItems[idx].qty;
        const identicalIdx = newItems.findIndex((item, i) => 
          i !== idx && !item.clubPromotion && item.id === targetId && (item.id !== GIFT_ARTICLE_ID || item.price === newItems[idx].price) &&
          Number(item.discountPercent || 0) === Number(newItems[idx].discountPercent || 0) &&
          String(item.discountReason || '') === String(newItems[idx].discountReason || '') &&
          JSON.stringify(item.selectedOptions || []) === JSON.stringify(sortedOptions) &&
          String(item.note || '').trim() === String(newItems[idx].note || '').trim()
        );
        
        if (identicalIdx > -1) {
          newItems[identicalIdx] = { ...newItems[identicalIdx], qty: newItems[identicalIdx].qty + currentQty };
          newItems.splice(idx, 1);
        }
        
        this.state.directSaleTicket.items = this.sortTicketItemsForService(newItems);
      }
    }
    this.notify({ renderScope: 'ticket' });
  }

  addModifier({ name }) {
    if (!this.canManageCatalog()) return null;

    const id = 'mod-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') + '-' + Date.now();
    const newModifier = { id, name, options: [], assignedItems: [] };
    this.state.modifiers.push(newModifier);
    upsertModifier(newModifier);
    this.notify();
    return newModifier;
  }

  updateModifier(id, { name, options, assignedItems }) {
    if (!this.canManageCatalog()) return false;

    const modIndex = this.state.modifiers.findIndex(m => m.id === id);
    if (modIndex > -1) {
      const oldMod = this.state.modifiers[modIndex];
      
      let newOptions = options;
      if (options !== undefined) {
        // Sort options alphabetically by name before reindexing
        const sorted = [...options].sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
        newOptions = sorted.map((opt, idx) => {
          let suffix = opt.id;
          if (/^\d{4}_/.test(suffix)) {
            suffix = suffix.substring(5);
          }
          return {
            ...opt,
            id: isLinkedKitchenOption(id,opt.id) ? opt.id : `${String(idx).padStart(4, '0')}_${suffix}`
          };
        });
      }

      this.state.modifiers[modIndex] = {
        ...oldMod,
        name: name !== undefined ? name : oldMod.name,
        options: newOptions !== undefined ? newOptions : oldMod.options,
        assignedItems: assignedItems !== undefined ? assignedItems : oldMod.assignedItems
      };
      
      if (assignedItems !== undefined) {
        this.state.menuItems.forEach((item, idx) => {
          const shouldBeAssigned = assignedItems.includes(item.id);
          const itemModifiers = item.modifiers || [];
          const isCurrentlyAssigned = itemModifiers.includes(id);
          
          if (shouldBeAssigned && !isCurrentlyAssigned) {
            this.state.menuItems[idx].modifiers = [...itemModifiers, id];
            upsertMenuItem(this.state.menuItems[idx]);
          } else if (!shouldBeAssigned && isCurrentlyAssigned) {
            this.state.menuItems[idx].modifiers = itemModifiers.filter(m => m !== id);
            upsertMenuItem(this.state.menuItems[idx]);
          }
        });
      }
      
      upsertModifier(this.state.modifiers[modIndex]);
      this.notify();
      return true;
    }
    return false;
  }

  deleteModifier(id) {
    if (!this.canManageCatalog()) return false;

    this.state.modifiers = this.state.modifiers.filter(m => m.id !== id);
    
    this.state.menuItems.forEach((item, idx) => {
      if (item.modifiers && item.modifiers.includes(id)) {
        this.state.menuItems[idx].modifiers = item.modifiers.filter(mId => mId !== id);
        upsertMenuItem(this.state.menuItems[idx]);
      }
    });
    
    dbDeleteModifier(id);
    this.notify();
    return true;
  }

  printBill() {
    if (this.state.selectedTableId === null) return;
    
    const tableIndex = this.state.tables.findIndex(t => t.id === this.state.selectedTableId);
    if (tableIndex === -1) return;
    const table = this.state.tables[tableIndex];
    if (table.items.length === 0) return;
    
    this.state.tables[tableIndex] = { ...table, status: 'pending-bill' };
    this.state.selectedTableId = null;
    this.state.activeTab = 'inicio';
    this.notify({ flushRemote: true });
  }

  saveActiveOrder() {
    if (this.state.selectedTableId !== null) {
      const tableIndex = this.state.tables.findIndex(t => t.id === this.state.selectedTableId);
      if (tableIndex > -1) {
        const table = this.state.tables[tableIndex];
        const status = table.items.length > 0 ? 'occupied' : 'available';
        this.state.tables[tableIndex] = { ...table, status };
      }
    }

    this.state.selectedTableId = null;
    this.state.activeTab = 'inicio';
    this.state.gridPath = ['root'];
    this.notify({ flushRemote: true });
  }

  saveActiveOrderToTable(tableId) {
    const tableIndex = this.state.tables.findIndex(t => t.id === tableId);
    if (tableIndex === -1) return;
    const table = this.state.tables[tableIndex];

    const sourceClubContext=(this.getSelectedTable()||this.state.directSaleTicket).clubContext;
    if(table.clubContext?.member && sourceClubContext?.member && table.clubContext.id!==sourceClubContext.id)return false;
    const tableItems = [...table.items];
    const sourceItems = this.state.directSaleTicket.items;
    const sourceLoyaltyAward = this.state.directSaleTicket.loyaltyAwarded || null;

    sourceItems.forEach(sourceItem => {
      const sortedOptions = [...(sourceItem.selectedOptions || [])].sort((a, b) => a.id.localeCompare(b.id));
      const existingIdx = tableItems.findIndex(i => 
        !i.clubPromotion && !sourceItem.clubPromotion && i.id === sourceItem.id && (i.id !== GIFT_ARTICLE_ID || i.price === sourceItem.price) &&
        Number(i.discountPercent || 0) === Number(sourceItem.discountPercent || 0) &&
        String(i.discountReason || '') === String(sourceItem.discountReason || '') &&
        JSON.stringify(i.selectedOptions || []) === JSON.stringify(sortedOptions) &&
        String(i.note || '').trim() === String(sourceItem.note || '').trim()
      );

      if (existingIdx > -1) {
        tableItems[existingIdx] = { 
          ...tableItems[existingIdx], 
          qty: tableItems[existingIdx].qty + sourceItem.qty 
        };
      } else {
        tableItems.push({ ...sourceItem });
      }
    });

    const status = tableItems.length > 0 ? 'occupied' : 'available';
    this.state.tables[tableIndex] = { 
      ...table, 
      items: this.sortTicketItemsForService(tableItems),
      status: status,
      clubContext: table.clubContext?.member ? table.clubContext : sourceClubContext || table.clubContext,
      ...(table.loyaltyAwarded || sourceLoyaltyAward ? { loyaltyAwarded: table.loyaltyAwarded || sourceLoyaltyAward } : {})
    };

    this.state.directSaleTicket = { items: [] };
    this.state.selectedTableId = null;
    this.state.activeTab = 'inicio';
    this.state.gridPath = ['root'];
    this.notify({ flushRemote: true });
  }

  assignActiveOrderToTable(tableId, options = {}) {
    const shouldNotify = options.notify !== false;
    const tableIndex = this.state.tables.findIndex(t => t.id === tableId);
    if (tableIndex === -1) return;
    const table = this.state.tables[tableIndex];

    const sourceClubContext=(this.getSelectedTable()||this.state.directSaleTicket).clubContext;
    if(table.clubContext?.member && sourceClubContext?.member && table.clubContext.id!==sourceClubContext.id)return false;
    const tableItems = [...table.items];
    
    // Get source items (either from the current selected table or from the direct sale ticket)
    let sourceItems = [];
    let sourceLoyaltyAward = null;
    const previousTableId = this.state.selectedTableId;
    
    if (previousTableId !== null) {
      const prevTable = this.state.tables.find(t => t.id === previousTableId);
      if (prevTable) {
        sourceItems = [...prevTable.items];
        sourceLoyaltyAward = prevTable.loyaltyAwarded || null;
      }
    } else {
      sourceItems = [...this.state.directSaleTicket.items];
      sourceLoyaltyAward = this.state.directSaleTicket.loyaltyAwarded || null;
    }

    // Merge source items into target table items
    sourceItems.forEach(sourceItem => {
      const sortedOptions = [...(sourceItem.selectedOptions || [])].sort((a, b) => a.id.localeCompare(b.id));
      const existingIdx = tableItems.findIndex(i => 
        !i.clubPromotion && !sourceItem.clubPromotion && i.id === sourceItem.id && (i.id !== GIFT_ARTICLE_ID || i.price === sourceItem.price) &&
        Number(i.discountPercent || 0) === Number(sourceItem.discountPercent || 0) &&
        String(i.discountReason || '') === String(sourceItem.discountReason || '') &&
        JSON.stringify(i.selectedOptions || []) === JSON.stringify(sortedOptions) &&
        String(i.note || '').trim() === String(sourceItem.note || '').trim()
      );

      if (existingIdx > -1) {
        tableItems[existingIdx] = { 
          ...tableItems[existingIdx], 
          qty: tableItems[existingIdx].qty + sourceItem.qty 
        };
      } else {
        tableItems.push({ ...sourceItem });
      }
    });

    // Save target table state
    const status = tableItems.length > 0 ? 'occupied' : 'available';
    this.state.tables[tableIndex] = { 
      ...table, 
      items: this.sortTicketItemsForService(tableItems),
      status: status,
      clubContext: table.clubContext?.member ? table.clubContext : sourceClubContext || table.clubContext,
      ...(table.loyaltyAwarded || sourceLoyaltyAward ? { loyaltyAwarded: table.loyaltyAwarded || sourceLoyaltyAward } : {})
    };

    // Clear source items (if target is different)
    if (previousTableId !== null) {
      if (previousTableId !== tableId) {
        const prevTableIndex = this.state.tables.findIndex(t => t.id === previousTableId);
        if (prevTableIndex > -1) {
          this.state.tables[prevTableIndex] = {
            ...this.state.tables[prevTableIndex],
            items: [],
            status: 'available',
            loyaltyAwarded: undefined, clubContext: undefined
          };
        }
      }
    } else {
      this.state.directSaleTicket = { items: [] };
    }

    // Return to direct sale after assigning; tables should not remain armed for the next order.
    this.state.selectedTableId = null;
    this.state.activeTab = 'inicio';
    this.state.gridPath = ['root'];
    if (shouldNotify) this.notify({ flushRemote: true });
  }

  moveActiveOrderToTable(tableId) {
    const previousTableId = this.state.selectedTableId;
    if (previousTableId === null || previousTableId === tableId) return false;
    const previousTable = this.state.tables.find(t => t.id === previousTableId);
    if (!previousTable || !Array.isArray(previousTable.items) || previousTable.items.length === 0) return false;

    if(this.assignActiveOrderToTable(tableId, { notify: false })===false)return false;
    this.state.selectedTableId = null;
    this.state.activeTab = 'mesas';
    this.state.gridPath = ['root'];
    this.notify({ flushRemote: true });
    return true;
  }

  async payActiveTicket(paymentMethod = 'Tarjeta', options = {}) {
    if (this.paymentInFlight) return this.paymentInFlight;
    this.paymentInFlight = this.payActiveTicketOnce(paymentMethod, options);
    try { return await this.paymentInFlight; }
    finally { this.paymentInFlight = null; }
  }

  async payActiveTicketOnce(paymentMethod = 'Tarjeta', options = {}) {
    if (!this.canProcessSales()) return null;
    if (options.payments?.some(payment => payment.provider === 'Esencia') && !this.canUseExternalServices()) {
      this.state.clubPromotionError = 'El canje de la tarjeta Esencia requiere conexión.';
      return null;
    }
    const checkout = this.kdsCheckout;
    if (hasDiscountedGift(this.getActiveItems()) && this.state.auth.profile?.role !== 'admin') {
      this.state.clubPromotionError = 'Solo un administrador puede emitir tarjetas regalo con descuento.';
      return null;
    }
    if (hasGiftArticle(this.getActiveItems()) && (!clubServerEnabled || !this.canUseExternalServices())) {
      this.state.clubPromotionError = 'Conecta el TPV para emitir la tarjeta regalo.';
      return null;
    }
    if (checkout?.pendingTransaction) {
      const transaction = checkout.pendingTransaction;
      if (hasGiftArticle(transaction.items)) {
        const settled = await this.settleGiftCheckout(transaction);
        return this.finishKdsSale(settled);
      }
      const fiscalData = await this.finalizeOnlineSaleWithRetry(transaction);
      if (!fiscalData?.fiscalNumber) return null;
      transaction.fiscalData = fiscalData;
      return this.finishKdsSale(transaction);
    }
    if (checkout) {
      try {
        if (this.isEmergencyMode()) throw new Error('El cobro desde KDS requiere conexión.');
        const remote = await fetchCheckoutTable(supabase, checkout.tableId);
        if (!sameCheckoutItems(remote.items, checkout.items)
          || String(this.state.selectedTableId) !== String(checkout.tableId)
          || !sameCheckoutItems(this.getActiveItems(), checkout.items)) {
          throw new Error('La mesa ha cambiado. Vuelve al KDS y revisa la cuenta antes de cobrar.');
        }
      } catch (error) { this.state.clubPromotionError = error.message; return null; }
    }
    const items = this.getActiveItems();
    if (items.length === 0) return;

    if (items.some(item=>item.clubPromotion)) {
      try {
        if (!this.clubPromotionAdapter) throw new Error('No se puede validar la promoción. Retírala antes de cobrar.');
        await this.clubPromotionAdapter.beforePay(items);
      } catch(error) { this.state.clubPromotionError=error.message; return null; }
    }
    this.state.clubPromotionError='';
    const orderFingerprint = createOrderFingerprint(items);
    const duplicateTransaction = this.state.transactions.find(transaction => (
      transaction.type !== 'refund' &&
      (transaction.orderFingerprint || createOrderFingerprint(transaction.items || [])) === orderFingerprint
    ));
    if (duplicateTransaction) {
      if (checkout) return { ...duplicateTransaction, duplicatePrevented: true };
      if (this.state.selectedTableId !== null) {
        const tableIndex = this.state.tables.findIndex(table => table.id === this.state.selectedTableId);
        if (tableIndex > -1) {
          this.state.tables[tableIndex] = {
            ...this.state.tables[tableIndex],
            status: 'available',
            items: [],
            loyaltyAwarded: undefined, clubContext: undefined
          };
        }
        this.state.selectedTableId = null;
      } else {
        this.state.directSaleTicket = { items: [] };
      }
      this.state.activeTab = 'inicio';
      this.state.gridPath = ['root'];
      this.notify({ flushRemote: true });
      return { ...duplicateTransaction, duplicatePrevented: true };
    }

    const total = this.getActiveTicketTotal();
    const grossTotal = this.getActiveTicketGrossTotal();
    const discountTotal = this.getActiveTicketDiscountTotal();
    const itemsCount = items.reduce((sum, i) => sum + i.qty, 0);
    const selectedTable = this.getSelectedTable();
    const tableName = selectedTable ? selectedTable.name : 'Venta Directa';
    const transactionItems = items.map(item => ({
      ticketItemId: item.ticketItemId,
      ...(item.clubPromotion ? { clubPromotion: {...item.clubPromotion} } : {}),
      id: item.id,
      name: item.name,
      price: item.price,
      qty: item.qty,
      note: item.note || '',
      deferUntilLater: item.deferUntilLater === true,
      selectedOptions: (item.selectedOptions || []).map(opt => ({ ...opt })),
      grossTotal: parseFloat(this.getItemGrossTotal(item).toFixed(2)),
      discountPercent: Number(item.discountPercent || 0),
      discountReason: item.discountReason || '',
      discountAmount: parseFloat(this.getItemDiscountAmount(item).toFixed(2)),
      total: parseFloat(this.getItemTotal(item).toFixed(2))
    }));

    const dateNow = new Date();
    const tipAmount = Math.max(0, Number(options.tipAmount || 0));
    const txId = this.getOrCreateCheckoutAttemptId(orderFingerprint);
    const dateStr = `${String(dateNow.getDate()).padStart(2, '0')}/${String(dateNow.getMonth() + 1).padStart(2, '0')}/${dateNow.getFullYear()}`;
    const timeStr = `${String(dateNow.getHours()).padStart(2, '0')}:${String(dateNow.getMinutes()).padStart(2, '0')}`;
    
    let transaction = {
      id: txId,
      ...(checkout ? { kdsCheckout: { tableId: String(checkout.tableId), snapshot: checkoutSnapshot(checkout.items) } } : {}),
      date: `${dateStr}, ${timeStr}`,
      table: tableName,
      total: parseFloat(total.toFixed(2)),
      grossTotal: parseFloat(grossTotal.toFixed(2)),
      discountTotal: parseFloat(discountTotal.toFixed(2)),
      tipAmount: parseFloat(tipAmount.toFixed(2)),
      totalCharged: parseFloat(Number(options.totalCharged ?? (total + tipAmount)).toFixed(2)),
      paymentMethod: paymentMethod,
      itemsCount: itemsCount,
      items: transactionItems,
      payments: options.payments || [{
        method: paymentMethod,
        amount: parseFloat(total.toFixed(2)),
        provider: paymentMethod.toLowerCase().includes('regalo')
          ? 'Square'
          : paymentMethod.toLowerCase().includes('tarjeta') ? 'BBVA' : ''
      }],
      createdAt: dateNow.toISOString(),
      receiptToken: this.createReceiptToken(),
      orderFingerprint,
      ...(items.some(item=>item.clubPromotion) ? { clubPromotions:items.filter(item=>item.clubPromotion).map(item=>({...item.clubPromotion})) } : {}),
      legalData: { ...this.state.legal },
      staff: this.state.auth.profile ? {
        id: this.state.auth.profile.id,
        name: this.state.auth.profile.display_name,
        role: this.state.auth.profile.role
      } : null,
      ...((options.loyaltyCustomer || (items.some(i=>i.clubPromotion)&&(selectedTable||this.state.directSaleTicket).clubContext?.member)) ? { loyaltyCustomer: { ...(options.loyaltyCustomer || (selectedTable||this.state.directSaleTicket).clubContext.member) } } : {})
    };

    if (hasGiftArticle(transaction.items)) {
      if (checkout) checkout.pendingTransaction = structuredClone(transaction);
      transaction = await this.settleGiftCheckout(transaction);
    } else if (this.isEmergencyMode()) {
      const fiscalData = await createEmergencyFiscalDocument(
        transaction,
        this.state.legal,
        this.state.offline.deviceId
      );
      if (!fiscalData) return null;
      transaction.fiscalData = fiscalData;
      transaction.offlineSessionId = this.state.offline.sessionId;
      transaction.syncStatus = 'pending';
      const persistedId = await this.persistSaleRecord(transaction);
      if (!persistedId) return null;
    } else {
      if (checkout) checkout.pendingTransaction = structuredClone(transaction);
      const fiscalData = await this.finalizeOnlineSaleWithRetry(transaction);
      if (!fiscalData?.fiscalNumber) return null;
      transaction.fiscalData = fiscalData;
    }

    if (checkout) return this.finishKdsSale(transaction);

    if (!transaction.giftOnly) this.state.transactions.unshift(transaction);
    if (!transaction.giftOnly && this.canUseExternalServices()) this.publishReceiptTicket(transaction);
    if (!transaction.giftOnly && !this.isEmergencyMode()) {
      this.broadcastSaleChange(transaction);
      this.scheduleSalesRefresh(120, transaction.id);
    }

    if (this.state.selectedTableId !== null) {
      const tableIndex = this.state.tables.findIndex(t => t.id === this.state.selectedTableId);
      if (tableIndex > -1) {
        this.state.tables[tableIndex] = {
          ...this.state.tables[tableIndex],
          status: 'available',
          items: [],
          loyaltyAwarded: undefined, clubContext: undefined
        };
      }
      this.state.selectedTableId = null;
    } else {
      this.state.directSaleTicket = { items: [] };
    }
    this.state.activeTab = 'inicio';
    this.state.gridPath = ['root'];
    this.notify({ flushRemote: true });
    await cacheOperationalSnapshot(this.getPersistPayload());
    if (transaction.clubPromotions?.length) void this.clubPromotionAdapter?.afterPay(transaction).catch(error=>console.warn(error.message));
    return transaction;
  }

  async settleGiftCheckout(transaction) {
    const result = await serverClubAction('finalize_sale', { transaction });
    if (result?.orderId !== transaction.id || !Array.isArray(result.funding)) throw Error('Revisa la emisión en Transacciones antes de repetir el cobro.');
    for (const movement of result.funding) this.recordGiftCardIssue(movement);
    if (result.invitation) this.recordGiftCardIssue(result.invitation);
    if (!result.retail) return { id: transaction.id, giftOrderId: transaction.id, giftOnly: true };
    return { ...result.retail, fiscalData: mapFiscalDocument(result.fiscal) };
  }

  async finishKdsSale(transaction) {
    if (!transaction.giftOnly) {
      if (!this.state.transactions.some(sale => sale.id === transaction.id)) this.state.transactions.unshift(transaction);
      if (this.canUseExternalServices()) await this.publishReceiptTicket(transaction);
      this.broadcastSaleChange(transaction);
      this.scheduleSalesRefresh(120, transaction.id);
    }
    this.state.selectedTableId = null;
    // Server closure and fiscalization are atomic. Never upload the KDS snapshot.
    await this.refreshSharedStateFromSupabase({ silent: true });
    this.emitChange({ source: 'kds-checkout' });
    if (transaction.clubPromotions?.length) await this.clubPromotionAdapter?.afterPay(transaction).catch(error => console.warn(error.message));
    return transaction;
  }

  async clearActiveTicket() {
    const activeItems = this.getActiveItems();
    if (activeItems.length > 0) {
      const selectedTable = this.getSelectedTable();
      const occurredAt = new Date().toISOString();
      const snapshot = {
        eventId: `EMPTY-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        occurredAt,
        orderName: selectedTable?.name || 'Venta Directa',
        orderType: selectedTable?.type || 'direct',
        staffName: this.state.auth.profile?.display_name || '',
        total: parseFloat(this.getActiveTicketTotal().toFixed(2)),
        items: activeItems.map(item => ({
          itemId: String(item.id || ''),
          name: item.name || 'Artículo',
          quantity: Number(item.qty || 0),
          total: parseFloat(this.getItemTotal(item).toFixed(2)),
          selectedOptions: (item.selectedOptions || []).map(option => ({
            name: option.name || '',
            quantity: Number(option.qty || 0)
          }))
        }))
      };
      await notifyTelegramTicketCleared(snapshot);
    }

    if (this.state.selectedTableId !== null) {
      const tableIndex = this.state.tables.findIndex(t => t.id === this.state.selectedTableId);
      if (tableIndex > -1) {
        this.state.tables[tableIndex] = {
          ...this.state.tables[tableIndex],
          status: 'available',
          items: [],
          loyaltyAwarded: undefined, clubContext: undefined
        };
      }
    } else {
      this.state.directSaleTicket = { items: [] };
    }
    this.notify({ flushRemote: this.state.selectedTableId !== null });
    return true;
  }

  getSelectedTable() {
    if (this.state.selectedTableId === null) return null;
    return this.state.tables.find(t => t.id === this.state.selectedTableId) || null;
  }

  applyDiscountToItems(ticketItemIds = [], percent = 0, reason = 'Descuento') {
    const selectedIds = new Set((ticketItemIds || []).filter(Boolean));
    const selected = this.getActiveItems().filter(item => selectedIds.has(item.ticketItemId));
    if (!selected.length || selected.some(item => item.clubPromotion)) return false;
    if (hasGiftArticle(selected) && this.state.auth.profile?.role !== 'admin') return false;

    const cleanPercent = Math.min(100, Math.max(0, Number(percent) || 0));
    const cleanReason = cleanPercent === 100 ? 'Invitación' : String(reason || 'Descuento').trim();
    const updateItems = (items = []) => items.map(item => {
      if (!selectedIds.has(item.ticketItemId)) return item;
      if (cleanPercent <= 0) {
        const { discountPercent, discountReason, ...rest } = item;
        return rest;
      }
      return {
        ...item,
        discountPercent: cleanPercent,
        discountReason: cleanReason || 'Descuento'
      };
    });

    if (this.state.selectedTableId !== null) {
      const tableIndex = this.state.tables.findIndex(t => t.id === this.state.selectedTableId);
      if (tableIndex === -1) return false;
      this.state.tables[tableIndex] = {
        ...this.state.tables[tableIndex],
        items: updateItems(this.state.tables[tableIndex].items)
      };
    } else {
      this.state.directSaleTicket = {
        ...this.state.directSaleTicket,
        items: updateItems(this.state.directSaleTicket.items)
      };
    }

    this.notify({ renderScope: 'ticket', flushRemote: this.state.selectedTableId !== null });
    return true;
  }

  getItemGrossTotal(ticketItem) {
    const basePrice = Number(ticketItem.price || 0);
    const optionsPrice = (ticketItem.selectedOptions || []).reduce((sum, opt) => (
      sum + (Number(opt.price || 0) * Number(opt.qty || 0))
    ), 0);
    return (basePrice + optionsPrice) * Number(ticketItem.qty || 0);
  }

  getItemDiscountAmount(ticketItem) {
    if (ticketItem.clubPromotion) return promotionDiscount(ticketItem);
    const percent = Math.min(100, Math.max(0, Number(ticketItem.discountPercent || 0)));
    if (ticketItem.id === GIFT_ARTICLE_ID) {
      return giftDiscountCents(Math.round(ticketItem.price * 100), ticketItem.qty, percent) / 100;
    }
    return this.getItemGrossTotal(ticketItem) * (percent / 100);
  }
  
  getItemTotal(ticketItem) {
    const total = this.getItemGrossTotal(ticketItem) - this.getItemDiscountAmount(ticketItem);
    return ticketItem.id === GIFT_ARTICLE_ID ? Math.round(total * 100) / 100 : total;
  }

  getActiveTicketGrossTotal() {
    return this.getActiveItems().reduce((sum, item) => sum + this.getItemGrossTotal(item), 0);
  }

  getActiveTicketDiscountTotal() {
    return this.getActiveItems().reduce((sum, item) => sum + this.getItemDiscountAmount(item), 0);
  }
  
  getActiveTicketTotal() {
    const items = this.getActiveItems();
    return items.reduce((sum, item) => sum + this.getItemTotal(item), 0);
  }

  getTableTotal(table) {
    if (!table || !table.items) return 0;
    return table.items.reduce((sum, item) => sum + this.getItemTotal(item), 0);
  }

  // ─────────────────────────────────────────────────────────────────
  // Devoluciones / Refunds
  // ─────────────────────────────────────────────────────────────────
  async registerRefund({ parentTransactionId, amount, reason = '' }) {
    if (!this.canIssueRefunds()) return null;
    if (!this.canProcessSales()) return null;

    const parent = this.state.transactions.find(t => t.id === parentTransactionId);
    if (!this.canRefundTransaction(parent)) return null;

    const refundAmount = parseFloat(amount);
    if (isNaN(refundAmount) || refundAmount <= 0) return null;

    const dateNow = new Date();
    const dateStr = `${String(dateNow.getDate()).padStart(2, '0')}/${String(dateNow.getMonth() + 1).padStart(2, '0')}/${dateNow.getFullYear()}`;
    const timeStr = `${String(dateNow.getHours()).padStart(2, '0')}:${String(dateNow.getMinutes()).padStart(2, '0')}`;

    const refundTx = {
      id: createUuid('DEV'),
      type: 'refund',
      parentId: parentTransactionId,
      date: `${dateStr}, ${timeStr}`,
      createdAt: dateNow.toISOString(),
      table: parent.table,
      total: -Math.abs(refundAmount),
      paymentMethod: parent.paymentMethod,
      reason,
      itemsCount: 0,
      items: [],
      payments: [{
        method: parent.paymentMethod,
        amount: -Math.abs(refundAmount),
        provider: (parent.paymentMethod || '').toLowerCase().includes('tarjeta') ? 'BBVA' : ''
      }],
      legalData: { ...this.state.legal }
    };

    if (this.isEmergencyMode()) {
      refundTx.fiscalData = await createEmergencyFiscalDocument(
        refundTx,
        this.state.legal,
        this.state.offline.deviceId
      );
      if (!refundTx.fiscalData) return null;
      refundTx.offlineSessionId = this.state.offline.sessionId;
      refundTx.syncStatus = 'pending';
      const refundPersisted = await this.persistSaleRecord(refundTx);
      if (!refundPersisted) return null;
    } else {
      const fiscalData = await this.finalizeOnlineSaleWithRetry(refundTx);
      if (!fiscalData?.fiscalNumber) return null;
      refundTx.fiscalData = fiscalData;
    }

    // Mark the original transaction
    const parentIdx = this.state.transactions.findIndex(t => t.id === parentTransactionId);
    if (parentIdx > -1) {
      this.state.transactions[parentIdx] = {
        ...this.state.transactions[parentIdx],
        hasRefund: true,
        refundAmount: refundAmount
      };
    }

    const parentPersisted = await this.persistSaleRecord(this.state.transactions[parentIdx] || parent);
    if (!parentPersisted) return null;
    this.state.transactions.unshift(refundTx);
    if (!this.isEmergencyMode()) {
      this.broadcastSaleChange(refundTx);
      this.scheduleSalesRefresh(120, refundTx.id);
    }
    this.notify();
    return refundTx;
  }
}
// Single instance of store across the app
export const store = new Store();
export default store;
