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

// Resize each source pose around its silhouette, aiming for 5% headroom and
// 5% footroom. Wide poses shrink uniformly to keep the entire silhouette.
export function fitV2vMotionCell(bytes,width,height,index){
 const b=requireBounds(bytes,width,height,index),sw=b.right-b.left,sh=b.bottom-b.top;
 const scale=Math.min((width*.90)/sw,(height*.90)/sh);
 const frame=transformRgba(bytes,width,height,{scale,sx:(b.left+b.right)/2,sy:(b.top+b.bottom)/2,
  tx:width/2,ty:height*.95-sh*scale/2});
 const fitted=requireBounds(frame,width,height,index);
 return {frame,box:{left:fitted.left,top:fitted.top,right:fitted.right,bottom:fitted.bottom}};
}
export function fitV2vDrawingCell(bytes,width,height,target,index){
 const b=requireBounds(bytes,width,height,index),sw=b.right-b.left,sh=b.bottom-b.top;
 const scale=Math.min((target.right-target.left)/sw,(target.bottom-target.top)/sh);
 return transformRgba(bytes,width,height,{scale,sx:(b.left+b.right)/2,sy:(b.top+b.bottom)/2,
  tx:(target.left+target.right)/2,ty:target.bottom-sh*scale/2});
}
