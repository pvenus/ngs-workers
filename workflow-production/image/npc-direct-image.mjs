import {inflateSync} from 'node:zlib';

import {backgroundPngShape} from './background-qhd.mjs';

export const npcDirectFrameLimit=5*1024*1024;

export function npcDirectPngShape(raw){
 const {width,height}=backgroundPngShape(raw);
 if(raw.length>npcDirectFrameLimit||width<64||height<64||width>4096||height>4096||
    width*height>8388608||raw[26]||raw[27]||raw[28])throw Error('NPC_DESIGN_PNG_INVALID');
 return {width,height};
}

// PNG color type 6 can still contain an entirely opaque matte. Read actual
// samples, reconstructing only alpha; PNG filters are channel independent.
export function npcDirectPngAlpha(raw){
 const {width,height}=npcDirectPngShape(raw);
 if(raw[25]===2)return 'opaque';
 const invalid=()=>{throw Error('NPC_DESIGN_PNG_INVALID');};
 const ids=[];let closed=false,ended=false;
 for(let p=8;p+12<=raw.length;){
  const n=raw.readUInt32BE(p),end=p+12+n;
  if(end>raw.length)invalid();
  const kind=raw.toString('ascii',p+4,p+8);
  if(kind==='IDAT'){
   if(closed)invalid();
   ids.push(raw.subarray(p+8,end-4));
  }else if(ids.length)closed=true;
  if(kind==='IEND'){if(n!==0||end!==raw.length)invalid();ended=true;break;}
  p=end;
 }
 if(!ended||!ids.length)invalid();
 const stride=width*4+1,limit=stride*height;
 let scan;
 try{scan=inflateSync(Buffer.concat(ids),{maxOutputLength:limit});}catch{invalid();}
 if(scan.length!==limit)invalid();
 let above=new Uint8Array(width),row=new Uint8Array(width),clear=false,visible=false;
 for(let y=0;y<height;y++){
  const off=y*stride,filter=scan[off];
  if(filter>4)invalid();
  for(let x=0;x<width;x++){
   const left=x?row[x-1]:0,up=above[x],diag=x?above[x-1]:0;
   let add=0;
   if(filter===1)add=left;
   else if(filter===2)add=up;
   else if(filter===3)add=(left+up)>>1;
   else if(filter===4){
    const p=left+up-diag,a=Math.abs(p-left),b=Math.abs(p-up),c=Math.abs(p-diag);
    add=a<=b&&a<=c?left:b<=c?up:diag;
   }
   const alpha=row[x]=(scan[off+4+x*4]+add)&255;
   clear||=alpha===0;visible||=alpha>0;
  }
  [above,row]=[row,above];
 }
 return !visible?'empty':clear?'transparent':'opaque';
}
