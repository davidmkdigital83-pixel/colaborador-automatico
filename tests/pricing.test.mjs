// Testes unitários das regras de preço e de conferência de pagamento.
// Rodar: npx esbuild supabase/functions/motor/pricing.ts --format=esm --outfile=tests/.pricing.mjs && node --test tests/pricing.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { itemFloor, validateCharge, splitAgreed, paymentMatches } from "./.pricing.mjs";

const pack = { id: "c:pack", price_cents: 5000, min_cents: 3500 };
const foto = { id: "c:foto", price_cents: 1500, min_cents: 1000 };

test("mínimo: valor em R$ tem prioridade sobre desconto", () => {
  assert.equal(itemFloor(5000, 35, 50), 3500);
  assert.equal(itemFloor(5000, 0, 10), 4500);
  assert.equal(itemFloor(5000, 80, 0), 5000); // mínimo nunca passa do preço
});
test("negociação: oferta abaixo do mínimo sobe para o mínimo", () => {
  const r = validateCharge([pack], 2000);
  assert.ok(r.ok); assert.equal(r.amount, 3500); assert.equal(r.adjusted, true);
});
test("negociação: oferta dentro da faixa é aceita como está", () => {
  const r = validateCharge([pack], 4000);
  assert.ok(r.ok); assert.equal(r.amount, 4000); assert.equal(r.adjusted, false);
});
test("negociação: nunca cobra acima do preço cheio", () => {
  const r = validateCharge([pack], 9900);
  assert.ok(r.ok); assert.equal(r.amount, 5000);
});
test("combo: mínimo é a soma dos mínimos", () => {
  const r = validateCharge([pack, foto], 1000);
  assert.ok(r.ok); assert.equal(r.floor, 4500); assert.equal(r.amount, 4500); assert.equal(r.list, 6500);
});
test("sem valor pedido usa o preço cheio", () => {
  const r = validateCharge([foto], 0); assert.ok(r.ok); assert.equal(r.amount, 1500);
});
test("sem itens ou item inválido é recusado", () => {
  assert.equal(validateCharge([], 1000).ok, false);
  assert.equal(validateCharge([{ id: "x", price_cents: 1000, min_cents: 2000 }], 1500).ok, false);
});
test("divisão do valor acordado bate exatamente com o total", () => {
  const parts = splitAgreed([pack, foto], 4501);
  assert.equal(parts.reduce((a, b) => a + b, 0), 4501);
});
const order = { id: "or_1", payment_id: "123", amount_cents: 4000, bump_cents: 0 };
test("pagamento: aprovado, mesmo pedido, mesmo id e valor → confere", () => {
  assert.equal(paymentMatches(order, { id: 123, external_reference: "or_1", transaction_amount: 40, status: "approved" }), true);
});
test("pagamento: valor diferente → não confere", () => {
  assert.equal(paymentMatches(order, { id: 123, external_reference: "or_1", transaction_amount: 35, status: "approved" }), false);
});
test("pagamento: outro pedido ou outro id → não confere", () => {
  assert.equal(paymentMatches(order, { id: 123, external_reference: "or_2", transaction_amount: 40, status: "approved" }), false);
  assert.equal(paymentMatches(order, { id: 999, external_reference: "or_1", transaction_amount: 40, status: "approved" }), false);
});
test("pagamento: pendente ou expirado → não libera", () => {
  assert.equal(paymentMatches(order, { id: 123, external_reference: "or_1", transaction_amount: 40, status: "pending" }), false);
  assert.equal(paymentMatches(order, { id: 123, external_reference: "or_1", transaction_amount: 40, status: "expired" }), false);
});
