export const GIFT_SENDER = 'esenciacafe.galletas@gmail.com';

export function giftCardMessage(card) {
  if (!/^ES-(?:[0-9A-F]{4}-){4}[0-9A-F]{4}$/.test(card.code) || !Number.isInteger(card.cents) || card.cents < 1) {
    throw Error('No se pudo preparar la tarjeta emitida.');
  }
  const euros = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
  const amount = euros.format(card.cents / 100);
  const remaining = Number.isInteger(card.balance) && card.balance < card.cents
    ? 'Saldo disponible al enviar este correo: ' + euros.format(card.balance / 100) : '';
  return {
    subject: `Tu tarjeta regalo de Esencia Café · ${remaining ? euros.format(card.balance / 100) + ' disponibles' : amount}`,
    text: [
      '¡Tienes una tarjeta regalo de Esencia Café!',
      `Importe inicial: ${amount}`, ...(remaining ? [remaining] : []), `Código de canje: ${card.code}`,
      'Cuando vengas a Esencia, enseña este correo en caja para pagar con tu tarjeta.',
      '¡Te esperamos!\r\nEsencia Café'
    ].join('\r\n\r\n'),
    html: `<!doctype html><html lang="es"><body style="margin:0;padding:24px 12px;background:#f6f1e9;color:#35291d;font:16px Arial,sans-serif">
      <div style="max-width:440px;margin:auto;padding:28px 18px;text-align:center;background:#fffcf6;border:1px solid #d5c6ae;border-radius:12px">
        <p style="font:italic 28px Georgia,serif;margin:0">Esencia Café</p>
        <h1 style="font-size:19px;margin:20px 0 6px">Tu tarjeta regalo</h1>
      <p style="font-size:36px;font-weight:bold;margin:0">${remaining ? euros.format(card.balance / 100) : amount}</p>
      ${remaining ? `<p>Saldo disponible al enviar este correo<br>Importe inicial: ${amount}</p>` : ''}
        <p><img src="cid:tarjeta-regalo" width="160" height="160" alt="QR para canjear tu tarjeta"></p>
        <p style="font-family:monospace;font-size:16px">${card.code}</p>
        <p style="line-height:1.5">Enseña este correo en caja cuando vengas a Esencia. Puedes usar el QR o el código.</p>
      </div></body></html>`
  };
}
