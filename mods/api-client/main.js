// API client tab, after Bruno's layout: method + URL bar on top, request tabs (Params, Body,
// Headers, Auth) on the left, response (Body, Headers) on the right. Sends with curl.
// Bodies: JSON, XML, text, URL-encoded and multipart forms (with files), a raw file,
// GraphQL, JSON-RPC and XML-RPC (body.js builds them). The draft is remembered in shared
// "api-client.last". Collections are not built yet.
// Keys: cmd-enter sends from anywhere in the tab; every control takes Tab focus and Enter/Space.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, EditorState, Editor } from "gpui-base";
import { theme, exec, shared, setShared, settings, pickFiles, writeTextFile } from "herdr";
import { BODY_MODES, LANGUAGE, CONTENT_TYPE, prettyJson, prettyXml, jsonOf, xmlRpcCall, jsonRpcCall, graphqlBody, formFile, curlConfig } from "./body.js";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const AUTH_MODES = [["none", "No Auth"], ["bearer", "Bearer Token"], ["basic", "Basic Auth"]];
const LAST = "api-client.last";
const MARK = "\n__HERDR_API__";
const NARROW = 760;

// curl -i output -> { status, time, size, headers, body, kind }.
export function parse(out) {
  const at = out.lastIndexOf(MARK);
  const [status, time, size] = at < 0 ? ["?", "0", "0"] : out.slice(at + MARK.length).trim().split(" ");
  let text = at < 0 ? out : out.slice(0, at);
  // Skip 1xx / proxy preambles: the last header block wins.
  let headers = "", m;
  while ((m = /^HTTP\/[\d.]+ [^\n]*\n(?:[^\r\n][^\n]*\n)*\r?\n/.exec(text))) { headers = m[0].trim(); text = text.slice(m[0].length); }
  let kind = "text";
  try { JSON.parse(text); kind = "json"; } catch { if (/^\s*</.test(text)) kind = "xml"; }
  return { status, time: Number(time), size: Number(size), headers, body: text, kind };
}

// Rows [{on, key, value}] that are enabled and named.
const live = (rows) => rows.filter((r) => r.on && r.key.trim());
export function withQuery(url, params) {
  const q = live(params).map((p) => `${encodeURIComponent(p.key.trim())}=${encodeURIComponent(p.value)}`).join("&");
  return q ? url + (url.includes("?") ? "&" : "?") + q : url;
}
const bytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const baseName = (p) => p.split("/").pop();

export default class ApiClient extends View {
  init(_props, cx) {
    const d = shared(LAST) ?? {};
    this.method = d.method ?? "GET";
    this.reqTab = d.reqTab ?? "params"; this.resTab = "body"; this.resView = "pretty";
    this.bodyMode = BODY_MODES.some(([k]) => k === d.bodyMode) ? d.bodyMode : "none";
    this.authMode = d.authMode ?? "none";
    this.file = d.file ?? "";
    this.picking = false; this.res = null; this.error = ""; this.busy = false; this.wide = true; this.copied = false;
    // Focus handles can't be made during render: fixed controls get theirs here, table rows in row().
    this.handles = new Map([
      "api-method", "api-send", "api-copy", "api-pretty", "api-file", "res-pretty", "res-raw", ...METHODS.map((m) => `api-m-${m}`),
      ...["params", "body", "headers", "auth"].map((k) => `req-${k}`), "res-body", "res-headers",
      ...BODY_MODES.map(([k]) => `bodymode-${k}`), ...AUTH_MODES.map(([k]) => `auth-${k}`),
    ].map((id) => [id, cx.focus_handle()]));
    this.root = cx.focus_handle();
    this.url = this.field("https://api.example.com/users", d.url);
    this.token = this.field("Token", d.token);
    this.user = this.field("Username", d.user);
    this.pass = this.field("Password", d.pass);
    this.pass.set_masked(true);
    this.token.set_masked(true);
    this.rpcMethod = this.field("Method name, e.g. user.get", d.rpcMethod);
    // One text per editor role, kept across mode switches.
    this.texts = { main: d.body ?? "", vars: d.vars ?? "" };
    this.makeEditors();
    this.tables = {};
    for (const k of ["params", "headers", "form", "multipart"]) this.tables[k] = (d[k] ?? []).map((r) => this.row(k, cx, r));
    for (const k of Object.keys(this.tables)) this.pad(k, cx);
  }

  field(placeholder, value, submit = true) {
    const s = InputState.new({ placeholder, value: value ?? "" });
    s.on("change", () => this.save());
    if (submit) s.on("submit", (_e, cx) => this.send(cx));
    return s;
  }

  editor(language, value, readonly = false) {
    return EditorState.new({ language, value, readonly, line_numbers: true, folding: true, soft_wrap: true, font_size: 12.5, tab_size: 2, font_family: settings().font_family });
  }

  // The body editors follow the mode's language, so a mode switch rebuilds them (from an event, never render).
  makeEditors() {
    if (this.main) this.texts.main = this.main.value();
    if (this.vars) this.texts.vars = this.vars.value();
    this.main?.release(); this.vars?.release();
    this.main = this.editor(LANGUAGE[this.bodyMode] ?? "text", this.texts.main);
    this.vars = this.editor("json", this.texts.vars);
    this.main.on("change", () => this.save());
    this.vars.on("change", () => this.save());
  }

  row(k, cx, { on = true, key = "", value = "", file = "" } = {}) {
    const r = { on, file, key: this.field("Name", key, false), value: this.field("Value", value, false), onFocus: cx.focus_handle(), delFocus: cx.focus_handle(), fileFocus: cx.focus_handle() };
    const grow = (_e, cx) => { this.pad(k, cx); cx.notify(); };
    r.key.on("change", grow); r.value.on("change", grow);
    return r;
  }
  // Keep exactly one empty row at the end of a table to type into.
  pad(k, cx) {
    const rows = this.tables[k], last = rows[rows.length - 1];
    if (!last || last.key.value() || last.value.value() || last.file) rows.push(this.row(k, cx));
  }
  plain(k) { return this.tables[k].map((r) => ({ on: r.on, key: r.key.value(), value: r.value.value(), file: r.file })); }

  save() {
    setShared(LAST, {
      method: this.method, url: this.url.value(), reqTab: this.reqTab, bodyMode: this.bodyMode, authMode: this.authMode,
      body: this.main.value(), vars: this.vars.value(), rpcMethod: this.rpcMethod.value(), file: this.file,
      token: this.token.value(), user: this.user.value(), pass: this.pass.value(),
      params: this.plain("params"), headers: this.plain("headers"), form: this.plain("form"), multipart: this.plain("multipart"),
    });
  }

  // curl arguments for the body, or throws a message to show.
  bodyArgs() {
    const text = this.main.value(), mode = this.bodyMode;
    switch (mode) {
      case "json": jsonOf(text, "Body"); return ["--data-binary", text];
      case "xml": case "text": return ["--data-binary", text];
      case "form": return live(this.plain("form")).flatMap((f) => ["--data-urlencode", `${f.key.trim()}=${f.value}`]);
      case "multipart": return live(this.plain("multipart")).flatMap((f) => f.file ? ["-F", formFile(f.key.trim(), f.file)] : ["--form-string", `${f.key.trim()}=${f.value}`]);
      case "file": if (!this.file) throw new Error("Pick a file to send as the body."); return ["--data-binary", `@${this.file}`];
      case "graphql": return ["--data-binary", graphqlBody(text, jsonOf(this.vars.value(), "Variables"))];
      case "jsonrpc": case "xmlrpc": {
        const name = this.rpcMethod.value().trim();
        if (!name) throw new Error("Enter the RPC method name.");
        const params = jsonOf(text, "Params");
        return ["--data-binary", mode === "jsonrpc" ? jsonRpcCall(name, params) : xmlRpcCall(name, params ?? [])];
      }
      default: return [];
    }
  }

  send(cx) {
    const url = this.url.value().trim();
    if (!url || this.busy) return;
    const args = ["-sS", "-i", "-X", this.method, "--max-time", "60", "-w", `${MARK}%{http_code} %{time_total} %{size_download}`];
    if (this.method === "HEAD") args.push("-I");
    // Everything the user typed goes in a private config file, not argv (visible to ps).
    const pairs = [];
    const headers = live(this.plain("headers"));
    for (const h of headers) pairs.push(["-H", `${h.key.trim()}: ${h.value}`]);
    if (this.authMode === "bearer" && this.token.value().trim()) pairs.push(["-H", `Authorization: Bearer ${this.token.value().trim()}`]);
    if (this.authMode === "basic") pairs.push(["-u", `${this.user.value()}:${this.pass.value()}`]);
    try { const b = this.bodyArgs(); for (let i = 0; i < b.length; i += 2) pairs.push([b[i], b[i + 1]]); }
    catch (e) { this.res = null; this.error = e.message; cx.notify(); return; }
    const type = CONTENT_TYPE[this.bodyMode];
    if (type && !headers.some((h) => h.key.trim().toLowerCase() === "content-type")) pairs.push(["-H", `Content-Type: ${type}`]);
    pairs.push(["--url", withQuery(url, this.plain("params"))]);
    this.save();
    this.busy = true; this.error = ""; cx.notify();
    cx.spawn(async (cx) => {
      try {
        // mktemp -d makes a 0700 folder, so only this user can read the config inside it.
        const dir = (await exec("mktemp", ["-d"])).stdout.trim();
        if (!dir) throw new Error("Could not create a temporary folder for the request.");
        const cfg = `${dir}/request.curl`;
        let r;
        try {
          await writeTextFile(cfg, curlConfig(pairs), null);
          r = await exec("curl", [...args, "--config", cfg]);
        } finally { await exec("rm", ["-rf", dir]).catch(() => null); }
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().replace(/^curl: \(\d+\) /, ""));
        this.res = parse(r.stdout);
        this.resTab = "body";
        this.showResponse();
      } catch (e) { this.res = null; this.error = String(e.message ?? e); }
      this.busy = false; cx.notify();
    });
  }

  // Fill the read-only response editor for the current Pretty/Raw choice.
  showResponse() {
    const r = this.res;
    if (!r) return;
    let text = r.body;
    if (this.resView === "pretty") {
      try { text = r.kind === "json" ? prettyJson(r.body) : r.kind === "xml" ? prettyXml(r.body) : r.body; } catch {}
    }
    this.resEd?.release();
    this.resEd = this.editor(r.kind, text || "(empty body)", true);
  }

  prettify(cx) {
    const ed = this.bodyMode === "graphql" ? this.vars : this.main;
    try { ed.set_value(prettyJson(ed.value())); this.error = ""; }
    catch (e) { this.res = null; this.error = `Can't prettify: ${e.message}`; }
    this.save(); cx.notify();
  }

  // ---- drawing ----

  methodColor(t, m) {
    return m === "GET" ? t.done : m === "POST" ? t.working : m === "DELETE" ? t.blocked : t.accent;
  }

  // A focusable, keyboard-operable control: Tab reaches it, Enter or Space runs it.
  control(id, label, onPress, h = this.handles.get(id)) {
    const t = theme();
    return div().id(id).cursor_pointer().role("button").accessibility_label(label)
      .on_click((_e, cx) => { cx.stop_propagation(); onPress(cx); })
      .track_focus(h).tab_stop(true).focus((s) => s.border_color(t.accent))
      .on_key_down((e, cx) => {
        if (e.key === "enter" || e.key === "space") { cx.stop_propagation(); onPress(cx); }
      });
  }

  chip(t, id, label, active, onPress) {
    return this.control(id, label, onPress)
      .h(26).px(10).flex().items_center().rounded(6).border_1().text_size(12)
      .border_color(active ? t.foreground : t.border)
      .text_color(active ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
      .child(label);
  }

  tabs(t, id, items, current, onPick) {
    return h_flex().h(34).flex_none().px(12).gap(16).items_end().border_b(1).border_color(t.border)
      .children(items.map(([key, label, count]) => this.control(`${id}-${key}`, label, (cx) => { onPick(key); cx.notify(); })
        .h_full().flex().items_center().gap(5).border_b(2).border_color(key === current ? t.foreground : "#00000000")
        .text_color(key === current ? t.foreground : t.muted).hover((s) => s.text_color(t.foreground))
        .child(label)
        .when(Boolean(count), (el) => el.child(div().text_size(11).text_color(t.dim).child(String(count))))));
  }

  input(t, state) {
    return div().h(30).px(8).flex().items_center().rounded(6).border_1().border_color(t.input).bg(t.background)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(Input.new(state).w_full().text_size(12.5));
  }

  codeBox(t, state, grow = true) {
    return div().when(grow, (el) => el.flex_1()).when(!grow, (el) => el.h(120)).min_h(80).rounded(6).border_1().border_color(t.input).bg(t.background).overflow_hidden()
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); state.focus(); })
      .child(Editor.new(state).size_full());
  }

  table(t, k, files = false) {
    const rows = this.tables[k];
    return v_flex().gap(6)
      .child(h_flex().gap(8).px(2).text_size(11.5).text_color(t.dim)
        .child(div().w(22)).child(div().flex_1().child("Name")).child(div().flex_1().child("Value")).child(div().w(files ? 60 : 26)))
      .children(rows.map((r, i) => {
        const last = i === rows.length - 1;
        const value = r.file
          ? h_flex().flex_1().min_w(0).h(30).px(8).items_center().rounded(6).border_1().border_color(t.input).bg(t.raised)
            .child(div().flex_1().min_w(0).truncate().text_size(12).child(baseName(r.file)))
          : this.input(t, r.value).flex_1();
        return h_flex().gap(8).items_center()
          .child(this.control(`${k}-on-${i}`, `${r.on ? "Disable" : "Enable"} row ${i + 1}`, (cx) => { r.on = !r.on; this.save(); cx.notify(); }, r.onFocus)
            .size(22).flex_none().flex().items_center().justify_center().rounded(5).border_1().border_color(t.border)
            .text_size(12).text_color(r.on ? t.foreground : t.dim).hover((s) => s.bg(t.hover))
            .child(r.on ? "✓" : ""))
          .child(this.input(t, r.key).flex_1().when(!r.on, (el) => el.opacity(0.5)))
          .child(value.when(!r.on, (el) => el.opacity(0.5)))
          .when(files, (el) => el.child(this.control(`${k}-file-${i}`, r.file ? "Use text instead of the file" : "Attach a file", (cx) => {
            if (r.file) { r.file = ""; this.save(); cx.notify(); return; }
            cx.spawn(async (cx) => { const p = await pickFiles({ prompt: "Attach" }); if (p?.[0]) { r.file = p[0]; this.pad(k, cx); this.save(); } cx.notify(); });
          }, r.fileFocus).h(26).w(52).flex_none().flex().items_center().justify_center().rounded(5).border_1().border_color(t.border).text_size(12)
            .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).child(r.file ? "Text" : "File")))
          .child(last ? div().w(26).flex_none() : this.control(`${k}-del-${i}`, `Remove row ${i + 1}`, (cx) => { rows.splice(i, 1); this.pad(k, cx); this.save(); cx.notify(); }, r.delFocus)
            .w(26).h(26).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.blocked)).child("×"));
      }));
  }

  bodyEditor(t) {
    const hint = (s) => div().text_size(12).text_color(t.muted).child(s);
    const label = (s) => div().text_size(12).font_medium().text_color(t.muted).child(s);
    const mode = this.bodyMode;
    const head = (text, where) => h_flex().items_center().justify_between().child(label(text))
      .when(Boolean(where), (el) => el.child(this.control("api-pretty", `Prettify ${where}`, (cx) => this.prettify(cx))
        .h(24).px(8).flex().items_center().rounded(5).border_1().border_color(t.border).text_size(12).text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).child("Prettify")));
    const el = v_flex().gap(10).flex_1().min_h(0);
    switch (mode) {
      case "json": return el.child(head("JSON", "JSON")).child(this.codeBox(t, this.main));
      case "xml": case "text": return el.child(this.codeBox(t, this.main));
      case "form": return el.child(hint("Sent as application/x-www-form-urlencoded.")).child(this.table(t, "form"));
      case "multipart": return el.child(hint("Sent as multipart/form-data. Press File on a row to attach a file.")).child(this.table(t, "multipart", true));
      case "file": return el.child(hint("The file's bytes are sent as the body. Set Content-Type in Headers if the server needs it."))
        .child(h_flex().gap(8).items_center()
          .child(this.control("api-file", this.file ? "Change file" : "Choose file", (cx) => {
            cx.spawn(async (cx) => { const p = await pickFiles({ prompt: "Send" }); if (p?.[0]) { this.file = p[0]; this.save(); } cx.notify(); });
          }).h(30).px(12).flex_none().flex().items_center().rounded(6).border_1().border_color(t.border).hover((s) => s.bg(t.hover))
            .child(this.file ? "Change file" : "Choose file"))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(this.file ? t.foreground : t.dim).child(this.file || "No file chosen")));
      case "graphql": return el.child(label("Query")).child(this.codeBox(t, this.main))
        .child(head("Variables", "variables")).child(this.codeBox(t, this.vars, false));
      case "jsonrpc": case "xmlrpc": return el.child(label("Method")).child(this.input(t, this.rpcMethod))
        .child(head(mode === "jsonrpc" ? "Params (JSON)" : "Params (JSON array, sent as XML-RPC values)", "params"))
        .child(this.codeBox(t, this.main))
        .child(hint(mode === "jsonrpc" ? "Wrapped as { jsonrpc: \"2.0\", method, params, id: 1 }." : "Numbers, strings, booleans, null, arrays and objects map to XML-RPC types."));
      default: return el.child(hint(["GET", "HEAD"].includes(this.method) ? "This request has no body." : "No body is sent. Pick a format above to add one."));
    }
  }

  requestPane(t) {
    const count = (k) => live(this.plain(k)).length;
    const hint = (s) => div().text_size(12).text_color(t.muted).child(s);
    const pane = this.reqTab === "params" ? v_flex().gap(10).child(hint("Added to the URL query string when sent.")).child(this.table(t, "params"))
      : this.reqTab === "headers" ? this.table(t, "headers")
      : this.reqTab === "auth" ? v_flex().gap(12).child(h_flex().gap(4).flex_wrap().children(AUTH_MODES.map(([k, l]) => this.chip(t, `auth-${k}`, l, k === this.authMode, (cx) => { this.authMode = k; this.save(); cx.notify(); }))))
        .when(this.authMode === "none", (el) => el.child(hint("No Authorization header is sent.")))
        .when(this.authMode === "bearer", (el) => el.child(hint("Sent as Authorization: Bearer <token>.")).child(this.input(t, this.token)))
        .when(this.authMode === "basic", (el) => el.child(this.input(t, this.user)).child(this.input(t, this.pass)))
      : v_flex().gap(12).flex_1().min_h(0)
        .child(h_flex().gap(4).flex_wrap().children(BODY_MODES.map(([k, l]) => this.chip(t, `bodymode-${k}`, l, k === this.bodyMode, (cx) => {
          if (k === this.bodyMode) return;
          this.bodyMode = k; this.error = ""; this.makeEditors(); this.save(); cx.notify();
        }))))
        .child(this.bodyEditor(t));
    return v_flex().flex_1().min_w(0).min_h(0)
      .child(this.tabs(t, "req", [["params", "Params", count("params")], ["body", "Body"], ["headers", "Headers", count("headers")], ["auth", "Auth"]],
        this.reqTab, (k) => { this.reqTab = k; this.save(); }))
      .child(v_flex().id("api-req-body").flex_1().min_h(0).p(12).overflow_y_scrollbar().child(pane));
  }

  responsePane(t, mono) {
    const r = this.res;
    const ok = r && /^[23]/.test(r.status);
    const center = (child) => v_flex().flex_1().items_center().justify_center().gap(6).p(24).child(child);
    const content = this.busy ? center(div().text_color(t.muted).child(`Sending ${this.method} request…`))
      : this.error ? v_flex().p(12).gap(6).child(div().font_medium().text_color(t.blocked).child("Request not sent"))
        .child(div().font_family(mono).text_size(12.5).text_color(t.foreground).child(this.error))
      : !r ? center(v_flex().items_center().gap(4)
          .child(div().text_color(t.muted).child("No response yet"))
          .child(div().text_size(12).text_color(t.dim).child("Press Send or ⌘ Enter.")))
      : this.resTab === "headers" ? v_flex().id("api-res-headers").flex_1().min_h(0).p(12).overflow_y_scrollbar().font_family(mono).text_size(12.5)
        .child(div().text_color(t.muted).child(r.headers || "(no headers)"))
      : v_flex().flex_1().min_h(0)
        .when(r.kind !== "text", (el) => el.child(h_flex().px(12).pt(8).gap(4)
          .child(this.chip(t, "res-pretty", "Pretty", this.resView === "pretty", (cx) => { this.resView = "pretty"; this.showResponse(); cx.notify(); }))
          .child(this.chip(t, "res-raw", "Raw", this.resView === "raw", (cx) => { this.resView = "raw"; this.showResponse(); cx.notify(); }))))
        .child(div().flex_1().min_h(0).p(8).child(Editor.new(this.resEd).size_full()));
    const headerCount = r ? Math.max(0, r.headers.split("\n").length - 1) : 0;
    return v_flex().flex_1().min_w(0).min_h(0)
      .child(h_flex().h(34).flex_none().items_stretch().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).child(this.tabs(t, "res", [["body", "Response"], ["headers", "Headers", headerCount]], this.resTab, (k) => { this.resTab = k; }).border_b(0)))
        .when(Boolean(r) && !this.busy, (el) => el.child(h_flex().h(34).px(12).gap(12).items_center().text_size(12)
          .child(div().font_semibold().text_color(ok ? t.done : t.blocked).child(r.status))
          .child(div().text_color(t.muted).child(`${Math.round(r.time * 1000)} ms`))
          .child(div().text_color(t.muted).child(bytes(r.size)))
          .child(this.control("api-copy", "Copy response", (cx) => {
            cx.write_to_clipboard(this.resTab === "headers" ? r.headers : this.resEd.value());
            this.copied = true; cx.notify();
            cx.timer.after(1500, (cx) => { this.copied = false; cx.notify(); });
          }).px(8).h(24).flex().items_center().rounded(5).border_1().border_color(t.border).text_color(t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground)).child(this.copied ? "Copied" : "Copy")))))
      .child(content);
  }

  render(cx) {
    const t = theme(), mono = settings().font_family ?? "JetBrains Mono";
    const mc = this.methodColor(t, this.method);
    const canSend = Boolean(this.url.value().trim()) && !this.busy;
    return v_flex().id("api-client").track_focus(this.root).size_full().bg(t.background).text_size(13).text_color(t.foreground)
      .on_size_change((size, cx) => { const w = size.width >= NARROW; if (w !== this.wide) { this.wide = w; cx.notify(); } })
      .on_key_down((e, cx) => {
        if (e.keystroke === "cmd-enter") { cx.stop_propagation(); this.send(cx); }
        else if (e.key === "escape" && this.picking) { cx.stop_propagation(); this.picking = false; cx.notify(); }
      })
      // URL bar
      .child(v_flex().flex_none().p(12).gap(8).border_b(1).border_color(t.border)
        .child(h_flex().h(36).rounded(7).border_1().border_color(t.input).bg(t.raised).items_center()
          .child(this.control("api-method", `Method ${this.method}, change`, (cx) => { this.picking = !this.picking; cx.notify(); })
            .h_full().w(92).flex_none().flex().items_center().justify_center().gap(6).border_r(1).border_color(t.border)
            .font_semibold().text_size(12.5).text_color(mc).hover((s) => s.bg(t.hover))
            .child(this.method).child(div().text_size(10).text_color(t.dim).child("▾")))
          .child(div().flex_1().min_w(0).px(10).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .child(Input.new(this.url).w_full().font_family(mono).text_size(12.5)))
          .child(this.control("api-send", "Send request", (cx) => this.send(cx))
            .h(28).mr(4).px(14).flex_none().flex().items_center().rounded(5).font_medium()
            .bg(t.foreground).text_color(t.background)
            .when(!canSend, (el) => el.opacity(0.45).cursor_default())
            .when(canSend, (el) => el.hover((s) => s.opacity(0.88)))
            .child(this.busy ? "Sending…" : "Send")))
        .when(this.picking, (el) => el.child(h_flex().gap(4).flex_wrap().children(METHODS.map((m) =>
          this.control(`api-m-${m}`, m, (cx) => { this.method = m; this.picking = false; this.save(); cx.notify(); })
            .h(26).px(10).flex().items_center().rounded(5).border_1().text_size(12).font_semibold()
            .border_color(m === this.method ? this.methodColor(t, m) : t.border).text_color(this.methodColor(t, m))
            .hover((s) => s.bg(t.hover)).child(m))))))
      // Request | Response
      .child((this.wide ? h_flex() : v_flex()).flex_1().min_h(0).items_stretch()
        .child(this.requestPane(t).when(this.wide, (el) => el.border_r(1).border_color(t.border)).when(!this.wide, (el) => el.border_b(1).border_color(t.border)))
        .child(this.responsePane(t, mono)));
  }
}
