import {scanRgbaAlpha} from './png-alpha-scan.mjs';

import {backgroundPngShape} from './background-qhd.mjs';

export const npcDirectFrameLimit=5*1024*1024;

export const npcDirectPropReferenceLimit=8*1024*1024;

export function npcDirectPngShape(raw,byteLimit=npcDirectFrameLimit){
 const {width,height}=backgroundPngShape(raw);
 if(raw.length>byteLimit||width<64||height<64||width>4096||height>4096||
    width*height>8388608||raw[26]||raw[27]||raw[28])throw Error('NPC_DESIGN_PNG_INVALID');
 return {width,height};
}

// PNG color type 6 can still contain an entirely opaque matte. Read actual
// samples, reconstructing only alpha; PNG filters are channel independent.
export function npcDirectPngAlpha(raw){
 const {width,height}=npcDirectPngShape(raw);
 if(raw[25]===2)return 'opaque';
 const invalid=()=>{throw Error('NPC_DESIGN_PNG_INVALID');};
 let clear=false,visible=false;
 scanRgbaAlpha(raw,width,height,alpha=>{
  clear||=alpha===0;visible||=alpha>0;
 },invalid);
 return !visible?'empty':clear?'transparent':'opaque';
}
