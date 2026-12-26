async page => {
  const origin='https://esenciacafe.es/tarjetas-regalo/mi-tarjeta/';
  const token='00000000-0000-4000-8000-000000000001';
  const card={state:'active',design:'isla',code:'ES-7A6F-BB45-89AB-CDEF-A7A3',cents:2500,balance:1800,dedication:'Para todos los desayunos que nos quedan juntos. ¡Feliz día, Marta!'};
  let offline=false, views=0;
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',async route=>{
    const request=route.request(), url = request.url();
    if(url.startsWith(origin)){
      const local=url.slice(origin.length).split('#')[0]||'index.html';
      if(!/^(index\.html|assets\/[\w.-]+)$/.test(local)) throw Error('Recurso inesperado');
      return route.fulfill({path:'output/gift-web/'+local});
    }
    if(url.endsWith('/functions/v1/gift-card-email')){
      const input=request.postDataJSON();
      if(input.token!==token || input.action!=='open_gift') throw Error('Petición de tarjeta incorrecta');
      views++;
      if(offline) return route.abort();
      return route.fulfill({json:card,headers:{'access-control-allow-origin':'https://esenciacafe.es'}});
    }
    return route.abort();
  });
  const shot = async name=>{
    await page.evaluate(()=>document.fonts.ready);
    if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)) throw Error('Desbordamiento en '+name);
    await page.screenshot({path:'output/playwright/postal-'+name+'.png',fullPage:true,animations:'disabled'});
  };
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  const front=page.locator('.cover.ready[data-slot="0"]');
  await page.waitForFunction(()=>document.querySelectorAll('.cover.ready').length===4);
  await shot('muestra');
  await page.locator('#help').click();
  await page.getByRole('heading',{name:'Cómo funciona'}).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#deck').click();
  await page.locator('#simulate').click();
  await page.locator('#remaining').getByText('20,00 €').waitFor();
  await page.keyboard.press('Escape');
  if(views||await page.locator('#save').isVisible()) throw Error('Se usaron datos privados en la muestra');
  await page.goto(origin+'#'+token);
  await page.locator('.balance').getByText('18,00 €').waitFor();
  await front.waitFor();
  await shot('cliente');
  await page.locator('#deck').focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('button',{name:'Café',pressed:true}).waitFor();
  await page.keyboard.press('ArrowLeft');
  const box=await page.locator('#deck').boundingBox();
  await page.mouse.move(box.x+155,box.y+55);
  await page.mouse.down();
  await page.mouse.move(box.x+40,box.y+60,{steps:10});
  await page.mouse.up();
  await page.getByRole('button',{name:'Café',pressed:true}).waitFor();
  if(await page.locator('#ticket').isVisible()) throw Error('El gesto abrió el QR');
  await page.emulateMedia({reducedMotion:'reduce'});
  for(const label of ['Café','Cumpleaños','Azahar']) {
    await page.getByRole('button',{name:label,exact:true}).click();
    await front.waitFor();
    if(await front.evaluate(el=>getComputedStyle(el).animationName!=='none')) throw Error('Movimiento no reducido');
    await shot(label);
  }
  const download=page.waitForEvent('download');
  await page.locator('#save[href]').click();
  await (await download).saveAs('output/playwright/postal-saved.jpg');
  await page.setViewportSize({width:1320,height:840});
  await shot('escritorio');
  await page.locator('#pay').click();
  await page.locator('#ticket').getByText(card.code).waitFor();
  if(await page.locator('#simulate').isVisible()) throw Error('Simulación habilitada para tarjeta privada');
  for(const [width,height] of [[320,568],[740,375],[390,844]]){
    await page.setViewportSize({width,height});
    await shot('qr-'+width);
    const fits=await page.locator('#qr canvas').evaluate(el=>{
      const r=el.getBoundingClientRect(), parent=el.closest('dialog').getBoundingClientRect();
      return r.width>=200 && r.left>=parent.left && r.right<=parent.right && r.bottom<=parent.bottom && r.height===r.width;
    });
    if(!fits) throw Error('El QR no cabe en '+width);
  }
  await page.locator('#update:enabled').waitFor();
  card.balance=705;
  await page.locator('#remaining').getByText('7,05 €').waitFor({timeout:10500});
  if(await page.locator('#qr canvas').count()) throw Error('QR tras un canje');
  await shot('canje');
  await page.keyboard.press('Escape');
  offline=true;
  await page.locator('#refresh').click();
  await page.locator('#info').getByText(/último saldo/).waitFor();
  offline=false;
  await page.locator('#deck').click();
  await page.locator('#update:enabled').waitFor();
  card.state='voided';
  await page.locator('#update').click();
  await page.getByText(/se ha anulado/).waitFor();
  if(await front.count()||await page.locator('#save').isVisible()||await page.locator('#qr canvas').count()) throw Error('Tarjeta anulada aún visible');
  await page.reload();
  await page.getByText(/se ha anulado/).waitFor();
  card.state='spent';
  await page.reload();
  await page.getByText(/todo el saldo/).waitFor();
  if(errors.length) throw Error(errors.join(', '));
  return {views,errors};
}
