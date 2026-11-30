const insist=(ok,error)=>{if(!ok)throw Error(error);};
export async function local(route,{body,rawBody,port=8030,signal,timeout=30000,binary=false,maxBinaryBytes,maxJsonBytes,onRejected}={}){
 insist(rawBody===undefined||Buffer.isBuffer(rawBody)&&body===undefined,'ANIMATION_PDS_REQUEST_TYPE');
 const response=await fetch('http://127.0.0.1:'+port+route,{method:body||rawBody?'POST':'GET',redirect:'error',
  headers:rawBody?{'Content-Type':'application/octet-stream'}:body?{'Content-Type':'application/json'}:{},
  body:rawBody??(body?JSON.stringify(body):undefined),
  signal:AbortSignal.any([AbortSignal.timeout(timeout),...(signal?[signal]:[])])});
 const recognizedReject=typeof onRejected==='function'&&response.status===422&&maxJsonBytes;
 insist(response.ok||recognizedReject,'ANIMATION_PDS_HTTP_'+response.status);
 if(binary){
  if(!maxBinaryBytes)return Buffer.from(await response.arrayBuffer());
  insist(/^image\/png(?:\s*;|$)/i.test(response.headers.get('Content-Type')??'')&&response.body,'ANIMATION_PDS_RESPONSE_TYPE');
  const size=response.headers.get('Content-Length');
  insist(size===null||/^\d+$/.test(size)&&Number(size)<=maxBinaryBytes,'ANIMATION_PDS_RESPONSE_SIZE');
  let total=0;const pieces=[];
  for await(const chunk of response.body){total+=chunk.length;insist(total<=maxBinaryBytes,'ANIMATION_PDS_RESPONSE_SIZE');pieces.push(chunk);}
  return Buffer.concat(pieces);
 }
 if(maxJsonBytes){
  insist(/^application\/json(?:\s*;|$)/i.test(response.headers.get('Content-Type')??'')&&response.body,
   'ANIMATION_PDS_RESPONSE_TYPE');
  const size=response.headers.get('Content-Length');
  insist(size===null||/^\d+$/.test(size)&&Number(size)<=maxJsonBytes,'ANIMATION_PDS_RESPONSE_SIZE');
  const parts=[];let total=0;
  for await(const chunk of response.body){
   total+=chunk.length;
   insist(total<=maxJsonBytes,'ANIMATION_PDS_RESPONSE_SIZE');parts.push(chunk);
  }
  const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts)));
  if(recognizedReject){
   onRejected(value); // only a positively authenticated scoped pre-write rejection is definite
   throw Error('ANIMATION_PDS_HTTP_'+response.status);
  }
  return value;
 }
 return response.json();
}
