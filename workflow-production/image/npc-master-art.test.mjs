import test from 'node:test';
import assert from 'node:assert/strict';
import {npcMasterArtCategory,selectPublishedNpcMasterArt} from './npc-master-art.mjs';
const scoped={id:npcMasterArtCategory,fields:[
 {id:'item.role',label:'캐릭터 고유 설정과 공통 화풍의 역할',value:'외형과 화풍을 분리한다.'},
 {id:'item.ink',label:'먹선·색면·명암과 재질',value:'얇고 필요한 부분만 강조하는 먹선.'},
 {id:'item.review',label:'일관성 검수와 금지 표현',value:'균일한 검은 테두리를 피한다.'}]};
const doc=()=>({document:{projectId:'ProjectBS',sections:[{id:'expression',fields:[{id:'visualStyle',value:'굵은 외곽선'}]},structuredClone(scoped)],
 hierarchy:{archivedCategoryIds:[],archivedItems:[]}}});
test('selects exact NPC style without inheriting shared prop/background expression',()=>{
 const snapshot=doc();
 assert.match(selectPublishedNpcMasterArt(snapshot),/얇고 필요한/);
 assert.doesNotMatch(selectPublishedNpcMasterArt(snapshot),/굵은 외곽선/);
 snapshot.document.sections.pop();
 assert.throws(()=>selectPublishedNpcMasterArt(snapshot),/MASTER_ART_UNAVAILABLE/);
});
test('missing or archived field is not a viable guideline',()=>{
 const snapshot=doc();
 snapshot.document.hierarchy.archivedItems=[{categoryId:npcMasterArtCategory,itemId:'item.ink'}];
 assert.throws(()=>selectPublishedNpcMasterArt(snapshot),/MASTER_ART_UNAVAILABLE/);
});
