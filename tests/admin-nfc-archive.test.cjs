const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const html = require("node:fs").readFileSync(require("node:path").join(__dirname,"../www/admin.html"),"utf8");
const source = html.slice(html.indexOf("function adminCheckinDate("),html.indexOf("const qe="));
const uid="04000000000001";
const tag=(key,enabled=0,revoked=false)=>({uid,generation:key.repeat(64),label:"②",enabled,revoked});

class Element {
  constructor(id=""){this.id=id;this.children=[];this.dataset={};this.attrs={};this.value="";this.textContent="";this.isConnected=true;}
  append(...items){this.children.push(...items);}
  replaceChildren(){for(const child of this.children)child.isConnected=false;this.children=[];this.textContent="";}
  setAttribute(k,v){this.attrs[k]=v;}
  hasAttribute(k){return Object.hasOwn(this.attrs,k);}
  addEventListener(name,fn){this[name]=fn;}
  querySelectorAll(){return this.children.flatMap(c=>[c,...c.querySelectorAll()]);}
  scrollIntoView(){}
}

function setup(){
  const els=new Map();
  function el(id){if(!els.has(id))els.set(id,new Element(id));return els.get(id);}
  const state={tags:[tag("a",1),tag("b"),tag("c",0,true)],allow:true,accept:true,posts:[],dialogs:[]};
  const list=el("nfc-tag-list");
  el("nfc-tag-card").append(list,el("nfc-tag-register"));
  const ctx={API_BASE:"https://example.invalid",authHeaders:()=>({}),
    document:{createElement:()=>new Element(),getElementById:el,querySelector:el},
    confirm(s){state.dialogs.push(s);return state.accept;},
    async fetch(url,opts){
      assert.equal(url,ctx.API_BASE+"/admin/nfc-tags");
      if(opts.method==="POST"){
        const body=JSON.parse(opts.body);state.posts.push(body);
        if(state.conflict)return {ok:false,status:409,json:async()=>({error:"有効なタグは停止してから削除してください。"})};
        if(body.action==="archive")state.tags=state.tags.filter(t=>t.uid!==body.uid||t.generation!==body.generation);
        else state.tags.find(t=>t.generation===body.generation).enabled=body.enabled;
        return {ok:true,json:async()=>({ok:true})};
      }
      if(state.offline)throw Error("offline");
      return {ok:true,json:async()=>({ok:true,tags:state.tags,...(state.allow?{can_archive:true}:{})})};
    }};
  vm.runInNewContext(source,ctx);
  const button=(i,name="一覧から削除")=>list.children[i].querySelectorAll().find(e=>e.textContent===name);
  return {state,el,list,button,load:ctx.loadNfcTags};
}
test("archive requires confirmation and targets only the selected stopped key generation",async()=>{
  const {state,list,button,load}=setup();await load();
  assert.equal(button(0),undefined);
  assert.equal(button(1).disabled,false);assert.equal(button(2).disabled,false);
  state.accept=false;await button(1).click();
  assert.equal(state.posts.length,0);assert.match(state.dialogs[0],/②.*?\n.*04000000000001.*bbbbbbbb/);
  state.accept=true;const remove=button(1);await Promise.all([remove.click(),remove.click()]);
  assert.deepEqual(state.posts,[{uid,generation:"b".repeat(64),action:"archive"}]);
  await load();assert.equal(list.children.length,2);
  assert.equal(button(0),undefined);await button(1).click();assert.equal(list.children.length,1);
  await button(0,"停止する").click();assert.equal(button(0).disabled,false);
  await button(0).click();assert.match(list.textContent,/ありません/);
});
test("legacy Worker leaves deletion disabled, even after busy state clears",async()=>{
  const {state,button,el,load}=setup();state.allow=false;await load();
  assert.equal(button(1).disabled,true);assert.equal(el("nfc-tag-archive-note").hidden,false);
  await button(1).click();assert.equal(state.posts.length,0);assert.equal(state.dialogs.length,0);
  state.allow=true;await load();assert.equal(button(1).disabled,false);assert.equal(el("nfc-tag-archive-note").hidden,true);
});
test("a rejection keeps the row; failed reload after success clears stale controls",async()=>{
  const {state,button,list,el,load}=setup();await load();state.conflict=true;await button(1).click();
  assert.equal(list.children.length,3);assert.match(el("nfc-tag-msg").textContent,/停止/);
  state.conflict=false;state.offline=true;await button(1).click();
  assert.equal(list.children.length,0);assert.match(el("nfc-tag-msg").textContent,/一覧更新/);
  state.offline=false;await load();assert.equal(list.children.length,2);
});
