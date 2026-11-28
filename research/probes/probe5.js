const crypto=require("crypto");
const want={ "abc":"f841106c601ce9be9bc38525e90d4178d47f21dd8eb9f238fc55ffaa4ca94506", "":"e594808bc5b7151ac160c6d39a02e0a8e261ed588578403099e3561dc40c26b3", "hello world":"d3861d3283d610f532813c30dd15162c6980aed6d34f05aa26caac9baf306f95" };
const H=(alg,buf)=>crypto.createHash(alg).update(buf).digest("hex");
console.log("algs:", crypto.getHashes().filter(h=>/sha3|keccak|shake/i.test(h)).join(","));
const variants={
 "sha3-256(x)": (x)=>H("sha3-256", Buffer.from(x)),
 "sha3-256(x+\\0)": (x)=>H("sha3-256", Buffer.from(x+"\0")),
 "sha3-256(hex(x))": (x)=>H("sha3-256", Buffer.from(Buffer.from(x).toString("hex"))),
 "sha3-512(x)[:32]": (x)=>H("sha3-512", Buffer.from(x)).slice(0,64),
 "sha3-256(reverse x)": (x)=>H("sha3-256", Buffer.from([...Buffer.from(x)].reverse())),
 "double sha3": (x)=>H("sha3-256", Buffer.from(H("sha3-256", Buffer.from(x)),"hex")),
 "sha3-256(x)+0x0000": (x)=>H("sha3-256", Buffer.concat([Buffer.from(x),Buffer.from([0,0])])),
 "sha256(x)": (x)=>H("sha256", Buffer.from(x)),
 "keccak via shake": (x)=>crypto.createHash("shake256",{outputLength:32}).update(Buffer.from(x)).digest("hex"),
};
for (const [k,f] of Object.entries(variants)) {
  const res = Object.keys(want).map(x=> f(x)===want[x]);
  console.log(k.padEnd(24), JSON.stringify(res));
}
