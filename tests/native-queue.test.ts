import { test } from 'node:test';
import assert from 'node:assert/strict';
import { submitToQueue, requestReceipt, type WorkerSubmission } from '../src/client/ui/native/queue-receipt.js';
import type { Net } from '../src/client/net.js';
import type { QueueClientMsg, ServerMsg } from '../src/shared/protocol.js';

test('queue acknowledgements belong to the originating draft and are never inferred from another socket', async()=>{
  const messages=new Set<(msg:ServerMsg)=>void>();
  const statuses=new Set<(up:boolean)=>void>();
  const sent:Extract<QueueClientMsg,{t:'queue.add'}>[]=[];
  const net:Pick<Net,'up'|'send'|'onMessage'|'onStatus'>={
    up:true,
    onMessage(listener){messages.add(listener);return ()=>{messages.delete(listener)}},
    onStatus(listener){statuses.add(listener);return ()=>{statuses.delete(listener)}},
    send(m){if(m.t==='queue.add')sent.push(m)},
  };
  const first=submitToQueue(net,{t:'queue.add',prompt:' Save '});
  const second=submitToQueue(net,{t:'queue.add',prompt:'second'});
  assert.equal(sent[0].prompt,' Save ');
  assert.notEqual(sent[0].requestId,sent[1].requestId);
  for(const notify of messages)notify({t:'queue.receipt',requestId:sent[1].requestId!,saved:true});
  assert.equal(await second,true);
  assert.equal(messages.size,1);
  for(const notify of messages)notify({t:'queue.receipt',requestId:sent[0].requestId!,saved:false});
  assert.equal(await first,false);
  const pending=submitToQueue(net,{t:'queue.add',prompt:'unsure'});
  for(const change of statuses)change(false);
  assert.equal(await pending,undefined);
  assert.equal(messages.size,0);
  assert.equal(statuses.size,0);
  net.up=false;
  assert.equal(await submitToQueue(net,{t:'queue.add',prompt:'offline'}),undefined);
  assert.equal(sent.length,3);
});

test('worker receipts are scoped to their own operation and distinct from a queue receipt', async()=>{
  let listen: ((msg:ServerMsg)=>void) | undefined;
  let requestId: string | undefined;
  const net:Pick<Net,'up'|'send'|'onMessage'|'onStatus'>={
    up:true, onMessage(listener){listen=listener;return ()=>{listen=undefined}},
    onStatus(){return ()=>{}},
    send(m){if ('requestId' in m) requestId=m.requestId;},
  };
  const work:WorkerSubmission[]=[{t:'worker.spawn',deskId:'d1',prompt:' first '},
    {t:'worker.prompt',workerId:'worker',prompt:' second '},{t:'station.prompt',deskId:'board',prompt:' third '}];
  for (const m of work) {
    const pending=requestReceipt(net,m);
    assert.ok(requestId);
    listen!({t:'queue.receipt',requestId,saved:true});
    listen!({t:'worker.receipt',requestId:'other',saved:true});
    assert.ok(listen);
    listen!({t:'worker.receipt',requestId,saved:false});
    assert.equal(await pending,false);
    assert.equal(listen,undefined);
  }
  net.send=()=>{throw new Error('offline')};
  assert.equal(await requestReceipt(net,work[0]),undefined);
  assert.equal(listen,undefined);
});
