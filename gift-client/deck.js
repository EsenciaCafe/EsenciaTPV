import {giftImage} from '../src/giftPreview.js';
import {giftStyles,validGiftStyle} from '../src/giftDesign.js';

const keys=Object.keys(giftStyles);
const cycle=i=>(i+keys.length)%keys.length;

export function createDeck({cents,design,onSelect,onOpen}) {
  const deck=document.querySelector('#deck');
  const label=document.querySelector('#style');
  const dots=document.querySelector('#dots');
  let selected=validGiftStyle(design)?keys.indexOf(design):0;
  let drag, ignoreClick=false;
  const covers=keys.map((key,i)=>{
    const cover=new Image(1024,640);
    cover.alt='';
    cover.draggable=false;
    cover.className='cover';
    cover.dataset.style=key;
    deck.append(cover);
    const dot=document.createElement('button');
    dot.setAttribute('aria-label',giftStyles[key].name);
    dot.onclick=()=>select(i);
    dots.append(dot);
    return {cover,dot};
  });

  function select(index){
    selected=cycle(index);
    const key=keys[selected];
    document.body.dataset.theme=key;
    label.textContent=giftStyles[key].name;
    covers.forEach(({cover,dot},i)=>{
      const slot=cycle(i-selected);
      cover.dataset.slot=slot;
      dot.setAttribute('aria-pressed',String(!slot));
      cover.alt=slot?'':'Tarjeta regalo de Esencia · '+giftStyles[key].name;
    });
    onSelect(key);
  }

  // Give the card in front priority on mobile. If another plate fails, the
  // payment button and the fallback code stay independent from the artwork.
  async function load(){
    for(let i=0;i<keys.length;i++){
      const index=cycle(initial+i);
      const {cover}=covers[index];
      try{
        cover.src=await giftImage(keys[index],cents,null,{cover:true});
        await cover.decode();
        cover.classList.add('ready');
      }catch{
        cover.removeAttribute('src');
        cover.alt='No se pudo cargar el diseño.';
      }
    }
  }
  const initial=selected;
  select(initial);
  void load();
  const move=step=>select(selected+step);
  document.querySelector('#prev').onclick=()=>move(-1);
  document.querySelector('#next').onclick=()=>move(1);
  deck.onkeydown=event=>{
    if(event.key==='ArrowRight'||event.key==='ArrowLeft'){
      event.preventDefault();
      move(event.key==='ArrowRight'?1:-1);
    }
  };
  deck.onpointerdown=e=>{
    if(!e.isPrimary || e.button!==0) return;
    ignoreClick=false;
    drag={x:e.clientX,y:e.clientY,id:e.pointerId};
    deck.setPointerCapture(e.pointerId);
  };
  deck.onpointermove=e=>{
    if(!drag||drag.id!==e.pointerId) return;
    const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
    if(Math.abs(dx)>9 && Math.abs(dx)>Math.abs(dy)){
      ignoreClick=true;
      deck.style.setProperty('--drag',Math.max(-55,Math.min(55,dx*.48))+'px');
    }
  };
  const end=e=>{
    if(!drag||drag.id!==e.pointerId) return;
    const dx=e.clientX-drag.x;
    if(e.type==='pointerup' && Math.abs(dx)>36 && Math.abs(dx)>Math.abs(e.clientY-drag.y)){
      ignoreClick=true;
      move(dx>0?-1:1);
    }
    drag=null;
    deck.style.removeProperty('--drag');
  };
  deck.onpointerup=deck.onpointercancel=deck.onlostpointercapture=end;
  deck.onclick=e=>{if(!ignoreClick || !e.detail) onOpen(); ignoreClick=false;};
}
