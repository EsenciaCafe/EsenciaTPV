import QRCode from 'qrcode';
import { giftStyles, menuStyles, legacyGiftStyles } from './giftDesign.js';

const backgrounds = new Map();
const imageSource = value => value.startsWith('/9j/') ? 'data:image/jpeg;base64,'+value : value;
export async function giftImage(style, cents, code, {cover=false}={}) {
  const {plates,paintGift} = await import('./giftPainter.js');
  if (!backgrounds.has(style)) {
    const art = new Image();
    art.src = imageSource(plates[style]);
    art.onerror = () => backgrounds.delete(style);
    backgrounds.set(style,art);
  }
  const image = backgrounds.get(style);
  await image.decode();
  const menu = Object.hasOwn(menuStyles,style);
  const canvas = Object.assign(document.createElement('canvas'),{width:image.naturalWidth,height:image.naturalHeight});
  const ctx=canvas.getContext('2d');
  ctx.drawImage(image,0,0);
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
  paintGift(pixels.data,style,cents,code && !menu ? QRCode.create(code,{errorCorrectionLevel:'M'}).modules : null);
  ctx.putImageData(pixels,0,0);
  if (!menu && !code && !cover) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(88,347,232,196);
    ctx.fillStyle = '#38291d';
    ctx.textAlign='center';
    ctx.font='74px Georgia, serif';
    ctx.fillText('✳',204,448);
    ctx.font='bold 22px Arial, sans-serif';
    ctx.fillText('MUESTRA',204,502);
  }
  return canvas.toDataURL('image/jpeg',.95);
}

export function mountDesigns(parent,{style, cents, code, onChange}) {
  const picture = document.createElement('img');
  picture.className='gift-front';
  picture.width=1024;
  const printQR = document.createElement('canvas');
  printQR.className='gift-print-qr';
  if (code) QRCode.toCanvas(printQR,code,{width:360,margin:4,errorCorrectionLevel:'M'});
  const picker = document.createElement('div');
  picker.className='gift-choices';
  picker.setAttribute('role','group');
  picker.setAttribute('aria-label','Diseño de la tarjeta');
  const buttons = new Map();
  let revision=0;
  async function select(key) {
    const current = ++revision;
    for(const [id,button] of buttons) button.setAttribute('aria-pressed',String(key===id));
    picture.alt = 'Tarjeta Esencia · ' + giftStyles[key].name;
    picture.height=Object.hasOwn(menuStyles,key)?646:640;
    picture.classList.toggle('is-menu',Object.hasOwn(menuStyles,key));
    picture.removeAttribute('src');
    onChange(key, null);
    try {
      const src=await giftImage(key,cents,code);
      if (current!==revision) return;
      picture.src=src;
      onChange(key,src);
    } catch {
      if (current!==revision) return;
      picture.removeAttribute('src');
      picture.alt='No se pudo cargar el diseño. Vuelve a seleccionarlo.';
    }
  }
  const choices = Object.hasOwn(legacyGiftStyles,style)
    ? {...menuStyles, [style]:legacyGiftStyles[style]} : menuStyles;
  for(const [id,info] of Object.entries(choices)){
    const choice = document.createElement('button');
    choice.type='button';
    const original=Object.hasOwn(legacyGiftStyles,id);
    if(original) choice.className='gift-original';
    choice.innerHTML='<span aria-hidden="true"></span>'+(original?'Original · ':'')+info.name;
    choice.onclick=()=>select(id);
    buttons.set(id,choice);
    picker.append(choice);
  }
  parent.append(picture,picker);
  void import('./giftPainter.js').then(({plates})=>{
    for (const [id,button] of buttons) button.firstChild.style.backgroundImage='url("'+imageSource(plates[id])+'")';
  }).catch(()=>{});
  void select(style);
  return { picture, printQR, picker, select };
}
