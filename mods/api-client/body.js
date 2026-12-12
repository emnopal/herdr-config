// Pure body builders for the API client: no gpui imports, so tests load this file directly.

export const BODY_MODES = [
  ["none", "None"], ["json", "JSON"], ["xml", "XML"], ["text", "Text"],
  ["form", "Form URL Encoded"], ["multipart", "Multipart Form"], ["file", "File"],
  ["graphql", "GraphQL"], ["jsonrpc", "JSON-RPC"], ["xmlrpc", "XML-RPC"],
];
// Editor language for a body mode's main editor.
export const LANGUAGE = { json: "json", xml: "xml", text: "text", graphql: "graphql", jsonrpc: "json", xmlrpc: "json" };
// Content-Type sent when the user set none.
export const CONTENT_TYPE = { json: "application/json", xml: "application/xml", graphql: "application/json", jsonrpc: "application/json", xmlrpc: "text/xml" };

export const prettyJson = (text) => JSON.stringify(JSON.parse(text), null, 2);

// Parse JSON or throw an error that names the field.
export function jsonOf(text, what, fallback) {
  if (!text.trim()) return fallback;
  try { return JSON.parse(text); } catch (e) { throw new Error(`${what} is not valid JSON: ${e.message}`); }
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// A JSON value as an XML-RPC <value>.
export function xmlRpcValue(v) {
  if (v === null || v === undefined) return "<value><nil/></value>";
  if (typeof v === "boolean") return `<value><boolean>${v ? 1 : 0}</boolean></value>`;
  if (typeof v === "number") return Number.isInteger(v) ? `<value><int>${v}</int></value>` : `<value><double>${v}</double></value>`;
  if (typeof v === "string") return `<value><string>${esc(v)}</string></value>`;
  if (Array.isArray(v)) return `<value><array><data>${v.map(xmlRpcValue).join("")}</data></array></value>`;
  return `<value><struct>${Object.entries(v).map(([k, x]) => `<member><name>${esc(k)}</name>${xmlRpcValue(x)}</member>`).join("")}</struct></value>`;
}

export function xmlRpcCall(method, params) {
  const list = Array.isArray(params) ? params : [params];
  return `<?xml version="1.0"?>\n<methodCall><methodName>${esc(method)}</methodName><params>${list.map((p) => `<param>${xmlRpcValue(p)}</param>`).join("")}</params></methodCall>`;
}

export function jsonRpcCall(method, params, id = 1) {
  return JSON.stringify({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }), id }, null, 2);
}

export function graphqlBody(query, variables) {
  return JSON.stringify({ query, ...(variables === undefined ? {} : { variables }) });
}

// Indent XML one tag per line. ponytail: regex tokenizer, fine for responses, not a validating parser.
export function prettyXml(xml) {
  const tokens = xml.replace(/>\s+</g, "><").trim().split(/(?=<)|(?<=>)/).filter((s) => s.trim());
  let depth = 0;
  const out = [];
  for (const tok of tokens) {
    const closing = tok.startsWith("</");
    const opening = /^<[a-zA-Z]/.test(tok) && !tok.endsWith("/>");
    if (closing) depth = Math.max(0, depth - 1);
    const prev = out[out.length - 1];
    // <a>text</a> stays on one line: fold the text and the closing tag into the opening line.
    if (closing && prev && !prev.trimStart().startsWith("<") && out.length > 1) {
      out.pop();
      out[out.length - 1] += prev.trim() + tok;
      continue;
    }
    out.push("  ".repeat(depth) + tok);
    if (opening) depth++;
  }
  return out.join("\n");
}

// curl -F wants a file path quoted when it holds , or ;
export const formFile = (name, path) => `${name}=@"${path.replace(/(["\\])/g, "\\$1")}"`;

// [flag, value] pairs as a curl --config file, so user values (tokens, passwords, bodies, URLs)
// never appear in the process list. Quoted values take \\ \" \n \r \t escapes.
const LONG = { "-H": "header", "-u": "user", "-F": "form" };
export function curlConfig(pairs) {
  const q = (v) => `"${String(v).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")}"`;
  return pairs.map(([flag, value]) => `${LONG[flag] ?? flag.replace(/^--/, "")} = ${q(value)}`).join("\n") + "\n";
}
