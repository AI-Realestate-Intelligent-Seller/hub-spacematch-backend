import assert from "node:assert/strict";
import test from "node:test";
import { buyBoxes, validateBuyBox } from "../../src/modules/forms/cash-buyer.js";
import { formById } from "../../src/modules/forms/form-catalog.js";

for (const [buyerType, fields] of Object.entries(buyBoxes)) {
  test(`${buyerType} choices are valid and retained by the inbox catalog`, () => {
    const catalog = formById("cash-buyer")!.fields;
    assert.equal(fields.length, 7);
    for (const field of fields) {
      assert.ok(catalog.some(f => f.id === field.id));
      for (const value of field.options) validateBuyBox({ buyerType, [field.id]: value });
      const combined = { buyerType, [field.id]: field.options.join(", ") };
      if (field.single) assert.throws(() => validateBuyBox(combined));
      else validateBuyBox(combined);
    }
  });
}

test("rejects mixed lists and unsupported choices", () => {
  assert.throws(() => validateBuyBox({ buyerType: "Commercial", beds: "2+" }));
  assert.throws(() => validateBuyBox({ buyerType: "Residential", price: "$10M+" }));
  assert.throws(() => validateBuyBox({ buyerType: "Other" }));
});
