import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createNpcAnimationUpscaler} from './npc-animation-scale-render.mjs';
import {pngSheetShape,v2vSheetGeometry} from '../postprocess/npc-spritesheet-layout.mjs';
import {buildBackgroundSeedVR2Graph} from './seedvr2-upscale.mjs';

const python=process.env.NPC_SCALE_PYTHON??'/opt/homebrew/bin/python3.12';
const image=(mode,w,h)=>execFileSync(python,['-I','-B','-c',
 'import sys; from PIL import Image; Image.new(sys.argv[1], (int(sys.argv[2]), int(sys.argv[3])), (7, 43, 64, 143) if sys.argv[1] == "RGBA" else (7, 43, 64)).save(sys.stdout.buffer, format="PNG")',
 mode,String(w),String(h)]);

test('real upscale entry Python boundary crops model padding at exact doubled V2V geometry',async t=>{
 try{execFileSync(python,['-I','-B','-c','from PIL import Image'],{stdio:'ignore'});}
 catch{t.skip('Pick an upscale Python with Pillow via NPC_SCALE_PYTHON');return;}
 for(const count of [9,12,16]){
  const {width,height}=v2vSheetGeometry(1,count);
  const {width:outputWidth,height:outputHeight}=v2vSheetGeometry(2,count);
  const fixture=image('RGBA',width,height);
  const padded=n=>Math.ceil(n/32)*32;
  const renderer=createNpcAnimationUpscaler(python,async({output,profile})=>{
   assert.equal(profile,'npc-scale');
   assert.deepEqual([output.width,output.height],[padded(width),padded(height)]);
   assert.equal(output.frames.length,8);
   const model=image('RGB',output.width*2,output.height*2);
   return {width:output.width*2,height:output.height*2,frames:Array(8).fill(model)};
  });
  const [result]=await renderer({frames:[fixture],width,height,outputWidth,outputHeight,signal:new AbortController().signal});
  assert.deepEqual(pngSheetShape(result),{width:outputWidth,height:outputHeight});
 }
 const {prompt}=buildBackgroundSeedVR2Graph(8,{npc:true});
 assert.equal(Object.values(prompt).find(n=>n.class_type==='ImageScaleBy').inputs.scale_by,2);
});
