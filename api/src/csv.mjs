export const EXPORT_LIMIT = 5000;
export const CONTACT_HEADERS = [
  "name*", "role*", "email", "mobile", "gstin", "address", "city", "state", "postal_code", "state_code", "country_code",
];

export function writeCsv(res, filename, headers, rows) {
  const cell = (value) => {
    let text = String(value ?? "");
    if (typeof value !== "number" && /^[\s\u200b-\u200f\u202a-\u202e\u2060-\u206f]*[=+\-@\t\r\n＝＋－＠]/u.test(text)) {
      text = "'" + text;
    }
    return '"' + text.replaceAll('"', '""') + '"';
  };
  const body = "\uFEFF" + [headers, ...rows].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
  res.writeHead(200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": 'attachment; filename="' + filename + '.csv"',
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

export function parseContactCsv(source) {
  const text = source.replace(/^\uFEFF/, "");
  const records = [];
  let fields = [], value = "", state = "plain", line = 1, start = 1;
  function endField() {
    fields.push(value.trim());
    value = "";
    state = "plain";
  }
  function endRecord() {
    endField();
    if (fields.some(Boolean)) records.push({ line: start, fields });
    if (records.length > 251) throw new Error("Use at most 250 contact rows.");
    fields = [];
  }
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (state === "quoted") {
      if (char === '"' && text[index + 1] === '"') { value += '"'; index++; }
      else if (char === '"') state = "closed";
      else {
        value += char;
        if (char === "\n" || (char === "\r" && text[index + 1] !== "\n")) line++;
      }
    } else if (char === ",") endField();
    else if (char === "\r" || char === "\n") {
      endRecord();
      if (char === "\r" && text[index + 1] === "\n") index++;
      start = ++line;
    } else if (char === '"' && state === "plain" && !value) state = "quoted";
    else if (char === '"' || state === "closed") throw new Error("Invalid CSV quoting on line " + line + ".");
    else value += char;
  }
  if (state === "quoted") throw new Error("Unclosed quoted value on line " + start + ".");
  endRecord();
  const header = records.shift();
  const keys = header?.fields.map((field) => field.toLowerCase().replace(/\s*\*$/, "")) ?? [];
  const supported = CONTACT_HEADERS.map((field) => field.replace(/\*$/, ""));
  if (!keys.includes("name") || !keys.includes("role") || new Set(keys).size !== keys.length || keys.some((key) => !supported.includes(key))) {
    throw new Error("Use the template headers. Name and role are required.");
  }
  if (!records.length) throw new Error("Add at least one contact row.");
  return records.map(({ line, fields }) => ({
    line,
    values: fields.length === keys.length ? Object.fromEntries(keys.map((key, index) => [key, fields[index]])) : null,
  }));
}

