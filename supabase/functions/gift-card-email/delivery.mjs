import { createHash } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const secretName = 'esencia_gift_card_gmail';
const validEmail = /^[A-Z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?\.)+[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?$/i;

export class MailNotice extends Error {}

function deliveryStatus(row) {
  const stale = row.state === 'sending' && Date.now() - new Date(row.created_at).getTime() > 120000;
  return { state: stale ? 'unknown' : row.state, attemptId: row.id, createdAt: row.created_at };
}

export async function giftMailOperation(db, staff, input, mailer) {
  if (input.action === 'configure' || input.action === 'status') {
    if (staff.role !== 'admin') throw new MailNotice('Se necesita el PIN de administrador.');
    if (input.action === 'status') {
      const { rows } = await db.query('select 1 from vault.secrets where name=$1', [secretName]);
      return { connected: rows.length > 0 };
    }
    const pass = String(input.password || '').replace(/\s/g, '');
    if (!/^[a-z0-9]{16}$/i.test(pass)) throw new MailNotice('Introduce los 16 caracteres de la contraseña de aplicación de Google.');
    try { await mailer.verify(pass); }
    catch { throw new MailNotice('No se pudo conectar con Gmail. Revisa la cuenta y su contraseña de aplicación.'); }
    await db.transaction(async tx => {
      await tx.query('select pg_advisory_xact_lock(hashtext($1))', [secretName]);
      const old = (await tx.query('select id from vault.secrets where name=$1', [secretName])).rows[0];
      if (old) await tx.query('select vault.update_secret($1,$2)', [old.id,pass]);
      else await tx.query('select vault.create_secret($1,$2)', [pass,secretName]);
    });
    return { connected: true };
  }
  const fromRegister = input.action === 'send_from_register';
  if (fromRegister && staff.role !== 'admin') throw new MailNotice('Se necesita el PIN de administrador.');
  if (fromRegister && !uuid.test(input.cardId)) throw new MailNotice('Vuelve a seleccionar la tarjeta.');
  if (!fromRegister && input.action !== 'send') throw new MailNotice('Operación no disponible.');
  const email = String(input.to || '').trim();
  if (email.length > 254 || !validEmail.test(email) || email.split('@')[0].length > 64) throw new MailNotice('Revisa el correo del destinatario.');
  if (!uuid.test(input.requestId)) throw new MailNotice('Falta la referencia del envío.');
  const recipientKey = createHash('sha256').update(email.toLowerCase()).digest('hex');
  const reservation = await db.transaction(async tx => {
    // The register never needs the redeemable code. Lock against cancellation and debit.
    const card = (await tx.query(`select c.id,c.code,i.cents,c.balance from tpv_bridge_private.pos_gift_cards c
      join tpv_bridge_private.pos_gift_card_issues i using(id)
      where ${fromRegister ? 'c.id=$1' : 'i.order_id=$1 and c.code=$2 and (c.staff_id=$3 or $4)'}
      for update of c`, fromRegister ? [input.cardId] : [input.orderId,input.code,staff.employeeId,staff.role === 'admin'])).rows[0];
    if (!card) throw new MailNotice('Consulta la tarjeta con el PIN de quien la cobró o de un administrador.');
    if ((await tx.query('select 1 from tpv_bridge_private.pos_gift_card_voids where card_id=$1', [card.id])).rows.length) {
      throw new MailNotice('Esta tarjeta está anulada y no se puede enviar.');
    }
    const previous = (await tx.query('select * from tpv_bridge_private.gift_card_email_attempts where id=$1', [input.requestId])).rows[0];
    if (previous) {
      if (previous.card_id !== card.id || previous.recipient_key !== recipientKey) throw new MailNotice('La referencia de envío corresponde a otra tarjeta o dirección.');
      return { status: deliveryStatus(previous) };
    }
    if (card.balance <= 0) throw new MailNotice('Esta tarjeta está agotada y no se puede enviar.');
    const last = (await tx.query(`select * from tpv_bridge_private.gift_card_email_attempts where card_id=$1 and recipient_key=$2
      order by created_at desc,id desc limit 1`, [card.id,recipientKey])).rows[0];
    if (last) {
      const status = deliveryStatus(last);
      if (status.state === 'sending' || (status.state !== 'failed' && input.repeatOf !== last.id)) {
        return { status: { ...status, alreadySent: status.state === 'sent' } };
      }
    }
    const secret = (await tx.query('select decrypted_secret from vault.decrypted_secrets where name=$1', [secretName])).rows[0];
    if (!secret) throw new MailNotice('Falta conectar Gmail en Ajustes → Correo de tarjetas regalo.');
    const attempt = (await tx.query(`insert into tpv_bridge_private.gift_card_email_attempts(id,card_id,recipient_key,staff_id,state,recipient_email)
      values ($1,$2,$3,$4,'sending',$5) returning created_at`, [input.requestId,card.id,recipientKey,staff.employeeId,email])).rows[0];
    return { password: secret.decrypted_secret, card, createdAt:attempt.created_at };
  });
  if (reservation.status) return reservation.status;
  let state;
  try {
    await mailer.send({ password: reservation.password, to: email, card: reservation.card, attemptId: input.requestId });
    state = 'sent';
  } catch (error) {
    // A disconnected SMTP session might already have accepted the message.
    state = error.definiteFailure ? 'failed' : 'unknown';
  }
  await db.query('update tpv_bridge_private.gift_card_email_attempts set state=$2 where id=$1', [input.requestId,state]);
  return { state, attemptId: input.requestId, createdAt:reservation.createdAt };
}
