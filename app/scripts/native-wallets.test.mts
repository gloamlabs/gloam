import assert from "node:assert/strict";
import test from "node:test";
import { connectExtension, discoverProviders, fundFromExtension, observeProviders } from "../src/lib/starknetPrivacy/nativeWallet";
import { injectedSolana } from "../src/lib/solanaInjected";
import { connectSolana, reconnectSolana, signOnlySolana, signSolanaMessage, watchSolanaAccount } from "../src/lib/solanaWallet";
import { Keypair, Transaction, SystemProgram } from "@solana/web3.js";

const chain = "0x534e5f5345504f4c4941";
function provider(id = "bramble") {
  const events = new Map<string, () => void>();
  const calls: unknown[] = [];
  const p = {
    name: id, id, selected: "0x123", chain,
    on(key: string, fn: () => void) { events.set(key, fn); },
    off(key: string) { events.delete(key); },
    async request(call: {type: string; params?: unknown}) {
      if (call.type === "wallet_requestAccounts") return p.selected ? [p.selected] : [];
      if (call.type === "wallet_requestChainId") return p.chain;
      assert.ok(["wallet_addInvokeTransaction","wallet_strk20InvokeTransaction"].includes(call.type));
      calls.push(call.params);
      return {transaction_hash:"0x1234"};
    },
  };
  return { p, calls, events, wallet: discoverProviders({ starknet_bramble: p }, [])[0]! };
}
test("injected discovery accepts new wallet ids, ignores broken extensions, deduplicates aliases", () => {
  const bramble = provider().p;
  const items = discoverProviders({ starknet_bramble:bramble, starknet:bramble, starknet_argentX:provider("argentX").p,
    starknet_braavos:provider("braavos").p, starknet_other:provider("another").p,
    get starknet_locked() { throw Error(); }, ethereum:provider("evm").p }, []);
  assert.deepEqual(items.map(w => w.id), ["bramble","argentx","braavos","another"]);
});
test("standard providers can omit an id and still deduplicate injected aliases", async () => {
  const { p } = provider();
  const { request, on, off } = p;
  const found = discoverProviders({ starknet_bramble: p }, [{
    name: "Bramble", features: { "starknet:walletApi": { request, on, off } },
  }]);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.standard?.name, "Bramble");
  const session = await connectExtension(found[0]!, () => {});
  assert.equal(session.valid(), true);
  session.close();
});

test("late Wallet Standard registration, network event, disconnect and unregister", async () => {
  const host = Object.assign(new EventTarget(), {setTimeout, clearTimeout});
  const {p} = provider();
  let latest: ReturnType<typeof discoverProviders> = [];
  let listener: () => void = () => assert.fail();
  const stop = observeProviders(host as unknown as Window, items => { latest = items; });
  let remove = () => {};
  host.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", {detail: (api: { register(w: unknown): () => void }) => {
    remove = api.register({ name: "Other", features: {
      "starknet:walletApi":p, "standard:connect":{connect: async () => ({accounts:[{address:p.selected}]})},
      "standard:events":{on(_event: string, fn: () => void) { listener=fn; return () => {}; }},
    } });
  }}));
  const session = await connectExtension(latest[0]!, () => {});
  listener(); assert.equal(session.valid(),false);
  remove(); assert.equal(latest.length,0); stop();
});
test("a public transfer is one exact call, account events invalidate and remove listeners", async () => {
  const {wallet, events, calls} = provider();
  let changed = 0;
  const session = await connectExtension(wallet, () => { changed++; });
  assert.equal(await fundFromExtension(session,"0x456","0x789",(1n<<128n)+7n,"public"),"0x1234");
  assert.deepEqual(calls,[{calls:[{contract_address:"0x"+"456".padStart(64,"0"),entry_point:"transfer",
    calldata:["0x"+"789".padStart(64,"0"),"0x7","0x1"]}]}]);
  events.get("accountsChanged")!();
  assert.equal(changed,1); assert.equal(events.size,0);
  await assert.rejects(fundFromExtension(session,"0x456","0x789",1n,"public"));
  assert.equal(calls.length,1);
});
test("no invocation on wrong network, declined access, invalid amount or changed account", async () => {
  const {p, wallet, calls, events} = provider();
  p.chain="0x534e5f4d41494e";
  await assert.rejects(connectExtension(wallet,()=>{}),/Sepolia/);
  assert.equal(events.size,0);
  p.chain=chain; p.selected="";
  await assert.rejects(connectExtension(wallet,()=>{}));
  p.selected="0x123";
  const session=await connectExtension(wallet,()=>{});
  for(const value of [0n,-1n,1n<<256n]) await assert.rejects(fundFromExtension(session,"0x2","0x3",value,"public"));
  p.selected="0x456";
  await assert.rejects(fundFromExtension(session,"0x2","0x3",1n,"public"));
  p.selected="0x123";p.chain="0x1";
  await assert.rejects(fundFromExtension(session,"0x2","0x3",1n,"public"));
  events.get("networkChanged")!();
  assert.equal(session.valid(),false); assert.equal(calls.length,0);
});
const devnet="solana:devnet";
test("Solana chooses the requested network and rejects a wallet that only reports another", async () => {
  const wrong={address:"wrong",chains:["solana:mainnet"]};
  const right={address:"right",chains:[devnet]};
  const wallet={name:"example",icon:"",accounts:[wrong,right],chains:[devnet],features:{"standard:connect":{async connect(){return {accounts:wallet.accounts};}}}};
  const w={wallet,name:wallet.name,icon:""};
  assert.equal((await connectSolana(w,devnet)).address,"right");
  wallet.accounts.pop();
  await assert.rejects(connectSolana(w,devnet));
  assert.equal(await reconnectSolana(w,devnet),null);
});
test("legacy Solana uses a real local devnet signature, detects account changes and never broadcasts", async () => {
  const signer=Keypair.generate(), target=Keypair.generate().publicKey;
  const callbacks=new Map<string,()=>void>();
  let prompts=0;
  const p={ publicKey:signer.publicKey, async connect(){prompts++;},
    async signMessage(){return new Uint8Array(64);},
    async signTransaction(tx:Transaction) { tx.partialSign(signer);return tx; },
    on(k:string,f:()=>void){callbacks.set(k,f);},off(k:string){callbacks.delete(k);} };
  const [wallet]=injectedSolana({solflare:p,phantom:{solana:p}});
  const w={wallet:wallet!,name:wallet!.name,icon:""};
  await reconnectSolana(w,devnet);assert.equal(prompts,0);
  const a=await connectSolana(w,devnet);
  assert.equal(prompts,1);
  const tx=new Transaction({feePayer:signer.publicKey,recentBlockhash:target.toBase58()}).add(
    SystemProgram.transfer({fromPubkey:signer.publicKey,toPubkey:target,lamports:1}));
  const wire=tx.serialize({requireAllSignatures:false});
  assert.ok(Transaction.from(await signOnlySolana(w,a,wire,devnet)).verifySignatures());
  await assert.rejects(signOnlySolana(w,a,wire,"solana:mainnet"));
  const changes:(string|null)[]=[];
  const off=watchSolanaAccount(w,x=>changes.push(x),devnet);
  p.publicKey=target;callbacks.get("accountChanged")!();callbacks.get("disconnect")!();
  await assert.rejects(signSolanaMessage(w,a,new Uint8Array([1])));
  assert.deepEqual(changes,[target.toBase58(),null]);off();assert.equal(callbacks.size,0);
});

test("a rejected STRK20 transfer never falls back to public transfer", async () => {
  const {p,wallet} = provider();
  const request = p.request;
  const session = await connectExtension(wallet,()=>{});
  const types:string[] = [];
  p.request = async call => {
    types.push(call.type);
    if(call.type === "wallet_strk20InvokeTransaction") {
      assert.deepEqual(call.params,{actions:[{type:"transfer", amount:"0x2a",
        token:"0x"+"abc".padStart(64,"0"), recipient:"0x"+"def".padStart(64,"0")}]});
      throw Error("declined");
    }
    return request(call);
  };
  await assert.rejects(fundFromExtension(session,"0xabc","0xdef",42n,"private"),/declined/);
  assert.deepEqual(types,["wallet_requestAccounts","wallet_requestChainId","wallet_strk20InvokeTransaction"]);
  session.close();
});
