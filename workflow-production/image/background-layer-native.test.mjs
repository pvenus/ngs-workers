import assert from "node:assert/strict";
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
test('layer native prompt enforces mode, same-original reference, and exact master bytes',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import hashlib,runpy,sys
prompt=runpy.run_path(sys.argv[1])['background_layer_prompt']
md='# 배경(레이어) 디자인 설계\n원본의 명암을 유지한다.'
master={'categoryId':'category.add.f32e8c81a6de299eb8dca2007545cdfc',
        'markdown':md,'sha256':hashlib.sha256(md.encode()).hexdigest()}
origin={'title':'폐가','prompt':'고정 카메라 원본','design':master,'role':'original','originalSha256':None}
assert 'whole canvas opaque' in prompt(origin)
pin='a'*64
layer={**origin,'role':'near','originalSha256':pin,'reference':{'sha256':pin}}
assert 'genuine alpha' in prompt(layer)
assert 'whole canvas opaque' in prompt({**layer,'role':'far'})
for bad in ({**origin,'reference':None},{**layer,'originalSha256':'b'*64},{**layer,'previousSha256':pin},
            {**layer,'design':{**master,'markdown':md+'tampered'}}):
    try: prompt(bad)
    except ValueError: pass
    else: raise AssertionError('incorrect input was admitted')
`,native],{stdio:'pipe'});
});

test('layer output recovery requires one exact proven call and the PNG under the same thread',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 execFileSync('python3',['-B','-c',String.raw`
import json,runpy,sys,tempfile
from pathlib import Path
m=runpy.run_path(sys.argv[1])
recover=m['recover_layer_cli_result']
t='01234567-8123-4123-8123-0123456789ab'
c='exec-0123456789ab'
class Runner:
 def __init__(self,p):self.output_roots=((p,p),);self.checked=0
 def verify_arguments(self,claim,events):
  if claim!='pinned':raise ValueError('mismatch')
  self.checked+=1
def make():return {'state':'blocked','error':'IMAGE_TOOL_OUTPUT_UNVERIFIED','outputPath':''}
with tempfile.TemporaryDirectory() as tmp:
 root=Path(tmp).resolve()
 events=root/'events.jsonl';events.write_text(json.dumps({'type':'thread.started','thread_id':t})+'\n')
 events.with_name('stderr.log').write_text('trusted fixture')
 (root/t).mkdir()
 another=root/'11111111-1111-1111-1111-111111111111';another.mkdir()
 (another/(c+'.png')).write_bytes(b'x'*100)
 output=root/t/(c+'.png')
 runner=Runner(root)
 def forbidden(claim,calls):
  result=make()
  try:recover(runner,claim,result,events,lambda *_:calls)
  except ValueError:assert result['state']=='blocked'
  else:raise AssertionError('unproven image recovered')
 forbidden('pinned',[c]) # Same call ID in another thread is not enough.
 output.write_bytes(b'x'*100)
 forbidden('tampered',[c])
 forbidden('pinned',[c,'exec-111111111111'])
 result=make()
 recover(runner,'pinned',result,events,lambda *_:[c])
 assert result=={'state':'generated','error':'','outputPath':str(output)}
 result={**make(),'error':'IMAGE_POLICY_BLOCKED'}
 recover(runner,'pinned',result,events,lambda *_:None)
 assert result['state']=='blocked'
 output.unlink();output.symlink_to(another/(c+'.png'))
 forbidden('pinned',[c])
`,native],{stdio:'pipe'});
});

test('depth planes are independently painted from a shared visual reference, not extracted',async()=>{
 const {layerPrompt}=await import('./background-layer-worker.mjs');
 const prompt=(role,index)=>layerPrompt({role,index,direction:'카메라 기준 장면'});
 assert.match(prompt('original',0),/three new coordinated environment paintings/);
 for(const [i,role] of ['far','middle','near'].entries()){
  const text=prompt(role,i+1);
  assert.match(text,/one new companion environment layer from scratch/);
  assert.match(text,/projection, horizon, scene direction, palette, light and brushwork/);
  assert.match(text,/Do not extract, mask, trace, clone pixels/);
  assert.match(text,/Do not duplicate a large object/);
 }
 assert.match(prompt('far',1),/opaque distant environment/);
 assert.match(prompt('middle',2),/connects the remote scenery to the playable area/);
 assert.match(prompt('near',3),/do not fill space with a large isolated prop/);
 assert.match(prompt('near',3),/true empty alpha/);
});
