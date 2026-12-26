async page => {
  const origin='https://esenciacafe.es/tarjetas-regalo/mi-tarjeta/';
  const token='00000000-0000-4000-8000-000000000001';
  const card={state:'active',design:'isla',code:'ES-7A6F-BB45-89AB-CDEF-A7A3',cents:2500,balance:1800,dedication:'Para todos los desayunos que nos quedan juntos. ¡Feliz día, Marta!'};
  let views=0;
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
      return route.fulfill({json:card,headers:{'access-control-allow-origin':'https://esenciacafe.es'}});
    }
    return route.abort();
  });
  const shot = async name=>{
    await page.evaluate(()=>document.fonts.ready);
    if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)) throw Error('Desbordamiento en '+name);
    await page.screenshot({path:'output/gift-studio/'+name+'.png',fullPage:true,animations:'disabled'});
  };
  await page.setViewportSize({width:390,height:844});
  await page.goto(origin);
  const front=page.locator('.gift-front[src]');
  await front.waitFor();
  await shot('muestra');
  if(views||await page.locator('#save').isVisible()) throw Error('Se mostró saldo en una muestra');
  await page.goto(origin+'#'+token);
  await page.getByText('18,00 €').waitFor();
  await front.waitFor();
  await shot('cliente');
  await page.locator('#zoom').click();
  await page.locator('dialog').getByText(card.code).waitFor();
  await page.locator('#close').click();
  for (const label of ['Café','Cumpleaños','Azahar']) {
    const prev=await front.getAttribute('src');
    await page.getByRole('button',{name:label,exact:true}).click();
    await page.waitForFunction(old=>document.querySelector('.gift-front')?.src!==old,prev);
  }
  const download=page.waitForEvent('download');
  await page.locator('#save').click();
  await (await download).saveAs('output/gift-studio/saved.jpg');
  await page.setViewportSize({width:1320,height:840});
  await shot('escritorio');
  card.balance=705;
  await page.locator('#refresh').click();
  await page.getByText('7,05 €').waitFor();
  card.state='voided';
  await page.locator('#refresh').click();
  await page.getByText(/se ha anulado/).waitFor();
  if(await front.count()||await page.locator('#save').isVisible()) throw Error('Tarjeta anulada aún visible');
  if(errors.length) throw Error(errors.join(', '));
  return {views,errors};
}
