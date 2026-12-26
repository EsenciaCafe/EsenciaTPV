async page => {
  await page.goto('http://127.0.0.1:4177/gift-client/index.html');
  const download = page.waitForEvent('download');
  const metrics = await page.evaluate(async () => {
    const canvas = (w,h) => Object.assign(document.createElement('canvas'),{width:w,height:h});
    const image = async src => { const i = new Image(); i.src=src; await i.decode(); return i; };
    for (const [family,file] of [['Esencia','EsenciaDisplay-Regular'],['Sans','EsenciaSans-Bold']]) {
      const f=await new FontFace(family,'url(/fonts/'+file+'.ttf)').load();
      document.fonts.add(f);
    }
    const mark=await image('/brand/esencia-logo-transparent.png');
    const layer=canvas(mark.width,mark.height), l=layer.getContext('2d',{willReadFrequently:true});
    l.drawImage(mark,0,0);
    const alpha=l.getImageData(0,0,mark.width,mark.height).data;
    let left=mark.width,top=mark.height,right=0,bottom=0;
    for(let i=3;i<alpha.length;i+=4) if(alpha[i]>90){
      const x=(i>>2)%mark.width,y=Math.floor((i>>2)/mark.width);
      left=Math.min(x,left);right=Math.max(x,right);top=Math.min(y,top);bottom=Math.max(y,bottom);
    }
    // Print plates drawn from paths at double resolution. All four use the café's
    // own lettering, a small palette and the same strip for the amount and QR.
    const plates={};
    const palette={
      isla:['#fff1c9','#123db5','#ff601d','#ffcb47'],
      cafe:['#ffbd70','#431f18','#f04b20','#ffefc3'],
      fiesta:['#ffbccb','#ae102c','#f63632','#fff3c9'],
      jardin:['#ffedab','#084839','#ff610f','#fff9de']
    };
    for(const [key,[paper,ink,accent,light]] of Object.entries(palette)){
      const large=canvas(2048,1280), p=large.getContext('2d');
      p.scale(2,2);
      p.lineJoin=p.lineCap='round';
      const tau=Math.PI*2;
      const at=(x,y,r,s,fn)=>{p.save();p.translate(x,y);p.rotate(r);p.scale(s,s);fn();p.restore();};
      const shape=(d,fill,color,w=6)=>{
        const path=typeof d==='string'?new Path2D(d):d;
        if(fill){p.fillStyle=fill;p.fill(path);}
        if(color){p.lineWidth=w;p.strokeStyle=color;p.stroke(path);}
      };
      const line=(d,color=ink,w=6)=>shape(d,null,color,w);
      const oval=(x,y,rx,ry,fill,color,w)=>{
        const d=new Path2D();d.ellipse(x,y,rx,ry,0,0,tau);shape(d,fill,color,w);
      };
      const twinkle=(x,y,s,color=ink,r=0)=>at(x,y,r,s,()=>{
        shape('M0 -46 Q6 -5 36 0 Q5 6 0 46 Q-6 5 -36 0 Q-6 -6 0 -46',color);
      });
      const face=(x,y,s,r=0,color=ink)=>at(x,y,r,s,()=>{
        for(const x of [-35,35]) oval(x,-17,9,24,color);
        line('M-65 19 C-47 73 37 78 66 12 M-73 24 Q-67 13 -54 14 M54 10 Q68 8 75 18',color,7);
      });
      const check=(y,size,color)=>{
        for(let i=0;i<30;i++) for(let j=0;j<2;j++) if((i+j)%2===0){
          p.fillStyle=color;p.fillRect(i*size-5,y+j*size,size+.4,size+.4);
        }
      };
      p.fillStyle=paper;p.fillRect(0,0,1024,640);
      if(key==='isla'){
        // A scalloped sun, a lateen sail and the Atlantic.
        at(731,272,-.13,1,()=>{
          const rays=new Path2D();
          for(let i=0;i<22;i++){
            const t=tau*i/22;
            const pt=(a,r)=>[Math.cos(t+a*tau/22)*r,Math.sin(t+a*tau/22)*r];
            if(!i) rays.moveTo(...pt(0,171));
            rays.bezierCurveTo(...pt(.07,198),...pt(.32,265),...pt(.50,255));
            rays.bezierCurveTo(...pt(.72,252),...pt(.58,203),...pt(1,171));
          }
          shape(rays,accent);
          oval(0,0,160,160,light);
          face(-5,-6,1.42,.03,'#292747');
          for(const x of [-118,109]) oval(x,12,19,10,accent);
        });
        const bird='M0 0 Q31 -1 43 23 Q54 -7 94 -12 Q53 13 47 43 Q28 15 0 0';
        at(380,114,-.14,1.18,()=>shape(bird,ink));
        at(452,43,.13,.69,()=>shape(bird,ink));
        at(933,77,.08,.71,()=>shape(bird,ink));
        shape('M377 422 Q422 424 501 395 L602 391 637 406 692 408 756 392 817 392 894 366 1024 350 V640 H365 Z',ink);
        for(let i=0;i<11;i++){
          let d='M340 '+(404+i*26);
          for(let j=0;j<8;j++){
            const y=404+i*26;
            d+=' q22 '+(i%2?'-21':'-14')+' 50 0 t50 0';
          }
          line(d,paper,8);
        }
        shape('M342 370 Q385 452 408 640 H315 V369 Z',paper);
        at(812,529,-.11,.79,()=>{
          shape('M-117 0 H106 L66 42 H-66 Z',paper,ink,8);
          shape('M-97 -10 L4 -194 V-10 Z',paper,ink,6);
          shape('M19 -10 V-148 L91 -10 Z',accent,ink,6);
          shape('M6 -207 V-172 L-60 -193 Z',ink);
        });
        twinkle(448,289,.68);twinkle(499,237,.32);
      }
      if(key==='cafe'){
        check(-4,39,ink);check(566,39,ink); p.fillStyle=paper;p.fillRect(0,0,377,640);
        at(694,346,-.14,.91,()=>{
          oval(12,172,297,43,ink);
          shape('M-298 104 C-234 245 185 260 296 104 Z',light,ink,10);
          oval(0,105,297,53,light,ink,10);
          oval(3,104,219,32,ink);
          shape('M154 -101 C358 -175 336 71 146 40 L155 2 C262 17 278 -92 154 -56 Z',accent,ink,11);
          shape('M-207 -148 L166 -148 C180 11 124 120 18 123 H-42 Q-197 126 -207 -148Z',accent,ink,12);
          oval(-20,-147,187,52,light,ink,11);
          oval(-21,-142,163,32,ink);
          face(-34,-8,1.02,.08,light);
          for(const x of [-82,-23,36]) at(x,-150,0,1,()=>shape('M0 0 C-46 -61 37 -81 6 -139 C70 -83 -16 -46 0 0',light));
        });
        twinkle(471,161,.88);twinkle(420,211,.4);twinkle(904,143,.52);
        twinkle(954,117,.29);
      }
      if(key==='fiesta'){
        at(715,355,.06,1,()=>{
          oval(0,200,286,49,ink);
          oval(0,177,294,57,light,ink,10);
          for(let i=0;i<4;i++) at(i%2?-6:5,105-i*58,0,1,()=>{
            shape('M-198 -2 C-228 98 225 95 200 -2Z',accent,ink,9);
            oval(0,-2,200,50,light,ink,9);
          });
          shape('M-201 -72 Q-172 -144 0 -133 Q184 -131 205 -72 Q213 -59 203 -50 C200 53 131 -16 140 -47 Q95 -13 44 -26 C59 71 -16 71 -9 -21 Q-76 -16 -101 -44 C-105 91 -178 36 -162 -54 Q-193 -50 -201 -72Z',light,ink,9);
          oval(115,-127,42,40,accent,ink,7);
          line('M118 -150 Q98 -194 158 -221',ink,8);
          oval(100,-139,7,9,light);
          shape('M-55 -78 V-200 H-8 V-78 Q-31 -66 -55 -78Z',paper,ink,7);
          line('M-51 -94 L-12 -121 M-51 -132 L-12 -159 M-51 -170 L-14 -196',ink,11);
          shape('M-32 -207 C-79 -215 -53 -258 -20 -304 C-31 -268 32 -221 -32 -207',accent,ink,7);
          oval(-32,-231,11,17,light);
        });
        twinkle(440,197,.8);twinkle(951,233,.55);twinkle(817,64,.55);
        twinkle(594,63,.38);twinkle(414,405,.67);twinkle(964,463,.65);
        for(const [x,y,r] of [[443,51,.74],[534,122,-.62],[931,116,.36],[760,163,-.26],[970,348,-.38],[383,304,-.59],[448,595,.45],[846,61,-.3]]){
          at(x,y,r,1,()=>{p.fillStyle=accent;p.fillRect(-10,-19,20,38);});
        }
        line('M871 0 Q844 103 916 66 Q943 24 906 37 Q874 74 992 117 M374 141 Q426 151 462 99 Q464 68 436 91 Q412 152 532 208',ink,7);
      }
      if(key==='jardin'){
        const leaf=(x,y,r,s)=>at(x,y,r,s,()=>{
          shape('M0 0 Q69 -145 243 -7 Q129 93 0 0',ink);
          line('M4 0 Q99 -20 202 -10',paper,4);
        });
        const flower=(x,y,s)=>at(x,y,-.33,s,()=>{
          for(let i=0;i<5;i++) at(0,0,i*tau/5,1,()=>oval(0,-45,35,51,light,ink,6));
          oval(0,0,28,28,accent,ink,6);
        });
        leaf(662,193,-2.36,1.3);leaf(654,201,-1.34,.99);
        leaf(650,183,-.51,1.54);leaf(785,388,-.73,1.5);
        leaf(751,395,.18,1.5);leaf(534,481,1.08,1.23);
        leaf(511,478,-2.07,.91);leaf(545,466,2.1,1.33);
        oval(596,337,183,187,accent);
        oval(839,509,156,163,accent,ink,7);
        face(588,344,1.03,-.33);
        for (const [x,y] of [[546,217],[519,246],[556,258],[573,236],[524,215],[825,409],[853,393],[823,453],[788,433],[880,427]]) oval(x,y,5,10,ink);
        flower(864,214,.98);flower(669,527,.74);flower(426,175,.53);
        twinkle(777,320,.31);twinkle(539,73,.52);twinkle(931,549,.62,light);
      }
      // A ribbon fills the space used by the QR on offline copies.
      at(204,433,-.19,.76,()=>{
        line('M-146 53 C-115 79 -36 66 0 0 C32 82 92 87 132 64 M0 0 C-138 -129 -155 42 0 0 C118 -120 142 30 0 0 M-19 -6 Q-9 -21 3 -8 L15 4 Q3 18 -16 6Z',ink,11);
      });
      const block=canvas(mark.width,mark.height), b=block.getContext('2d');
      b.drawImage(mark,0,0); b.globalCompositeOperation='source-in';b.fillStyle=ink;b.fillRect(0,0,mark.width,mark.height);
      const h=291*(bottom-top)/(right-left);
      p.imageSmoothingQuality='high';
      p.drawImage(block,left,top,right-left+1,bottom-top+1,58,98-h/2,291,h);
      p.fillStyle=ink;p.textAlign='center';p.font='21px Sans';p.letterSpacing='4px';
      p.fillText('TARJETA REGALO',206,199);
      p.font='15px Sans';p.letterSpacing='2.5px';
      p.fillText('LAS GALLETAS  ·  TENERIFE',205,609);
      const plate=canvas(1024,640), out=plate.getContext('2d');
      out.drawImage(large,0,0,1024,640);
      // Fixed seed, so repeat builds keep the same fine grain.
      const surface=out.getImageData(0,0,1024,640);
      let seed=105;
      const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
      for(let i=0;i<surface.data.length;i+=4){
        const grain=(random()-.5)*13+(random()>.997?37:0);
        for(let j=0;j<3;j++) surface.data[i+j]+=grain;
      }
      out.putImageData(surface,0,0);
      plates[key]=plate.toDataURL('image/jpeg',.89).split(',')[1];
    }
    const type=canvas(150,145), ctx=type.getContext('2d',{willReadFrequently:true});
    ctx.font='112px Esencia';
    const glyphs={};
    for (const char of '0123456789€, .') {
      const w=Math.ceil(ctx.measureText(char).width)+6;
      ctx.clearRect(0,0,150,145);ctx.fillText(char,3,111);
      const d=ctx.getImageData(0,0,w,145).data;
      let n=0,v=-1,encoded='';
      for (let i=3;i<d.length;i+=4) {
        const a=d[i];
        if (a!==v||n===255){if(n)encoded+=String.fromCharCode(n,v);v=a;n=0;}
        n++;
      }
      glyphs[char]=[w,btoa(encoded+String.fromCharCode(n,v))];
    }
    const file = new Blob(['// Self-contained Esencia artwork and amount glyphs for browser and mail rendering.\nexport const plates = ',JSON.stringify(plates),';\nexport const glyphs = ',JSON.stringify(glyphs),';\n'],{type:'text/javascript'});
    const a = document.createElement('a');a.href=URL.createObjectURL(file);a.download='giftArtwork.js';document.body.append(a);a.click();
    return {size:file.size,mark:[left,top,right,bottom]};
  });
  await (await download).saveAs('src/giftArtwork.js');
  return metrics;
}
