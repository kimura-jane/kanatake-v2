/* NFC visit UI. Never treats URL navigation as a scan. */
(function(){
"use strict";
const API="https://kanatake-api.la-kofu.workers.dev";
const LINK_ORIGIN="https://kimura-jane.github.io", LINK_PATH="/kanatae-app/nfc/";
const el=id=>document.getElementById(id);
let policy=null, device="", reader=null, controller=null, starting=false, scanning=false, busy=false, active=false, generation=0, policySeq=0, nativeAvailable=false, nativeBackground=false;
let onRead=null, onUnavailable=null;
let draining=false, drainRequested=false, manualOpen=false;
let nativeAttempted=false, nativeRetry=false, nativeTask=null, nativeEpoch=0;
// The server decides when migration is ready; without a policy QR stays available.
function qrAllowed(){return policy?.qr_exception===true || policy?.qr_allowed!==false;}
function nfcEnabled(){return policy?.nfc_enabled===true;}
function supportsWebNfc(){return typeof window.NDEFReader==="function" && window.isSecureContext;}
function bridge(){return window.Capacitor?.Plugins?.KanatakeNfc;}
function parseTagUrl(raw,serial,source){
  if(typeof raw!=="string"||!raw.startsWith(LINK_ORIGIN+LINK_PATH+"#"))return null;
  const parts=/^#k=([0-9a-f]{64})&m=([0-9a-fA-F]{14}x[0-9a-fA-F]{6})$/.exec(raw.slice((LINK_ORIGIN+LINK_PATH).length));
  if(!parts)return null;
  const [,k,m]=parts;
  const uid=m.slice(0,14).toLowerCase();
  if(typeof serial!=="string"||!["ios_reader","ios_background","android_webnfc"].includes(source))return null;
  if(serial && serial.replace(/[:-]/g,"").toLowerCase()!==uid)return null;
  if(!serial && source!=="ios_background")return null;
  return {checkin_method:"nfc",nfc_uid:uid,nfc_counter:m.slice(15).toLowerCase(),nfc_token:k,nfc_source:source};
}
function render(){
  const allowed=qrAllowed(), nfc=nfcEnabled()&&(nativeAvailable||supportsWebNfc())&&!(policy?.qr_exception&&!nativeAvailable&&!supportsWebNfc());
  if(!allowed&&!el("qr-visit-panel").hidden)document.dispatchEvent(new Event("kanatake:stopqr"));
  el("qr-visit-panel").hidden=!allowed;
  el("qr-transition-note").hidden=!(allowed && nfcEnabled() && policy?.qr_exception!==true);
  el("nfc-visit-panel").hidden=!nfc;
  el("nfc-visit-start").hidden=!nfc||scanning||(nativeAvailable&&(!nativeRetry||manualOpen));
  el("visit-policy-message").textContent=!allowed&&!nfc?"NFC受付には対応端末と最新版のアプリが必要です。QR利用については店舗へご確認ください。":"";
}
function stop(){
  generation++;controller?.abort();controller=null;reader=null;starting=false;scanning=false;
  render();
}
async function dispatch(payload,afterStore){
  if(!payload||busy||!nfcEnabled()||!onRead)return;
  busy=true;
  try{return await onRead(payload,afterStore);}finally{busy=false;}
}
// Receive only a CoreNFC activity queued by the native bridge. Never read window.location.
// An OS notification can launch onto any tab. Keep the receipt until locally persisted.
async function drainBackgroundReads(policyChecked=false){
  if(!nativeAvailable||!nativeBackground||document.hidden||manualOpen||(!policyChecked&&!nfcEnabled()))return;
  if(draining){drainRequested=true;return;}
  draining=true;
  try{
    for(let n=0;n<4;n++){
      if(document.hidden||manualOpen||busy)break;
      const event=(await bridge().takeBackgroundRead())?.events?.[0];
      if(!event||typeof event.id!=="string"||!event.id)break;
      const acknowledge=()=>bridge().ackBackgroundRead({id:event.id});
      const payload=event.source==="ios_background"&&parseTagUrl(event.url,"","ios_background");
      if(!payload){await acknowledge();continue;}
      if(!nfcEnabled()){
        // A first-time offline launch has no approved policy. Never silently show Home
        // or send a token to an API that has not enabled NFC. Keep the native TTL.
        onUnavailable?.(policy?.nfc_enabled===false?"NFC受付は現在停止中です。":"初回のNFC受付には通信が必要です。");
        break;
      }
      const saved=await dispatch({...payload,nfc_event_id:event.id,nfc_received_at:event.receivedAt},acknowledge);
      if(!saved)break;
    }
  }catch{
    // No payloads in logs; a later foreground event can retry an unacknowledged receipt.
  }finally{
    draining=false;
    if(drainRequested){drainRequested=false;void drainBackgroundReads();}
  }
}
async function scan(){
  if(starting||scanning||!active||!nfcEnabled()||busy||manualOpen)return;
  if(nativeAvailable){
    const button=el("nfc-visit-start"), message=el("nfc-visit-message");
    const stamp=nativeEpoch;
    nativeAttempted=true;nativeRetry=false;manualOpen=true;
    button.disabled=true;render();
    message.textContent="iPhoneの上部をお店のタグに近づけてください";
    try{
      nativeTask=Promise.resolve(bridge().scan());
      const event=await nativeTask;
      if(stamp!==nativeEpoch||!active||!nfcEnabled())return;
      // Keep a completed native read even if visibility changed during delivery.
      const payload=event?.source==="ios_reader"&&parseTagUrl(event.url,event.uid||"","ios_reader");
      if(!payload){
        nativeRetry=true;
        message.textContent="お店のタグをもう一度読み取ってください";
        return;
      }
      message.textContent="タグを読み取りました";
      await dispatch(payload);
    }catch(error){
      if(stamp!==nativeEpoch||!active||!nfcEnabled())return;
      nativeRetry=true;
      message.textContent=error?.code==="NFC02"?"読み取りをキャンセルしました":"タグを1枚だけ近づけて、もう一度お試しください";
    }finally{
      button.disabled=false;
      manualOpen=false;nativeTask=null;render();
      await drainBackgroundReads();
      // Re-entry may have finished its policy refresh during cancellation.
      if(stamp!==nativeEpoch && active && !nativeAttempted)void autoScan();
    }
    return;
  }
  if(!supportsWebNfc())return;
  const myGeneration=++generation;
  starting=true;
  const ctl=new AbortController();controller=ctl;
  try{
    const instance=new NDEFReader();reader=instance;
    instance.addEventListener("reading",event=>{
      if(myGeneration!==generation||!active||!nfcEnabled()||busy)return;
      const records=event.message.records;
      if(records.length!==1||records[0].recordType!=="url")return;
      const raw=new TextDecoder().decode(records[0].data);
      const payload=parseTagUrl(raw,event.serialNumber,"android_webnfc");
      if(payload)dispatch(payload).catch(()=>{});
      else el("nfc-visit-message").textContent="店舗のNFCタグを読み取ってください。";
    });
    instance.addEventListener("readingerror",()=>{if(myGeneration===generation)el("nfc-visit-message").textContent="もう一度タグにタッチしてください。";});
    await instance.scan({signal:ctl.signal});
    if(myGeneration!==generation||!active){ctl.abort();return;}
    scanning=true;el("nfc-visit-message").textContent="お店のマークにスマホをタッチ";
  }catch{
    if(myGeneration===generation){el("nfc-visit-message").textContent="NFCをオンにして読み取りを開始してください。";ctl.abort();controller=null;reader=null;}
  }finally{if(myGeneration===generation){starting=false;render();}}
}
async function prepareQr(){
  nativeAttempted=true;nativeRetry=false;nativeEpoch++;
  const task=nativeTask;
  if(task){
    try{await bridge().cancelScan();}catch{}
    try{await task;}catch{}
  }
  render();
}
async function autoScan(){
  if(!active||!nfcEnabled()||document.hidden)return;
  if(nativeAvailable){
    if(!nativeAttempted&&!manualOpen&&!busy&&!draining)await scan();
    return;
  }
  if(!supportsWebNfc())return;
  try{const p=await navigator.permissions.query({name:"nfc"});if(p.state==="granted")await scan();}catch{}
}
function cachedPolicy(){
  try{const c=JSON.parse(localStorage.getItem("kanatake_visit_policy_v1")||"null");
    if(c?.device===device&&typeof c.policy?.qr_allowed==="boolean"&&typeof c.policy?.qr_exception==="boolean"&&typeof c.policy?.nfc_enabled==="boolean")return c.policy;
  }catch{}
  return null;
}
async function refresh(){
  if(!device)return;
  const seq=++policySeq, id=device;
  const abort=new AbortController();
  const timeout=setTimeout(()=>abort.abort(),6000);
  try{
    const res=await fetch(API+"/checkin-policy",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({device_id:id}),cache:"no-store",signal:abort.signal});
    if(!res.ok)return;
    const p=await res.json();
    if(p.ok!==true||typeof p.qr_allowed!=="boolean"||typeof p.qr_exception!=="boolean"||typeof p.nfc_enabled!=="boolean"||!Number.isFinite(Date.parse(p.server_time)))return;
    if(seq!==policySeq||id!==device)return;
    policy=p;
    try{localStorage.setItem("kanatake_visit_policy_v1",JSON.stringify({device,policy}));}catch{}
  }catch{}finally{
    clearTimeout(timeout);
    if(seq===policySeq&&id===device){
      if(!nfcEnabled()){if(scanning)stop(); if(nativeTask)void prepareQr();}
      render();
      await drainBackgroundReads(true);
      if(seq===policySeq&&id===device)void autoScan();
    }
  }
}
async function init(id,callback,unavailable){
  if(!id)return;
  device=id;onRead=callback;onUnavailable=unavailable;policy=cachedPolicy();
  try{
    if(window.Capacitor?.isNativePlatform?.()&&window.Capacitor?.isPluginAvailable?.("KanatakeNfc")){
      const cap=await bridge().capabilities();
      nativeAvailable=cap.available===true;nativeBackground=cap.background===true;
      if(nativeAvailable&&nativeBackground){
        el("nfc-visit-start").textContent="もう一度読み取る";
        el("nfc-visit-message").textContent="iPhoneの上部をお店のタグに近づけてください";
        await bridge().addListener("backgroundReadReady",()=>{
          if(manualOpen && !busy){
            // Invalidation completes asynchronously. The scan finally block drains the inbox.
            void prepareQr();
          }else if(nfcEnabled())void drainBackgroundReads();
          else void refresh();
        });
        void drainBackgroundReads();
      }
    }
  }catch{nativeBackground=false;}
  render();await refresh();
}
function enter(){
  if(!active){nativeAttempted=busy;nativeRetry=false;}
  active=true;render();void refresh();
}
function leave(){active=false;void prepareQr();stop();}
el("nfc-visit-start").addEventListener("click",scan);
document.addEventListener("visibilitychange",()=>{
  if(document.hidden){stop();return;}
  if(active||nativeBackground){void refresh();}
});
window.addEventListener("online",()=>{if(active||nativeBackground)refresh();});
window.KanatakeVisit={init,enter,leave,qrAllowed,parseTagUrl,refresh,prepareQr};
})();
