export function wordAtCursor(text, offset) {
  const before = text.slice(0, offset).match(/[\p{L}\p{N}\p{M}_$]+$/u)?.[0] ?? "";
  const after = text.slice(offset).match(/^[\p{L}\p{N}\p{M}_$]+/u)?.[0] ?? "";
  return { start: offset - before.length, end: offset + after.length };
}

export function nextSelectionMatch(text, { start, end }) {
  if (start === end) return wordAtCursor(text, start);
  const selected = text.slice(start, end);
  const next = text.indexOf(selected, end);
  const offset = next < 0 ? text.indexOf(selected) : next;
  return { start: offset, end: offset + selected.length };
}

/** Infers the native Tab behavior from indentation increases in the saved file. */
export function detectIndentation(text) {
  const widths = new Map();
  let previous = 0;
  let tabLines = 0;
  let spaceLines = 0;
  for (const [, indent] of text.matchAll(/^\uFEFF?([ \t]*)(?=\S)/gm)) {
    if (indent.startsWith("\t")) tabLines++;
    else if (indent) spaceLines++;
    if (indent.includes("\t")) {
      previous = 0;
      continue;
    }
    const increase = indent.length - previous;
    if (increase >= 2 && increase <= 8) widths.set(increase, (widths.get(increase) ?? 0) + 1);
    previous = indent.length;
  }
  const hard_tabs = tabLines > spaceLines;
  const [width] = [...widths].sort(([a, aCount], [b, bCount]) => bCount - aCount || a - b)[0] ?? [];
  return { hard_tabs, tab_size: hard_tabs ? 4 : width ?? 2 };
}

/** Records logical line contents without their separators or the document BOM. */
function editorLines(text) {
  const lines = [];
  let start = text.startsWith("\uFEFF") ? 1 : 0;
  for (const newline of text.matchAll(/\r?\n/g)) {
    lines.push({ start, end: newline.index });
    start = newline.index + newline[0].length;
  }
  lines.push({ start, end: text.length });
  return lines;
}

/** Resolves a one-based line or line:column to a UTF-16 editor offset. */
export function editorPosition(text, input) {
  const match = /^([1-9]\d*)(?::([1-9]\d*))?$/.exec(input.trim());
  if (!match) return null;
  const line = editorLines(text)[Number(match[1]) - 1];
  const column = Number(match[2] ?? 1) - 1;
  if (!line || column > line.end - line.start) return null;
  const offset = line.start + column;
  const splitsSurrogate = /[\uDC00-\uDFFF]/.test(text[offset]) && /[\uD800-\uDBFF]/.test(text[offset - 1]);
  return splitsSurrogate ? offset - 1 : offset;
}

/** Plans one native undoable replacement around the selected logical lines. */
export function planLineEdit(text, selection, operation, direction, prefix) {
  if (operation === "duplicate-selection" && selection.start !== selection.end) {
    const selected = text.slice(selection.start, selection.end);
    return {
      range: { start: selection.end, end: selection.end },
      text: selected,
      selection: { start: selection.end, end: selection.end + selected.length },
    };
  }
  const lines = editorLines(text);
  const first = lines.findLastIndex((line) => line.start <= Math.max(selection.start, lines[0].start));
  // A selection ending at the start of the next line does not include that line.
  const lastOffset = Math.max(selection.start, selection.end - 1, lines[0].start);
  const last = lines.findLastIndex((line) => line.start <= lastOffset);
  const { start } = lines[first];
  const { end } = lines[last];
  const previous = lines[first - 1];
  const next = lines[last + 1];
  const separatorAfter = next ? text.slice(end, next.start) : "";
  const separatorBefore = previous ? text.slice(previous.end, start) : "";

  if (operation === "delete") {
    const from = next ? start : previous?.end ?? start;
    return { range: { start: from, end: next?.start ?? end }, text: "", selection: { start: from, end: from } };
  }

  const block = text.slice(start, end);
  if (operation === "join") {
    const joinedLines = first === last ? lines.slice(first, last + 2) : lines.slice(first, last + 1);
    if (joinedLines.length < 2) return null;
    const contents = joinedLines.map((line) => text.slice(line.start, line.end));
    const head = contents[0].trimEnd();
    const tail = contents.slice(1).map((line) => line.trim()).filter(Boolean).join(" ");
    const joined = head && tail ? head + " " + tail : head || tail;
    const caret = start + head.length;
    return { range: { start, end: joinedLines.at(-1).end }, text: joined, selection: { start: caret, end: caret } };
  }
  if (operation === "indent") {
    // `prefix` is one indent unit ("\t" or spaces); direction < 0 outdents.
    let result = "";
    const adjusted = { ...selection };
    let cursor = start;
    for (const line of lines.slice(first, last + 1)) {
      const content = text.slice(line.start, line.end);
      const lead = content.match(/^[ \t]*/)[0];
      let delta;
      if (direction < 0) {
        const remove = lead.startsWith("\t") ? 1 : Math.min(lead.length, lead.length - lead.trimStart().length, prefix.length, lead.match(/^ */)[0].length);
        result += text.slice(cursor, line.start);
        cursor = line.start + remove;
        delta = -remove;
      } else {
        if (!content.trim() && first !== last) continue;
        result += text.slice(cursor, line.start) + prefix;
        cursor = line.start;
        delta = prefix.length;
      }
      for (const edge of ["start", "end"]) {
        if (selection[edge] >= line.start) adjusted[edge] += delta < 0 ? -Math.min(-delta, selection[edge] - line.start) : delta;
      }
    }
    const next = result + text.slice(cursor, end);
    return next === text.slice(start, end) ? null : { range: { start, end }, text: next, selection: adjusted };
  }
  if (operation === "comment") {
    if (!prefix) return null;
    // `prefix` is a line-comment marker ("//") or a [open, close] pair wrapped around each line.
    if (Array.isArray(prefix)) return planBlockComment(text, lines.slice(first, last + 1), prefix, start, end);
    const edits = lines.slice(first, last + 1).flatMap((line) => {
      const content = text.slice(line.start, line.end);
      const indent = content.match(/^\s*/)[0].length;
      return indent === content.length ? [] : [{ offset: line.start + indent, content: content.slice(indent) }];
    });
    if (!edits.length) return null;
    const uncomment = edits.every(({ content }) => content.startsWith(prefix));
    let result = "";
    let cursor = start;
    const adjusted = { ...selection };
    for (const { offset, content } of edits) {
      const removed = uncomment ? prefix.length + Number(content[prefix.length] === " ") : 0;
      const inserted = uncomment ? "" : prefix + " ";
      result += text.slice(cursor, offset) + inserted;
      cursor = offset + removed;
      for (const edge of ["start", "end"]) {
        if (selection[edge] >= offset) adjusted[edge] += inserted.length - Math.min(removed, selection[edge] - offset);
      }
    }
    return { range: { start, end }, text: result + text.slice(cursor, end), selection: adjusted };
  }
  if (operation === "duplicate" || operation === "duplicate-selection") {
    const separator = separatorAfter || separatorBefore || "\n";
    const insertAt = direction < 0 ? start : end;
    return {
      range: { start: insertAt, end: insertAt },
      text: direction < 0 ? block + separator : separator + block,
      selection: shiftLineSelection(selection, start, end, direction < 0 ? 0 : separator.length + block.length),
    };
  }

  if (direction < 0 && previous) {
    const neighbor = text.slice(previous.start, previous.end);
    return {
      range: { start: previous.start, end },
      text: block + separatorBefore + neighbor,
      selection: shiftLineSelection(selection, start, end, previous.start - start),
    };
  }
  if (direction > 0 && next) {
    const neighbor = text.slice(next.start, next.end);
    return {
      range: { start, end: next.end },
      text: neighbor + separatorAfter + block,
      selection: shiftLineSelection(selection, start, end, neighbor.length + separatorAfter.length),
    };
  }
  return null;
}

/** Wraps or unwraps each non-blank line in `open … close`; selects the edited lines. */
function planBlockComment(text, lines, [open, close], start, end) {
  const parts = lines.map((line) => {
    const content = text.slice(line.start, line.end);
    const indent = content.match(/^\s*/)[0];
    return { indent, body: content.slice(indent.length).trimEnd(), raw: content };
  });
  const filled = parts.filter((p) => p.body);
  if (!filled.length) return null;
  const uncomment = filled.every(({ body }) => body.startsWith(open) && body.endsWith(close) && body.length >= open.length + close.length);
  const strip = (body) => body.slice(open.length, body.length - close.length).replace(/^ /, "").replace(/ $/, "");
  const separators = lines.slice(1).map((line, i) => text.slice(lines[i].end, line.start));
  const result = parts.map(({ indent, body, raw }, i) =>
    (body ? indent + (uncomment ? strip(body) : `${open} ${body} ${close}`) : raw) + (separators[i] ?? "")).join("");
  return { range: { start, end }, text: result, selection: { start, end: start + result.length } };
}

/** Keeps caret and selection offsets relative to the affected lines. */
function shiftLineSelection(selection, start, end, delta) {
  return {
    start: Math.min(Math.max(selection.start, start), end) + delta,
    end: Math.min(Math.max(selection.end, start), end) + delta,
  };
}
