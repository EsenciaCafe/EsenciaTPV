async page => {
  const origin = 'http://127.0.0.1:4177';
  const profile = { id: 'gift-test', display_name: 'Caja de prueba', role: 'admin', active: true };
  const code = 'ES-0123-4567-89AB-CDEF-0123';
  let issueId, issueCalls = 0, authorized, sale;
  await page.context().routeWebSocket('**', socket => socket.close());
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.pathname === '/sw.js') return route.abort();
    if (url.origin === origin) return route.continue();
    let data = [];
    if (url.pathname.endsWith('/staff_profiles')) data = [profile];
    if (url.pathname.endsWith('/tpv_state')) data = {id:'global',tables:[],direct_sale:{items:[]},updated_at:new Date().toISOString()};
    if (url.pathname.endsWith('/club-tpv')) data = { staffId: profile.id, actorId: 'test-actor' };
    if (url.pathname.endsWith('/pos-gift-cards')) {
      const input = req.postDataJSON();
      if (input.action === 'issue') {
        issueCalls++;
        if (issueId && issueId !== input.requestId) throw Error('Se duplicó la emisión');
        issueId = input.requestId;
        if (issueCalls === 1) return route.abort('failed');
        data = { code, cents: input.cents, tender: input.tender, createdAt: new Date().toISOString() };
      } else if (input.action === 'lookup') data = { giftCard: { gan: code, balance: 25, last4: '0123', state: 'ACTIVE' } };
      else if (input.action === 'authorize') {
        authorized = input;
        data = { activityId: '2a140373-188d-46c9-9822-57d6e959735e', giftCard: { last4: '0123' } };
      }
    }
    if (url.pathname.endsWith('/rpc/finalize_tpv_sale')) {
      sale = req.postDataJSON().p_transaction;
      data = { sale_id: sale.id, fiscal_number: 'PRUEBA-001' };
    }
    await route.fulfill({ json: data });
  });
  await page.addInitScript(staff => {
    localStorage.setItem('tpv-staff-session-v1', JSON.stringify(staff));
    localStorage.setItem('esencia-club-terminal-v1', 'terminal-test');
    localStorage.setItem('esencia-club-pin-session-v1', JSON.stringify({ staffId: staff.id, token: 'test', actorId: 'test-actor', expiresAt: Date.now()+3600000 }));
  }, profile);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin);
  await page.locator('#app-loading-overlay').waitFor({ state: 'detached' });
  await page.locator('[data-tab="mesas"]').click();
  await page.getByRole('button', { name: 'Vender tarjeta regalo' }).click();
  const dialog = page.locator('dialog.gift-sale');
  await dialog.getByLabel('Importe en euros').fill('25');
  await dialog.getByLabel('Medio de cobro').selectOption('SumUp');
  await dialog.getByRole('button', { name: 'Confirmar cobro y emitir' }).click();
  await dialog.getByRole('button', { name: 'Recuperar tarjeta' }).click();
  await dialog.locator('code').getByText(code).waitFor();
  await page.screenshot({path: 'output/playwright/gift-card-counter-mobile.png'});
  if (await dialog.evaluate(el => el.scrollWidth > el.clientWidth)) throw Error('Tarjeta desbordada');
  await page.emulateMedia({media:'print'});
  if (!(await dialog.locator('code').isVisible()) || await dialog.getByText('Imprimir tarjeta').isVisible()) throw Error('Impresión incorrecta');
  await page.emulateMedia({media:'screen'});
  await dialog.getByText('Tarjeta entregada').click();
  const totals = await page.evaluate(async () => {
    const moduleUrl = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/store.js').name;
    const {store} = await import(moduleUrl);
    const today = store.toLocalDateKey(new Date());
    const sum = store.getCashClosureSummary(today);
    store.recordGiftCardIssue({id:'sim-cash',created_at:new Date().toISOString(),cents:1000,tender:'Efectivo'});
    store.recordGiftCardIssue({id:'sim-bbva',created_at:new Date().toISOString(),cents:500,tender:'BBVA'});
    const mixed = store.getCashClosureSummary(today);
    store.state.activeTab = 'inicio';
    store.state.selectedTableId = null;
    store.state.directSaleTicket = { items: [{ id:'cafe',ticketItemId:'prueba-linea',name:'Café',qty:1,price:3,selectedOptions:[] }] };
    store.emitChange({source:'qa'});
    return [sum.giftIssueSumUp, mixed.expectedCash, mixed.expectedCard, mixed.totalSales];
  });
  if (totals.join() !== '25,10,5,0') throw Error('Cierre incorrecto: '+totals);
  await page.setViewportSize({width:1280,height:800});
  await page.getByRole('button', { name: 'Cobrar', exact: true }).click();
  await page.locator('[data-method="Tarjeta Regalo"]').click();
  await page.locator('#gift-card-code-input').fill(code);
  await page.locator('#gift-card-lookup-btn').click();
  await page.getByText('**** 0123').waitFor();
  await page.screenshot({path: 'output/playwright/gift-card-redemption-desktop.png', animations:'disabled'});
  await page.locator('#payment-confirm-btn').click();
  await page.locator('#payment-modal').waitFor({state:'detached'});
  if (authorized.cents !== 300 || sale.id !== authorized.saleId || sale.payments[0].provider !== 'Esencia' || JSON.stringify(sale).includes(code)) {
    throw Error('Canje incorrecto');
  }
  return { issueCalls, oneIssue: true, closure: totals, redeemedCents: authorized.cents };
}
