import QRCode from 'qrcode';
import {mountDesigns} from '../src/giftPreview.js';
import {giftStyles,validGiftStyle} from '../src/giftDesign.js';

const get = id=>document.querySelector(id);
const token=location.hash.slice(1);
const example=!token;
const page=get('article'), loading=get('#loading'), save=get('#save'), dialog=get('dialog');
let pending=false, active=false, chosen, revision=0;
const money=cents=>(cents/100).toLocaleString('es-ES',{style:'currency',currency:'EUR'});

function stop(message, retry=false) {
  revision++;
  active=false;
  dialog.close();
  get('#preview').replaceChildren();
  save.removeAttribute('href');
  page.hidden=true;
  loading.hidden=false;
  loading.textContent=message;
  get('#retry').hidden=!retry;
}

function render(card){
  if(card.state==='voided') return stop('Esta tarjeta se ha anulado. Si tienes alguna duda, consúltanos en Esencia.');
  if(card.state==='spent') return stop('Has disfrutado de todo el saldo de tu tarjeta. ¡Gracias por venir a Esencia!');
  if(!example && (card.state!=='active'||!card.code||!Number.isInteger(card.balance))) return stop('Vuelve a abrir el enlace que te enviamos por correo.');
  get('.balance strong').textContent=money(card.balance);
  get('#info').textContent='';
  if (active) return;
  const current=++revision;
  active=true;
  get('#example').hidden=!example;
  get('#real').hidden=example;
  const style=chosen || (validGiftStyle(card.design)?card.design:'isla');
  get('h1').textContent=example?'Elige tu tarjeta regalo':giftStyles[style].heading;
  get('blockquote').hidden=!card.dedication;
  get('blockquote').textContent=card.dedication?'«'+card.dedication+'»':'';
  get('#preview').replaceChildren();
  mountDesigns(get('#preview'), {style,cents:card.cents,code:card.code,onChange:(key,src)=>{
    if(current!==revision) return;
    chosen=key;
    document.body.dataset.theme=key;
    if(src && !example) save.href=src;
    else save.removeAttribute('href');
  }});
  if(!example){
    get('code').textContent=card.code;
    get('#zoom').onclick=async()=>{
      await QRCode.toCanvas(get('canvas'),card.code,{width:500,margin:4});
      if (active && current===revision) dialog.showModal();
    };
  }
  loading.hidden=true;
  page.hidden=false;
}

async function open(){
  if(pending) return;
  if(example) return render({cents:2500,design:'isla'});
  if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(token)) return stop('El enlace está incompleto. Ábrelo desde tu correo de Esencia.');
  pending=get('#refresh').disabled=true;
  get('#retry').hidden=true;
  if(active) get('#info').textContent='Consultando el saldo…';
  else loading.textContent='Abriendo tu tarjeta…';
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
    if(active) get('#info').textContent='No se pudo actualizar. Se muestra el último saldo consultado.';
    else stop('No pudimos consultar tu tarjeta. Comprueba la conexión o usa el QR de tu correo.',true);
  }finally{pending=get('#refresh').disabled=false;}
}
get('#retry').onclick=get('#refresh').onclick=open;
get('#close').onclick=()=>dialog.close();
document.addEventListener('visibilitychange',()=>{if(!document.hidden && active && !example) void open();});
window.addEventListener('hashchange',()=>location.reload());
void open();
