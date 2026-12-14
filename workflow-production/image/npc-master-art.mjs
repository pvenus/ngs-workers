// The registered NPC-only guide. Background, props and scene renderers keep their own master inputs.
export const npcMasterArtCategory='category.add.4ba227a1a35a4d94b410143177e45571';
const heading='# NPC 이미지 공통 화풍';
const expected=['캐릭터 고유 설정과 공통 화풍의 역할','먹선·색면·명암과 재질','일관성 검수와 금지 표현'];
const fail=()=>{throw Error('NPC_DESIGN_MASTER_ART_UNAVAILABLE');};
export function selectPublishedNpcMasterArt(snapshot){
 const doc=snapshot?.document,archived=snapshot?.schemaVersion==='ngs.concept-reference.v1'?[]:doc?.hierarchy?.archivedCategoryIds,archivedItems=doc?.hierarchy?.archivedItems??[];
 if(doc?.projectId!=='ProjectBS'||!Array.isArray(doc.sections)||!Array.isArray(archived)||
    !Array.isArray(archivedItems)||archived.includes(npcMasterArtCategory)||
    archivedItems.some(x=>x?.categoryId===npcMasterArtCategory&&x.itemId==='content'))return fail();
 const candidates=doc.sections.filter(s=>s?.id===npcMasterArtCategory);
 if(candidates.length!==1||!Array.isArray(candidates[0].fields))return fail();
 const fields=candidates[0].fields.filter(f=>f?.id==='content');
 const text=fields[0]?.value;
 if(fields.length!==1||typeof text!=='string'||!text.isWellFormed()||Buffer.byteLength(text)>128*1024)return fail();
 const markdown=text.replaceAll('\r\n','\n').trim();
 const lines=markdown.split('\n');
 const headings=lines.flatMap((line,i)=>line.startsWith('## ')?[[line.slice(3),i]]:[]);
 if(lines[0]!==heading||headings.length!==expected.length||
    headings.some(([label,i],index)=>label!==expected[index]||!lines.slice(i+1,headings[index+1]?.[1]).join('\n').trim()))return fail();
 return markdown;
}
