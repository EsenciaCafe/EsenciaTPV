import { plates as legacyPlates, glyphs } from './giftArtwork.js';
import { menuPlates, menuGlyphs } from './giftCollection.js';
import { giftStyles } from './giftDesign.js';

// Shared by the browser and the email function, including the amount typography.
export const plates = { ...legacyPlates, ...menuPlates };
const width = 1024;
const masks = new Map();
function glyph(ch, menu=false) {
  const key = menu ? 'menu'+ch : ch;
  if (!masks.has(key)) {
    const [w,advance,encoded] = menu ? menuGlyphs[ch] : [glyphs[ch][0],0,glyphs[ch][1]];
    const data = new Uint8Array(w*(menu?130:145)), runs = atob(encoded);
    let offset = 0;
    for(let i=0;i<runs.length;i+=2) {
      const end = offset + runs.charCodeAt(i);
      data.fill(runs.charCodeAt(i+1),offset,end);
      offset = end;
    }
    masks.set(key,{w,advance,data});
  }
  return masks.get(key);
}

// Foil stops match the diagonal reflection on the wordmark and decorative chip.
const gold = [[0,174,122,66],[.19,228,190,132],[.36,255,245,213],
  [.56,204,165,104],[.78,247,216,164],[1,184,133,78]];
function foil(t) {
  let i=1;
  while (i<gold.length-1 && t>gold[i][0]) i++;
  const a=gold[i-1], b=gold[i], f=(t-a[0])/(b[0]-a[0]);
  return [1,2,3].map(k=>a[k]+(b[k]-a[k])*f);
}

function paintMenu(data, value, ink, metallic) {
  // 100px Jakarta masks, 9.2% of the card width. Fit long fractional amounts.
  const scale=Math.min(9.2,58/value.length)*width/10000;
  const left=width*.061, top=Math.round(646-width*.0535-122.5*scale);
  const letters=Array.from(value,ch=>glyph(ch,true));
  const advances=letters.map((g,i)=>(g.advance-4.4+(value[i]===' '?6.5:0))*scale);
  const length=advances.reduce((a,b)=>a+b,0);
  let x=left;
  letters.forEach(({w,data:mask},i)=>{
    for(let dy=0;dy<130*scale;dy++) for(let dx=0;dx<w*scale;dx++) {
      const a=mask[Math.floor(dy/scale)*w+Math.floor(dx/scale)]/255;
      if (!a) continue;
      const pos=((top+dy)*width+Math.round(x)+dx)*4;
      const color=metallic ? foil((x-left+dx+.488*dy)/(length+.488*130*scale)) : ink;
      for (let k=0;k<3;k++) data[pos+k]=Math.round(data[pos+k]*(1-a)+color[k]*a);
    }
    x+=advances[i];
  });
}

export function paintGift(data, design, cents, modules) {
  const ink = giftStyles[design].ink.match(/[0-9a-f]{2}/gi).map(s=>parseInt(s,16));
  const value = (cents/100).toFixed(cents % 100 ? 2 : 0).replace('.',',') + ' €';
  if (Object.hasOwn(menuPlates,design)) return paintMenu(data,value,ink,design==='negra'||design==='cumple');
  const letters = Array.from(value,ch=>glyph(ch));
  const length = letters.reduce((sum,g) => sum + g.w - 6, 0) + 6;
  const scale = Math.min(.9,322/length);
  let x = 204-length*scale/2;
  for (const letter of letters) {
    for (let dy=0;dy<145*scale;dy++) for(let dx=0;dx<letter.w*scale;dx++) {
      const a = letter.data[Math.floor(dy/scale)*letter.w+Math.floor(dx/scale)]/255;
      if (!a) continue;
      const i = ((Math.round(262-76*scale)+dy)*width + Math.round(x)+dx)*4;
      for (let k=0;k<3;k++) data[i+k] = Math.round(data[i+k]*(1-a)+ink[k]*a);
    }
    x += (letter.w-6)*scale;
  }
  // The cover keeps its bow. Only a redeemable offline copy needs a QR.
  if (!modules) return;
  const side = 276, left = 66, top = 315;
  const step = Math.floor(side/(modules.size+8));
  const inset = Math.floor((side-step*modules.size)/2);
  for(let y=0;y<side;y++) for(let x=0;x<side;x++) {
    const cornerX = Math.max(0,20-x,x-side+21), cornerY = Math.max(0,20-y,y-side+21);
    if (cornerX**2+cornerY**2 > 400) continue;
    const i=((top+y)*width+left+x)*4;
    const col = Math.floor((x-inset)/step), row = Math.floor((y-inset)/step);
    const black = modules && col>=0 && col<modules.size && row>=0 && row<modules.size && modules.data[row*modules.size+col];
    const tone = black ? 18 : 255;
    data[i]=data[i+1]=data[i+2]=tone;
  }
}
