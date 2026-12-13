// Exact registered Binari master concept category. Other image families keep
// their existing master reads. Do not fall back to the shared expression fields.
export const npcMasterArtCategory='category.add.4ba227a1a35a4d94b410143177e45571';
const headings=['캐릭터 고유 설정과 공통 화풍의 역할','먹선·색면·명암과 재질','일관성 검수와 금지 표현'];
const fail=()=>{throw Error('NPC_DESIGN_MASTER_ART_UNAVAILABLE');};
export function selectPublishedNpcMasterArt(snapshot){
 const doc=snapshot?.document,archived=doc?.hierarchy?.archivedCategoryIds,archivedItems=doc?.hierarchy?.archivedItems;
 if(doc?.projectId!=='ProjectBS'||!Array.isArray(doc.sections)||!Array.isArray(archived)||
    !Array.isArray(archivedItems)||archived.includes(npcMasterArtCategory))return fail();
 const candidates=doc.sections.filter(s=>s?.id===npcMasterArtCategory);
 if(candidates.length!==1||!Array.isArray(candidates[0].fields))return fail();
 const markdown=headings.map(label=>{
  const fields=candidates[0].fields.filter(f=>f?.label===label &&
    !archivedItems.some(x=>x?.categoryId===npcMasterArtCategory&&x.itemId===f.id));
  const text=fields[0]?.value;
  if(fields.length!==1||typeof text!=='string'||!text.isWellFormed()||!text.trim())return fail();
  return '## '+label+'\n'+text;
 }).join('\n\n');
 if(Buffer.byteLength(markdown)>128*1024)return fail();
 return markdown;
}
