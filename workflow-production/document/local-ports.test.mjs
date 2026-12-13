import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import test from 'node:test';
import {localPorts,requestLocalJson} from './local-ports.mjs';

test('closed port is unsent; an accepted request with a broken ACK remains ambiguous',async t=>{
 const peer=createServer((req,res)=>{req.resume();req.on('end',()=>res.destroy());});
 await new Promise(resolve=>peer.listen(0,'127.0.0.1',resolve));
 const port=peer.address().port;
 const args={port,path:'/v1/npcs/ownership/workflow-plan-overview',method:'POST',body:{},deadline:1500};
 await assert.rejects(requestLocalJson(args),{message:'DOCUMENT_WORKER_LOCAL_TRANSPORT',pdsTransportKind:'connection_reset'});
 await new Promise(resolve=>peer.close(resolve));
 await assert.rejects(requestLocalJson(args),{message:'DOCUMENT_PDS_CONNECT_REFUSED_BEFORE_SEND'});
});

test('assembly loopback retains only exact allowlisted failure proofs on assembly POST routes',async t=>{
 let error={error:'ASSEMBLY_PROP_UNAVAILABLE'};
 const server=createServer((req,res)=>{req.resume();res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify(error));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const params={port:server.address().port,method:'POST',body:{},deadline:1000};
 const path='/v1/assemblies/ownership/workflow-assembly/read';
 await assert.rejects(requestLocalJson({...params,path}),{message:'ASSEMBLY_PROP_UNAVAILABLE',pdsHttpStatus:409});
 await assert.rejects(requestLocalJson({...params,path:'/read'}),{message:'DOCUMENT_WORKER_LOCAL_TRANSPORT',pdsHttpStatus:409});
 error={error:'ASSEMBLY_PROP_UNAVAILABLE',detail:'do not expose'};
 await assert.rejects(requestLocalJson({...params,path}),{message:'DOCUMENT_WORKER_LOCAL_TRANSPORT',pdsTransportKind:'unexpected_assembly_error_response',pdsHttpStatus:409});
});

test('Actor revision conflicts retain a precise error only on the Actor publish route',async t=>{
 let error={error:'ACTOR_REVISION_OR_PIN_CONFLICT'};
 const server=createServer((req,res)=>{req.resume();res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify(error));});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const args={port:server.address().port,method:'POST',body:{},deadline:1000};
 const path='/v1/actors/ownership/workflow-actor';
 await assert.rejects(requestLocalJson({...args,path}),{message:'ACTOR_REVISION_OR_PIN_CONFLICT',pdsHttpStatus:409});
 await assert.rejects(requestLocalJson({...args,path:path+'/read'}),{message:'DOCUMENT_WORKER_LOCAL_TRANSPORT',pdsHttpStatus:409});
 error={error:'ACTOR_REVISION_OR_PIN_CONFLICT',detail:'not a terminal proof'};
 await assert.rejects(requestLocalJson({...args,path}),{message:'DOCUMENT_WORKER_LOCAL_TRANSPORT',pdsHttpStatus:409});
});

test('Story revision conflicts retain a precise error only on the Story publish route',async t=>{
 const server=createServer((req,res)=>{
  req.resume();res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify({error:'STORY_REVISION_OR_PIN_CONFLICT'}));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const args={port:server.address().port,method:'POST',body:{},deadline:1000};
 const path='/v1/stories/ownership/workflow-story';
 await assert.rejects(requestLocalJson({...args,path}),{message:'STORY_REVISION_OR_PIN_CONFLICT',pdsHttpStatus:409});
 await assert.rejects(requestLocalJson({...args,path:path+'/result'}),{message:'DOCUMENT_WORKER_LOCAL_TRANSPORT',pdsHttpStatus:409});
});
