let backgroundDrainInFlight=false;
async function drainBackgroundReads(){
  if(backgroundDrainInFlight||!nativeAvailable||!nativeBackground||!active||!nfcEnabled()||busy||document.hidden)return;
  backgroundDrainInFlight=true;
  try{
    for(let i=0;i<4;i++){
      if(!active||!nfcEnabled()||busy||document.hidden)break;
      const result=await bridge().takeBackgroundRead();
      const event=result?.events?.[0];
      if(!event||typeof event.id!=="string"||!event.id)break;
      const payload=event.source==="ios_background"&&parseTagUrl(event.url,"","ios_background");
      // Malformed bridge records never enqueue; acknowledge them only to unblock the inbox.
      if(!payload){
        await bridge().ackBackgroundRead({id:event.id});
        continue;
      }
      if(await dispatch(payload)!==true)break;
      await bridge().ackBackgroundRead({id:event.id});
      el("nfc-visit-message").textContent="NFC通知からタグを読み取りました";
    }
  }catch{
    // Keep unacknowledged reads transiently for the next normal foreground/policy check.
  }finally{
    backgroundDrainInFlight=false;
  }
}
