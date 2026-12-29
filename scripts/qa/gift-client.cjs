async page => {
  const origin='https://esenciacafe.es/tarjetas-regalo/mi-tarjeta/';
  const token='00000000-0000-4000-8000-000000000001';
  const card={state:'active',design:'isla',code:'ES-7A6F-BB45-89AB-CDEF-A7A3',cents:2500,balance:1800,dedication:'Para todos los desayunos que nos quedan juntos. ¡Feliz día, Marta!'};
  let offline=false, views=0, historyViews=0, delayHistory=false, delayBalance=false, voidOnHistory=false;
  const firstGift={kind:'issue',day:'2026-12-15',cents:2500,balanceAfter:2500};
  let movements=[
    {kind:'redemption',day:'2026-12-29',cents:-950,balanceAfter:1800},
    {kind:'top_up',day:'2026-12-26',cents:1000,balanceAfter:2750},
    {kind:'redemption',day:'2026-12-23',cents:-750,balanceAfter:1750},
    firstGift
  ];
  const errors=[];
  const downloads=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',async route=>{
    const request=route.request(), url = request.url();
    if(url.startsWith(origin)){
      const local=url.slice(origin.length).split('#')[0]||'index.html';
      if(local.endsWith('.jpg')) downloads.push(local);
      if(!/^(index\.html|assets\/[\w.-]+)$/.test(local)) throw Error('Recurso inesperado');
      return route.fulfill({path:'output/gift-web/'+local});
    }
    if(url.endsWith('/functions/v1/gift-card-email')){
      const input=request.postDataJSON();
      if(input.token!==token || Object.keys(input).sort().join()!=='action,token') throw Error('Petición de tarjeta incorrecta');
      if(input.action==='gift_movements'){
        historyViews++;
        if(offline) return route.abort();
        if(voidOnHistory) card.state='voided';
        const data = card.state==='voided'?{state:'voided'}:{state:card.state,balance:card.balance,movements};
        if(delayHistory)await new Promise(resolve=>setTimeout(resolve,350));
        return route.fulfill({json:data,headers:{'access-control-allow-origin':'https://esenciacafe.es'}});
      }
      if(input.action!=='open_gift') throw Error('Operación no permitida en la tarjeta de cliente');
      views++;
      if(offline) return route.abort();
      const current={...card};
      if(delayBalance)await new Promise(resolve=>setTimeout(resolve,700));
      return route.fulfill({json:current,headers:{'access-control-allow-origin':'https://esenciacafe.es'}});
    }
    return route.abort();
  });
  const shot = async name=>{
    await page.evaluate(()=>document.fonts.ready);
    if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)) throw Error('Desbordamiento en '+name);
    await page.screenshot({path:'output/playwright/giro-'+name+'.png',fullPage:true,animations:'disabled'});
  };
  const front=page.locator('#cover.ready');
  const deck=page.locator('#card');
  const pay=page.locator('#pay');
  const trigger=page.locator('#card-history'), sheet=page.locator('#movements'), history=sheet.locator('ol');
  const assertSingleCard=async design=>{
    await front.waitFor();
    if(!await page.locator('.label').evaluate(el=>!el.childElementCount && el.textContent.trim()==='Tarjeta regalo')) throw Error('Cabecera de tarjeta incorrecta');
    if(await page.locator('#save,[download],#dots,#prev,#next,.selector,#ticket').count()) throw Error('Controles antiguos presentes');
    if(await page.locator('body').getAttribute('data-theme')!==design) throw Error('Diseño incorrecto');
    if(await page.locator('#qr canvas').count()||await page.locator('code').isVisible()) throw Error('QR en el anverso');
  };
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  await assertSingleCard('matcha');
  if(downloads.length!==1 || !downloads[0].includes('gift-matcha-')) throw Error('Se descargaron otros diseños');
  await shot('muestra');
  await page.locator('#help').click();
  await page.getByRole('heading',{name:'Cómo funciona'}).waitFor();
  await page.keyboard.press('Escape');
  await deck.click();
  await page.locator('#qr canvas').waitFor();
  await shot('demo');
  await page.locator('#simulate').click();
  await page.locator('#remaining').getByText('20,00 €').waitFor();
  await page.keyboard.press('Escape');
  if(views||historyViews||await page.locator('[aria-controls=movements]:visible').count()) throw Error('Se usaron datos privados en la muestra');
  await page.goto(origin+'#'+token);
  await page.locator('.balance').getByText('18,00 €').waitFor();
  await assertSingleCard('isla');
  if(historyViews || await sheet.isVisible()) throw Error('El historial se cargó al abrir la tarjeta');
  await shot('cliente');
  await deck.focus();
  await page.keyboard.press('ArrowRight');
  const box=await deck.boundingBox();
  await page.mouse.move(box.x+155,box.y+55);
  await page.mouse.down();
  await page.mouse.move(box.x+40,box.y+60,{steps:10});
  await page.mouse.up();
  if(await deck.getAttribute('aria-pressed')==='true') await page.keyboard.press('Escape');
  if(await page.locator('body').getAttribute('data-theme')!=='isla') throw Error('El gesto cambió el diseño');
  await deck.focus();
  await page.keyboard.press('Enter');
  const animated=await page.locator('.turn').evaluate(el=>el.getAnimations().some(a=>
    a.effect.getKeyframes().some(k=>k.transform?.includes('180deg'))));
  if(!animated) throw Error('No se detectó el giro en 3D');
  await page.locator('code').getByText(card.code).waitFor();
  if(await page.locator('dialog[open],#simulate:visible').count()) throw Error('Ventana o simulación para tarjeta privada');
  await shot('qr-390');
  if(historyViews) throw Error('El giro consultó el historial');
  await trigger.click();
  await history.getByText('Regalo inicial').waitFor();
  await sheet.locator('#available').getByText('18,00 €').waitFor();
  await sheet.locator('#spent').getByText('17,00 €').waitFor();
  await sheet.locator('#reloaded').getByText('10,00 €').waitFor();
  await history.getByText('Saldo 27,50 €').waitFor();
  if(await history.locator('li').count()!==4 || historyViews!==1) throw Error('Historial incompleto');
  await page.keyboard.press('Escape');
  await sheet.waitFor({state:'hidden'});
  await history.locator('li').first().waitFor({state:'detached'});
  if(await deck.getAttribute('aria-pressed')!=='true'||!await page.locator('#qr canvas').isVisible()) throw Error('El historial ocultó el QR al cerrarse');
  if(!await trigger.evaluate(el=>document.activeElement===el)) throw Error('No se devolvió el foco al cerrar');
  await deck.click();
  await pay.click();
  await page.locator('#qr canvas').waitFor();
  await page.emulateMedia({reducedMotion:'reduce'});
  for(const [width,height] of [[320,568],[740,375],[390,844],[1320,840]]){
    await page.setViewportSize({width,height});
    await shot('qr-'+width);
    const fits=await page.locator('#qr canvas').evaluate(el=>{
      const r=el.getBoundingClientRect(), parent=el.closest('.back').getBoundingClientRect();
      return r.width>=199 && r.left>=parent.left && r.right<=parent.right && r.bottom<=parent.bottom && Math.abs(r.height-r.width)<.1;
    });
    if(!fits) throw Error('El QR no cabe en '+width);
    if(await page.locator('.print').evaluate(el=>el.scrollWidth>el.clientWidth+1)) throw Error('Texto cortado en '+width);
    await trigger.click();
    await history.waitFor();
    if(await sheet.evaluate(el=>el.scrollWidth>el.clientWidth+1 || el.scrollHeight>el.clientHeight+1 ||
      el.querySelector('ol').scrollWidth>el.querySelector('ol').clientWidth+1 || el.getBoundingClientRect().bottom>innerHeight+1)) throw Error('Movimientos fuera de pantalla en '+width);
    await shot('movimientos-'+width);
    await sheet.locator('.close').click();
    await sheet.waitFor({state:'hidden'});
  }
  await page.setViewportSize({width:390,height:844});
  await page.locator('#refresh:enabled').waitFor();
  card.balance=705;
  await page.locator('#remaining').getByText('7,05 €').waitFor({timeout:11000});
  if(await page.locator('#qr canvas').count()) throw Error('QR tras un canje');
  if(historyViews!==5) throw Error('La actualización de saldo pidió los movimientos sin permiso');
  await shot('canje');
  await page.keyboard.press('Escape');
  for(const style of ['cafe','fiesta','jardin','matcha','cafes','pancakes','negra','cumple']){
    card.design=style;
    await page.reload();
    await assertSingleCard(style);
    await shot('frente-'+style);
    await deck.click();
    await page.locator('#qr canvas').waitFor();
    if(await page.locator('.turn').evaluate(el=>getComputedStyle(el).transitionDuration!=='0s')) throw Error('Movimiento no reducido');
    await shot(style);
    await deck.click();
  }
  offline=true;
  await trigger.click();
  await sheet.getByText(/No se pudieron consultar/).waitFor();
  offline=false;
  movements=[{kind:'redemption',day:'2026-12-29',cents:-1095,balanceAfter:705},...movements];
  await sheet.getByText('Volver a intentar').click();
  await history.getByText('−10,95 €').waitFor();
  await page.mouse.click(15,35);
  await sheet.waitFor({state:'hidden'});
  offline=true;
  await page.locator('#refresh').click();
  await page.locator('#info').getByText(/último saldo/).waitFor();
  offline=false;
  await deck.click();
  await page.locator('#refresh:enabled').waitFor();
  card.state='voided';
  await page.locator('#refresh').click();
  await page.getByText(/se ha anulado/).waitFor();
  if(await front.count()||await deck.isVisible()||await page.locator('#qr canvas').count()||await page.locator('code').textContent()) throw Error('Tarjeta anulada aún visible');
  if(await page.locator('[aria-controls=movements]:visible').count()) throw Error('Se permite consultar una tarjeta anulada');
  card.state='spent';
  card.balance=0;
  movements=[{kind:'redemption',day:'2026-12-29',cents:-705,balanceAfter:0},...movements];
  await page.reload();
  await page.getByText(/todo el saldo/).waitFor();
  if(await deck.isVisible() || await page.locator('#qr canvas').count()) throw Error('QR visible sin saldo');
  await page.locator('#spent-history').click();
  await sheet.locator('#available').getByText('0,00 €').waitFor();
  await history.getByText('−7,05 €').waitFor();
  await sheet.locator('.close').click();
  card.state='active';
  card.balance=3005;
  await page.getByRole('button',{name:'Consultar saldo'}).click();
  await page.locator('.balance').getByText('30,05 €').waitFor();
  await assertSingleCard('cumple');
  await page.locator('#cover').evaluate(el=>{el.dataset.testSrc=el.src});
  card.balance=4100;
  await page.locator('#refresh').click();
  await page.locator('.balance').getByText('41,00 €').waitFor();
  await page.waitForFunction(()=>{const el=document.querySelector('#cover');return el.src!==el.dataset.testSrc && el.complete;});
  await page.locator('#cover').evaluate(el=>delete el.dataset.testSrc);
  await deck.click();
  await page.locator('#qr canvas').waitFor();
  if(await page.locator('code').textContent()!==card.code) throw Error('Se cambió el código al recargar');
  await shot('recarga');
  delayHistory=true;
  await trigger.click();
  await sheet.getByText('Consultando movimientos…').waitFor();
  await sheet.locator('.close').click();
  delayHistory=false;
  movements=Array.from({length:32},(_,i)=>({kind:'top_up',day:'2026-12-29',cents:50,balanceAfter:4100-i*50})).concat(firstGift);
  await trigger.click();
  await history.getByText('Regalo inicial').waitFor();
  await history.evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await page.waitForTimeout(425);
  if(await history.locator('li').count()!==33 || !await history.evaluate(el=>el.scrollTop>0)) throw Error('Respuesta tardía o historial largo sin desplazamiento');
  await sheet.locator('.close').click();
  await history.locator('li').first().waitFor({state:'detached'});
  await page.locator('#refresh:enabled').waitFor();
  delayBalance=true;
  await page.locator('#refresh').click();
  await page.locator('#refresh:disabled').waitFor();
  voidOnHistory=true;
  await trigger.click();
  await page.getByText(/se ha anulado/).waitFor();
  await page.locator('#refresh:enabled').waitFor({state:'attached'});
  if(await history.locator('li').count()||await deck.isVisible())throw Error('Datos visibles tras la anulación');
  if(errors.length) throw Error(errors.join(', '));
  return {views,historyViews,errors};
}
