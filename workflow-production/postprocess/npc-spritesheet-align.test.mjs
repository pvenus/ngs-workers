import assert from 'node:assert/strict';
import {test} from 'node:test';
import {alphaBounds,alignSpriteRgba} from './npc-spritesheet-align.mjs';
function rect(x,y,w,h){
 const a=Buffer.alloc(32*32*4);
 for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++){const p=(j*32+i)*4;a[p]=129;a[p+3]=255;}
 a[(31*32+31)*4+3]=1;
 return a;
}
test('centers and scales each silhouette up or down without stretching',()=>{
 let a=alignSpriteRgba(rect(2,4,4,8),rect(10,8,8,16),32,32,0);
 assert.deepEqual(alphaBounds(a,32,32,128),{left:10,top:8,right:18,bottom:24});
 a=alignSpriteRgba(rect(4,5,8,16),rect(17,20,4,8),32,32,15);
 assert.deepEqual(alphaBounds(a,32,32,128),{left:17,top:20,right:21,bottom:28});
 a=alignSpriteRgba(rect(2,3,8,8),rect(17,10,6,14),32,32,0);
 assert.deepEqual(alphaBounds(a,32,32,128),{left:17,top:14,right:23,bottom:20});
 assert.ok(a.every((v,i)=>i%4!==0||v===129||v===0));
});
test('reports blank silhouettes by frame rather than silently exporting the original',()=>{
 assert.throws(()=>alignSpriteRgba(rect(1,2,3,4),Buffer.alloc(32*32*4),32,32,15),/EMPTY_FRAME_16/);
});
