/* NFC visit UI. Never treats URL navigation as a scan. */
(function(){
"use strict";
const CUTOFF=Date.parse("2027-02-01T00:00:00+09:00");
const API="https://kanatake-api.la-kofu.workers.dev";
const LINK_ORIGIN="https://kimura-jane.github.io", LINK_PATH="/kanatae-app/nfc/";
const el=id=>document.getElementById(id);
let policy=null, device="", reader=null, controller=null, starting=false, scanning=false, busy=false, active=false, generation=0, policySeq=0, expires=0, nativeAvailable=false, nativeBackground=false;
let onRead=null;
function beforeCutoff(){return Date.now()<CUTOFF && (!policy || Date.parse(policy.server_time)<CUTOFF);}
function qrAllowed(){return policy?.qr_exception===true || (beforeCutoff() && policy?.qr_allowed!==false);}
function nfcEnabled(){return policy?.nfc_enabled===true;}
function supportsWebNfc(){return typeof window.NDEFReader==="function" && window.isSecureContext;}
function bridge(){return window.Capacitor?.Plugins?.KanatakeNfc;}
function parseTagUrl(raw,serial,source){
  let url;
  try{url=new URL(raw);}catch{return null;}
  if(url.origin!==LINK_ORIGIN||url.pathname!==LINK_PATH||url.username||url.password||url.search)return null;
  const params=new URLSearchParams(url.hash.slice(1)),k=params.get("k"),m=params.get("m");
  if([...params.keys()].length!==2||!k||!m||!/^[0-9a-f]{64}$/.test(k))return null;
  const match=/^([0-9a-f]{14})x([0-9a-f]{6})$/i.exec(m);
  if(!match)return null;
  const uid=match[1].toLowerCase();
  if(serial && serial.replace(/[:-]/g,"").toLowerCase()!==uid)return null;
  if(!serial && source!=="ios_background")return null;
  return {checkin_method:"nfc",nfc_uid:uid,nfc_counter:match[2].toLowerCase(),nfc_token:k,nfc_source:source};
}
function render(){
  const allowed=qrAllowed(), nfc=nfcEnabled()&&(nativeAvailable||supportsWebNfc())&&!(policy?.qr_exception&&!nativeAvailable&&!supportsWebNfc());
  el("qr-visit-panel").hidden=!allowed;
  el("qr-transition-note").hidden=!(beforeCutoff()&&nfcEnabled());
  el("nfc-visit-panel").hidden=!nfc;
  el("nfc-visit-start").hidden=!nfc||scanning||(nativeAvailable&&nativeBackground&&!el("nfc-visit-start").dataset.fallback);
  el("visit-policy-message").textContent=!allowed&&!nfc?"NFC受付には対応端末と最新版のアプリが必要です。QR利用については店舗へご確認ください。":"";
}
function stop(){
  generation++;controller?.abort();controller=null;reader=null;starting=false;scanning=false;
  render();
}
async function dispatch(payload){
  if(!payload||busy||!nfcEnabled()||!onRead)return;
  busy=true;
  try{await onRead(payload);}finally{busy=false;}
}
async function scan(){
  if(starting||scanning||!active||!nfcEnabled())return;
  if(nativeAvailable){
    try{await bridge().scan();}
    catch{el("nfc-visit-message").textContent="NFCを読み取れませんでした。もう一度お試しください。";}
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
async function autoScan(){
  if(!active||!nfcEnabled()||nativeAvailable||!supportsWebNfc()||document.hidden)return;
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
  try{
    const res=await fetch(API+"/checkin-policy",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({device_id:id}),cache:"no-store",signal:AbortSignal.timeout(6000)});
    if(!res.ok)return;
    const p=await res.json();
    if(p.ok!==true||typeof p.qr_allowed!=="boolean"||typeof p.qr_exception!=="boolean"||typeof p.nfc_enabled!=="boolean"||!Number.isFinite(Date.parse(p.server_time)))return;
    if(seq!==policySeq||id!==device)return;
    policy=p;
    try{localStorage.setItem("kanatake_visit_policy_v1",JSON.stringify({device,policy}));}catch{}
  }catch{}finally{
    if(seq===policySeq&&id===device){if(!nfcEnabled()&&scanning)stop();render();autoScan();}
  }
}
async function init(id,callback){
  if(!id)return;
  device=id;onRead=callback;policy=cachedPolicy();
  try{
    if(window.Capacitor?.isNativePlatform?.()&&window.Capacitor?.isPluginAvailable?.("KanatakeNfc")){
      const cap=await bridge().capabilities();
      nativeAvailable=cap.available===true;nativeBackground=cap.background===true;
      if(nativeAvailable){
        await bridge().addListener("tagRead",event=>{
          const source=event.source;
          if(!["ios_background","ios_reader"].includes(source))return;
          const payload=parseTagUrl(event.url,event.uid||"",source);
          if(payload)dispatch(payload).catch(()=>{});
        });
        // A native pending-read API is required for cold launches; never use window.location as proof.
        const pending=await bridge().takePending();
        await refresh();
        for(const event of pending.events||[]){
          if(!["ios_background","ios_reader"].includes(event.source))continue;
          const payload=parseTagUrl(event.url,event.uid||"",event.source);
          if(payload)await dispatch(payload);
        }
      }
    }
  }catch{nativeAvailable=false;nativeBackground=false;}
  render();await refresh();
}
function enter(){active=true;render();refresh();autoScan();}
function leave(){active=false;stop();}
el("nfc-visit-start").addEventListener("click",scan);
document.addEventListener("visibilitychange",()=>{if(document.hidden){stop();}else if(active){refresh();autoScan();}});
window.addEventListener("online",()=>{if(active)refresh();});
window.KanatakeVisit={init,enter,leave,qrAllowed,parseTagUrl,refresh};
})();
