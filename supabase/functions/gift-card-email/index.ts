import pg from 'npm:pg@8.23.0';
import { Buffer } from 'node:buffer';
import nodemailer from 'npm:nodemailer@11.4.0';
import jpeg from 'npm:jpeg-js@0.4.4';
import { plates, paintGift } from '../../../src/giftPainter.js';
import { createPinAuth } from '../../../integrations/club/server/auth.mjs';
import { postgresAdapter } from '../../../integrations/club/server/postgres.mjs';
import { GIFT_SENDER, giftCardMessage } from '../../../src/giftCardEmail.js';
import { giftMailOperation, giftMovements, MailNotice, openGift } from './delivery.mjs';

const db = postgresAdapter(new pg.Pool({ connectionString: Deno.env.get('SUPABASE_DB_URL'), max: 2, statement_timeout: 10000 }));
const auth = createPinAuth({ db, sourceProject: 'tbqvypdxcgeofsmiqmuo' });
const origin = 'https://esenciacafe.github.io';
const customerOrigin = 'https://esenciacafe.es';

function gmail(password: string) {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: GIFT_SENDER, pass: password },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 15000,
    disableFileAccess: true, disableUrlAccess: true
  });
}
type GiftDelivery = {
  password: string;
  to: string;
  attemptId: string;
  card: { code: string; cents: number; balance: number; design: keyof typeof plates; dedication: string; viewToken: string };
};
const mailer = {
  verify: (pass: string) => gmail(pass).verify(),
  async send({ password, to, card, attemptId }: GiftDelivery) {
    const body = giftCardMessage(card);
    const artwork = jpeg.decode(Buffer.from(plates[card.design],'base64'), {useTArray:true});
    // The mail contains the front. The private page renders the QR on the back.
    paintGift(artwork.data,card.design,card.balance,null);
    const picture = jpeg.encode(artwork,94).data;
    try {
      const info = await gmail(password).sendMail({
        from: { name: 'Esencia Café', address: GIFT_SENDER }, to: { name: '', address: to },
        messageId: '<' + attemptId + '@esenciacafe.es>', ...body,
        attachments: [{ filename: 'tarjeta-esencia.jpg', content: picture, contentType: 'image/jpeg', cid: 'tarjeta-regalo', contentDisposition:'inline' }]
      });
      if (!info.accepted?.length) throw Object.assign(Error(), { definiteFailure: true });
    } catch (error) {
      if (error instanceof Error) {
        const smtp = error as Error & { responseCode?:number; code?:string; definiteFailure?:boolean };
        if ((smtp.responseCode ?? 0) >= 400 || ['EDNS','EAUTH','ECONNECTION','EENVELOPE'].includes(smtp.code ?? '')) smtp.definiteFailure = true;
      }
      throw error;
    }
  }
};
Deno.serve(async req => {
  const customer = req.headers.get('origin') === customerOrigin;
  const headers = { 'access-control-allow-origin': customer ? customerOrigin : origin, 'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type,x-tpv-request', 'cache-control': 'no-store', 'vary': 'Origin' };
  const reply = (data: unknown, status = 200) => Response.json(data, { headers, status });
  if (!customer && req.headers.get('origin') !== origin) return reply({ error: 'Origen no autorizado.' }, 403);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST' || (!customer && req.headers.get('x-tpv-request') !== '1') || !req.headers.get('content-type')?.startsWith('application/json')) {
    return reply({ error: 'Petición no válida.' }, 400);
  }
  try {
    const { device, session, staffId, ...input } = await req.json();
    if (customer) {
      if (input.action === 'gift_movements') return reply(await giftMovements(db,input.token));
      if (input.action !== 'open_gift') return reply({error:'Operación no disponible.'},403);
      return reply(await openGift(db,input.token));
    }
    const staff = await auth.authorize(device, session, 'finalize_sale');
    if (staff.employeeId !== staffId) return reply({ error: 'Ha cambiado el empleado.' }, 403);
    return reply(await giftMailOperation(db, staff, input, mailer));
  } catch (error) {
    if (error instanceof Error && error.message === 'Introduce tu PIN para acceder a Fidelidad.') {
      return reply({ error: 'La sesión de caja no está activa. Vuelve a entrar en el TPV con tu PIN.' }, 401);
    }
    if (error instanceof Error && error.message === 'No tienes permiso para esta operación.') {
      return reply({ error: 'Tu perfil no tiene permiso para esta operación.' }, 403);
    }
    return reply({ error: error instanceof MailNotice ? error.message : 'No se pudo confirmar la operación. Revisa la sesión y vuelve a consultar.' }, 400);
  }
});
