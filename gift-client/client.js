import {giftSite} from '../src/giftDesign.js';
import {showCover,showQR,showReceipt,returnToFront,removeCard} from './card.js';
import {setupMovements} from './movements.js';

const get=id=>document.querySelector(id);
const token=location.hash.slice(1);
const example=!token;
const page=get('article'), cardButton=get('#card'), pay=get('#pay'), simulate=get('#simulate');
const info=get('#info'), change=get('#change'), guide=get('#guide');
const money=cents=>(cents/100).toLocaleString('es-ES',{style:'currency',currency:'EUR'});

let active=null, pending=false, polling, spent=false, balanceRead=0;
let face='front';
const movements=setupMovements({
  read:signal=>requestGift('gift_movements',signal), money,
  onClose(snapshot){
    if(snapshot?.state==='invalid'||snapshot?.state==='voided') return render(snapshot);
    if(!active && !spent) return;
    // Keep an open QR on its reverse. Check the balance again after a payment,
    // a top-up or a long pause in the scan, without requesting history again.
    if(face==='qr'||(snapshot && snapshot.balance!==(active?.balance??0))) void refresh();
  }
});

function stop(message, retry=false, exhausted=false){
  // A slow balance response must not restore a code revoked by a newer read.
  balanceRead++;
  clearInterval(polling);
  spent=exhausted;
  active=null;
  face='front';
  removeCard();
  get('blockquote').textContent=get('.balance strong').textContent='';
  info.textContent=change.textContent='';
  page.hidden=true;
  get('#state').hidden=false;
  get('#loading').textContent=message;
  get('#retry').textContent=spent?'Consultar saldo':'Volver a intentar';
  get('#retry').hidden=!retry;
  get('#spent-history').hidden=!spent;
}

function controls(){
  const front=face==='front';
  const demoPay=example && face==='qr';
  simulate.hidden=!demoPay;
  pay.hidden=demoPay;
  get('#pay span').textContent=front?(example?'Probar cómo se paga':'Mostrar QR para pagar'):'Volver a la tarjeta';
  get('#pay use').setAttribute('href',front?'#scan':'#rotate');
  if(example){
    get('#sample-note').textContent=demoPay?'Este QR abre la demostración. No se realizará ningún cobro.':'Muestra de 25 € sin valor de canje';
  }
}

function flip(){
  if(!active) return;
  change.textContent='';
  if(face!=='front'){
    clearInterval(polling);
    face='front';
    returnToFront();
    controls();
    return;
  }
  face='qr';
  showQR(example?giftSite:active.code,example);
  const transfer=example && document.activeElement===pay;
  controls();
  if(transfer) simulate.focus({preventScroll:true});
  if(example) return;
  // A flip only reads the balance. The authenticated till handles the debit.
  void refresh();
  let remaining=24;
  polling=setInterval(()=>{
    if(!remaining--){
      clearInterval(polling);
      info.textContent='Pulsa el icono junto al saldo para volver a consultarlo.';
      return;
    }
    if(!document.hidden && !movements.open) void refresh();
  },5000);
}

function confirmDebit(before,after){
  clearInterval(polling);
  face='receipt';
  showReceipt(money(after));
  change.textContent=example?'Pago de ejemplo de 5,00 €.':'Se han canjeado '+money(before-after)+'.';
  const transfer=document.activeElement===simulate;
  controls();
  if(transfer) pay.focus({preventScroll:true});
}

simulate.onclick=()=>{
  if(example && face==='qr') confirmDebit(2500,2000);
};

function render(card){
  if(card.state==='invalid') return stop('El enlace de la tarjeta no es válido.');
  if(card.state==='voided') return stop('Esta tarjeta se ha anulado. Si tienes alguna duda, consúltanos en Esencia.');
  if(card.state==='spent') return stop('Has disfrutado de todo el saldo de tu tarjeta. Puedes recargarla en caja y volver a usar este enlace.',true,true);
  if(!example && (card.state!=='active'||!card.code||!Number.isInteger(card.balance)||card.balance<=0)){
    return stop('Vuelve a abrir el enlace que te enviamos por correo.');
  }
  spent=false;
  get('.balance strong').textContent=money(card.balance);
  if(active?.balance!==card.balance) void showCover({design:card.design,cents:card.balance});
  info.textContent='';
  if(active){
    if(active.balance<card.balance) change.textContent='Saldo actualizado.';
    if(face==='qr' && active.balance>card.balance) confirmDebit(active.balance,card.balance);
    else if(face==='receipt') showReceipt(money(card.balance));
    active=card;
    return;
  }
  active=card;
  get('#example').hidden=get('#sample-note').hidden=!example;
  get('#real').hidden=example;
  if(!example){
    document.title='Tu tarjeta · Esencia Café';
    get('h1').innerHTML='Un regalo <em>para ti.</em>';
    get('blockquote').hidden=!card.dedication;
    get('blockquote').textContent=card.dedication?'«'+card.dedication+'»':'';
  }
  controls();
  get('#state').hidden=true;
  page.hidden=false;
}

async function requestGift(action,signal=AbortSignal.timeout(14000)){
  const response=await fetch('https://tbqvypdxcgeofsmiqmuo.supabase.co/functions/v1/gift-card-email',{
    method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
    headers:{'content-type':'application/json'},body:JSON.stringify({action,token}),signal
  });
  const data=await response.json();
  if(response.ok) return data;
  if(response.status===400 && data.error==='El enlace de la tarjeta no es válido.') return {state:'invalid'};
  throw Error();
}

async function refresh(){
  if(pending||example||movements.open) return;
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(token)){
    return stop('El enlace está incompleto. Ábrelo desde tu correo de Esencia.');
  }
  pending=get('#refresh').disabled=true;
  const current=++balanceRead;
  get('#retry').hidden=true;
  if(!active) get('#loading').textContent='Abriendo tu tarjeta…';
  try{
    const data=await requestGift('open_gift');
    if(current!==balanceRead) return;
    if(movements.open && (data.state==='voided'||data.state==='invalid')) movements.close();
    render(data);
  }catch{
    if(current!==balanceRead) return;
    if(active) info.textContent='Sin conexión. Se muestra el último saldo consultado.';
    else stop('No pudimos consultar tu tarjeta. Comprueba la conexión y vuelve a intentarlo.',true);
  }finally{pending=get('#refresh').disabled=false;}
}

get('#retry').onclick=get('#refresh').onclick=refresh;
get('#help').onclick=()=>guide.showModal();
guide.querySelector('.close').onclick=()=>guide.close();
cardButton.onclick=pay.onclick=flip;
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && !guide.open && !movements.open && face!=='front') flip();
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden && !movements.open && (active||spent)) void refresh();});
window.addEventListener('hashchange',()=>location.reload());
if(example) render({cents:2500,balance:2500,design:'matcha'});
else void refresh();
