import {buildAuthoringPrompt} from './authoring-prompt.mjs';
/** One isolated Codex thread for a planning document. */
import {createCodexSessionClient} from './codex-session-client.mjs';
import {accessSync,constants} from 'node:fs';
import {lstat,mkdir,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,isAbsolute,join,normalize} from 'node:path';
import {sectionBodyKeys,validateSectionBodies} from './concept-sections.mjs';
import {validRequiredSections} from './vendor/planner-concept-v1/concept-category-envelope.mjs';

export const REPRESENTATIVE_CODEX_PATH='/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
const maxOutput=256*1024;
const maxPromptBytes=192*1024;
const conceptHeader=[
 'Author the selected Master Concept category in Korean, using the supplied outline and requirements.',
 'Cover the whole selected category in this single document; do not generate separate files, any other category, or future tasks.',
 'Do not invent approved canon.',
].join('\n');
const conceptUpdateHeader=[
 'Revise exactly one existing Korean Master Concept category document according to the registered requirements.',
 'Keep unaffected content. For structured documents preserve every category/field annotation and text fence; preserve identity, labels, field order, statuses, sources and priority exactly. Change only requested text values, summaries and description.',
].join('\n');
const schema={type:'object',properties:{content:{type:'string'}},required:['content'],additionalProperties:false};
const conceptAddHeader=[
 'Fill the requested sections of one Korean Master Concept category.',
 'Use the registered outline and requirements. Do not claim unseen canon or invent approved facts.',
].join('\n');
function sectionBodySchema(count){
 const keys=sectionBodyKeys(count);
 return {type:'object',properties:Object.fromEntries(keys.map(k=>[k,{type:'string'}])),required:keys,additionalProperties:false};
}
const typed=(value,max,min=1)=>typeof value==='string'&&value.trim().length>=min&&[...value].length<=max
 &&!/[\u0000-\u0008\u000B-\u001F\u007F]/u.test(value);

const session=createCodexSessionClient({script:new URL('./document-session.py',import.meta.url)});
export const closeDocumentCodexSession=()=>session.close();
async function execute(binary,cwd,prompt,schema,timeoutMs,signal,outputLimit=maxOutput,images=[]){
 try{
  const value=await session.call({binary,cwd,prompt,schema,timeoutMs,outputLimit,...(images.length?{images}:{})},
   {signal,timeoutMs:timeoutMs+10_000,maxReply:2*outputLimit+4096});
  if(value?.state==='blocked')throw Error('REPRESENTATIVE_CODEX_REPORTED_BLOCKED');
  return value;
 }catch(error){
  if(error.message==='REPRESENTATIVE_CODEX_REPORTED_BLOCKED')throw error;
  const mapped=Error(({cancelled:'REPRESENTATIVE_CODEX_CANCELLED',timeout:'REPRESENTATIVE_CODEX_TIMEOUT',
   output_limit:'REPRESENTATIVE_CODEX_OUTPUT_TOO_LARGE',invalid_output:'REPRESENTATIVE_CODEX_OUTPUT_INVALID',
   invalid_event:'REPRESENTATIVE_CODEX_OUTPUT_INVALID',start_failed:'REPRESENTATIVE_CODEX_START_FAILED'})[error.message]
   ??'REPRESENTATIVE_CODEX_FAILED');
  if(['cancelled','timeout','output_limit','invalid_output','invalid_event','start_failed',
      'turn_failed','turn_interrupted','invalid_schema'].includes(error?.message))mapped.codexOutcome=error.message;
  throw mapped;
 }
}
function parseOutput(data,{update=false,sectionCount=0}={}){
 try{
  if(sectionCount){validateSectionBodies(data,sectionCount);return data;}
  if(!data||Object.keys(data).join(',')!=='content'||
   (update?(typeof data.content!=='string'||!data.content.isWellFormed()||!data.content.trim()||Buffer.byteLength(data.content)>1024*1024):!typed(data.content,16_000)))throw Error();
  return update?data.content:data.content.trim();
 }catch{throw Error('REPRESENTATIVE_CODEX_OUTPUT_INVALID');}
}

const absolute=path=>typeof path==='string'&&isAbsolute(path)&&normalize(path)===path;
async function verifyAuditDirectory(path){
 const st=await lstat(path);
 if(!st.isDirectory()||st.uid!==process.getuid()||(st.mode&0o077)||await realpath(path)!==path)throw Error();
}
async function prepareAudit(path,data,prompt){
 try{
  try{await verifyAuditDirectory(path);}
  catch(error){
   if(error?.code!=='ENOENT')throw error;
   await verifyAuditDirectory(dirname(path));
   await mkdir(path,{mode:0o700});
   await verifyAuditDirectory(path);
  }
  await writeFile(join(path,'input.json'),JSON.stringify(data),{flag:'wx',mode:0o600});
  await writeFile(join(path,'prompt.txt'),prompt,{flag:'wx',mode:0o600});
 }catch{throw Error('REPRESENTATIVE_AUDIT_UNAVAILABLE');}
}

/** Reuse the same local Codex sandbox/throttling profile for a typed, non-Markdown artifact. */
export async function executeTypedCodexDocument({
 codexPath=REPRESENTATIVE_CODEX_PATH,timeoutMs=120_000,signal,prompt,outputSchema,imageBytes=[],
}){
 if(!absolute(codexPath)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>300_000||
    typeof prompt!=='string'||Buffer.byteLength(prompt)>maxPromptBytes)throw Error('REPRESENTATIVE_CODEX_CONFIGURATION');
 if(signal?.aborted)throw Error('REPRESENTATIVE_CODEX_CANCELLED');
 try{accessSync(codexPath,constants.X_OK);}catch{throw Error('REPRESENTATIVE_CODEX_UNAVAILABLE');}
 const root=await mkdtemp(join(tmpdir(),'ngs-prop-design-'));
 try{
  if(!Array.isArray(imageBytes)||imageBytes.length>12||!imageBytes.every(x=>Buffer.isBuffer(x)&&0<x.length&&x.length<=8*1024*1024))
   throw Error('REPRESENTATIVE_CODEX_CONFIGURATION');
  const names=[];
  for(const [i,bytes] of imageBytes.entries()){
   const name='map-image-'+String(i+1).padStart(2,'0')+'.png';
   await writeFile(join(root,name),bytes,{flag:'wx',mode:0o600});names.push(name);
  }
  return await execute(codexPath,root,prompt,outputSchema,timeoutMs,signal,maxOutput,names);
 }finally{await rm(root,{recursive:true,force:true});}
}

export function createRepresentativeRenderer({codexPath=REPRESENTATIVE_CODEX_PATH,timeoutMs=120_000,auditDirectory,
 operation='concept.category-generate'}={}){
 if(operation!=='concept.category-generate')throw Error('WORKFLOW_PLAN_OPERATION_INVALID');
 if(!absolute(codexPath)||(auditDirectory!==undefined&&!absolute(auditDirectory))||
  !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>300_000)throw Error('REPRESENTATIVE_CODEX_CONFIGURATION');
 return async (input,{signal}={})=>{
  if(signal?.aborted)throw Error('REPRESENTATIVE_CODEX_CANCELLED');
  const update=Object.hasOwn(input??{},'source');
  const sections=!update&&Object.hasOwn(input??{},'requiredSections');
  if(!input||Object.keys(input).sort().join(',')!==(update?'categoryId,requirements,source,title':sections?'categoryId,outline,requiredSections,requirements,title':'categoryId,outline,requirements,title')||
   (sections&&!validRequiredSections(input.requiredSections))||
   !typed(input.categoryId,128)||!typed(input.title,120)||!typed(input.requirements,4000,update?1:0)||
   (update?(typeof input.source!=='string'||!input.source.isWellFormed()||!input.source.trim()||Buffer.byteLength(input.source)>1024*1024):!typed(input.outline,4000)))
   throw Error('WORKFLOW_CONCEPT_PROMPT_INPUT_INVALID');
  const data=update?{categoryId:input.categoryId,title:input.title,requirements:input.requirements,source:input.source}:
   {categoryId:input.categoryId,title:input.title,outline:input.outline,requirements:input.requirements,
    ...(sections?{requiredSections:[...input.requiredSections]}:{})};
  const purpose=update?conceptUpdateHeader:sections?conceptAddHeader:conceptHeader;
  const prompt=buildAuthoringPrompt({purpose,data,predefinedItems:sections?data.requiredSections:null,sectionBodies:sections});
  if(Buffer.byteLength(prompt)>(update?6*1024*1024+64*1024:maxPromptBytes))throw Error('WORKFLOW_PLAN_PROMPT_TOO_LARGE');
  try{accessSync(codexPath,constants.X_OK);}catch{throw Error('REPRESENTATIVE_CODEX_UNAVAILABLE');}
  const root=await mkdtemp(join(tmpdir(),'ngs-representative-'));
  try{
   const outputSchema=sections?sectionBodySchema(data.requiredSections.length):schema;
   if(auditDirectory!==undefined)await prepareAudit(auditDirectory,data,prompt);
   const response=await execute(codexPath,root,prompt,outputSchema,timeoutMs,signal,update?12*1024*1024:maxOutput);
   const content=parseOutput(response,{update,sectionCount:sections?data.requiredSections.length:0});
   if(auditDirectory!==undefined){
    try{await writeFile(join(auditDirectory,'result.json'),JSON.stringify({content}),{flag:'wx',mode:0o600});}
    catch{throw Error('REPRESENTATIVE_AUDIT_UNAVAILABLE');}
   }
   return content;
  }finally{await rm(root,{recursive:true,force:true});}
 };
}
