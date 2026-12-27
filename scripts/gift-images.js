// The mail function needs self-contained JPEGs. In web builds, give each one
// a cacheable URL so opening a gift only downloads that particular design.
import { plates, glyphs } from '../src/giftArtwork.js';
import { menuPlates, menuGlyphs } from '../src/giftCollection.js';

export function giftImages() {
  return {
    name: 'gift-images',
    apply: 'build',
    load(id) {
      const menu=id.endsWith('/src/giftCollection.js');
      if (!menu && !id.endsWith('/src/giftArtwork.js')) return;
      const urls=Object.entries(menu ? menuPlates : plates).map(([key,data])=>{
        const ref=this.emitFile({type:'asset',name:'gift-'+key+'.jpg',source:Buffer.from(data,'base64')});
        return JSON.stringify(key)+':import.meta.ROLLUP_FILE_URL_'+ref;
      });
      return 'export const '+(menu?'menuPlates':'plates')+'={'+urls.join(',')+'};\n'+
        'export const '+(menu?'menuGlyphs':'glyphs')+'='+JSON.stringify(menu?menuGlyphs:glyphs)+';';
    }
  };
}
