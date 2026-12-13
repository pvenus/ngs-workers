import assert from 'node:assert/strict';
import {access,lstat,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import test from 'node:test';
import {authoringPrinciples,buildAuthoringPrompt} from './authoring-prompt.mjs';
import {createRepresentativeRenderer} from './representative-renderer.mjs';

async function fixture(t,body){
 const directory=await realpath(await mkdtemp(join(tmpdir(),'representative-fixture-')));
 t.after(()=>rm(directory,{force:true,recursive:true}));
 const binary=join(directory,'codex-fixture');
 const record=join(directory,'record');
 await writeFile(binary,'#!'+process.execPath+'\n'+
  "const fs=require('node:fs');const argv=process.argv.slice(2);const rl=require('node:readline').createInterface({input:process.stdin});"+
  "let threadId,cwd;const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');"+
  "rl.on('line',line=>{const x=JSON.parse(line);const p=x.params||{};let result={};"+
  "if(x.method==='thread/start'){cwd=p.cwd;threadId=require('node:crypto').randomUUID();result={thread:{id:threadId}};"+
  "if(p.sandbox!=='read-only'||p.approvalPolicy!=='never'||p.ephemeral!==true)process.exit(2);}"+
  "if(x.method==='thread/unsubscribe')result={status:'unsubscribed'};"+
  "if(x.method==='turn/start')result={turn:{id:'turn'}};"+
  "if(x.id)send({id:x.id,result});if(x.method!=='turn/start')return;"+
  "const schema=p.outputSchema;const prompt=p.input[0].text;"+
  'fs.writeFileSync('+JSON.stringify(record)+',JSON.stringify({argv,cwd,schema,prompt,threadId}));'+
  "let ended=false;console.log=raw=>{const e=JSON.parse(raw);if(e.type==='turn.completed'){ended=true;send({method:'turn/completed',params:{threadId,turn:{id:'turn',status:'completed'}}});}"+
  "else if(e.type==='item.completed')send({method:'item/completed',params:{threadId,turnId:'turn',item:{...e.item,type:e.item.type==='agent_message'?'agentMessage':e.item.type}}});};"+
  body+
  (body.includes('setInterval')?'':"if(!ended)send({method:'turn/completed',params:{threadId,turn:{id:'turn',status:'completed'}}});")+
  '});',{mode:0o700});
 return {binary,read:async()=>JSON.parse(await readFile(record,'utf8'))};
}
const assertMandatory=prompt=>{
 assert(prompt.startsWith(authoringPrinciples+'\n'));
 assert.match(prompt,/Write in Markdown\. Organize and fill every predefined main item/);
 assert.equal(prompt.split('Mandatory document authoring rules:').length,2);
};
const emit=content=>'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:JSON.stringify('+JSON.stringify(content)+')}}));console.log(JSON.stringify({type:"turn.completed"}));';
test('Master Concept authoring invokes the owner CLI on the exact selected outline only',async t=>{
 const {binary,read}=await fixture(t,emit({content:'# 한국 국악풍 사운드\n\n## 편성\n\n대금을 사용한다.'}));
 const render=createRepresentativeRenderer({codexPath:binary,operation:'concept.category-generate'});
 const draft={categoryId:'category.add.'+'d'.repeat(32),title:'한국 국악풍 사운드',outline:'피리 대신 대금 중심',
  requirements:'악기 이름 명시'};
 const result=await render(draft);
 assert.match(result,/^# 한국 국악풍 사운드/);
 const {prompt}=await read(),input=JSON.parse(prompt.trimEnd().split('\n').at(-1));
 assert.deepEqual(input,draft);
 assert.match(prompt,/single document|single string|one full/);
 await assert.rejects(render({...draft,oldSource:'must not be read'}),/WORKFLOW_CONCEPT_PROMPT_INPUT_INVALID/);
});

test('concept update transmits the complete exact source and a scoped overwrite prompt, no outline or tool access',async t=>{
 const title='표현 원칙',source='# '+title+'\n\n## 색감\n\n전체 원문 첫 줄.\n\n## 마지막\n\n마지막 원문.\n';
 const content=source.replace('색감','새 색감');
 const {binary,read}=await fixture(t,emit({content}));
 const render=createRepresentativeRenderer({codexPath:binary,operation:'concept.category-generate'});
 const request={categoryId:'expression',title,requirements:'색감 제목만 바꿔 줘.',source};
 assert.equal(await render(request),content);
 const {prompt,argv}=await read();
 assertMandatory(prompt);
 assert.match(prompt,/Return the entire finished Markdown, not a patch/);
 assert.match(prompt,/Do not use tools/);
 assert.deepEqual(JSON.parse(prompt.trimEnd().split('\n').at(-1)),request);
 assert.equal(argv.some(value=>value.includes(source)),false);
 await assert.rejects(render({...request,outline:'unrelated'}),/WORKFLOW_CONCEPT_PROMPT_INPUT_INVALID/);
});

test('concept add schema exposes only ordered body fields, never headings or whole Markdown',async t=>{
 const bodies={section_1:'본문 첫째',section_2:'본문 둘째'};
 const {binary,read}=await fixture(t,emit(bodies));
 const render=createRepresentativeRenderer({codexPath:binary,operation:'concept.category-generate'});
 const input={categoryId:'expression',title:'표현 원칙',outline:'색감과 구도',requirements:'',requiredSections:['색감','구도']};
 assert.deepEqual(await render(input),bodies);
 const {schema,prompt}=await read();
 assertMandatory(prompt);
 assert.deepEqual(schema,{type:'object',properties:{section_1:{type:'string'},section_2:{type:'string'}},
  required:['section_1','section_2'],additionalProperties:false});
 assert.deepEqual(JSON.parse(prompt.trimEnd().split('\n').at(-1)),input);
 assert.match(prompt,/Each field contains only the Markdown body for its assigned section\./);
 assert.match(prompt,/title, headings, and ordering are chosen externally/);
 assert.match(prompt,/basic Markdown for paragraphs, lists and emphasis/);
 assert.match(prompt,/Do not include headings, document wrappers/);
 assert.doesNotMatch(prompt,/Do not output.*Markdown syntax/);
});

test('a future author supplies purpose and data only and still receives mandatory Markdown and main-item policy',()=>{
 const p=buildAuthoringPrompt({purpose:'Draft a future lane.',data:{outline:'Ordered future main items'}});
 assertMandatory(p);
 assert.match(p,/Return the entire finished Markdown/);
 assert.match(p,/Draft a future lane\./);
});

test('retired NPC operation cannot construct a Codex renderer',()=>{
 for(const operation of ['npc.preset','npc.plan-representative','npc.planning.update','npc.planning.add'])
  assert.throws(()=>createRepresentativeRenderer({operation}),/WORKFLOW_PLAN_OPERATION_INVALID/);
});
