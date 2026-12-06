import {createHash} from 'node:crypto';
import {createBackgroundLayerRenderer,createBackgroundDecompositionPlanner} from './portrait-renderer.mjs';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const sha=s=>typeof s==='string'&&/^[a-f0-9]{64}$/u.test(s);
const containsClaim=(id,key,claim)=>claim?.requestId===id && claim?.stage===key;
const conceptId='category.add.f32e8c81a6de299eb8dca2007545cdfc';
export const adaptiveBackgroundStages=Object.freeze(['source','plan','separate','verify','publish']);
export const adaptiveBackgroundConceptId=conceptId;

/**
 * Acquires the source and computes a structured plan through the same pinned
 * native Codex image runner as today's production stage. The caller supplies
 * PDS-backed checkpoint operations; we never overwrite a pinned original.
 */
export function createAdaptiveBackgroundImageStages(config,{render=createBackgroundLayerRenderer(config),plan=createBackgroundDecompositionPlanner(config)}={}){
 return {
  async source(claim,{signal}={}){
   const id=claim?.requestId, doc=claim?.design;
   if(!/^request\.official\.[a-f0-9]{64}$/u.test(id??'')||!containsClaim(id,'source',claim)||
      !doc||doc.categoryId!==conceptId||typeof doc.markdown!=='string'||!sha(doc.sha256)||digest(doc.markdown)!==doc.sha256||
      !claim.title?.trim()||!claim.brief?.trim())
    throw Error('BACKGROUND_ADAPTIVE_SOURCE_CLAIM_INVALID');
   const brief='Paint the complete opaque reference scene in one coherent view. Keep objects and their occlusion readable: later stages will separate visible original pixels, not redraw new companion images. '+claim.brief;
   const raw=await render({title:claim.title,prompt:brief,design:doc,role:'original',originalSha256:null},{signal});
   if(!Buffer.isBuffer(raw)||!raw.length)throw Error('BACKGROUND_ADAPTIVE_SOURCE_UNCONFIRMED');
   return {requestId:id,stage:'source',sha256:digest(raw),bytes:raw};
  },
  async plan(claim,source,{signal}={}){
   const id=claim?.requestId;
   if(!/^request\.official\.[a-f0-9]{64}$/u.test(id??'')||!containsClaim(id,'plan',claim)||
      !containsClaim(id,'source',source)||!sha(claim.sourceSha256)||claim.sourceSha256!==source?.sha256||
      !Buffer.isBuffer(source.bytes)||digest(source.bytes)!==source.sha256)
    throw Error('BACKGROUND_ADAPTIVE_PLAN_SOURCE_UNCONFIRMED');
   const output=await plan({originalSha256:source.sha256,originalBase64:source.bytes.toString('base64'),brief:claim.brief},{signal});
   if(output?.schemaVersion!=='ngs.background-layer-semantic-plan.v1'||output.originalSha256!==source.sha256||
      !Array.isArray(output.parts)||output.parts.length<1||output.parts.length>24)
    throw Error('BACKGROUND_ADAPTIVE_PLAN_UNCONFIRMED');
   return {requestId:id,stage:'plan',sourceSha256:source.sha256,plan:output};
  }
 };
}
