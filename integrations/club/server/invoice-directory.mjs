import {invoiceCustomer} from '../../../src/customerInvoice.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const validId = id => typeof id === 'string' && uuid.test(id);

async function verifiedMember(qr, lookup) {
  if (typeof qr !== 'string' || !qr.startsWith('esencia-club:v1:') || !validId(qr.slice(16))) {
    throw Error('Este código no es un QR de Club Esencia.');
  }
  const member = await lookup(qr);
  if (!validId(member?.id)) throw Error('Socio no válido.');
  return member;
}

async function search(db, input, lookup) {
  const query = typeof input.query === 'string' ? input.query.trim().replace(/\s+/g,' ') : '';
  const member = input.qr != null ? await verifiedMember(input.qr, lookup) : null;
  if (!member && (query.length < 2 || query.length > 160 || !/[\p{L}\p{N}]/u.test(query))) {
    throw Error('Escribe al menos dos caracteres del nombre o NIF.');
  }
  const digits = query.replace(/[ .-]/g,'').toUpperCase();
  // Match literals, not LIKE patterns. Only disclose full details after selection.
  const {rows} = await db.query(`select d.invoice_id as "invoiceId", d.customer->>'name' as name,
      right(d.tax_id,4) as "taxSuffix", d.customer->>'city' as city,
      case when $1::uuid is not null then l.link_id end as "qrLinkId"
    from tpv_bridge_private.invoice_customer_directory d
    left join tpv_bridge_private.invoice_customer_links l using (tax_id)
    where case when $1::uuid is not null then l.member_id=$1
      else ($2<>'' and strpos(d.tax_id,$2)>0)
        or strpos(translate(lower(d.customer->>'name'),'áéíóúü','aeiouu'),translate(lower($3),'áéíóúü','aeiouu'))>0 end
    order by (d.tax_id=$2) desc, d.ordinal desc limit 10`, [member?.id || null, digits, query]);
  return {customers:rows};
}

// An older invoice opens today's profile, never a copy of the old address.
async function profile(db, invoiceId) {
  if (!validId(invoiceId)) throw Error('Selecciona un cliente guardado.');
  const row = (await db.query(`select d.invoice_id, d.customer, l.link_id, m.name
    from tpv_bridge_private.invoice_customer_directory d
    left join tpv_bridge_private.invoice_customer_links l using (tax_id)
    left join tpv_bridge_private.member_labels m on m.id=l.member_id
    where d.tax_id=(select document #>> '{customer,taxId}' from tpv_bridge_private.customer_invoices where id=$1)`,
    [invoiceId])).rows[0];
  if (!row) throw Error('No se encontró el cliente de esta factura.');
  return {invoiceId:row.invoice_id, customer:invoiceCustomer(row.customer),
    club:row.link_id ? {linkId:row.link_id, name:row.name} : null};
}

export async function invoiceDirectory(db, context, action, input, lookup) {
  if (action === 'invoice_customer_search') return search(db, input, lookup);
  if (action === 'invoice_customer_get') {
    const data = await profile(db, input.invoiceId);
    if (input.qrLinkId != null && data.club?.linkId !== input.qrLinkId) {
      throw Error('El vínculo ha cambiado. Vuelve a leer el QR.');
    }
    return data;
  }
  if (!['admin','manager'].includes(context.role)) throw Error('Solo un administrador o encargado puede cambiar el vínculo.');
  const linking = action === 'invoice_customer_link';
  if (!linking && (action !== 'invoice_customer_unlink' || !validId(input.linkId))) throw Error('Vínculo no válido.');
  // Recheck the scanned QR before writing. Never trust a member ID supplied by the browser.
  const member = linking ? await verifiedMember(input.qr, lookup) : null;
  if (linking && member.id !== input.expectedMemberId) throw Error('El socio ha cambiado. Vuelve a leer el QR.');
  return db.transaction(async tx => {
    await tx.query("select pg_advisory_xact_lock(hashtext('esencia-customer-invoices'))");
    const current = await profile(tx, input.invoiceId);
    if (current.invoiceId !== input.invoiceId) throw Error('La ficha ha cambiado. Vuelve a abrirla.');
    const taxId = current.customer.taxId;
    if (linking) {
      await tx.query(`insert into tpv_bridge_private.invoice_customer_links(tax_id,member_id,linked_by)
        values ($1,$2,$3) on conflict do nothing`,[taxId,member.id,context.employeeId]);
      const match = await tx.query('select 1 from tpv_bridge_private.invoice_customer_links where tax_id=$1 and member_id=$2',[taxId,member.id]);
      if (!match.rows.length) throw Error('El cliente o el socio ya tiene otro vínculo. Revísalo antes de cambiarlo.');
    } else if (current.club) {
      if (current.club.linkId !== input.linkId) throw Error('El vínculo ha cambiado. Vuelve a abrir la ficha.');
      await tx.query('delete from tpv_bridge_private.invoice_customer_links where tax_id=$1 and link_id=$2',[taxId,input.linkId]);
    }
    return profile(tx, input.invoiceId);
  });
}
