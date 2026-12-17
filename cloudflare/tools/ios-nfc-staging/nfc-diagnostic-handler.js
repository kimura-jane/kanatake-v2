  if(nativeAvailable){
    const button=el("nfc-visit-start"), message=el("nfc-visit-message");
    if(button.disabled)return;
    button.disabled=true;
    message.textContent="iPhoneの上部をタグ1枚に近づけてください";
    const failureText=Object.assign(Object.create(null),{
      NFC01:"このiPhoneでNFCを開始できませんでした",
      NFC02:"読み取りはキャンセルされました",
      NFC03:"タグを読み取る前に時間切れになりました",
      NFC04:"タグは1枚だけ近づけてください",
      NFC05:"検証用とは異なる種類のタグです",
      NFC06:"タグと接続できませんでした。近づけたまま再試行してください",
      NFC07:"タグのNDEFを読み取れませんでした。離さずに再試行してください",
      NFC08:"タグにURLレコードが1件だけ入っているか確認してください",
      NFC09:"タグのリンク先が検証アプリの指定と違います",
      NFC10:"タグの鍵またはMirrorの書式が合いません",
      NFC11:"タグのUIDとMirrorのUIDが一致しません",
      NFC12:"iPhoneがNFC読み取りを中断しました",
      NFC13:"アプリが読み取り結果を受け付けられませんでした",
      NFC14:"前のNFC読み取りを終了中です。少し待って再試行してください"
    });
    try{
      const event=await bridge().scan();
      const payload=event?.source==="ios_reader"&&parseTagUrl(event.url,event.uid||"","ios_reader");
      if(!payload || !nfcEnabled() || busy || !active){
        message.textContent=failureText.NFC13+"（NFC13）";
        return;
      }
      message.textContent="タグを読み取りました";
      await dispatch(payload);
    }catch(error){
      const value=error?.code;
      const code=typeof value==="string"&&Object.hasOwn(failureText,value)?value:"NFC12";
      message.textContent=failureText[code]+"（"+code+"）";
    }finally{
      button.disabled=false;
    }
    return;
  }
