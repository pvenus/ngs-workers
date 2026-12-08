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
export function alignSpriteRgba(source,target,width,height,index) {
 const from=alphaBounds(source,width,height),to=alphaBounds(target,width,height);
 if(!from||!to)throw Error('NPC_SPRITESHEET_V2V_ALIGNMENT_EMPTY_FRAME_'+(index+1));
 const sw=from.right-from.left,sh=from.bottom-from.top;
 const tw=to.right-to.left,th=to.bottom-to.top;
 const scale=Math.min(tw/sw,th/sh);
 const sx=(from.left+from.right)/2,sy=(from.top+from.bottom)/2;
 const tx=(to.left+to.right)/2,ty=(to.top+to.bottom)/2;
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
