import {backgroundPngShape} from './background-qhd.mjs';

export const npcDirectFrameLimit=5*1024*1024;

export function npcDirectPngShape(raw){
 const {width,height}=backgroundPngShape(raw);
 if(raw.length>npcDirectFrameLimit||width<64||height<64||width>4096||height>4096||
    width*height>8388608||raw[26]||raw[27]||raw[28])throw Error('NPC_DESIGN_PNG_INVALID');
 return {width,height};
}
