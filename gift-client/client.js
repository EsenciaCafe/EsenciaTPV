import QRCode from 'qrcode';
import {createDeck} from './deck.js';
import {giftImage} from '../src/giftPreview.js';
import {giftSite} from '../src/giftDesign.js';

const get=id=>document.querySelector(id);
const token=location.hash.slice(1);
const example=!token;
const page=get('article'), ticket=get('#ticket'), save=get('#save');
const money=cents=>(cents/100).toLocaleString('es-ES',{style:'currency',currency:'EUR'});
const qr=get('#qr'), info=get('#info'), notice=get('#ticketInfo');
let active=null, pending=false, revision=0, polling;

function stop(message, retry=false){
  revision++;
  active=null;
  ticket.close();
  qr.replaceChildren();
  get('code').textContent=get('#remaining').textContent='';
  get('#deck').replaceChildren();
  get('#dots').replaceChildren();
  get('blockquote').textContent='';
  save.removeAttribute('href');
  page.hidden=true;
  get('#state').hidden=false;
  get('#loading').textContent=message;
  get('#retry').hidden=!retry;
}

async function prepareDownload(key){
  if(example) return;
  const current=++revision;
  save.removeAttribute('href');
  get('#save span').textContent='Guardar en el móvil';
  try{
    const src=await giftImage(key,active.cents,active.code);
    if(current===revision) save.href=src;
  }catch{
    if(current===revision) get('#save span').textContent='Usa la imagen del correo para guardar la tarjeta';
  }
}

function balance(value){
  get('.balance strong').textContent=get('#remaining').textContent=money(value);
}

function showTicket(){
  if(!active||ticket.open) return;
  const canvas=document.createElement('canvas');
  qr.replaceChildren(canvas);
  get('code').textContent=example?'MUESTRA · SIN VALOR DE CANJE':active.code;
  get('#ticketTitle').textContent=example?'Demostración':'Enseña el QR en caja';
  get('#change').textContent='';
  get('#balanceLabel').textContent=example?'Saldo de ejemplo':'Saldo disponible';
  get('#simulate').hidden=!example;
  get('#update').hidden=example;
  notice.textContent=example?'El QR abre la galería. No se realiza ningún cobro.':'';
  balance(active.balance);
  ticket.showModal();
  QRCode.toCanvas(canvas,example?giftSite:active.code,{width:640,margin:4,errorCorrectionLevel:'M'}).then(()=>{
    // Keep the 640 px backing store and let CSS fit the quiet zone to the phone.
    canvas.removeAttribute('style');
  }).catch(()=>{
    qr.replaceChildren();
    notice.textContent=example?'No se pudo cargar el ejemplo.':'Indícanos el código en caja.';
  });
  if(!example){
    // Poll only while the code is in use, never while the tab is hidden.
    void refresh();
    let remaining=24;
    polling=setInterval(()=>{
      if(!ticket.open||!active) return clearInterval(polling);
      if(!remaining--){
        clearInterval(polling);
        notice.textContent='Pulsa «Actualizar saldo» para volver a consultarlo.';
        return;
      }
      if(!document.hidden) void refresh();
    },5000);
  }
}

get('#simulate').onclick=()=>{
  if(!example||!ticket.open) return;
  get('#simulate').hidden=true;
  qr.replaceChildren();
  get('code').textContent='';
  get('#ticketTitle').textContent='Pago de ejemplo';
  get('#change').textContent='Has usado 5,00 € de tu tarjeta.';
  get('#remaining').textContent=money(2000);
  notice.textContent='Podrías usar el resto en tu próxima visita.';
};
ticket.addEventListener('close',()=>{
  clearInterval(polling);
  qr.replaceChildren();
  get('code').textContent='';
});

function render(card){
  if(card.state==='voided') return stop('Esta tarjeta se ha anulado. Si tienes alguna duda, consúltanos en Esencia.');
  if(card.state==='spent') return stop('Has disfrutado de todo el saldo de tu tarjeta. ¡Gracias por venir a Esencia!');
  if(!example && (card.state!=='active'||!card.code||!Number.isInteger(card.balance)||card.balance<=0)){
    return stop('Vuelve a abrir el enlace que te enviamos por correo.');
  }
  balance(card.balance);
  info.textContent='';
  if(active){
    if(ticket.open){
      notice.textContent='';
      if(active.balance>card.balance){
        // Close off the scannable surface after a debit. The balance comes
        // from the till, and this device never initiates a payment.
        qr.replaceChildren();
        get('code').textContent='';
        get('#ticketTitle').textContent='Saldo actualizado';
        get('#change').textContent='Se han canjeado '+money(active.balance-card.balance)+'.';
        clearInterval(polling);
      }
    }
    active=card;
    return;
  }
  active=card;
  get('#example').hidden=get('#sample-note').hidden=!example;
  get('#real').hidden=save.hidden=example;
  if(!example){
    document.title='Tu tarjeta · Esencia Café';
    get('h1').innerHTML='Un regalo <em>para ti.</em>';
    get('blockquote').hidden=!card.dedication;
    get('blockquote').textContent=card.dedication?'«'+card.dedication+'»':'';
    get('#pay span').textContent='Mostrar QR para pagar';
    get('#deck').setAttribute('aria-label','Mostrar la tarjeta para pagar');
  }
  createDeck({...card,onSelect:prepareDownload,onOpen:showTicket});
  get('#state').hidden=true;
  page.hidden=false;
}

async function refresh(){
  if(pending||example) return;
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(token)){
    return stop('El enlace está incompleto. Ábrelo desde tu correo de Esencia.');
  }
  pending=get('#refresh').disabled=get('#update').disabled=true;
  get('#retry').hidden=true;
  if(!active) get('#loading').textContent='Abriendo tu tarjeta…';
  try{
    const response=await fetch('https://tbqvypdxcgeofsmiqmuo.supabase.co/functions/v1/gift-card-email',{
      method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
      headers:{'content-type':'application/json'},body:JSON.stringify({action:'open_gift',token}),
      signal:AbortSignal.timeout(14000)
    });
    const data=await response.json();
    if(response.ok) render(data);
    else if(response.status===400 && data.error==='El enlace de la tarjeta no es válido.') stop(data.error);
    else throw Error();
  }catch{
    if(active) info.textContent=notice.textContent='Sin conexión. Se muestra el último saldo consultado.';
    else stop('No pudimos consultar tu tarjeta. Comprueba la conexión o usa el QR de tu correo.',true);
  }finally{pending=get('#refresh').disabled=get('#update').disabled=false;}
}

get('#retry').onclick=get('#refresh').onclick=get('#update').onclick=refresh;
get('#help').onclick=()=>get('#guide').showModal();
get('#pay').onclick=showTicket;
for(const dialog of document.querySelectorAll('dialog')){
  dialog.querySelector('.close').onclick=()=>dialog.close();
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden && active) void refresh();});
window.addEventListener('hashchange',()=>location.reload());
if(example) render({cents:2500,balance:2500,design:'isla'});
else void refresh();
