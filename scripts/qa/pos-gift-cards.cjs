async page => {
  const origin = 'http://127.0.0.1:4177';
  const profile = { id: 'gift-test', display_name: 'Caja de prueba', role: 'admin', active: true };
  const code = 'ES-0123-4567-89AB-CDEF-0123';
  const freeCode = 'ES-1111-2222-3333-4444-5555';
  let giftOrder, receiptCalls = 0, authorized, sale;
  const giftOrders = [];
  const mailRequests = [], sentTo = 'regalo@example.test';
  let senderConfigured = false;
  const giftId = 'esencia-tarjeta-regalo';
  const cards = [
    {id:'test',ending:'4EDD-0F5A',cents:2500,balance:1800,discount:100},
    {id:'sale',ending:'E5AA-13BC',cents:5000,balance:5000,discount:0},
    {id:'discount',ending:'221B-3232',cents:2000,balance:800,discount:20},
    {id:'spent',ending:'6BE2-881A',cents:1000,balance:0,discount:0},
    {id:'void',ending:'8EEF-B003',cents:2500,balance:0,discount:100,voidedAt:'2026-12-19T13:02:00Z',voidedCents:2500}
  ].map((card,i)=>({createdAt:'2026-12-'+(22-i)+'T12:15:05Z',voidedCents:0,...card}));
  const firstDelivery = {recipient:sentTo,state:'sent',createdAt:'2026-12-22T13:00:00Z',attemptId:'previous',design:'cafe',dedication:'Un café para dos'};
  cards[0].deliveries = [firstDelivery];
  cards[2].deliveries = [
    {...firstDelivery,recipient:'invitada@example.test',attemptId:'failed',state:'failed'},
    {...firstDelivery,recipient:'regalos.del.equipo.de.pruebas@example.test'},
    {...firstDelivery,recipient:'otro@example.test',attemptId:'earlier'}
  ];
  cards[3].deliveries = [{...firstDelivery,recipient:'cliente@example.test',design:'pancakes'}];
  let voidCalls = 0, failList = false, registerMails = 0;
  const topUps = [];
  const postings = new Map();
  let failDetail = false;
  function detail(card) {
    const payment = postings.get(card.id);
    const movements = [{kind:'issue',cents:card.cents,createdAt:card.createdAt,staff:'Silvia',balanceAfter:card.cents}];
    const afterUse = card.balance + card.voidedCents - (card.loaded || 0);
    if (card.cents > afterUse) movements.unshift({kind:'redemption',cents:afterUse-card.cents,balanceAfter:afterUse,
      createdAt:'2026-12-24T11:03:00Z',ticket:'2026-FS-00187',staff:'Álvaro'});
    if (card.loaded) movements.unshift({kind:'top_up',cents:card.loaded,balanceAfter:afterUse+card.loaded,
      createdAt:payment.created_at,tender:payment.tender,staff:'Joel'});
    if (card.voidedAt) movements.unshift({kind:'void',cents:-card.voidedCents,balanceAfter:0,createdAt:card.voidedAt,staff:'Joel'});
    return {...card,movements};
  }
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
        if (input.to !== sentTo || input.code !== code || input.orderId !== giftOrder.id || input.design!=='cumple' || input.dedication!=='Feliz día') throw Error('Tarjeta o destinatario incorrectos');
        if (mailRequests.length === 1) return route.abort('failed');
        data = { state:'sent',attemptId:input.requestId };
      } else if (input.action === 'send_from_register') {
        if (input.cardId!=='test' || input.code || input.repeatOf!=='previous' || input.to!==sentTo || !input.requestId || input.design!=='negra' || input.dedication!=='Un café para dos') throw Error('Reenvío incorrecto');
        registerMails++;
        data = {state:'sent',attemptId:input.requestId,createdAt:'2026-12-26T14:00:00Z'};
        cards[0].deliveries.unshift({...data,recipient:input.to});
      }
    }
    if (url.pathname.endsWith('/tpv_state')) data = {id:'global',tables:[],direct_sale:{items:[]},updated_at:new Date().toISOString()};
    if (url.pathname.endsWith('/menu_items')) data = [{id:giftId,name:'Tarjeta regalo',price:0,modifiers:[]}];
    if (url.pathname.endsWith('/club-tpv')) {
      const input = req.postDataJSON();
      data = { staffId: profile.id, actorId: 'test-actor' };
      if (input.p_action === 'finalize_sale') {
        giftOrder = input.p_payload.transaction;
        giftOrders.push(giftOrder);
        const item = giftOrder.items[0];
        if (item.id !== giftId || item.price !== 25 || item.grossTotal !== 25) throw Error('Comanda incorrecta');
        const row = { id:'mov-'+giftOrders.length, order_id:giftOrder.id, value_cents:2500, created_at:new Date().toISOString() };
        data = { orderId:giftOrder.id,retail:null,fiscal:null,funding:[] };
        if (item.discountPercent === 100) {
          if (giftOrder.total !== 0 || giftOrder.totalCharged !== 0 || giftOrder.payments.length) throw Error('Invitación con cobro');
          data.invitation = { ...row, cents:0, tender:null };
        } else {
          const due = item.discountPercent === 20 ? 20 : 25;
          if (giftOrder.total !== due || giftOrder.payments[0].amount !== due || giftOrder.payments[0].method !== 'Tarjeta') throw Error('Importe incorrecto');
          data.funding.push({ ...row, cents:due*100, tender:'BBVA' });
        }
      }
    }
    if (url.pathname.endsWith('/pos-gift-cards')) {
      const input = req.postDataJSON();
      if (input.action === 'issue') throw Error('Emisión independiente inesperada');
      if (input.action === 'card_details') {
        if (failDetail) return route.fulfill({status:400,json:{error:'No se pudieron consultar los movimientos.'}});
        data = detail(cards.find(card=>card.id===input.cardId));
      }
      if (input.action === 'top_up') {
        if (input.cardId==='sale') {
          if (input.tender!=='Efectivo' || input.expectedBalance!==5000 || input.expectedVersion!==1 ||
              input.cents!==1000 || postings.has('sale') || topUps.includes(input.requestId)) throw Error('Recarga en efectivo incorrecta');
          const payment={id:'recarga-efectivo',tender:'Efectivo',cents:1000,created_at:new Date().toISOString(),is_topup:true};
          postings.set('sale',payment);
          Object.assign(cards[1],{balance:6000,loaded:1000});
          return route.fulfill({json:{alreadyApplied:false,payment,card:detail(cards[1])}});
        }
        if (input.cardId!=='spent' || input.expectedBalance!==0 || input.expectedVersion!==2 || input.cents!==1505 ||
            input.tender!=='BBVA' || !input.requestId || input.code) throw Error('Datos de recarga incorrectos');
        topUps.push(input.requestId);
        if (topUps.length===1) {
          cards[3].balance=cards[3].loaded=input.cents;
          postings.set('spent',{id:'recarga-1',tender:'BBVA',cents:input.cents,created_at:new Date().toISOString(),is_topup:true});
          return route.abort('failed');
        }
        if (topUps.length!==2 || topUps[0]!==input.requestId) throw Error('Recarga duplicada');
        data = {alreadyApplied:true,payment:postings.get('spent'),card:detail(cards[3])};
      }
      if (input.action === 'report') data = [...postings.values()];
      if (input.action === 'list_cards') {
        if (failList) return route.fulfill({status:400,json:{error:'No se pudo consultar la lista.'}});
        const found = cards.filter(c=>(c.ending.endsWith(input.search.toUpperCase()) || c.deliveries?.some(d=>d.recipient.includes(input.search))) &&
          (input.filter==='all'||(input.filter==='voided'&&c.voidedAt)||(input.filter==='available'&&c.balance)));
        data = {count:found.length,pageSize:25,outstanding:found.reduce((s,c)=>s+c.balance,0),cards:found};
      }
      if (input.action === 'void_test') {
        if (input.cardId!=='test' || input.last4.toUpperCase()!=='0F5A' || input.expectedBalance!==1800) throw Error('Anulación incorrecta');
        voidCalls++;
        Object.assign(cards[0],{balance:0,voidedAt:'2026-12-26T17:10:00Z',voidedCents:1800});
        data = {voidedCents:1800,alreadyVoided:false};
      }
      if (input.action === 'sale_cards') {
        if (!giftOrder || input.orderId !== giftOrder.id) throw Error('Emisión sin ticket cobrado');
        if (++receiptCalls === 1) return route.abort('failed');
        data = [{code:giftOrder.total === 0 ? freeCode : code,cents:2500,createdAt:new Date().toISOString()}];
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
  const names=await dialog.locator('.gift-choices button').allTextContents();
  if(names.join('|')!=='Matcha|Cafés|Pancakes|Negra|Cumpleaños') throw Error('Colección de tarjetas incorrecta');
  for (const name of names) {
    await dialog.getByRole('button',{name,exact:true}).click();
    await dialog.locator('.gift-front[src]').evaluate(img=>img.decode());
    if (!await dialog.locator('.gift-front').evaluate((img,key)=>img.alt.endsWith(key)&&img.naturalHeight===646,name)) throw Error('Vista previa incorrecta');
  }
  await dialog.getByLabel('Dedicatoria (opcional)').fill('Feliz día');
  await dialog.locator('.gift-front[alt*="Cumpleaños"][src]').waitFor();
  await page.screenshot({path:'output/playwright/gift-composer.png',animations:'disabled'});
  await dialog.getByRole('button',{name:'Enviar por correo'}).click();
  await dialog.getByRole('button',{name:'Volver a intentar'}).click();
  await dialog.getByText('Enviada a '+sentTo+'.').waitFor();
  if (mailRequests.length !== 2 || mailRequests[0].requestId !== mailRequests[1].requestId) throw Error('Reintento de correo duplicado');
  await page.screenshot({path: 'output/playwright/gift-card-counter-mobile.png'});
  if (await dialog.evaluate(el => el.scrollWidth > el.clientWidth)) throw Error('Tarjeta desbordada');
  await page.emulateMedia({media:'print'});
  if (!await dialog.locator('.gift-print-qr').isVisible()) throw Error('QR ausente en la impresión');
  if (!(await dialog.locator('code').isVisible()) || await dialog.getByText('Imprimir',{exact:true}).isVisible() || await dialog.getByLabel('Correo del destinatario').isVisible()) throw Error('Impresión incorrecta');
  await page.emulateMedia({media:'screen'});
  await dialog.getByRole('button',{name:'Cerrar'}).click();
  const addGift = async () => {
    await page.locator('[data-pos-tab="productos"]').click();
    await page.locator('.product-row-btn').getByText('Tarjeta regalo').click();
    await dialog.getByLabel('Importe en euros').fill('25');
    await dialog.getByRole('button',{name:'Añadir a la comanda'}).click();
  };
  await addGift();
  await page.locator('#quick-pay-trigger').click();
  await page.locator('.ticket-discount-btn').click();
  await page.getByRole('button',{name:'Invitar',exact:true}).click();
  await page.getByText('A cobrar 0,00 €').waitFor();
  await page.screenshot({path:'output/playwright/gift-discount-mobile.png',animations:'disabled'});
  await page.locator('#ticket-discount-apply-btn').click();
  await page.locator('#drawer-pay-btn').click();
  await page.locator('#confirm-cancel-btn').click();
  if (giftOrders.length !== 1) throw Error('Se emitió una tarjeta al cancelar');
  await page.locator('#drawer-pay-btn').click();
  await page.getByRole('button',{name:'Emitir sin cobro'}).click();
  await dialog.locator('code').getByText(freeCode).waitFor();
  await dialog.getByText('25,00 €').waitFor();
  await dialog.getByRole('button',{name:'Cerrar'}).click();
  await page.locator('[data-tab="transacciones"]').click();
  await page.getByRole('button',{name:/Tarjeta regalo · Invitación/}).click();
  await dialog.locator('code').getByText(freeCode).waitFor();
  await dialog.getByRole('button',{name:'Cerrar'}).click();
  await page.setViewportSize({width:1280,height:800});
  await page.locator('[data-tab="inicio"]').click();
  await addGift();
  await page.locator('#split-discount-btn').click();
  await page.locator('[data-discount-percent="20"]').click();
  await page.getByText('A cobrar 20,00 €').waitFor();
  await page.screenshot({path:'output/playwright/gift-discount-desktop.png',animations:'disabled'});
  await page.locator('#ticket-discount-apply-btn').click();
  await page.locator('#split-pay-btn').click();
  await page.locator('.payment-method-card[data-method="Tarjeta"]').click();
  await page.locator('#payment-confirm-btn').click();
  await dialog.getByText('25,00 €').waitFor();
  await dialog.getByRole('button',{name:'Cerrar'}).click();
  if (giftOrders.map(order=>order.total).join() !== '25,0,20') throw Error('Importes incorrectos o emisión duplicada');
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
  if (totals.join() !== '45,10,50,0') throw Error('Cierre incorrecto: '+totals);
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
  await page.locator('[data-tab="transacciones"]').click();
  if (await page.locator('#gift-register-open').count()) throw Error('Gestión de tarjetas en Transacciones');
  await page.locator('[data-tab="ajustes"]').click();
  await page.getByRole('button',{name:'Tarjetas regalo',exact:true}).click();
  const register = page.locator('.gift-register');
  await register.getByText('76,00 €').waitFor();
  await page.screenshot({path:'output/playwright/gift-register-desktop.png',animations:'disabled'});
  await register.getByRole('button',{name:/4EDD-0F5A/}).click();
  await register.getByText('Ticket 2026-FS-00187 · Álvaro').waitFor();
  await register.locator('.gr-history').getByText('−7,00 €').waitFor();
  await register.locator('.gr-history').getByText('Saldo 18,00 €').waitFor();
  await register.locator('.gift-front[src]').evaluate(img=>img.decode());
  await page.screenshot({path:'output/playwright/gift-movements-desktop.png',animations:'disabled'});
  await register.locator('[data-back]').click();
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:'output/playwright/gift-register-mobile.png',animations:'disabled'});
  if (await register.evaluate(el=>el.scrollWidth>el.clientWidth||el.querySelector('.gr-rows').scrollWidth>el.querySelector('.gr-rows').clientWidth)) throw Error('Listado desbordado');
  await register.evaluate(el=>el.style.setProperty('--safe-area-top','59px'));
  const closeRegister = register.getByRole('button',{name:'Cerrar',exact:true});
  const closeBox = await closeRegister.boundingBox();
  if (!closeBox || closeBox.y < 59 || closeBox.width < 44 || closeBox.height < 44) throw Error('Cierre bajo el notch o demasiado pequeño');
  await closeRegister.click();
  await register.waitFor({state:'detached'});
  await page.locator('#gift-register-open').click();
  await register.getByText('76,00 €').waitFor();
  failDetail = true;
  await register.getByRole('button',{name:/6BE2-881A/}).click();
  await register.getByText(/No se pudieron consultar los movimientos/).waitFor();
  if (await register.locator('[data-top-up]').isVisible()) throw Error('Recarga sin saldo verificado');
  failDetail = false;
  await register.locator('[data-update]').click();
  await register.locator('[data-top-up]').waitFor();
  if (await register.locator('[data-start]').isVisible() || await register.locator('.gift-email-form').count()) throw Error('Acción sobre tarjeta agotada');
  await register.locator('[data-back]').click();
  await register.getByRole('button',{name:/221B-3232/}).click();
  await register.getByText('Historial de envíos (3)').click();
  await register.getByRole('button',{name:'Usar otro@example.test'}).click();
  if (await register.getByLabel('Correo del destinatario').inputValue()!=='otro@example.test') throw Error('Destinatario histórico incorrecto');
  await register.getByLabel('Correo del destinatario').fill('prueba2@example.test');
  await register.getByText(/destinatario anterior/).waitFor();
  await register.locator('[data-back]').click();
  const find = register.getByRole('searchbox');
  await find.fill('ffff');
  await register.getByText(/No hay tarjetas/).waitFor();
  await find.fill('regalo@');
  await register.getByRole('button',{name:/4EDD-0F5A/}).click();
  await register.getByText('7,00 €',{exact:true}).waitFor();
  await page.screenshot({path:'output/playwright/gift-movements-mobile.png',animations:'disabled'});
  if (await register.getByLabel('Correo del destinatario').inputValue()!==sentTo || registerMails) throw Error('Se envió antes de confirmar o sin destinatario');
  await register.getByText('Historial de envíos (1)').click();
  if (await register.locator('.gift-choices [aria-pressed=true]').textContent()!=='Original · Café') throw Error('No se conservó el diseño anterior');
  await register.getByRole('button',{name:'Negra'}).click();
  await register.locator('.gift-front[alt*="Negra"][src]').evaluate(img=>img.decode());
  await page.screenshot({path:'output/playwright/gift-register-mail.png',animations:'disabled'});
  await register.getByRole('button',{name:'Reenviar por correo'}).click();
  await register.getByText('Enviada a '+sentTo+'.',{exact:true}).waitFor();
  await register.getByText('Historial de envíos (2)').waitFor();
  if (registerMails!==1 || giftOrders.length!==3) throw Error('Se duplicó el envío o la tarjeta');
  await register.locator('[data-start]').click();
  await register.locator('.gr-void-form input').fill('0123');
  if (await register.locator('.gr-confirm').isEnabled()) throw Error('Aceptó una confirmación errónea');
  await register.locator('[data-cancel]').click();
  if (voidCalls) throw Error('Se anuló sin confirmación');
  await register.locator('[data-start]').click();
  await register.locator('.gr-void-form input').fill('0f5a');
  await page.screenshot({path:'output/playwright/gift-register-confirm.png',animations:'disabled'});
  await register.locator('.gr-confirm').click();
  await register.getByText(/Saldo retirado/).waitFor();
  await find.fill('');
  await register.locator('select').selectOption('voided');
  await register.getByText('2 tarjetas').waitFor();
  await register.getByRole('button',{name:/4EDD-0F5A/}).click();
  await register.getByText(/Anulada como prueba el/).waitFor();
  if (await register.locator('[data-start],[data-top-up]').filter({visible:true}).count() || voidCalls!==1 || await register.locator('.gift-email-form').count()) throw Error('Acción sobre tarjeta anulada');
  await register.locator('.gr-history').getByText('Anulación de prueba').waitFor();
  await register.locator('[data-back]').click();
  failList = true;
  await register.locator('[data-refresh]').click();
  await register.getByText(/No se pudo consultar/).waitFor();
  failList = false;
  await register.locator('select').selectOption('all');
  await register.getByText('58,00 €').waitFor();
  await register.getByRole('button',{name:/E5AA-13BC/}).click();
  await register.locator('[data-top-up]').click();
  await register.locator('[data-amount="20"]').click();
  await register.getByLabel('Efectivo',{exact:true}).check();
  await register.getByText('Revisar recarga').click();
  await register.getByText('Ya he cobrado 20,00 €').waitFor();
  await register.getByText('Modificar',{exact:true}).click();
  await register.locator('[data-dismiss]').click();
  if (topUps.length) throw Error('Recarga sin confirmación');
  await register.locator('[data-back]').click();
  await register.getByRole('button',{name:/6BE2-881A/}).click();
  await register.locator('[data-top-up]').click();
  const amount=register.locator('#gr-amount'), review=register.getByText('Revisar recarga');
  await register.getByLabel('BBVA',{exact:true}).check();
  for (const value of ['0','-10','1,009','2e1','21474836,48']) {
    await amount.fill(value);
    if (await review.isEnabled()) throw Error('Importe incorrecto aceptado');
  }
  await amount.fill('15,05');
  await register.locator('.gr-projection').getByText('15,05 €').waitFor();
  await page.screenshot({path:'output/playwright/gift-reload-mobile.png',animations:'disabled'});
  await review.click();
  if (topUps.length) throw Error('Recarga antes de cobrar');
  await page.setViewportSize({width:1280,height:800});
  await page.screenshot({path:'output/playwright/gift-reload-confirm.png',animations:'disabled'});
  await register.getByText('Ya he cobrado 15,05 €').click();
  await register.getByText(/No vuelvas a cobrar/).waitFor();
  await register.getByText('Reintentar registro').click();
  await register.getByText(/Ya se había registrado esta recarga/).waitFor();
  await register.locator('.gr-history').getByText('+15,05 €').waitFor();
  await register.locator('.gr-history').getByText('Saldo 15,05 €').waitFor();
  await register.locator('.gr-history').getByText('BBVA · Joel').waitFor();
  if (topUps.length!==2 || registerMails!==1 || giftOrders.length!==3) throw Error('Duplicado o reenvío no solicitado');
  await register.locator('.gift-front[src]').evaluate(img=>img.decode());
  await page.screenshot({path:'output/playwright/gift-reload-complete.png',animations:'disabled'});
  const closure = await page.evaluate(async () => {
    const src = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/store.js').name;
    const {store} = await import(src);
    const date=store.toLocalDateKey(new Date());
    const before=store.getCashClosureSummary(date);
    await store.refreshGiftIssues(date,store.toLocalDateKey(new Date(Date.now()+86400000)));
    const after=store.getCashClosureSummary(date);
    return [before.giftIssueBBVA,after.giftIssueBBVA,after.expectedCard,after.expectedCash,
      store.state.posGiftIssues.filter(i=>i.is_topup).length];
  });
  const expectedBBVA = totals[2] + 15.05;
  if (closure.join()!==[expectedBBVA,expectedBBVA,expectedBBVA,totals[1],1].join()) throw Error('Cierre incorrecto tras la recarga '+closure);
  await register.locator('[data-back]').click();
  await register.getByText('73,05 €').waitFor();
  await register.getByRole('button',{name:/E5AA-13BC/}).click();
  await register.locator('[data-top-up]').click();
  await register.locator('[data-amount="10"]').click();
  await register.getByLabel('Efectivo',{exact:true}).check();
  await register.getByText('Revisar recarga').click();
  await page.setViewportSize({width:320,height:620});
  if (await register.locator('[data-detail]').evaluate(el=>el.scrollWidth>el.clientWidth)) throw Error('Recarga desbordada en móvil');
  await register.getByText('Ya he cobrado 10,00 €').click();
  await register.getByText('Recarga de 10,00 € registrada en efectivo').waitFor();
  await register.locator('.gr-history').getByText('Saldo 60,00 €').waitFor();
  await register.locator('.gr-history').getByText('Efectivo · Joel').waitFor();
  await register.locator('dl').getByText('0,00 €',{exact:true}).waitFor();
  await page.setViewportSize({width:1280,height:800});
  await register.locator('.gift-front[src]').evaluate(img=>img.decode());
  await page.screenshot({path:'output/playwright/gift-reload-cash.png',animations:'disabled'});
  const cash = await page.evaluate(async () => {
    const src = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/store.js').name;
    const {store} = await import(src);
    const summary=store.getCashClosureSummary(store.toLocalDateKey(new Date()));
    return [summary.giftIssueCash,summary.expectedCash,summary.expectedCard,summary.giftIssueTotal];
  });
  if (cash.join()!=='20,20,65.05,85.05' || registerMails!==1 || giftOrders.length!==3) throw Error('Cierre efectivo incorrecto '+cash);
  await register.locator('[data-back]').click();
  await register.getByText('83,05 €').waitFor();
  await page.keyboard.press('Escape');
  await register.waitFor({state:'detached'});
  await page.locator('[data-tab="ajustes"].is-active').waitFor();
  await page.locator('[data-tab="transacciones"]').click();
  await page.locator('.tx-card.gr-tx').getByText('Recarga de tarjeta regalo').first().waitFor();
  if (await page.locator('.tx-card.gr-tx').getByText('Recarga de tarjeta regalo').count()!==2) throw Error('Falta una recarga en Transacciones');
  await page.setViewportSize({width:1280,height:800});
  await page.locator('[data-tab="inicio"]').click();
  await page.evaluate(async id => {
    const moduleUrl = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === '/src/store.js').name;
    const {store} = await import(moduleUrl);
    store.state.auth.profile = {...store.state.auth.profile, role:'manager'};
    store.state.directSaleTicket = { items:[{id,ticketItemId:'prueba-permisos',name:'Tarjeta regalo',qty:1,price:25,selectedOptions:[]}] };
    if (store.applyDiscountToItems(['prueba-permisos'],100)) throw Error('Se permitió invitar sin ser administrador');
    store.emitChange({source:'qa'});
  }, giftId);
  if (await page.locator('.ticket-discount-btn').count()) throw Error('Descuento de tarjeta visible sin ser administrador');
  await page.locator('#split-discount-btn').click();
  await page.locator('#db-toast').getByText(/Solo un administrador/).waitFor();
  await page.locator('[data-tab="ajustes"]').click();
  if (await page.locator('#gift-register-open, #settings-gift-mail').count()) throw Error('Gestión de tarjetas visible sin ser administrador');
  return { receiptCalls, amounts:giftOrders.map(order=>order.total), closure: totals, afterTopUp:closure, cash, redeemedCents: authorized.cents, voidCalls, registerMails };
}
