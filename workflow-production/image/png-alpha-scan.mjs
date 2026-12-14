import {inflateSync} from 'node:zlib';

// Decode only 8-bit, non-interlaced RGBA alpha samples. Callers validate the PNG header and dimensions.
export function scanRgbaAlpha(raw,width,height,visit,invalid){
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
 let above=new Uint8Array(width),row=new Uint8Array(width);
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
   visit(alpha,x,y);
  }
  [above,row]=[row,above];
 }
}
