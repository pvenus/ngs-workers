import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('native prop prompts separate subject appearance from green canvas production without editing source data',()=>{
 const native=fileURLToPath(new URL('./portrait-native.py',import.meta.url));
 const output=execFileSync('python3',['-B','-c',String.raw`
import base64,copy,hashlib,json,runpy,struct,sys,tempfile,zlib
from pathlib import Path
native=runpy.run_path(sys.argv[1]); fn=native['prop_image_prompt']
def sha(data): return hashlib.sha256(data).hexdigest()
def canonical(data): return json.dumps(data,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()
def field(key,text): return {'id':key,'text':text,'sha256':sha(text.encode())}
master_fields=[field('visualStyle','{"schemaVersion":"ngs.character-style-contract.v1","styleBlock":"value"}'),
               field('visualProhibitions','{"schemaVersion":"ngs.character-style-constraints.v1","renderingExclusions":"value"}')]
shape='Approved subject and prop shape.'
delivery='배경이 투명한 에셋을 납품한다. 완성 알파와 밝고 어두운 배경 합성을 검수한다.'
md='# 프랍 디자인 설계\n\n## 형태와 식별\n'+shape+'\n\n## 납품과 검수\n'+delivery+'\n'
sources=[{'role':'master-design','categoryId':'expression','fields':master_fields,'sha256':sha(canonical(master_fields))},
         {'role':'prop-design','categoryId':'category.add.26710502f5713d99018b77a29384d5da','markdown':md,'sha256':sha(md.encode())}]
context=sha(canonical([[r[k] for k in ('role','categoryId','sha256')] for r in sources]))
phrases=['투명한 단색 분리 배경','투명한 단색 무장면 배경','투명한 단색 분리 배경에 단일 오브젝트만 배치한다','투명 배경 위에',
         'transparent background','transparent single-color canvas','backdrop must be transparent']
material='투명한 유리와 반투명 천, transparent crystal and translucent paper.'
for phrase in phrases:
 intent=f'{phrase}, {material}'
 request={'projectId':'binari','propId':'test-prop','state':'base','lane':'detail','intent':intent,'sources':sources,'contextSha256':context}
 for extra in [{'background':'green-screen.v1'},
               {'background':'green-screen.v1','presentationProfile':'spirit-v2','lane':'pixel','reference':{}}]:
  green_request={**request,**extra}; original=copy.deepcopy(green_request)
  prompt=fn(green_request)
  assert '#00FF00' in prompt and '1536×1024' in prompt and material in prompt and shape in prompt
  assert delivery not in prompt and '## 납품과 검수' not in prompt
  assert 'only to downstream postprocessing' in prompt and 'not requirements for this raw image' in prompt
  tampered=copy.deepcopy(green_request)
  tampered['sources'][1]['markdown']=tampered['sources'][1]['markdown'].replace(delivery,'changed')
  try: fn(tampered)
  except ValueError as exc: assert str(exc)=='PROP_IMAGE_NATIVE_DESIGN_INVALID'
  else: raise AssertionError('The complete published source must still be verified')
  assert phrase not in prompt.split('[3 Exact request]')[-1]
  assert green_request==original
 original=copy.deepcopy(request)
 prompt=fn(request)
 assert phrase in prompt.split('[3 Exact request]')[-1] and material in prompt and '#00FF00' not in prompt and md in prompt
 assert request==original
environment={**request,'background':'green-screen.v1','reference':{},'referenceKind':'environment'}
prompt=fn(environment)
assert 'ENVIRONMENT / LOCATION' in prompt and 'Omit the rest of the scene' in prompt
assert 'exact visual basis of this variant' not in prompt and '#00FF00' in prompt
standard=fn({k:v for k,v in environment.items() if k!='referenceKind'})
assert 'exact visual basis of this variant' in standard and 'ENVIRONMENT / LOCATION' not in standard
for bad in [{**environment,'lane':'pixel'},{k:v for k,v in environment.items() if k!='reference'}]:
 try: fn(bad)
 except ValueError: pass
 else: raise AssertionError('invalid environment binding')
paired={**standard} if isinstance(standard,dict) else {k:v for k,v in environment.items() if k!='referenceKind'}
paired['environmentReference']={}
assert 'IMAGE 1 is the existing prop geometry reference' in fn(paired) and 'IMAGE 2' in fn(paired)
assert 'exact visual basis of this variant' not in fn(paired)
square=fn({**paired,'background':'transparent-square'})
assert '1:1 1024×1024' in square and 'real transparent alpha' in square
assert '1536×1024' not in square and '#00FF00' not in square and 'chroma canvas' not in square
assert 'IMAGE 1' in square and 'IMAGE 2' in square
additional={**request,'background':'transparent-square','reference':{},'additionalReference':{}}
prompt=fn(additional)
assert 'IMAGE 1 is the base prop image' in prompt and 'IMAGE 2 is an additional visual reference only' in prompt
assert 'ENVIRONMENT / LOCATION' not in prompt and '1:1 1024×1024' in prompt
for bad in [{**additional,'environmentReference':{}},{**additional,'background':'green-screen.v1'},{k:v for k,v in additional.items() if k!='reference'}]:
 try: fn(bad)
 except ValueError: pass
 else: raise AssertionError('invalid secondary prop binding')
def png_attachment(red):
 def chunk(tag,data):return struct.pack('!I',len(data))+tag+data+struct.pack('!I',zlib.crc32(tag+data))
 raw=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('!IIBBBBB',1,1,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(bytes([0,red,0,0,255])))+chunk(b'IEND',b'')
 return {'assetId':sha(raw)+'.png','sha256':sha(raw),'base64':base64.b64encode(raw).decode()}
base,extra=png_attachment(255),png_attachment(40)
with tempfile.TemporaryDirectory() as temp:
 manifest=native['prop_pair_reference']({**additional,'reference':base,'additionalReference':extra},Path(temp),lambda obj:sha(canonical(obj)))
 assert [r['npcId'] for r in manifest['references']]==['prop-geometry','additional-prop']
 call=native['provider_descriptor'](prompt,manifest,None,opaque=True)
 assert [sha(Path(path).read_bytes()) for path in call['arguments']['referenced_image_paths']]==[base['sha256'],extra['sha256']]
print('ok')
`,native],{encoding:'utf8'});
 assert.equal(output.trim(),'ok');
});
