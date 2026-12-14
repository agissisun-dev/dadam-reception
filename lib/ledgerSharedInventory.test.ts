import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { parseNote } from "./ledgerRules";
import { previewNoteEdit } from "./ledgerEditRules";
import type { CabinetItem, LedgerCode, LedgerItem } from "./types";
const item = (id:number,name:string,kind:CabinetItem["kind"]="supply"):CabinetItem => ({id,name,kind,clinic:null,unit:"개",active:true,min_stock:0,sort_order:0,created_at:""});
const code = (group:LedgerCode["group"]):LedgerCode => ({id:1,code:"핫팩",name:"핫팩",group,cabinet_item_id:null,decoction_kind:null,per_day:null,active:true,sort_order:0,created_at:""});
describe("V19 shared inventory ledger resolution",()=>{
 it.each(["other","treatment","cabinet"] as const)("links exact shared supply names even in %s codes",group=>{
  expect(parseNote("핫팩2개",[code(group)],[item(1,"핫팩")]).items[0]).toMatchObject({group:"cabinet",cabinet_item_id:1,qty:2,unknown:false});
 });
 it("supports direct names, free items and the verified patch alias",()=>{
  expect(parseNote("한방파스3개(F)",[],[item(2,"한방파스")]).items[0]).toMatchObject({cabinet_item_id:2,qty:3,free:true});
  expect(parseNote("파스2장",[],[item(2,"한방파스")]).items[0]).toMatchObject({cabinet_item_id:2,qty:2,unknown:false});
 });
 it("does not infer archived, ambiguous, or decoction stock links",()=>{
  expect(parseNote("핫팩",[],[{...item(1,"핫팩"),active:false}]).items[0].cabinet_item_id).toBeNull();
  expect(parseNote("핫팩",[],[item(1,"핫팩"),item(2,"핫팩","treatment")]).items[0].cabinet_item_id).toBeNull();
  expect(parseNote("핫팩",[code("decoction")],[item(1,"핫팩")]).items[0].group).toBe("decoction");
 });
 it("keeps explicit links ahead of exact-name inference",()=>{
  expect(parseNote("핫팩",[{...code("cabinet"),cabinet_item_id:9}],[item(1,"핫팩")]).items[0].cabinet_item_id).toBe(9);
 });
 it("resolves N notes without clinic codes and ignores archived duplicates",()=>{
  const stock=[item(10,"핫팩"),item(14,"한방파스"),{...item(17,"핫팩"),active:false},{...item(18,"한방파스"),active:false},{...item(168,"파스"),active:false}];
  expect(parseNote("핫팩2개,파스2장",[],stock).items.map(i=>[i.cabinet_item_id,i.qty])).toEqual([[10,2],[14,2]]);
 });
 it("prefers a direct active patch name and refuses ambiguous alias targets",()=>{
  expect(parseNote("파스2장",[],[item(14,"한방파스"),item(20,"파스")]).items[0].cabinet_item_id).toBe(20);
  expect(parseNote("파스2장",[],[item(14,"한방파스"),item(21,"한방파스")]).items[0].cabinet_item_id).toBeNull();
  expect(parseNote("파스2장",[],[item(14,"한방파스"),item(20,"파스"),item(21,"파스")]).items[0].cabinet_item_id).toBeNull();
 });
 it("keeps unchanged historical other-group tokens instead of retro-deducting",()=>{
  const parsed=parseNote("핫팩2개",[code("other")],[item(10,"핫팩")]).items;
  const previous=[{id:1,raw:"핫팩2개",group:"other",cabinet_move_id:null} as LedgerItem];
  expect(previewNoteEdit(parsed,previous)[0].unchanged).toBe(true);
 });
 it("migration uses V19 scopes, contains no historical stock rewrites, and locks append retries",()=>{
  const sql=readFileSync(new URL("../supabase/schema-v24-ledger-shared-inventory.sql",import.meta.url),"utf8");
  expect(sql).not.toMatch(/legacy_shared|inventory_scope_v17/);
  expect(sql).toContain("('insured','treatment')");
  expect(sql).toContain("('medicine','topical','supply','yakchim','brewroom')");
  expect(sql).toContain("for update");
  expect(sql).toContain("이미 저장된 항목과 다릅니다");
  expect(sql).not.toMatch(/update public\.cabinet_(items|moves)|delete from public\.cabinet_(items|moves)/i);
 });
});
