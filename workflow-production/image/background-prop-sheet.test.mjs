import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {prepareBackgroundPropSheet} from './background-prop-sheet.mjs';
import {backgroundPropSheetCuts} from './background-prop-sheet-cuts.mjs';

const ffmpeg='/opt/homebrew/bin/ffmpeg';
const width=96,height=80;
const areas=[[5,5,85,34],[7,46,31,64],[53,47,91,75]];
function alpha(){
 const data=new Uint8Array(width*height);
 for(const [x0,y0,x1,y1] of areas)
  for(let y=y0;y<y1;y++)data.fill(255,y*width+x0,y*width+x1);
 return data;
}
test('keeps variable-size bounds while rejecting touching scene and foreground rows',()=>{
 const a=alpha();
 a[39*width+40]=1;
 const [top,left,right]=backgroundPropSheetCuts(width,height,a);
 assert.equal(top.width,80);
 assert.equal(left.x,7);
 assert.equal(right.x,53);
 assert.equal(right.height,28);
 for(let y=34;y<46;y++)a[y*width+10]=255;
 assert.throws(()=>backgroundPropSheetCuts(width,height,a),/GUTTER_MISSING/);
 assert.throws(()=>backgroundPropSheetCuts(width,height,new Uint8Array(a.length)),/EMPTY/);
});
function ff(args,input,maxBuffer=4*2560*1440+4096){
 const r=spawnSync(ffmpeg,['-v','error',...args],{input,maxBuffer});
 assert.equal(r.status,0,r.stderr?.toString());
 return r.stdout;
}
test('one sheet remains byte-exact RGBA in its active area when padded for publication',{skip:spawnSync(ffmpeg,['-version']).status!==0},async()=>{
 const a=alpha(),rgba=Buffer.alloc(a.length*4);
 for(let i=0;i<a.length;i++)if(a[i])rgba.set([43+(i%61),52,181,a[i]],i*4);
 const png=ff(['-f','rawvideo','-pix_fmt','rgba','-s',width+'x'+height,'-i','pipe:0','-frames:v','1','-threads','1','-c:v','png','-f','image2pipe','pipe:1'],rgba);
 const padded=await prepareBackgroundPropSheet(png);
 const decoded=ff(['-i','pipe:0','-frames:v','1','-pix_fmt','rgba','-f','rawvideo','pipe:1'],padded);
 for(let y=0;y<height;y++)assert.deepEqual(decoded.subarray(y*2560*4,y*2560*4+width*4),rgba.subarray(y*width*4,(y+1)*width*4));
 assert.equal(decoded[4*2560*100+3],0);
});
