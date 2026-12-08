import {saveReservationClearSql} from './sqlite-busy-retry.mjs';
import {DatabaseSync} from 'node:sqlite';
import {lstatSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute,resolve} from 'node:path';

export function protectSchema(db){
 const names=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r=>r.name);
 if(names.length!==2||names[0]!=='workflow_runs'||names[1]!=='workflow_tasks')throw Error('WORKFLOW_PRESET_DB_SCHEMA');
}
export function assertDatabasePath(dbPath){
 if(typeof dbPath!=='string'||!isAbsolute(dbPath)||resolve(dbPath)!==dbPath||realpathSync(dbPath)!==dbPath)
  throw Error('WORKFLOW_PRESET_DB_PATH');
 const parent=lstatSync(dirname(dbPath)),file=lstatSync(dbPath);
 if(!parent.isDirectory()||(parent.mode&0o077)||parent.uid!==process.getuid()||
    !file.isFile()||file.nlink!==1||(file.mode&0o777)!==0o600||file.uid!==process.getuid())
  throw Error('WORKFLOW_PRESET_DB_PATH');
}

export const workflowTaskRetryDelayMs=600_000;
export const workflowTaskMaxRetries=3;

// Read the active ledger capability once per SQLite connection. During a
// coordinated rollout an old ledger still safely enforces its original cap.
const retryPolicy=new WeakMap();
function hasRetryPolicy(db){
 if(!retryPolicy.has(db))retryPolicy.set(db,db.prepare('PRAGMA table_info(workflow_tasks)').all().some(c=>c.name==='retry_limit'));
 return retryPolicy.get(db);
}
// Installations can roll out workers before the additive ledger migration.
// A prerequisite only qualifies when its task belongs to this run and has completed.
const dependencySchema=new WeakMap();
export function workflowDependenciesCompletedSql(db,alias='workflow_tasks'){
 if(!/^[a-z][a-z0-9_]*$/.test(alias))throw Error('WORKFLOW_DEPENDENCY_SQL_ALIAS');
 if(!dependencySchema.has(db)){
  const columns=new Set(db.prepare('PRAGMA table_info(workflow_tasks)').all().map(c=>c.name));
  dependencySchema.set(db,['depends_on_task_id',...[2,3,4,5].map(i=>'depends_on_task_id_'+i)].filter(c=>columns.has(c)));
 }
 return dependencySchema.get(db).map(column=>
  `(${alias}.${column} IS NULL OR EXISTS (SELECT 1 FROM workflow_tasks dependency_task
   WHERE dependency_task.task_id=${alias}.${column} AND dependency_task.official_request_id=${alias}.official_request_id
    AND dependency_task.status='completed'))`).join(' AND ')||'1';
}

/** Use the stored cap and SQLite's clock; never reopen legacy exhausted rows. */
export function workflowTaskEligibleSql(db,alias=''){
 if(alias!==''&&!/^[a-z][a-z0-9_]*$/.test(alias))throw Error('WORKFLOW_RETRY_SQL_ALIAS');
 const p=alias?alias+'.':'';
 const pinned=hasRetryPolicy(db),cap=pinned?p+'retry_limit':workflowTaskMaxRetries;
 const wait=pinned?`(CASE ${p}retry_limit WHEN 30 THEN 60000 ELSE ${workflowTaskRetryDelayMs} END)`:workflowTaskRetryDelayMs;
 return `(${p}status='pending' OR (${p}status='failed' AND ${p}retry_count<${cap} AND ${p}updated_at<=CAST(unixepoch('subsec')*1000 AS INTEGER)-${wait})) AND ${workflowDependenciesCompletedSql(db,alias||'workflow_tasks')}`;
}

// SQLite SET expressions read the old state, and this assignment runs inside the exact claim UPDATE.
export const workflowTaskRetrySetSql="retry_count=retry_count+CASE WHEN status='failed' THEN 1 ELSE 0 END";

/** Candidate discovery is read only; the exact claim transaction is authoritative. */
export function nextWorkflowTaskFromPath(dbPath,{workerType,taskType,taskKey,predecessorKey,alsoCompleted=null,requestType=null,accept=null}){
 const name=value=>typeof value==='string'&&/^[a-z][a-z0-9._-]*$/.test(value);
 if(!name(workerType)||!name(taskType)||!name(taskKey)||(predecessorKey!==null&&!name(predecessorKey)))
  throw Error('WORKFLOW_POLL_SCOPE_REQUIRED');
 if(requestType!==null&&!name(requestType)||accept!==null&&typeof accept!=='function')throw Error('WORKFLOW_POLL_SCOPE_REQUIRED');
 if(alsoCompleted!==null&&(!name(alsoCompleted.taskKey)||!name(alsoCompleted.taskType)||!name(alsoCompleted.workerType)))
  throw Error('WORKFLOW_POLL_SCOPE_REQUIRED');
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath,{readOnly:true,timeout:1500});
 try{
  protectSchema(db);
  const extra=alsoCompleted?
   [alsoCompleted.taskKey,alsoCompleted.taskType,alsoCompleted.workerType]:[];
  const candidates=db.prepare(`SELECT t.task_id AS taskId, t.official_request_id AS officialRequestId${accept?",r.request_type AS requestType,r.payload":""}
   FROM workflow_tasks t JOIN workflow_runs r USING(official_request_id)
   WHERE r.state='planned' AND r.reason IS NULL AND ${workflowTaskEligibleSql(db,'t')} AND t.result_ref IS NULL
    AND (? IS NULL OR r.request_type=?)
    AND t.worker_type=? AND t.task_type=? AND t.task_key=?
    AND ((? IS NULL AND t.depends_on_task_id IS NULL) OR
     EXISTS (SELECT 1 FROM workflow_tasks p WHERE p.task_id=t.depends_on_task_id
      AND p.official_request_id=t.official_request_id AND p.task_key=? AND p.status='completed'))
    ${alsoCompleted?`AND EXISTS (SELECT 1 FROM workflow_tasks a WHERE a.official_request_id=t.official_request_id
     AND a.task_key=? AND a.task_type=? AND a.worker_type=? AND a.status='completed')`:''}
   ORDER BY r.registered_at,t.official_request_id,t.task_id${accept?'':' LIMIT 1'}`);
  const params=[requestType,requestType,workerType,taskType,taskKey,predecessorKey,predecessorKey,...extra];
  if(!accept)return candidates.get(...params)??null;
  for(const {taskId,officialRequestId,requestType:kind,payload} of candidates.iterate(...params))
   if(accept(kind,payload))return {taskId,officialRequestId};
  return null;
 }finally{db.close();}
}

// Presentation-only evidence for the exact failed attempt. Older worker and
// OPS builds can keep using the ledger without knowing about this column.
const blockedReasons=new Set(['source_conflict','tool_unavailable','tool_denied','output_unverified','policy_blocked','unspecified']);
export function blockedEvidence(db, error, stamp){
 const sql=blockedStampSql(db,error);
 if(!sql)return {sql:'',args:[]};
 const exists=()=>db.prepare('PRAGMA table_info(workflow_tasks)').all().some(c=>c.name==='blocked_detail');
 if(!exists()){
  try{db.exec('ALTER TABLE workflow_tasks ADD COLUMN blocked_detail TEXT');}
  catch(e){if(!exists())throw e;}
 }
 const reason=error?.message==='NODE_IMAGE_REQUEST_SOURCE_CONFLICT'?'source_conflict':
  blockedReasons.has(error?.blockReason)?error.blockReason:'unspecified';
 const result={sql:sql+',blocked_detail=?',args:[stamp,stamp+':'+reason]};
 const detail=reason==='source_conflict'&&error?.blockPrompt;
 if(detail&&typeof detail.plate==='string'&&/^[a-z][a-z-]{0,31}$/.test(detail.plate)&&
    (detail.prompt===null||typeof detail.prompt==='string'&&Buffer.byteLength(detail.prompt)<=48000)&&
    typeof detail.transparent==='boolean'&&Number.isInteger(detail.referenceCount)&&detail.referenceCount>=0&&detail.referenceCount<=8){
  const recorded=()=>db.prepare('PRAGMA table_info(workflow_tasks)').all().some(c=>c.name==='blocked_image_prompt');
  if(!recorded()){
   try{db.exec('ALTER TABLE workflow_tasks ADD COLUMN blocked_image_prompt TEXT');}
   catch(e){if(!recorded())throw e;}
  }
  const {plate,prompt,transparent,referenceCount}=detail;
  result.sql+=',blocked_image_prompt=?';
  result.args.push(JSON.stringify({stamp,plate,prompt,transparent,referenceCount}));
 }
 return result;
}
function blockedStampSql(db,error){
 const code=error?.message??'';
 const providerBlocked=['WORKFLOW_IMAGE_CLI_REPORTED_BLOCKED','NODE_IMAGE_NATIVE_BLOCKED_RECOVER_ONLY',
  'NODE_IMAGE_REQUEST_SOURCE_CONFLICT','REPRESENTATIVE_CODEX_REPORTED_BLOCKED'].includes(code);
 const invalidHalf=error?.blockReason==='output_unverified'&&
  (['WORKFLOW_IMAGE_OUTPUT_INVALID','NPC_SPRITESHEET_PNG_INVALID','NPC_SPRITESHEET_PNG_SIZE_INVALID',
    'NPC_SPRITESHEET_HALF_LAYOUT_INVALID','NPC_SPRITESHEET_HALF_DECODE_INVALID'].includes(code)||
   /^NPC_SPRITESHEET_HALF_CELL_[1-8]_ALPHA_INVALID$/u.test(code));
 if(!providerBlocked&&!invalidHalf)return '';
 const exists=()=>db.prepare('PRAGMA table_info(workflow_tasks)').all().some(c=>c.name==='blocked_at');
 if(!exists()){
  try{db.exec('ALTER TABLE workflow_tasks ADD COLUMN blocked_at INTEGER');}
  catch(e){if(!exists())throw e;}
 }
 return ',blocked_at=?';
}

/** Terminal execution failure, never a transition into retry or a request-level status. */
export function markWorkflowTaskFailed(db,{taskId,officialRequestId,claimStamp,workerType,error}){
 if(typeof taskId!=='string'||!taskId||typeof officialRequestId!=='string'||!officialRequestId||
    typeof workerType!=='string'||!workerType||!Number.isSafeInteger(claimStamp)||claimStamp<1||
    claimStamp>=Number.MAX_SAFE_INTEGER)throw Error('WORKFLOW_FAILURE_CLAIM_REQUIRED');
 const stamp=Math.max(Date.now(),claimStamp+1);
 const blocked=['document','image'].includes(workerType)?blockedEvidence(db,error,stamp):{sql:'',args:[]};
 return db.prepare(`UPDATE workflow_tasks SET status='failed',updated_at=?${blocked.sql}${saveReservationClearSql(db)}
  WHERE task_id=? AND official_request_id=? AND worker_type=? AND status='running'
   AND updated_at=? AND result_ref IS NULL`)
  .run(stamp,...blocked.args,taskId,officialRequestId,workerType,claimStamp).changes===1;
}

// Merge the already-eligible head of each worker lane. Request registration
// time is immutable; task updated_at is only an eligibility/retry clock.
// Lane order breaks ties only inside the same parent request.
export function oldestRunnable(dbPath, candidates) {
 const ready=candidates.filter(Boolean);
 const ids=[...new Set(ready.map(task=>task.officialRequestId))];
 if(ids.length<=1)return ready;
 assertDatabasePath(dbPath);
 const db=new DatabaseSync(dbPath,{readOnly:true,timeout:1500});
 try {
  const parents=db.prepare(`SELECT official_request_id FROM workflow_runs
   WHERE state='planned' AND official_request_id IN (${ids.map(()=>'?').join(',')})
   ORDER BY registered_at,official_request_id`).all(...ids);
  const ranks=new Map(parents.map((row,i)=>[row.official_request_id,i]));
  return ready.filter(task=>ranks.has(task.officialRequestId))
   .sort((a,b)=>ranks.get(a.officialRequestId)-ranks.get(b.officialRequestId));
 }finally{db.close();}
}
