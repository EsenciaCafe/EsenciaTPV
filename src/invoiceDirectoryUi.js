import {createClubDialog} from './clubDialog.js';
import {scanClubQr} from './clubUi.js';
import {validClubQr} from './clubIntegration.js';

function element(tag, value) {
  const node=document.createElement(tag);
  node.textContent=value;
  return node;
}

// Shared by the invoice form and Settings. Never cache searches or QR codes on the device.
export function mountCustomerSearch(root, call, select) {
  root.innerHTML=`<form class="invoice-search" role="search">
    <label>Buscar cliente guardado<input class="editor-form-input" type="search" autocomplete="off"
      placeholder="Nombre o NIF" maxlength="160" enterkeyhint="search"></label>
    <button class="btn btn-secondary" type="button" data-scan aria-label="Escanear QR de Club Esencia">QR de Club</button>
  </form><div class="invoice-matches" role="status"></div>`;
  const form=root.querySelector('form'), input=form.querySelector('input'), results=root.querySelector('[role=status]');
  let version=0, timer, stopCamera;
  const reset=()=>{
    clearTimeout(timer);
    version++;
    results.replaceChildren();
  };
  const current=id=>version===id && root.isConnected;
  async function search(value) {
    reset();
    const id=version, query=value.trim();
    if (query.length<2) {
      if (query) results.textContent='Escribe al menos dos caracteres.';
      return;
    }
    results.textContent='Buscando…';
    try {
      const byQr=validClubQr(query);
      if (query.startsWith('esencia-club:') && !byQr) throw Error('El QR de Club Esencia no es válido.');
      if (byQr) input.value='';
      const {customers}=await call('invoice_customer_search',byQr ? {qr:query} : {query});
      if (!current(id)) return;
      results.textContent=customers.length?'':byQr?'Este socio no tiene una ficha vinculada.':'No se encontraron clientes.';
      for (const match of customers) {
        const button=document.createElement('button');
        button.type='button';
        button.append(element('strong',match.name),element('small',`NIF ···${match.taxSuffix} · ${match.city}`));
        button.onclick=async()=>{
          const selection=++version;
          results.textContent='Cargando ficha…';
          try {
            const data=await call('invoice_customer_get',{invoiceId:match.invoiceId,qrLinkId:match.qrLinkId});
            if (!current(selection)) return;
            if (data.invoiceId!==match.invoiceId) throw Error('La ficha ha cambiado. Repite la búsqueda.');
            reset();
            select({...data,qrLinkId:match.qrLinkId});
          } catch (error) {
            if (current(selection)) results.textContent=error.message;
          }
        };
        results.append(button);
      }
    } catch (error) {
      if (current(id)) results.textContent=error.message;
    }
  }
  input.oninput=()=>{
    reset();
    if (input.value.trim().length>=2) timer=setTimeout(()=>search(input.value),350);
  };
  form.onsubmit=event=>{event.preventDefault();void search(input.value);};
  form.querySelector('[data-scan]').onclick=()=>{
    reset();
    input.value='';
    stopCamera=scanClubQr(value=>{
      if (!validClubQr(value)) {results.textContent='Este código no es de Club Esencia.';return;}
      void search(value);
    },()=>input.focus());
  };
  return {reset,dispose(){reset();stopCamera?.();}};
}

export function openInvoiceDirectory({call,invoiceId}) {
  const modal=createClubDialog('Clientes de facturación');
  modal.classList.add('invoice-directory');
  const body=modal.querySelector('[data-body]');
  body.innerHTML='<div data-search></div><section data-profile></section><p role="status" data-message></p>';
  const profile=body.querySelector('[data-profile]'), message=body.querySelector('[data-message]');
  const searchRoot=body.querySelector('[data-search]');
  let stopCamera, busy=false;
  const search=mountCustomerSearch(searchRoot,call,showProfile);
  const close=()=>modal.close();
  window.addEventListener('club-session-changed',close);
  modal.addEventListener('close',()=>{
    search.dispose();
    stopCamera?.();
    window.removeEventListener('club-session-changed',close);
  },{once:true});

  function button(label,fn,primary=false) {
    const btn=element('button',label);
    btn.type='button';
    btn.className='btn '+(primary?'btn-primary':'btn-secondary');
    btn.onclick=fn;
    return btn;
  }
  async function run(action,payload,onSuccess) {
    if (busy || !modal.open) return;
    busy=true;
    const controls=Array.from(profile.querySelectorAll('input,button'));
    controls.forEach(el=>el.disabled=true);
    message.textContent='Un momento…';
    try {
      const result=await call(action,payload);
      if (!modal.open) return;
      message.textContent='';
      onSuccess(result);
    } catch (error) {message.textContent=error.message;}
    finally {busy=false;controls.forEach(el=>el.disabled=false);}
  }
  function showProfile(data) {
    const {customer:c,club,invoiceId}=data;
    searchRoot.hidden=true;
    message.textContent='';
    profile.replaceChildren(element('h4',c.name),element('p',c.taxId),element('p',c.address),
      element('p',`${c.postalCode} ${c.city}, ${c.province}`));
    const panel=document.createElement('div');
    panel.className='invoice-club-panel';
    profile.append(panel,button('Buscar otro cliente',()=>{
      profile.replaceChildren();message.textContent='';searchRoot.hidden=false;
      const input=searchRoot.querySelector('input');input.value='';input.focus();
    }));
    function confirm(member,qr) {
      const action=club?'invoice_customer_unlink':'invoice_customer_link';
      const payload=club?{invoiceId,linkId:club.linkId}:{invoiceId,qr,expectedMemberId:member.id};
      const name=club?.name||member.name;
      panel.replaceChildren(element('strong',club?'Desvincular de Club Esencia':'Vincular a Club Esencia'),
        element('p',`${c.name} · ${c.taxId}`),element('p',`Socio: ${name}${member?.code?' · '+member.code:''}`),
        button(club?'Confirmar desvinculación':'Confirmar vínculo',()=>run(action,payload,showProfile),true),
        button('Cancelar',()=>showProfile(data)));
    }
    if (club) {
      panel.append(element('strong','Club Esencia · '+club.name),button('Desvincular',()=>confirm()));
    } else {
      const manual=document.createElement('form');
      manual.innerHTML='<input aria-label="Código QR del socio" autocomplete="off" placeholder="Pegar código QR" maxlength="80" required><button type="submit" class="btn btn-secondary">Verificar</button>';
      const input=manual.querySelector('input');
      function verify(qr) {
        if (!validClubQr(qr)) {message.textContent='Este código no es de Club Esencia.';return;}
        input.value='';
        void run('lookup',{qr},member=>confirm(member,qr));
      }
      manual.onsubmit=e=>{e.preventDefault();verify(input.value.trim());};
      panel.append(element('strong','Sin vínculo con Club Esencia'),
        button('Escanear QR del socio',()=>{stopCamera=scanClubQr(verify,()=>input.focus());},true),manual);
    }
    body.scrollTop=0;
  }
  if (invoiceId) {
    searchRoot.hidden=true;
    profile.append(button('Reintentar',()=>run('invoice_customer_get',{invoiceId},showProfile)));
    void run('invoice_customer_get',{invoiceId},showProfile);
  } else searchRoot.querySelector('input').focus();
}
