import pg from 'npm:pg@8.23.0';
import { createPinAuth } from '../../../integrations/club/server/auth.mjs';
import { postgresAdapter } from '../../../integrations/club/server/postgres.mjs';
import { giftCardOperation } from './cards.mjs';

const db = postgresAdapter(new pg.Pool({ connectionString: Deno.env.get('SUPABASE_DB_URL'), max: 2, statement_timeout: 10000 }));
const auth = createPinAuth({ db, sourceProject: 'tbqvypdxcgeofsmiqmuo' });
const origin = 'https://esenciacafe.github.io';
Deno.serve(async req => {
  const headers = { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type,x-tpv-request', 'cache-control': 'no-store', 'vary': 'Origin' };
  const reply = (data, status = 200) => Response.json(data, { headers, status });
  if (req.headers.get('origin') !== origin) return reply({ error: 'Origen no autorizado.' }, 403);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'POST' || req.headers.get('x-tpv-request') !== '1') return reply({ error: 'Petición no válida.' }, 400);
  try {
    const { device, session, staffId, ...input } = await req.json();
    const staff = await auth.authorize(device, session, 'finalize_sale');
    if (staff.employeeId !== staffId) return reply({ error: 'Ha cambiado el empleado.' }, 403);
    return reply(await giftCardOperation(db, staff, input));
  } catch (error) {
    return reply({ error: error.code ? 'No se pudo completar la operación. Reintenta con los mismos datos.' : error.message }, 400);
  }
});
