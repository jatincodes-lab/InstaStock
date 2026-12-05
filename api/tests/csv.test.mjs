import assert from "node:assert/strict";
import test from "node:test";
import { parseContactCsv, writeCsv } from "../src/csv.mjs";

test("contact CSV accepts marked headers, quoted commas, and leading zeros", () => {
  const rows = parseContactCsv('\uFEFFname*,role*,postal_code\r\n\r\n"Acme, ""North""",both,00123\r\n');
  assert.deepEqual(rows, [{ line: 3, values: { name: 'Acme, "North"', role: "both", postal_code: "00123" } }]);
  assert.equal(parseContactCsv("role,name\nsupplier,Acme")[0].values.name, "Acme");
});

test("contact CSV reports physical line numbers and rejects malformed input", () => {
  assert.deepEqual(parseContactCsv('name,role\n"First\r\nSecond",customer\nmore'), [
    { line: 2, values: { name: "First\r\nSecond", role: "customer" } },
    { line: 4, values: null },
  ]);
  assert.throws(() => parseContactCsv('name,role\n"broken,customer'), /Unclosed/);
  assert.throws(() => parseContactCsv('name,role\n"broken"x,customer'), /quoting/);
  assert.throws(() => parseContactCsv("name*,name,role\nA,A,customer"), /headers/);
  assert.throws(() => parseContactCsv("name,role\n"), /at least one/);
  assert.throws(() => parseContactCsv("name,role\n" + "A,customer\n".repeat(251)), /250/);
});

test("CSV escapes formula-like text and keeps identifiers and trusted numbers", () => {
  let status, headers, content;
  const response = {
    writeHead(code, values) { status = code; headers = values; },
    end(value) { content = value; },
  };
  writeCsv(response, "products", ["SKU", "Label", "Quantity"], [
    ["00012", ' \t=1+"value"', -5],
    ["00100", "＠SUM(1,2)", 0],
  ]);
  assert.equal(status, 200);
  assert.match(headers["Content-Disposition"], /products\.csv/);
  assert.equal(content, '\uFEFF"SKU","Label","Quantity"\r\n"00012","\' \t=1+""value""","-5"\r\n"00100","\'＠SUM(1,2)","0"\r\n');
});
