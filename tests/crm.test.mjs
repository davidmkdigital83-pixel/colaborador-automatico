// Testa a migração do CRM num Postgres em memória: etapa que vale, movimentos, isolamento entre contas.
// Rodar: npm i --no-save @electric-sql/pglite && node --test tests/crm.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
// PGLITE_DIR permite usar uma instalação do pglite fora do repositório.
const { PGlite } = createRequire(process.env.PGLITE_DIR ? process.env.PGLITE_DIR + "/x.js" : import.meta.url)("@electric-sql/pglite");
const sql = (f) => readFileSync(new URL("../supabase/migrations/" + f, import.meta.url), "utf8");
const A = "00000000-0000-0000-0000-00000000000a", B = "00000000-0000-0000-0000-00000000000b";
let db;
const as = async (u, q, p = []) => {
  await db.exec(`set role ${u ? "authenticated" : "anon"}; set test.uid='${u || ""}'`);
  try { return (await db.query(q, p)).rows; } finally { await db.exec("reset role"); }
};
const stage = async (id, u = A) => (await as(u, "select stage, manual, lost_reason, tags, paid_cents::int, pending_cents::int from crm_funil where lead_id=$1", [id]))[0];
let wsA, wsB;
const ia = (lead, st) => db.query("select set_sales_stage($1,$2,$3,'t')", [wsA, lead, st]);

before(async () => {
  db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema auth; create schema storage;
    create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb, email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid',true),'')::uuid $$;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint);
    create table storage.objects(bucket_id text,name text); alter table storage.objects enable row level security;
    create function storage.foldername(t text) returns text[] language sql as $$ select string_to_array(t,'/') $$;
    grant usage on schema auth, public to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;`);
  await db.exec(sql("20261209193600_schema_inicial.sql").replace(/create extension[^;]+;/, ""));
  await db.exec(sql("20261210003000_politicas_somente_logados.sql"));
  await db.exec(`create table conversations(id uuid primary key default gen_random_uuid(), workspace_id uuid not null references workspaces(id) on delete cascade, lead_id text not null, lead_name text, handler text default 'bot', attention boolean default false, updated_at timestamptz default now(), last_message_at timestamptz, unique(workspace_id,lead_id));
    alter table conversations enable row level security;
    create policy c on conversations for all to authenticated using (workspace_id=my_workspace()) with check (workspace_id=my_workspace());
    alter table leads add origin text, add chat_id text, add platform text, add last_seen timestamptz, add blocked boolean;`);
  // só o trecho do funil da IA (tabela de histórico + função) da migração real
  const eng = sql("20261211090000_gabi_sales_engine.sql");
  await db.exec(eng.slice(eng.indexOf("alter table public.conversations add column if not exists sales_stage"), eng.indexOf("-- Pedido criado / pago")));
  await db.exec("alter table leads add do_not_contact boolean not null default false");
  await db.exec(sql("20261229200000_crm.sql"));
  await db.exec(sql("20261229200000_crm.sql")); // pode rodar de novo
  await db.exec(`alter table leads add bot_id uuid;
    create table bots(id uuid primary key default gen_random_uuid(), workspace_id uuid, agent_id text, platform text, instance text, username text, last_seen timestamptz);`);
  await db.exec(sql("20261210030000_whatsapp_extensao.sql"));
  for (let i = 0; i < 2; i++) await db.exec(sql("20261229210000_crm_tarefas_relatorio.sql"));
  for (const [u, e] of [[A, "a@x"], [B, "b@x"]]) await db.query("insert into auth.users(id,email) values($1,$2)", [u, e]);
  [wsA, wsB] = (await Promise.all([A, B].map((u) => db.query("select id from workspaces where owner_id=$1", [u])))).map((r) => r.rows[0].id);
  for (const id of ["l1", "l2", "l3"]) {
    await db.query("insert into leads(workspace_id,id,name) values($1,$2,$2)", [wsA, id]);
    if (id !== "l3") await db.query("insert into conversations(workspace_id,lead_id) values($1,$2)", [wsA, id]);
  }
  await db.query("insert into leads(workspace_id,id,name) values($1,'b1','b1')", [wsB]);
});

test("lead novo, com ou sem conversa, começa em Novo", async () => {
  assert.equal((await stage("l1")).stage, "novo");
  assert.equal((await stage("l3")).stage, "novo");
});
test("movimento à mão vale, sem tocar no funil da IA, e fica na linha do tempo", async () => {
  await as(A, "select crm_mover('l1','proposta')");
  assert.deepEqual([(await stage("l1")).stage, (await stage("l1")).manual], ["proposta", true]);
  assert.equal((await db.query("select sales_stage from conversations where lead_id='l1'")).rows[0].sales_stage, "LEAD");
  assert.equal((await as(A, "select text from crm_notes where lead_id='l1'"))[0].text, "Novo contato → Proposta");
});
test("mudança da IA depois do movimento manda, e o movimento antigo não ressuscita", async () => {
  await ia("l1", "INTERESTED"); assert.equal((await stage("l1")).stage, "interessado");
  await ia("l1", "LEAD"); assert.equal((await stage("l1")).stage, "novo");
});
test("perdido guarda o motivo", async () => {
  await as(A, "select crm_mover('l2','perdido','Achou caro')");
  assert.equal((await stage("l2")).lost_reason, "Achou caro");
  await as(A, "select crm_mover('l2','interessado')");
  assert.equal((await stage("l2")).lost_reason, null);
});
test("pagamento e comprou não podem ser marcados à mão", async () => {
  for (const s of ["pagamento", "comprou", "x", null]) await assert.rejects(as(A, "select crm_mover('l1',$1)", [s]), /etapa_automatica/);
  await ia("l1", "PURCHASE_COMPLETED"); assert.equal((await stage("l1")).stage, "comprou");
});
test("etiquetas sobrevivem aos movimentos", async () => {
  await as(A, "insert into crm_cards(lead_id,tags) values('l3','{vip}')");
  assert.equal((await stage("l3")).manual, false);
  await as(A, "select crm_mover('l3','interessado')");
  assert.deepEqual((await stage("l3")).tags, ["vip"]);
});
test("somas de pedidos por lead", async () => {
  await db.query("insert into orders(workspace_id,id,lead_id,amount_cents,bump_cents,status) values($1,'o1','l3',1000,500,'pago'),($1,'o2','l3',700,null,'pendente'),($1,'o3','l3',900,0,'expirado')", [wsA]);
  const s = await stage("l3"); assert.deepEqual([s.paid_cents, s.pending_cents], [1500, 700]);
});
test("uma conta não vê nem altera a outra; visitante não acessa nada", async () => {
  assert.deepEqual((await as(B, "select lead_id from crm_funil")).map((r) => r.lead_id), ["b1"]);
  assert.equal((await as(B, "select * from crm_notes")).length, 0);
  await assert.rejects(as(B, "select crm_mover('l1','novo')"), /lead_nao_encontrado/);
  await assert.rejects(as(B, "insert into crm_notes(workspace_id,lead_id,text) values($1,'l1','x')", [wsA]), /row-level security/);
  for (const q of ["select * from crm_funil", "select * from crm_cards", "select * from crm_notes", "select crm_mover('l1','novo')"]) await assert.rejects(as(null, q), /permission denied/);
});

const lembra = async () => (await db.query("select crm_lembretes() n")).rows[0].n;
test("lembrete: espera a extensão, avisa uma vez só e respeita o desligado", async () => {
  await as(A, "insert into crm_tasks(lead_id,title,due_at) values('l1','Ligar',now()-interval '5 min'),('l1','Futura',now()+interval '1 hour'),('l1','Velha',now()-interval '2 days')");
  await as(A, "insert into crm_tasks(lead_id,title,due_at,done_at) values('l1','Feita',now()-interval '5 min',now())");
  assert.equal(await lembra(), 0); // nenhum bot
  await db.query("insert into bots(workspace_id,agent_id,platform,instance,username,last_seen) values($1,'ag','whatsapp','ext','5511999990000',now()-interval '1 hour')", [wsA]);
  await db.query("insert into bots(workspace_id,agent_id,platform,instance,username,last_seen) values($1,'agb','whatsapp','ext','5522999990000',now())", [wsB]);
  assert.equal(await lembra(), 0); // extensão offline; a de outra conta não serve
  await db.exec("update bots set last_seen=now()");
  await db.query("insert into agents(workspace_id,id,ai) values($1,'ag','{\"notifyOwner\":false}')", [wsA]);
  assert.equal(await lembra(), 0);
  await db.exec("update agents set ai='{}'");
  assert.equal(await lembra(), 1); assert.equal(await lembra(), 0);
  const o = (await db.query("select chat_id, workspace_id, payload from wa_outbox")).rows;
  assert.equal(o.length, 1); assert.equal(o[0].chat_id, "5511999990000@c.us"); assert.equal(o[0].workspace_id, wsA);
  assert.match(o[0].payload.text, /Ligar \(l1\)/);
});
test("relatório: etapas acumuladas, receita, motivos e período", async () => {
  await db.query("update leads set started_at=now() where workspace_id=$1", [wsA]);
  await as(A, "select crm_mover('l2','perdido','Achou caro')");
  await db.query("insert into leads(workspace_id,id,started_at) values($1,'antigo',now()-interval '60 days')", [wsA]);
  const r = (await as(A, "select crm_relatorio(30) r"))[0].r;
  assert.deepEqual(r.etapas, [3, 2, 2, 2, 2]); // l1 e l3 compraram; l2 foi movido à mão e perdido
  assert.deepEqual([r.leads, r.receita_cents, r.aberto_cents, r.perdidos], [3, 1500, 700, 1]);
  assert.deepEqual(r.motivos, [{ motivo: "Achou caro", n: 1 }]);
  assert.equal((await as(A, "select crm_relatorio(90) r"))[0].r.leads, 4);
  assert.equal((await as(B, "select crm_relatorio(3650) r"))[0].r.receita_cents, 0);
});
test("tarefas e relatório fechados para outra conta e visitante", async () => {
  assert.equal((await as(B, "select * from crm_tasks")).length, 0);
  await assert.rejects(as(A, "select crm_lembretes()"), /permission denied/);
  for (const q of ["select * from crm_tasks", "select crm_relatorio(30)"]) await assert.rejects(as(null, q), /permission denied/);
});
