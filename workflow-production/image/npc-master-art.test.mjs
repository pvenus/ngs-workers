import test from 'node:test';
import assert from 'node:assert/strict';
import {npcMasterArtCategory,selectPublishedNpcMasterArt} from './npc-master-art.mjs';
const content=['# NPC 이미지 공통 화풍','## 캐릭터 고유 설정과 공통 화풍의 역할','외형과 화풍을 분리한다.',
 '## 먹선·색면·명암과 재질','얇고 필요한 부분만 강조하는 먹선.',
 '## 일관성 검수와 금지 표현','균일한 검은 테두리를 피한다.'].join('\n\n');
const doc=()=>({document:{projectId:'ProjectBS',sections:[{id:'expression',fields:[{id:'visualStyle',value:'굵은 외곽선'}]},
 {id:npcMasterArtCategory,fields:[{id:'content',label:'내용',value:content}]}],hierarchy:{archivedCategoryIds:[]}}});
test('selects the published NPC guide without inheriting prop/background expression',()=>{
 const snapshot=doc();
 assert.equal(selectPublishedNpcMasterArt(snapshot),content);
 assert.doesNotMatch(selectPublishedNpcMasterArt(snapshot),/굵은 외곽선/);
 snapshot.document.sections.pop();
 assert.throws(()=>selectPublishedNpcMasterArt(snapshot),/MASTER_ART_UNAVAILABLE/);
});
test('archived or incomplete guides cannot override master art',()=>{
 const snapshot=doc();
 snapshot.document.hierarchy.archivedItems=[{categoryId:npcMasterArtCategory,itemId:'content'}];
 assert.throws(()=>selectPublishedNpcMasterArt(snapshot),/MASTER_ART_UNAVAILABLE/);
 const incomplete=doc();incomplete.document.sections[1].fields[0].value=content.replace('얇고 필요한 부분만 강조하는 먹선.','');
 assert.throws(()=>selectPublishedNpcMasterArt(incomplete),/MASTER_ART_UNAVAILABLE/);
});
test('new scoped NPC guide requires its exact role without a legacy group catalog',()=>{
 const snapshot=doc();
 snapshot.schemaVersion='ngs.concept-reference.v1';
 delete snapshot.document.hierarchy;
 assert.equal(selectPublishedNpcMasterArt(snapshot),content);
 snapshot.document.sections[1].id='other';
 assert.throws(()=>selectPublishedNpcMasterArt(snapshot),/MASTER_ART_UNAVAILABLE/);
});
