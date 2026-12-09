// Normalize the V2V sequence as a single object in a shared coordinate space.
// Alpha bounds are exclusive and ignore faint fringe pixels.
export function alphaBounds(bytes,width,height,threshold=48) {
 let left=width,top=height,right=0,bottom=0;
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  if(bytes[(y*width+x)*4+3]<threshold)continue;
  left=Math.min(left,x);top=Math.min(top,y);
  right=Math.max(right,x+1);bottom=Math.max(bottom,y+1);
 }
 return right>left&&bottom>top?{left,top,right,bottom}:null;
}
function requireBounds(bytes,width,height,index){
 const b=alphaBounds(bytes,width,height);
 if(!b)throw Error('NPC_SPRITESHEET_V2V_ALIGNMENT_EMPTY_FRAME_'+(index+1));
 return b;
}

function transformRgba(source,width,height,{scale,sx,sy,tx,ty,insetX,insetY,outputWidth,outputHeight}){
 const out=Buffer.alloc(outputWidth*outputHeight*4);
 for(let y=insetY;y<outputHeight-insetY;y++){
  const iy=(y+.5-ty)/scale+sy-.5,y0=Math.floor(iy),fy=iy-y0;
  for(let x=insetX;x<outputWidth-insetX;x++){
   const ix=(x+.5-tx)/scale+sx-.5,x0=Math.floor(ix),fx=ix-x0;
   let a=0,r=0,g=0,b=0;
   for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
    const px=x0+dx,py=y0+dy;
    if(px<0||px>=width||py<0||py>=height)continue;
    const p=(py*width+px)*4,weight=(dx?fx:1-fx)*(dy?fy:1-fy)*source[p+3];
    a+=weight;r+=source[p]*weight;g+=source[p+1]*weight;b+=source[p+2]*weight;
   }
   if(Math.round(a)===0)continue;
   const p=(y*outputWidth+x)*4;
   out[p]=Math.round(r/a);out[p+1]=Math.round(g/a);out[p+2]=Math.round(b/a);out[p+3]=Math.round(a);
  }
 }
 return out;
}

// One fit for the whole direction, never one fit per pose. Keeping
// the source positions within this common envelope preserves travel,
// crouching height, and foot lift instead of grounding every silhouette.
export function fitV2vMotionSequence(frames,width,height,{signal,outputWidth=width,outputHeight=height}={}){
 if(!Array.isArray(frames)||frames.length===0||!Number.isSafeInteger(width)||width<1||
    !Number.isSafeInteger(height)||height<1||![outputWidth,outputHeight].every(n=>Number.isSafeInteger(n)&&n>0&&n<=4096)||frames.some(f=>!Buffer.isBuffer(f)||f.length!==width*height*4))
  throw Error('NPC_SPRITESHEET_V2V_ALIGNMENT_INPUT_INVALID');
 const b={left:width,top:height,right:0,bottom:0};
 for(const [index,frame] of frames.entries()){
  signal?.throwIfAborted();
  const box=requireBounds(frame,width,height,index);
  b.left=Math.min(b.left,box.left);b.top=Math.min(b.top,box.top);
  b.right=Math.max(b.right,box.right);b.bottom=Math.max(b.bottom,box.bottom);
 }
 const center={x:Math.floor(width/2),y:Math.floor(height/2)};
 const offsets={left:b.left-center.x,right:b.right-center.x,top:b.top-center.y,bottom:b.bottom-center.y};
 const insetX=Math.ceil(outputWidth*.05),insetY=Math.ceil(outputHeight*.05);
 const sw=b.right-b.left,sh=b.bottom-b.top;
 const scale=Math.min((outputWidth-2*insetX)/sw,(outputHeight-2*insetY)/sh);
 if(!(scale>0))throw Error('NPC_SPRITESHEET_V2V_ALIGNMENT_INPUT_INVALID');
 // Translate the shared crop from its center-relative source coordinates.
 // A sampling window replaces an intermediate cropped bitmap, so there is only one resampling.
 const transform={scale,sx:center.x+(offsets.left+offsets.right)/2,sy:center.y+offsets.bottom,
  tx:outputWidth/2,ty:outputHeight-insetY,insetX,insetY,outputWidth,outputHeight};
 const fitted=frames.map(frame=>{
  signal?.throwIfAborted();
  return transformRgba(frame,width,height,transform);
 });
 const characterSize={width:sw*scale,height:sh*scale};
 return {frames:fitted,bounds:b,center,offsets,characterSize,scale};
}
