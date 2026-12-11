/** Real Blender/FFmpeg tests are opt-in because Blender needs Mac Metal access. */
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const blender='/Applications/Blender.app/Contents/MacOS/Blender';
const ffmpeg='/opt/homebrew/bin/ffmpeg';
const probe='/opt/homebrew/bin/ffprobe';
const renderer=fileURLToPath(new URL('./motion-fbx-render.py',import.meta.url));
const guide=process.env.NGS_TEST_MOTION_GUIDE??join(homedir(),'Workspaces','Workers','data','motion-preset-guide','walk-unlit.blend');
const skip=process.env.NGS_TEST_BLENDER_MOTION!=='1'?'set NGS_TEST_BLENDER_MOTION=1 on the file-worker Mac':false;
const directions=['e','n','ne','nw','s','se','sw','w'];
const args=(script,...tail)=>['-b','--factory-startup','--disable-autoexec','--python-exit-code','1','--python',script,'--',...tail];

const fixtureScript=String.raw`
import bpy,sys
bpy.ops.wm.read_factory_settings(use_empty=True)
scene=bpy.context.scene
scene.render.fps=24
scene.frame_start=1
scene.frame_end=4
rig=bpy.data.objects.new('Motion Rig',bpy.data.armatures.new('Bones'))
scene.collection.objects.link(rig)
bpy.context.view_layer.objects.active=rig
rig.select_set(True)
bpy.ops.object.mode_set(mode='EDIT')
defs=[
 ('Hips',(0,0,0.88),(0,0,1.0),None),
 ('Spine',(0,0,1.0),(0,0,1.35),'Hips'),
 ('Spine1',(0,0,1.35),(0,0,1.40),'Spine'),
 ('Spine2',(0,0,1.40),(0,0,1.50),'Spine1'),
 ('Neck',(0,0,1.50),(0,0,1.60),'Spine2'),
 ('Head',(0,0,1.60),(0,0,1.82),'Neck'),
]
for sign,side in ((-1,'Left'),(1,'Right')):
 def add(name,a,b,p):defs.append((side+name,(a[0]*sign,*a[1:]),(b[0]*sign,*b[1:]),p))
 add('Arm',(.15,0,1.45),(.39,-.04,1.40),'Spine2')
 add('ForeArm',(.39,-.04,1.40),(.58,-.06,1.39),side+'Arm')
 add('Hand',(.58,-.06,1.39),(.65,-.07,1.38),side+'ForeArm')
 add('UpLeg',(.10,0,.88),(.11,-.035,.52),'Hips')
 add('Leg',(.11,-.035,.52),(.12,.02,.1),side+'UpLeg')
 add('Foot',(.12,.02,.10),(.12,-.15,.05),side+'Leg')
for name,head,tail,parent in defs:
 bone=rig.data.edit_bones.new(name);bone.head=head;bone.tail=tail
 if parent:bone.parent=rig.data.edit_bones[parent]
bpy.ops.object.mode_set(mode='OBJECT')
for frame in (1,4):
 rig.pose.bones['Hips'].location=(.06 if frame>1 else 0,0,0)
 rig.pose.bones['Hips'].keyframe_insert(data_path='location',frame=frame)
 for name in ('LeftArm','LeftLeg','RightLeg'):
  bone=rig.pose.bones[name];bone.rotation_mode='XYZ'
  bone.rotation_euler.x=.75 if frame>1 else -.25
  bone.keyframe_insert(data_path='rotation_euler',frame=frame)
out,sample=sys.argv[sys.argv.index('--')+1:]
if sample in ('mesh','mesh-alt'):
 bpy.ops.mesh.primitive_cone_add(vertices=12,radius1=.23 if sample=='mesh' else .46,radius2=.07,depth=.75,location=(-.35,-.1,1.46))
 mesh=bpy.context.object
 mesh.data.materials.append(bpy.data.materials.new('material'))
 # Bind a distinct asymmetric shape to the moving limb.
 skin=mesh.modifiers.new('Skin','ARMATURE');skin.object=rig
 group=mesh.vertex_groups.new(name='LeftArm')
 group.add(list(range(len(mesh.data.vertices))),1.0,'REPLACE')
 rig.select_set(True)
bpy.ops.export_scene.fbx(filepath=out,use_selection=True,bake_anim=sample!='static',
 bake_anim_use_nla_strips=False,bake_anim_use_all_actions=False,bake_anim_simplify_factor=0,
 add_leaf_bones=False,axis_forward='-Y',axis_up='Z')
`;
const run=(bin,params)=>execFileSync(bin,params,{encoding:'utf8',maxBuffer:4*1024*1024,timeout:90_000});
const frames=clip=>run(ffmpeg,['-v','error','-i',clip,'-f','framemd5','-']).split('\n')
 .filter(line=>/^0,/.test(line)).map(line=>line.split(',').at(-1).trim());

test('file-worker renderer preserves first and last poses and emits eight playable views', {skip}, t=>{
 const root=mkdtempSync(join(tmpdir(),'ngs-fbx-render-test-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const exporter=join(root,'make-fixture.py');writeFileSync(exporter,fixtureScript);
 const verified=new Map();
 for(const fixture of ['armature','mesh','mesh-alt']) {
  const fbx=join(root,fixture+'.fbx'),out=join(root,fixture);mkdirSync(out);
  run(blender,args(exporter,fbx,fixture));
  run(blender,args(renderer,fbx,out,guide));

  assert.deepEqual(readdirSync(out).sort(),directions.map(d=>d+'.mp4'));
  const firstByDirection=[];
  for(const d of directions){
   const clip=join(out,d+'.mp4');
   assert.ok(statSync(clip).size<=2*1024*1024);
   const {streams:[stream]}=JSON.parse(run(probe,['-v','error','-select_streams','v:0',
    '-show_entries','stream=codec_name,pix_fmt,width,height,r_frame_rate,nb_frames','-of','json',clip]));
   assert.deepEqual(stream,{codec_name:'h264',pix_fmt:'yuv420p',width:768,height:432,r_frame_rate:'24/1',nb_frames:'4'});
   const hashes=frames(clip);
   assert.equal(hashes.length,4);
   assert.notEqual(hashes[0],hashes[3],fixture+': endpoint poses must differ');
   firstByDirection.push(hashes[0]);
   if(fixture==='mesh')verified.set(d,hashes);
   else if(fixture==='mesh-alt')assert.deepEqual(hashes,verified.get(d),'FBX mesh must never change the fixed guide');
  }
  assert.equal(new Set(firstByDirection).size,8,fixture+': cameras give unique actual image data');
 }
});

test('file-worker renderer rejects malformed and no-animation FBXs without publishing files', {skip}, t=>{
 const root=mkdtempSync(join(tmpdir(),'ngs-fbx-render-rejected-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const exporter=join(root,'make-fixture.py');writeFileSync(exporter,fixtureScript);
 const out=join(root,'out');mkdirSync(out);
 const malformed=join(root,'bad.fbx');
 const header=Buffer.alloc(32);header.write('Kaydara FBX Binary  \x00\x1a\x00',0,'ascii');header.writeUInt32LE(7400,23);
 writeFileSync(malformed,header);
 const staticFbx=join(root,'no-animation.fbx');run(blender,args(exporter,staticFbx,'static'));
 for(const [input,code] of [[malformed,'FBX_INVALID_STRUCTURE'],[staticFbx,'FBX_SINGLE_CLIP_REQUIRED']]){
  const result=spawnSync(blender,args(renderer,input,out,guide),{encoding:'utf8',timeout:30_000});
  assert.equal(result.status,1);
  assert.match(result.stderr,new RegExp('MOTION_FBX_RENDER_ERROR:'+code));
  assert.deepEqual(readdirSync(out),[]);
 }
});
