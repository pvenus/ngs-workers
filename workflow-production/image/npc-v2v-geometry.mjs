// Canonical V2V atlas geometry. A single shared fit is applied to the native
// direction before it is packed; the atlas never re-measures individual poses.
const layouts=Object.freeze({
 9:[3,3,341],
 12:[4,3,295],
 16:[4,4,256],
});
export function v2vSheetGeometry(scale,count=16){
 const layout=layouts[count];
 if(![9,12,16].includes(count)||![1,2].includes(scale))throw Error('NPC_SPRITESHEET_V2V_GRID_INVALID');
 const [columns,rows,baseSide]=layout,side=baseSide*scale;
 return {width:columns*side,height:rows*side,columns,rows,frameCount:count};
}
