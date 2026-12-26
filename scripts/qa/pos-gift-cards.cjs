async page => {
  const origin = 'http://127.0.0.1:4177';
  const profile = { id: 'gift-test', display_name: 'Caja de prueba', role: 'admin', active: true };
  const code = 'ES-0123-4567-89AB-CDEF-0123';
  let giftOrder, receiptCalls = 0, authorized, sale;
  const mailRequests = [], sentTo = 'regalo@example.test';
  let senderConfigured = false;
  const giftId = 'esencia-tarjeta-regalo';
  await page.context().routeWebSocket('**', socket => socket.close());
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.pathname === '/sw.js') return route.abort();
    if (url.origin === origin) return route.continue();
    let data = [];
    if (url.pathname.endsWith('/staff_profiles')) data = [profile];
    if (url.pathname.endsWith('/gift-card-email')) {
      const input = req.postDataJSON();
      if (input.action === 'configure') {
        if (input.password !== 'abcdefghijklmnop') throw Error('Configuración de prueba incorrecta');
        senderConfigured = true;
        data = { connected:true };
      } else if (input.action === 'status') data = { connected:senderConfigured };
      else if (input.action === 'send') {
        mailRequests.push(input);
        if (input.to !== sentTo || input.code !== code || input.orderId !== giftOrder.id) throw Error('Tarjeta o destinatario incorrectos');
        if (mailRequests.length === 1) return route.abort('failed');
        data = { state:'sent',attemptId:input.requestId };
      }
    }
    if (url.pathname.endsWith('/tpv_state')) data = {id:'global',tables:[],direct_sale:{items:[]},updated_at:new Date().toISOString()};
    if (url.pathname.endsWith('/menu_items')) data = [{id:giftId,name:'Tarjeta regalo',price:0,modifiers:[]}];
    if (url.pathname.endsWith('/club-tpv')) {
      const input = req.postDataJSON();
      data = { staffId: profile.id, actorId: 'test-actor' };
      if (input.p_action === 'finalize_sale') {
        giftOrder = input.p_payload.transaction;
        if (giftOrder.total !== 25 || giftOrder.items[0].id !== giftId || giftOrder.payments[0].method !== 'Tarjeta') throw Error('Comanda incorrecta');
        data = { orderId:giftOrder.id,retail:null,fiscal:null,funding:[
          {id:'mov-1',order_id:giftOrder.id,cents:2500,tender:'BBVA',created_at:new Date().toISOString()}] };
      }
    }
    if (url.pathname.endsWith('/pos-gift-cards')) {
      const input = req.postDataJSON();
      if (input.action === 'issue') throw Error('Emisión independiente inesperada');
      if (input.action === 'sale_cards') {
        if (!giftOrder || input.orderId !== giftOrder.id) throw Error('Emisión sin ticket cobrado');
        if (++receiptCalls === 1) return route.abort('failed');
        data = [{code,cents:2500,createdAt:new Date().toISOString()}];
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
  await page.locator('[data-tab="ajustes"]').click();
  await page.getByRole('button',{name:'Correo de tarjetas regalo'}).click();
  const setup = page.locator('dialog.gift-sale');
  await setup.getByText('Pendiente de conectar.').waitFor();
  await setup.getByLabel('Contraseña de aplicación de Google').fill('abcdefghijklmnop');
  await setup.getByRole('button',{name:'Conectar Gmail'}).click();
  await setup.getByText('Cuenta conectada.',{exact:false}).waitFor();
  await setup.getByRole('button',{name:'Cerrar'}).click();
  await page.locator('[data-tab="mesas"]').click();
  if (await page.getByRole('button',{name:'Vender tarjeta regalo'}).count()) throw Error('Sigue el botón de Mesas');
  await page.locator('[data-tab="inicio"]').click();
  await page.locator('[data-pos-tab="productos"]').click();
  await page.locator('#prod-search-input').fill('regalo');
  await page.locator('.product-row-btn').getByText('Tarjeta regalo').click();
  const dialog = page.locator('dialog.gift-sale');
  await dialog.getByLabel('Importe en euros').fill('25');
  if (await dialog.locator('select').count()) throw Error('Selector de cobro duplicado');
  await dialog.getByRole('button',{name:'Añadir a la comanda'}).click();
  if (giftOrder) throw Error('Emitida antes de cobrar');
  await page.locator('#quick-pay-trigger').click();
  await page.locator('#drawer-pay-btn').click();
  await page.locator('.payment-method-card[data-method="Tarjeta"]').click();
  await page.locator('#payment-confirm-btn').click();
  await dialog.getByRole('button',{name:'Volver a consultar'}).click();
  await dialog.locator('code').getByText(code).waitFor();
  await dialog.getByLabel('Correo del destinatario').fill(sentTo);
  await dialog.getByRole('button',{name:'Enviar por correo'}).click();
  await dialog.getByRole('button',{name:'Volver a intentar'}).click();
  await dialog.getByText('Enviada a '+sentTo+'.').waitFor();
  if (mailRequests.length !== 2 || mailRequests[0].requestId !== mailRequests[1].requestId) throw Error('Reintento de correo duplicado');
  await page.screenshot({path: 'output/playwright/gift-card-counter-mobile.png'});
  if (await dialog.evaluate(el => el.scrollWidth > el.clientWidth)) throw Error('Tarjeta desbordada');
  await page.emulateMedia({media:'print'});
  if (!(await dialog.locator('code').isVisible()) || await dialog.getByText('Imprimir',{exact:true}).isVisible() || await dialog.getByLabel('Correo del destinatario').isVisible()) throw Error('Impresión incorrecta');
  await page.emulateMedia({media:'screen'});
  await dialog.getByRole('button',{name:'Cerrar'}).click();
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
    return [sum.giftIssueBBVA, mixed.expectedCash, mixed.expectedCard, mixed.totalSales];
  });
  if (totals.join() !== '25,10,30,0') throw Error('Cierre incorrecto: '+totals);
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
  return { receiptCalls, oneIssue: true, closure: totals, redeemedCents: authorized.cents };
}
