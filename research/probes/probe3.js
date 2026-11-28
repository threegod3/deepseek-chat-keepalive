const fs=require("fs"), crypto=require("crypto");
const enc=new TextEncoder(), dec=new TextDecoder();
const C={challenge:"ef294cdeef8b6bece7cf56e70ebbe3f23c3d2ba9bde4142941126a1221a79956",salt:"07fd9b346902d259ab77",difficulty:144000,expire_at:1795846289408};
(async()=>{
 const {instance}=await WebAssembly.instantiate(fs.readFileSync("sha3.wasm"),{});
 const ex=instance.exports, mem=ex.memory;
 const alloc=(s)=>{const b=enc.encode(s);const p=ex.__wbindgen_export_0(b.length,1);new Uint8Array(mem.buffer).set(b,p);return{p,len:b.length};};
 const solve=(ch,pre,d)=>{const ret=ex.__wbindgen_add_to_stack_pointer(-16);const a=alloc(ch),b=alloc(pre);
  ex.wasm_solve(ret,a.p,a.len,b.p,b.len,d);const dv=new DataView(mem.buffer);
  const st=dv.getInt32(ret,true), ans=dv.getFloat64(ret+8,true);ex.__wbindgen_add_to_stack_pointer(16);return{st,ans};};
 const sha3=(s)=>crypto.createHash("sha3-256").update(Buffer.from(s,"utf8")).digest("hex");
 const prefix=`${C.salt}_${C.expire_at}_`;
 const t0=Date.now();
 const r=solve(C.challenge, prefix, C.difficulty);
 console.log("solve:", JSON.stringify(r), "ms:", Date.now()-t0);
 const H=sha3(prefix+r.ans);
 console.log("H   =", H);
 console.log("C   =", C.challenge);
 console.log("C-1 =", (BigInt("0x"+C.challenge)-1n).toString(16));
 console.log("H<C:", H < C.challenge, " H<=C:", H <= C.challenge);
 const hb=BigInt("0x"+H), cb=BigInt("0x"+C.challenge);
 console.log("hb<cb:", hb<cb, " diff(C-H):", (cb-hb).toString(16));
 // how many tries does H<C take?
 let n=0; for(;n<200;n++){ if(sha3(prefix+n) < C.challenge) break; }
 console.log("first n with H<C:", n);
 // leading zero bits comparison
 let lz=0; for(let i=0;i<64;i++){const x=parseInt(H[i],16)^parseInt(C.challenge[i],16); if(x===0){lz+=4;continue;} lz+=Math.clz32(x)-28; break;}
 console.log("xor leading zero bits:", lz);
})();
