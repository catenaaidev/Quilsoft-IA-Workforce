import app from './app';
import { pollCorporateMailbox } from './graph';
import { synchronizeLoyal, tocaRevisarLoyal } from './loyal-sync';
import { sincronizarCatalogoLoyal } from './loyal-catalogo';
import { processDocument } from './processing';
import { recibirCorreoReenviado } from './recibir-correo';
import type { Bindings } from './types';
export { PurchaseWorkflow } from './workflow';
export { PurchaseAgent } from './agent';
export default {
 fetch:(request:Request,env:Bindings,ctx:ExecutionContext)=>app.fetch(request,env,ctx),
 async queue(batch:MessageBatch<{orderId:string;documentId:string;runId?:string}>,env:Bindings) {
  for(const message of batch.messages){
   try{
    await env.PURCHASE_WORKFLOW.create({id:`purchase-doc-${message.body.documentId}-${message.body.runId||"first"}`,params:message.body});
    message.ack();
   }catch(e){
    // Already-created Workflow => same document is being processed, do not launch twice.
    if(/already exists|conflict|duplicate/i.test(String(e)))message.ack();
    else {
     console.error('QUEUE_WORKFLOW_CREATE_FAILED', message.body.documentId, message.attempts, String((e as Error)?.message ?? e).slice(0, 300));
     // Respaldo: el Workflow solo envuelve processDocument. Si no se puede crear, se procesa acá.
     if(message.attempts>=2){
      try{ await processDocument(env,message.body.orderId,message.body.documentId); message.ack(); }
      catch(err){ console.error('QUEUE_DIRECT_PROCESS_FAILED', message.body.documentId, String((err as Error)?.message ?? err).slice(0, 300)); message.retry(); }
     } else message.retry();
    }
   }
  }
 },
 // Correos reenviados por Cloudflare Email Routing (alternativa a la lectura por Graph).
 async email(message:ForwardableEmailMessage,env:Bindings) {
  const raw=new Uint8Array(await new Response(message.raw).arrayBuffer());
  try{ await recibirCorreoReenviado(env,{from:message.from,to:message.to,raw,rechazar:(m)=>message.setReject(m)}); }
  catch(e){ console.error('EMAIL_FORWARD_FAILED',String((e as Error)?.message??e).slice(0,300)); message.setReject('Error al procesar el correo'); }
 },
 async scheduled(_event:ScheduledEvent,env:Bindings,ctx:ExecutionContext) {
  if(env.GRAPH_TENANT_ID&&env.GRAPH_CLIENT_ID&&env.GRAPH_CLIENT_SECRET&&env.GRAPH_MAILBOX)ctx.waitUntil(pollCorporateMailbox(env));
  // Cron checks mail every minute. Loyal: every 30 min on working hours (AR), every 4 h otherwise. Catalog: nightly.
  const ahora=new Date();
  if(tocaRevisarLoyal(ahora))ctx.waitUntil(synchronizeLoyal(env));
  // Catalog walk in chunks: every minute between 06:00 and 06:59 UTC (03 AR) until done; no-op once finished.
  if(ahora.getUTCHours()===6)ctx.waitUntil(sincronizarCatalogoLoyal(env).catch(()=>null));
 }
};
