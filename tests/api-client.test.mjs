// Pure helpers of mods/api-client. main.js imports gpui modules, so its helpers are loaded as source.
import assert from "node:assert";
import { readFileSync } from "node:fs";
import * as body from "../mods/api-client/body.js";

const src = readFileSync(new URL("../mods/api-client/main.js", import.meta.url), "utf8");
const helpers = src.slice(src.indexOf("const MARK"), src.indexOf("const bytes")).replaceAll("export ", "");
const { parse, withQuery } = new Function(`${helpers}; return { parse, withQuery };`)();

const r = parse('HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 201 Created\r\nA: b\r\n\r\n{"x":1}\n__HERDR_API__201 0.12 7');
assert.equal(r.status, "201");
assert.equal(r.headers, "HTTP/1.1 201 Created\r\nA: b");
assert.equal(r.body, '{"x":1}');
assert.equal(r.kind, "json");
assert.equal(parse("HTTP/1.1 200 OK\r\n\r\n<a/>\n__HERDR_API__200 0 4").kind, "xml");
assert.equal(parse("HTTP/1.1 200 OK\r\n\r\nplain\n__HERDR_API__200 0 5").kind, "text");

const p = (key, value, on = true) => ({ on, key, value });
assert.equal(withQuery("https://a.io/x", [p("q", "a b"), p("off", "1", false), p("", "x")]), "https://a.io/x?q=a%20b");
assert.equal(withQuery("https://a.io/x?y=1", [p("z", "2")]), "https://a.io/x?y=1&z=2");

assert.equal(body.prettyJson('{"a":[1]}'), '{\n  "a": [\n    1\n  ]\n}');
assert.equal(body.prettyXml("<a><b>hi</b><c/></a>"), "<a>\n  <b>hi</b>\n  <c/>\n</a>");
assert.throws(() => body.jsonOf("{bad", "Params"), /Params is not valid JSON/);
assert.equal(body.jsonOf("  ", "x", 7), 7);
assert.deepEqual(JSON.parse(body.jsonRpcCall("sum", [1, 2])), { jsonrpc: "2.0", method: "sum", params: [1, 2], id: 1 });
assert.equal(body.xmlRpcCall("a.b", [1, "x<y", true, null, 1.5, [2], { k: "v" }]),
  '<?xml version="1.0"?>\n<methodCall><methodName>a.b</methodName><params>' +
  "<param><value><int>1</int></value></param><param><value><string>x&lt;y</string></value></param>" +
  "<param><value><boolean>1</boolean></value></param><param><value><nil/></value></param>" +
  "<param><value><double>1.5</double></value></param><param><value><array><data><value><int>2</int></value></data></array></value></param>" +
  "<param><value><struct><member><name>k</name><value><string>v</string></value></member></struct></value></param></params></methodCall>");
assert.deepEqual(JSON.parse(body.graphqlBody("{ me { id } }", { a: 1 })), { query: "{ me { id } }", variables: { a: 1 } });
assert.equal(body.formFile("f", '/tmp/a,"b".txt'), 'f=@"/tmp/a,\\"b\\".txt"');
assert.equal(body.curlConfig([["-H", 'A: "x"'], ["-u", "u:p"], ["--data-binary", "a\\b\nc"], ["--url", "http://h/"]]),
  'header = "A: \\"x\\""\nuser = "u:p"\ndata-binary = "a\\\\b\\nc"\nurl = "http://h/"\n');
console.log("api-client ok");
