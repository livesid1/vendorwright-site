/* Reads the first sheet that has data from an .xlsx file, in the browser, with no library.
   Returns the same shape as the CSV reader: [{ line, cells: [text] }]. */
(function (root) {
  "use strict";
  const LIMIT = 150 * 1024 * 1024, WIDE = 200, CELLS = 3000000; // so a tiny hostile file cannot fill memory
  const bad = (m) => new root.Vendorwright.InputError(m);

  async function unzip(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), u16 = (p) => view.getUint16(p, true), u32 = (p) => view.getUint32(p, true);
    if (bytes.length > 4 && u32(0) === 0xe011cfd0) throw bad("it is password protected or in the old .xls format. Save it as .xlsx without a password");
    let end = bytes.length - 22;
    while (end >= 0 && end > bytes.length - 65558 && u32(end) !== 0x06054b50) end--;
    if (end < 0 || u32(end) !== 0x06054b50) throw bad("it is not a valid Excel file");
    const files = new Map();
    let p = u32(end + 16), total = 0;
    for (let i = u16(end + 10); i > 0; i--) {
      if (u32(p) !== 0x02014b50) throw bad("it is damaged");
      const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + u16(p + 28)));
      files.set(name, { method: u16(p + 10), packed: u32(p + 20), size: u32(p + 24), at: u32(p + 42) });
      p += 46 + u16(p + 28) + u16(p + 30) + u16(p + 32);
    }
    return async (name) => {
      const f = files.get(name);
      if (!f) return "";
      const from = f.at + 30 + u16(f.at + 26) + u16(f.at + 28), data = bytes.subarray(from, from + f.packed);
      if (f.method === 0) return new TextDecoder().decode(data);
      if (f.method !== 8) throw bad("it uses a compression this page cannot read");
      const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      const text = new TextDecoder(), out = [];
      for (;;) { // count real bytes, because the size written in the file can lie
        const { done, value } = await reader.read();
        if (done) break;
        if ((total += value.length) > LIMIT) { await reader.cancel(); throw bad("it is too large once unpacked"); }
        out.push(text.decode(value, { stream: true }));
      }
      return out.join("") + text.decode();
    };
  }

  const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  const plain = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) => {
    const code = hex ? parseInt(hex, 16) : dec ? +dec : 0;
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : NAMED[name] ?? all;
  });
  const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? plain(m[1]) : ""; };
  const tags = (xml, name) => xml.matchAll(new RegExp(`<(?:\\w+:)?${name}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, "g"));
  const textOf = (xml) => [...tags(xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, ""), "t")].map((m) => plain(m[2] || "")).join("");
  const column = (ref) => { let n = 0; for (const c of ref.replace(/\d+$/, "")) n = n * 26 + c.charCodeAt(0) - 64; return n - 1; };

  function dateStyles(xml) {
    const custom = new Map([...tags(xml, "numFmt")].map((m) => [attr(m[1], "numFmtId"), attr(m[1], "formatCode")]));
    const block = /<(?:\w+:)?cellXfs\b[\s\S]*?<\/(?:\w+:)?cellXfs>/.exec(xml);
    return block ? [...block[0].matchAll(/<(?:\w+:)?xf\b[^>]*>/g)].map((m) => {
      const id = attr(m[0], "numFmtId"), code = custom.get(id);
      if (code === undefined) return (+id >= 14 && +id <= 22) || (+id >= 27 && +id <= 36) || (+id >= 50 && +id <= 58);
      return /[dy]/i.test(code.replace(/"[^"]*"|\\.|\[[^\]]*\]|_./g, ""));
    }) : [];
  }
  // The currency sign lives in the number format, not in the cell. Built-in formats follow the computer's country, so they say nothing.
  // A $ sign from another country: [$$-1009], [$$-en-CA] or [$CA$]
  const DOLLARS = { 1009: "CAD", c0c: "CAD", ca: "CAD", c: "CAD", c09: "AUD", au: "AUD", a: "AUD", 1409: "NZD", nz: "NZD", 4809: "SGD", sg: "SGD", s: "SGD", c04: "HKD", hk: "HKD", "80a": "MXN", mx: "MXN" };
  const dollar = (mark, place) => (/\$$/.test(mark) && (DOLLARS[mark.slice(0, -1).trim().toLowerCase()] || DOLLARS[(place || "").toLowerCase().split("-").pop()])) || mark;
  function signs(xml) {
    const custom = new Map([...tags(xml, "numFmt")].map((m) => [attr(m[1], "numFmtId"), attr(m[1], "formatCode")])), block = /<(?:\w+:)?cellXfs\b[\s\S]*?<\/(?:\w+:)?cellXfs>/.exec(xml);
    return block ? [...block[0].matchAll(/<(?:\w+:)?xf\b[^>]*>/g)].map((m) => {
      const code = (custom.get(attr(m[0], "numFmtId")) || "").replace(/\[\$([^\]-]*)(?:-([^\]]*))?\]/g, (all, mark, place) => dollar(mark, place));
      return (/[$\u00a3\u20ac\u20b9]|\b(USD|GBP|EUR|INR|CAD|AUD|NZD|SGD|HKD|MXN)\b/.exec(code) || [""])[0];
    }) : [];
  }
  function dateText(serial, is1904) {
    const ms = Math.round((serial + (is1904 ? 1462 : 0) - 25569) * 1440) * 60000; // whole minutes
    const iso = new Date(ms).toISOString();
    return iso.slice(11, 16) === "00:00" ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
  }
  function numberText(raw) {
    if (/^-?\d+$/.test(raw)) return raw;
    const n = Number(raw);
    return Number.isFinite(n) && Math.abs(n) < 1e15 ? n.toFixed(6).replace(/\.?0+$/, "") : raw;
  }

  async function readXlsx(bytes) {
    const get = await unzip(bytes);
    const book = await get("xl/workbook.xml"), links = await get("xl/_rels/workbook.xml.rels");
    if (!book) throw bad("it is not an Excel workbook");
    const target = new Map([...links.matchAll(/<(?:\w+:)?Relationship\b[^>]*>/g)].map((m) => [attr(m[0], "Id"), attr(m[0], "Target")]));
    const is1904 = /<(?:\w+:)?workbookPr\b[^>]*\bdate1904="(?:1|true)"/.test(book);
    const strings = [...tags(await get("xl/sharedStrings.xml"), "si")].map((m) => textOf(m[2] || ""));
    const styles = await get("xl/styles.xml"), isDate = dateStyles(styles), sign = signs(styles);
    for (const [tag] of book.matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)) {
      if (/hidden/i.test(attr(tag, "state"))) continue;
      const to = target.get(attr(tag, "(?:\\w+:)?id")) || "";
      const xml = await get(to.startsWith("/") ? to.slice(1) : "xl/" + to), rows = [];
      let count = 0, hidden = 0;
      for (const [, head = "", body = ""] of tags(xml, "row")) {
        const cells = [];
        for (const [, a = "", inner = ""] of tags(body, "c")) {
          const type = attr(a, "t"), v = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner), raw = v ? plain(v[1]) : "", ref = attr(a, "r");
          let text = raw;
          if (type === "s") text = strings[+raw] ?? "";
          else if (type === "inlineStr") text = textOf(inner);
          else if (type === "b") text = raw === "1" ? "yes" : "no";
          else if ((type === "" || type === "n") && raw) text = isDate[+attr(a, "s")] && +raw > 0 && +raw < 2958466 ? dateText(+raw, is1904) : (sign[+attr(a, "s")] || "") + numberText(raw);
          const at = ref ? column(ref) : cells.length;
          if (at >= 0 && at < WIDE) cells[at] = text;
        }
        if ((count += cells.length) > CELLS) throw bad("it has too many cells");
        if (/\shidden="(1|true)"/.test(head)) hidden++;
        rows.push({ line: +attr(head, "r") || rows.length + 1, cells: Array.from(cells, (c) => c ?? "") });
      }
      if (rows.some((r) => r.cells.some(Boolean))) return Object.assign(rows, { hidden });
    }
    throw bad("no visible sheet has any data");
  }
  root.Vendorwright.readXlsx = readXlsx;
  if (typeof module !== "undefined" && module.exports) module.exports = readXlsx;
})(typeof window !== "undefined" ? window : { Vendorwright: require("./checker.js") });
