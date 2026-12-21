const {test}=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const source=fs.readFileSync(require("node:path").resolve(__dirname,"../../www/admin.html"),"utf8").split("// ===== 当日のポイント加算・管理者補正 =====")[1].split("// ===== ポイント管理：ポイント手動付与 =====")[0];
class El {
 constructor(){this.children=[];this.dataset={};this.style={};this.value="";this.hidden=false;this.disabled=false;this._text="";this.handlers={};}
 set textContent(s){this._text=String(s);this.children=[];}get textContent(){return this._text+this.children.map(c=>c.textContent).join("");}
 addEventListener(s,f){this.handlers[s]=f;} append(...e){this.children.push(...e);}
 replaceChildren(){this.children=[];this._text="";} click(){return this.handlers.click?.();}
}
test("list renders, failed mutation retains request ID, reload retries same ID, zero and unavailable guarded",async()=>{
 const map=new Map(),requests=[];let balance=5, failure=true, available=true;
 function session(){
  const els=new Map(),el=id=>{if(!els.has(id))els.set(id,new El());return els.get(id);};
  const storage={getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const context={document:{getElementById:el,querySelector:el,createElement:()=>new El()},localStorage:storage,
    crypto,grantBusy:false,adminGrantKey:"grant",API_BASE:"https://test.invalid",authHeaders:()=>({}),
    adminCheckinDate:x=>x,prompt:()=>"訂正",confirm:()=>true,
    fetch:async(url,opts)=>{
      if(url.endsWith("points-today")){
        if(!available)return {ok:false,status:404,json:async()=>({})};
        return {ok:true,json:async()=>({ok:true,date_jst:"2026-12-21",device_count:1,total_added:1,manual_history_available:true,devices:[{device_id:"dev",current_points:balance,added_points:1,visit_points:1}],adjustments:[]})};
      }
      const p=JSON.parse(opts.body);requests.push(p);if(failure){failure=false;balance--;throw Error("lost reply");}
      return {ok:true,json:async()=>({ok:true,points_before:5,points_after:4,current_points:balance})};
    }};
  vm.createContext(context);vm.runInContext(source,context);return {el,context};
 }
 let a=session();await vm.runInContext("loadTodayPoints()",a.context);
 assert.match(a.el("points-today-list").textContent,/現在 5pt/);
 await vm.runInContext("startPointAdjustment('dev',5,-1)",a.context);
 assert.match(a.el("points-today-message").textContent,/結果未確認/);
 assert.equal(a.el("points-today-retry").hidden,false);
 a=session();vm.runInContext("syncPointPending()",a.context);
 assert.equal(a.el("points-today-retry").hidden,false);
 await vm.runInContext("submitPointAdjustment()",a.context);
 assert.equal(requests[0].request_id,requests[1].request_id);
 assert.equal(balance,4);assert.equal(a.el("points-today-retry").hidden,true);
 assert.match(a.el("points-today-list").textContent,/現在 4pt/);
 assert.equal(vm.runInContext("pointButtons('dev',0).children[0].disabled",a.context),true);
 available=false;await vm.runInContext("loadTodayPoints()",a.context);
 assert.match(a.el("points-today-summary").textContent,/未反映/);
 await vm.runInContext("startPointAdjustment('dev',4,-1)",a.context);
 assert.equal(requests.length,2);
});
