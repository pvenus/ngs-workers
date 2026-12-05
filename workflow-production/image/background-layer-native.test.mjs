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
