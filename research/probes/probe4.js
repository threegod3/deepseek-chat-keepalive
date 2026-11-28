const fs=require("fs"), crypto=require("crypto");
const enc=new TextEncoder();
const sha3=(s)=>crypto.createHash("sha3-256").update(Buffer.from(s,"utf8")).digest("hex");
(async()=>{
 const {instance}=await WebAssembly.instantiate(fs.readFileSync("sha3.wasm"),{});
 const ex=instance.exports, mem=ex.memory;
 const alloc=(s)=>{const b=enc.encode(s);const p=ex.__wbindgen_export_0(b.length,1);new Uint8Array(mem.buffer).set(b,p);return{p,len:b.length};};
 const solve=(ch,pre,d)=>{const ret=ex.__wbindgen_add_to_stack_pointer(-16);const a=alloc(ch),b=alloc(pre);
  ex.wasm_solve(ret,a.p,a.len,b.p,b.len,d);const dv=new DataView(mem.buffer);
  const st=dv.getInt32(ret,true), ans=dv.getFloat64(ret+8,true);ex.__wbindgen_add_to_stack_pointer(16);return{st,ans};};
 const prefix="07fd9b346902d259ab77_1795846289408_";
 const trials=[
   ["00"+"f".repeat(62), 100000],
   ["0000"+"f".repeat(60), 1000000],
   [crypto.createHash("sha3-256").update("t1").digest("hex"), 144000],
 ];
 for (const [C,d] of trials) {
   const r=solve(C,prefix,d);
   // first n (from 0) whose sha3(prefix+n) < C
   let first=-1;
   for (let n=0;n<d;n++){ if (sha3(prefix+n) < C) { first=n; break; } }
   console.log("C="+C.slice(0,8)+".. d="+d, "wasm:", JSON.stringify(r), "firstH<C:", first,
     "hash@wasmAns:", r.ans>=0? sha3(prefix+r.ans).slice(0,8):"-");
 }
})();
