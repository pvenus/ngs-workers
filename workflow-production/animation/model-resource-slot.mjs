import {createServer} from 'node:net';
import {once} from 'node:events';
export async function acquireHostSlot(port){
 const server=createServer(socket=>socket.destroy());
 server.listen({host:'127.0.0.1',port,exclusive:true});
 await once(server,'listening');
 return {port:server.address().port,release:()=>new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))};
}
export async function tryModelResourceSlot(){
 try{return await acquireHostSlot(18078);}
 catch(error){if(error?.code==='EADDRINUSE')return null;throw error;}
}
