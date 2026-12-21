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

const allSource=fs.readFileSync(require("node:path").resolve(__dirname,"../../www/admin.html"),"utf8");
const manualSource=allSource.split("// ===== ポイント管理：ポイント手動付与 =====")[1].split("function adminCheckinDate(value)")[0];
test("manual adjustment accepts -1, rejects invalid values and zero balance, retries same id, keeps positive grant",async()=>{
 const map=new Map(),requests=[];let balance=5, fail=true;
 function session(){
  const els=new Map(),el=id=>{if(!els.has(id))els.set(id,new El());return els.get(id);};
  const storage={getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
  const context={document:{getElementById:el,querySelector:el,createElement:()=>new El()},localStorage:storage,
    crypto,API_BASE:"https://test.invalid",authHeaders:()=>({}),qeRequest:async()=>({admin_grants_v1:true}),
    adminCheckinDate:x=>x,prompt:()=>"訂正",confirm:()=>true,
    fetch:async(url,opts)=>{
      if(url.endsWith("points-today"))return {ok:true,json:async()=>({ok:true,date_jst:"2026-12-21",device_count:0,total_added:0,manual_history_available:true,devices:[],adjustments:[]})};
      if(url.endsWith("device-info"))return {ok:true,json:async()=>({device_id:"dev",current_points:balance})};
      const p=JSON.parse(opts.body);requests.push({url,p});
      if(url.endsWith("points-adjust")){
        if(fail){fail=false;balance--;throw Error("lost reply");}
        return {ok:true,json:async()=>({ok:true,points_before:5,points_after:4,current_points:balance})};
      }
      balance+=p.points;return {ok:true,json:async()=>({ok:true,current_points:balance})};
    }};
  vm.createContext(context);vm.runInContext(source+"\n"+manualSource,context);return {el,context};
 }
 const set=(a,amount)=>{a.el("add-points-device-id").value="dev";a.el("add-points-amount").value=String(amount);};
 let a=session();
 for(const amount of [-2,0,21,1.5]){set(a,amount);await a.el("add-points-btn").click();}
 assert.equal(requests.length,0);
 set(a,-1);await a.el("add-points-btn").click();
 assert.match(a.el("add-points-msg").textContent,/結果未確認/);
 assert.equal(balance,4);assert.equal(requests[0].p.expected_points,5);assert.equal(requests[0].p.delta,-1);
 a=session();set(a,-1);await a.el("add-points-btn").click();
 assert.equal(requests[0].p.request_id,requests[1].p.request_id);assert.equal(balance,4);
 assert.match(a.el("add-points-msg").textContent,/補正完了/);
 balance=0;set(a,-1);await a.el("add-points-btn").click();assert.equal(requests.length,2);assert.match(a.el("add-points-msg").textContent,/0ポイント/);
 set(a,20);await a.el("add-points-btn").click();assert.match(requests[2].url,/add-points$/);assert.equal(balance,20);
});
