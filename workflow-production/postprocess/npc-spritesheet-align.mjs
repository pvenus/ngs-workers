// Match a generated frame to the corresponding motion plate cell without
// stretching its pose or changing the frame order. Alpha bounds are exclusive.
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

// Stage 1: work on the source pose before ImageGen. Persist achieved cell-relative
// margins, not the nominal 5% rule: wide, narrow and off-center poses vary.
export function prepareMotionReferenceFrame(source,width,height,index){
 const b=requireBounds(source,width,height,index);
 const sw=b.right-b.left, sh=b.bottom-b.top;
 const sx=(b.left+b.right)/2, sy=(b.top+b.bottom)/2;
 const scale=Math.min(1,width/(1.10*sw));
 const reserve=sw*scale*.55;
 const tx=Math.max(reserve,Math.min(width-reserve,sx));
 const ty=b.bottom-sh*scale/2;
 const frame=transformRgba(source,width,height,{scale,sx,sy,tx,ty});
 const out=requireBounds(frame,width,height,index);
 return {frame,margins:{
  left:out.left/width,right:(width-out.right)/width,foot:out.bottom/height,
 }};
}

// Stage 3: apply the recorded proportions to the corresponding generated pose.
// Resize uniformly; reject an impossible fit instead of distorting or cropping.
export function matchRecordedMargins(source,margins,width,height,index){
 const b=requireBounds(source,width,height,index);
 const {left,right,foot}=margins??{};
 if(![left,right,foot].every(Number.isFinite)||left<0||right<0||left+right>=1||foot<=0||foot>1)
  throw Error('NPC_SPRITESHEET_V2V_MARGIN_INVALID_'+(index+1));
 const sw=b.right-b.left, sh=b.bottom-b.top;
 const scale=(1-left-right)*width/sw;
 if(sh*scale>foot*height+1e-8)throw Error('NPC_SPRITESHEET_V2V_MARGIN_FRAME_OVERFLOW_'+(index+1));
 return transformRgba(source,width,height,{
  scale,sx:(b.left+b.right)/2,sy:(b.top+b.bottom)/2,
  tx:(left+1-right)*width/2,ty:foot*height-sh*scale/2,
 });
}

function transformRgba(source,width,height,{scale,sx,sy,tx,ty}){
 if(scale===1&&sx===tx&&sy===ty)return source;
 const out=Buffer.alloc(source.length);
 for(let y=0;y<height;y++){
  const iy=(y+.5-ty)/scale+sy-.5,y0=Math.floor(iy),fy=iy-y0;
  for(let x=0;x<width;x++){
   const ix=(x+.5-tx)/scale+sx-.5,x0=Math.floor(ix),fx=ix-x0;
   let a=0,r=0,g=0,b=0;
   for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++){
    const px=x0+dx,py=y0+dy;
    if(px<0||px>=width||py<0||py>=height)continue;
    const p=(py*width+px)*4,weight=(dx?fx:1-fx)*(dy?fy:1-fy)*source[p+3];
    a+=weight;r+=source[p]*weight;g+=source[p+1]*weight;b+=source[p+2]*weight;
   }
   if(Math.round(a)===0)continue;
   const p=(y*width+x)*4;
   out[p]=Math.round(r/a);out[p+1]=Math.round(g/a);out[p+2]=Math.round(b/a);out[p+3]=Math.round(a);
  }
 }
 return out;
}
