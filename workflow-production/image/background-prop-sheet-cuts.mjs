/** Deterministic, variable-size crop rectangles. No rendering or map placement. */
export function backgroundPropSheetCuts(width,height,alpha){
 if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<24||height<24||
    width>4096||height>4096||width*height>8388608||alpha?.length!==width*height)throw Error('BACKGROUND_PROP_SHEET_SHAPE_INVALID');
 // Provider alpha can have invisible 1/255 or 2/255 specks in otherwise
 // empty gutters. Ignore these only to locate a seam; crops retain the bytes.
 const meaningful=2;
 const rows=new Uint8Array(height);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(alpha[y*width+x]>meaningful){rows[y]=1;break;}
 const top=rows.indexOf(1),bottom=rows.lastIndexOf(1)+1;
 const gutter=(v,l,r)=>{
  const min=Math.max(3,Math.ceil((r-l)*.01));
  let best=null;
  for(let i=l+Math.ceil((r-l)*.16);i<r-Math.ceil((r-l)*.16);i++){
   if(v[i])continue;
   let j=i+1;while(j<r&&v[j]===0)j++;
   if(v[i-1]===1&&v[j]===1&&j-i>=min&&(!best||j-i>best[1]-best[0]))best=[i,j];
   i=j-1;
  }
  if(!best)throw Error('BACKGROUND_PROP_SHEET_GUTTER_MISSING');
  return best;
 };
 if(top<0)throw Error('BACKGROUND_PROP_SHEET_EMPTY');
 const [a,b]=gutter(rows,top,bottom);
 const seamY=Math.floor((a+b)/2);
 const cols=new Uint8Array(width);
 for(let y=b;y<bottom;y++)for(let x=0;x<width;x++)if(alpha[y*width+x]>meaningful)cols[x]=1;
 const [l,r]=gutter(cols,cols.indexOf(1),cols.lastIndexOf(1)+1);
 const seamX=Math.floor((l+r)/2);
 return [[0,0,width,seamY],[0,seamY,seamX,height],[seamX,seamY,width,height]].map(([x0,y0,x1,y1],i)=>{
  let left=x1,right=-1,upper=y1,lower=-1,count=0;
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)if(alpha[y*width+x]){
   left=Math.min(left,x);right=Math.max(right,x);upper=Math.min(upper,y);lower=Math.max(lower,y);count++;
  }
  const w=right-left+1,h=lower-upper+1;
  if(count<64||w<8||h<8)throw Error('BACKGROUND_PROP_SHEET_CLUSTER_MISSING');
  return {id:['scene-props','left-foreground-props','right-foreground-props'][i],x:left,y:upper,width:w,height:h};
 });
}
