import QRCode from 'qrcode';
import {giftImage} from '../src/giftPreview.js';
import {giftStyles,menuStyles,validGiftStyle} from '../src/giftDesign.js';

const card=document.querySelector('#card');
const cover=document.querySelector('#cover');
const seal=document.querySelector('.seal');
const qr=document.querySelector('#qr');
const receipt=document.querySelector('#receipt');
const code=document.querySelector('code');
const caption=document.querySelector('#hint');
const hint=caption.querySelector('span');

let artworkVersion=0;
let clearTimer;

export async function showCover({design,cents}){
  const version=++artworkVersion;
  const key=validGiftStyle(design)?design:'isla';
  document.body.dataset.theme=key;
  document.body.classList.toggle('menu-card',Object.hasOwn(menuStyles,key));
  document.querySelector('.postcard').setAttribute('aria-label','Tarjeta regalo · '+giftStyles[key].name);
  try{
    // One fixed front, even on a previously issued link. Only the reverse
    // receives a redeemable code, never the decorative image.
    const src=await giftImage(key,cents,null,{cover:true});
    if(version!==artworkVersion) return;
    cover.src=src;
    await cover.decode();
    if(version!==artworkVersion) return;
    seal.style.backgroundImage='url("'+src+'")';
    cover.classList.add('ready');
  }catch{
    if(version===artworkVersion) document.querySelector('.fallback').textContent='Esencia Café · Toca para ver el QR';
  }
}

function side(back){
  card.setAttribute('aria-pressed',String(back));
  card.setAttribute('aria-label',back?'Volver al anverso de la tarjeta':'Girar la tarjeta para ver el QR');
}

export function showQR(value,example){
  clearTimeout(clearTimer);
  const canvas=document.createElement('canvas');
  qr.replaceChildren(canvas);
  qr.hidden=false;
  receipt.hidden=true;
  code.textContent=example?'':value;
  code.hidden=example;
  caption.hidden=!example;
  hint.textContent='Toca para volver a la tarjeta';
  side(true);
  // Preserve all four blank modules around the code. Fit it using the
  // card's CSS dimensions rather than the canvas's backing resolution.
  QRCode.toCanvas(canvas,value,{width:660,margin:4,errorCorrectionLevel:'M'}).then(()=>{
    canvas.removeAttribute('style');
  }).catch(()=>{
    if(!qr.contains(canvas)) return;
    qr.textContent=example?'No se pudo cargar el ejemplo.':'Indícanos el código de abajo.';
  });
  const box=card.getBoundingClientRect();
  if(box.top<0||box.bottom>innerHeight) card.scrollIntoView({block:'center'});
}

export function showReceipt(amount){
  qr.replaceChildren();
  qr.hidden=true;
  receipt.hidden=false;
  document.querySelector('#remaining').textContent=amount;
  code.textContent='';
  code.hidden=true;
  caption.hidden=false;
  hint.textContent='Toca para volver a la tarjeta';
}

export function returnToFront(){
  side(false);
  code.hidden=true;
  code.textContent='';
  hint.textContent='Toca la tarjeta para girarla';
  caption.hidden=false;
  // Retain the artwork only through the first half turn. A fast second
  // tap cancels cleanup so it cannot clear a newly displayed code.
  clearTimer=setTimeout(()=>qr.replaceChildren(),matchMedia('(prefers-reduced-motion: reduce)').matches?0:340);
}

export function removeCard(){
  artworkVersion++;
  clearTimeout(clearTimer);
  side(false);
  qr.replaceChildren();
  code.textContent='';
  document.querySelector('#remaining').textContent='';
  cover.removeAttribute('src');
  cover.classList.remove('ready');
  seal.style.backgroundImage='';
}
