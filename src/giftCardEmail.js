import { giftSite, giftStyles } from './giftDesign.js';

export const GIFT_SENDER = 'esenciacafe.galletas@gmail.com';
const euros = new Intl.NumberFormat('es-ES', {style:'currency',currency:'EUR'});
const money = cents => euros.format(cents / 100);
const escapeText = text => text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');

export function giftCardMessage(card) {
  if (!/^ES-(?:[0-9A-F]{4}-){4}[0-9A-F]{4}$/.test(card.code) || !Number.isInteger(card.cents) || card.cents < 1) {
    throw Error('No se pudo preparar la tarjeta emitida.');
  }
  const design = giftStyles[card.design] || giftStyles.isla;
  const amount = money(card.cents), available = money(card.balance ?? card.cents);
  const partial = available !== amount;
  const title = partial ? 'Tu tarjeta de Esencia' : design.heading;
  const action = partial ? 'Abrir mi tarjeta' : 'Abrir mi regalo';
  const intro = partial ? 'De tus ' + amount + ' iniciales te quedan ' + available + ' para tu próxima visita.'
    : 'Tienes ' + amount + ' para disfrutar en Esencia Café, en Las Galletas.';
  const note = String(card.dedication || '').trim();
  const link = /^[0-9a-f-]{36}$/i.test(card.viewToken) ? giftSite+'#'+card.viewToken : '';
  return {
    subject: partial ? 'Tu tarjeta de Esencia Café · ' + available + ' disponibles' : title + ' · Esencia Café',
    text: [
      title, intro, note, link && action+'\r\n'+link,
      'Enséñanos el QR en caja o danos este código de canje.',card.code,
      'Puedes usarla en varias visitas. Guarda el código y el enlace solo para ti.',
      'Esencia Café · Las Galletas, Tenerife'
    ].filter(Boolean).join('\r\n\r\n'),
    html: `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="light"><title>${title}</title>
    <style>@media(max-width:350px){.gift{padding:0 6px!important}}</style></head>
    <body style="margin:0;padding:0;background:${design.paper};color:${design.ink}">
    <div style="display:none;max-height:0;overflow:hidden">${intro} Abre tu tarjeta digital y elige tu diseño.</div>
    <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="${design.paper}">
    <tr><td align="center" style="padding:22px 10px 30px">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#fffaf2" style="max-width:560px;border-radius:22px">
    <tr><td align="center" style="padding:30px 20px 21px">
      <p style="font:700 11px/1.5 Arial,sans-serif;letter-spacing:3px;color:${design.ink};margin:0 0 16px">ESENCIA CAFÉ</p>
      <h1 style="font:italic 35px/1.1 Georgia,serif;color:${design.ink};max-width:320px;margin:0 auto;text-wrap:balance">${title}</h1>
      <p style="font:16px/1.5 Arial,sans-serif;color:#654e41;max-width:370px;margin:15px auto 0">${intro}</p>
    </td></tr>
    <tr><td class="gift" align="center" style="padding:0 5%">
      <img src="cid:tarjeta-regalo" width="504" alt="Tarjeta regalo de Esencia Café de ${amount}. Código de canje al final del correo." style="display:block;width:100%;max-width:504px;height:auto;border:0;border-radius:18px">
    </td></tr>
    ${note ? `<tr><td align="center" style="padding:22px 9% 0;font:italic 21px/1.4 Georgia,serif;color:${design.ink};overflow-wrap:anywhere">«${escapeText(note).replaceAll('\n','<br>')}»</td></tr>` : ''}
    ${link ? `<tr><td align="center" style="padding:24px 12px 0">
      <a href="${link}" style="display:inline-block;padding:16px 26px;background:${design.ink};color:#ffffff;border-radius:30px;font:700 16px/1.2 Arial,sans-serif;text-decoration:none">${action}</a>
      <p style="font:14px/1.5 Arial,sans-serif;color:#523d30;max-width:300px;margin:14px auto 0">Cambia el diseño, consulta tu saldo o muestra el QR para pagar.</p>
    </td></tr>` : ''}
    <tr><td align="center" style="padding:22px 7% 26px">
      <p style="border-top:2px dashed ${design.paper};padding-top:20px;margin:0 auto 10px;font:15px/1.5 Arial,sans-serif;color:#523d30">Enséñanos el QR en caja o danos este código.<br>Puedes usar la tarjeta en varias visitas.</p>
      <span style="font:bold 14px/1.5 'Courier New',monospace;color:#39271b">${card.code}</span>
      <p style="font:13px/1.5 Arial,sans-serif;color:#755e4c;margin:12px 0 0">Guarda el código y el enlace solo para ti.</p>
    </td></tr></table>
    <p style="font:14px/1.6 Arial,sans-serif;color:${design.ink};margin:20px 0 0">Esencia Café · Las Galletas, Tenerife<br>
      <a href="https://maps.app.goo.gl/MLx2NdXCA6LpRxgu6" style="color:${design.ink}">Cómo llegar</a> &nbsp; · &nbsp;
      <a href="https://menu.esenciacafe.es/" style="color:${design.ink}">Ver la carta</a></p>
    </td></tr></table></body></html>`
  };
}
