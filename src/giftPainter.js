import { plates, glyphs } from './giftArtwork.js';
import { giftStyles } from './giftDesign.js';

// The same print layout is used for email, the till and the customer's saved image.
export { plates };
const width = 1024;
const masks = new Map();
function glyph(ch) {
  if (!masks.has(ch)) {
    const [w,encoded] = glyphs[ch];
    const data = new Uint8Array(w*145), runs = atob(encoded);
    let offset = 0;
    for(let i=0;i<runs.length;i+=2) {
      const end = offset + runs.charCodeAt(i);
      data.fill(runs.charCodeAt(i+1),offset,end);
      offset = end;
    }
    masks.set(ch,{w,data});
  }
  return masks.get(ch);
}

export function paintGift(data, design, cents, modules) {
  const ink = giftStyles[design].ink.match(/[0-9a-f]{2}/gi).map(s=>parseInt(s,16));
  const value = (cents/100).toFixed(cents % 100 ? 2 : 0).replace('.',',') + ' €';
  const letters = Array.from(value,glyph);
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
  // Four clear modules on all sides. Never create a usable QR for a preview.
  const side = 248, left = 80, top = 327;
  const step = modules ? Math.floor(side/(modules.size+8)) : 0;
  const inset = modules ? Math.floor((side-step*modules.size)/2) : 0;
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
