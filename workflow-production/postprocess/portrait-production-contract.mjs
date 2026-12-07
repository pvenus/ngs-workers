import {directionRepairSchema,validateDirectionRepair} from './portrait-eight-contract.mjs';
export const productionType='npc.portrait.production-stage';
export const productionDirections=['center','n','ne','e','se','s','sw','w','nw'];
export const productionStages=['original','quarter','pixel-source','pixel'];
export const spritePortraitStages=Object.freeze(['sprite-quarter','sprite-pixel']);
export const productionKey=(stage,direction)=>'portrait_prod_'+stage.replace('-','_')+'_'+direction;
export function productionGraph(payload){
 if(payload.schemaVersion===directionRepairSchema)return directionRepairGraph(payload);
 if([eightExpansionSchema,sixExpansionSchema].includes(payload.schemaVersion))return expansionGraph(payload);
 return [];
}
export const productionRef=({npcId,sourceId,direction,stage})=>'binari/npcs/'+npcId+'/assets/portraits/expansions/'+sourceId+'/'+direction+'/'+stage+'.png';

export const eightExpansionSchema='ngs.npc-portrait-eight-way.v2';
export const sixExpansionSchema='ngs.npc-portrait-six-way.v1';
export function expansionGraph(payload){
 if(![eightExpansionSchema,sixExpansionSchema].includes(payload.schemaVersion)||!Array.isArray(payload.portraits))return [];
 return payload.portraits.flatMap((source,i)=>productionDirections.filter(d=>payload.schemaVersion!==sixExpansionSchema||!['e','w'].includes(d)).flatMap(direction=>{
  const k=stage=>'portrait8p_'+i+'_'+productionKey(stage,direction).slice(14);
  const task=(stage,depends,workerType)=>({key:k(stage),input:{npcId:payload.npcId,sourceId:source.id,sourceSha256:source.sha256,stage,direction},
   depends,workerType});
  const standard=productionStages.flatMap((stage,j)=>{
   if(j===0&&direction==='center')return [];
   const depends=j===0||(j===1&&direction==='center')?null:k(productionStages[j-1]);
   return [task(stage,depends,(stage==='quarter'||stage==='pixel')?'postprocess':'image')];
  });
  if(payload.schemaVersion!==sixExpansionSchema||direction==='center')return standard;
  return [...standard,...spritePortraitStages.map(stage=>task(stage,k('original'),'postprocess'))];
 }));
}

export function directionRepairGraph(payload){
 validateDirectionRepair(payload);
 const {npcId,portrait,target,reference,requirements}=payload;
 const key=stage=>'portrait8p_0_'+productionKey(stage,target.direction).slice(14);
 return productionStages.map((stage,j)=>({key:key(stage),input:{npcId,sourceId:portrait.sourceId,sourceSha256:portrait.sourceSha256,
   stage,direction:target.direction,repair:{portraitRequestId:portrait.officialRequestId,targetSha256:target.sha256,reference,requirements}},
   depends:j===0?null:key(productionStages[j-1]),workerType:stage==='quarter'||stage==='pixel'?'postprocess':'image'}));
}
