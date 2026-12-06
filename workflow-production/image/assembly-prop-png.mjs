import {crc32,inflateSync} from 'node:zlib';

export const assemblyPngMax=16*1024*1024;
const signature=Buffer.from('89504e470d0a1a0a','hex');
export const assemblyCanvas=(w,h)=>Number.isInteger(w)&&Number.isInteger(h)&&w>=320&&h>=320&&w<=4096&&h<=4096&&w*h<=8388608;
const invalid=()=>Error('PROP_ASSEMBLY_PNG_INVALID');
function paeth(a,b,c){
 const p=a+b-c, pa=Math.abs(p-a), pb=Math.abs(p-b), pc=Math.abs(p-c);
 return pa<=pb&&pa<=pc?a:pb<=pc?b:c;
}

// Validate the real pixels without resizing, drawing separators or synthesizing transparency.
export function inspectAssemblyPng(raw,{role='reference',alignedElevations=false}={}){
 if(!Buffer.isBuffer(raw)||raw.length<57||raw.length>assemblyPngMax||!raw.subarray(0,8).equals(signature)||
    raw.readUInt32BE(8)!==13||raw.toString('ascii',12,16)!=='IHDR')throw invalid();
 const width=raw.readUInt32BE(16),height=raw.readUInt32BE(20),color=raw[25];
 if(!assemblyCanvas(width,height)||raw[24]!==8||![2,6].includes(color)||raw[26]||raw[27]||raw[28])throw invalid();
 if(role!=='reference'&&color!==6)throw Error('PROP_ASSEMBLY_TRUE_ALPHA_REQUIRED');
 if(role==='sprite-sheet'&&width%2)throw Error('PROP_ASSEMBLY_SHEET_REQUIRES_EQUAL_COLUMNS');
 const parts=[];
 let at=8,ended=false;
 while(at+12<=raw.length){
  const n=raw.readUInt32BE(at),end=at+12+n;
  if(end>raw.length||crc32(raw.subarray(at+4,end-4))!==raw.readUInt32BE(end-4))throw invalid();
  const kind=raw.toString('ascii',at+4,at+8);
  if(kind==='IHDR'&&at!==8)throw invalid();
  if(kind==='IDAT')parts.push(raw.subarray(at+8,end-4));
  if(kind==='IEND'){ended=!n&&end===raw.length;break;}
  if(['acTL','fcTL','fdAT'].includes(kind))throw invalid();
  at=end;
 }
 if(!ended||!parts.length)throw invalid();
 const channels=color===6?4:3, stride=1+width*channels,maxOutputLength=stride*height;
 let pixels;
 try{pixels=inflateSync(Buffer.concat(parts),{maxOutputLength});}catch{throw invalid();}
 if(pixels.length!==maxOutputLength)throw invalid();
 let clear=0,left=0,right=0,gutterClear=true;
 const half=width/2, yMin=[height,height],yMax=[-1,-1];
 // Filtering decodes byte channels independently. Reconstruction of alpha
 // needs no modification of the reference or the first 3 byte channels.
 let previous=new Uint8Array(width),row=new Uint8Array(width);
 for(let y=0;y<height;y++){
  const offset=y*stride,filter=pixels[offset];
  if(filter>4)throw invalid();
  if(role==='reference')continue;
  for(let x=0;x<width;x++){
   const a=x?row[x-1]:0,b=previous[x],c=x?previous[x-1]:0;
   const prediction=filter===0?0:filter===1?a:filter===2?b:filter===3?(a+b)>>1:paeth(a,b,c);
   const alpha=row[x]=(pixels[offset+4+x*4]+prediction)&255;
   if(!alpha)clear++;
   if(alpha>=128){
    const cell=x<half?0:1;if(cell===0)left++;else right++;
    if(alignedElevations&&role==='sprite-sheet'){yMin[cell]=Math.min(yMin[cell],y);yMax[cell]=Math.max(yMax[cell],y);}
   }
   if(role==='sprite-sheet'&&x>=half-4&&x<half+4&&alpha!==0)gutterClear=false;
  }
  [row,previous]=[previous,row];
 }
 const coverage=Math.max(128,Math.floor(width*height*.0015));
 if(role!=='reference'&&(!clear||left+right<coverage))throw Error('PROP_ASSEMBLY_TRUE_ALPHA_REQUIRED');
 if(role==='sprite-sheet'&&(!gutterClear||Math.min(left,right)<coverage))
  throw Error(!gutterClear?'PROP_ASSEMBLY_SHEET_CENTER_NOT_CLEAR':'PROP_ASSEMBLY_SHEET_EMPTY_CELL');
 if(role==='sprite-sheet'&&alignedElevations){
  const span=Math.max(yMax[0]-yMin[0]+1,yMax[1]-yMin[1]+1);
  const tolerance=Math.max(6,Math.round(span*.075));
  if(Math.abs(yMin[0]-yMin[1])>tolerance||Math.abs(yMax[0]-yMax[1])>tolerance)
   throw Error('PROP_ASSEMBLY_ELEVATIONS_NOT_ALIGNED');
 }
 return {width,height,...(role==='reference'?{}:{alpha:'transparency'})};
}
