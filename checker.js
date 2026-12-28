/* Vendorwright deduction checker. One engine, used by check.html and by checker/cli.js.
   It never guesses: with no evidence it asks for proof, with no known rule it says so. */
(function (root) {
  "use strict";
  // Specific names first. A generic name is used only when no specific one is present.
  const HEADERS = {
    retailer: ["retailer", "retailer name", "customer", "customer name"],
    invoice: ["invoice number", "invoice no", "invoice #", "invoice rtv #", "inv no", "invoice"],
    po: ["po number", "po no", "po #", "purchase order", "po"],
    code: ["deduction code", "claim code", "reason code", "code"],
    reason: ["deduction reason", "deduction description", "deduction code description", "claim code description", "reason code description", "reason descriptions", "reason description", "reason text", "reason"],
    amount: ["deduction amount", "amount deducted", "amt deducted", "deducted", "chargeback amount", "total chargeback amount", "total chargeback", "claim amount", "amount", "amt"],
    deduction_date: ["deduction date", "chargeback date", "check date", "cheque date", "payment date", "paid date", "remittance date", "date"],
    claim_date: ["claim date", "document date"],
    invoice_date: ["invoice date", "invoice rtv date"],
    ship_date: ["ship date", "shipped"],
    qty_invoiced: ["qty invoiced", "quantity invoiced", "invoiced qty"],
    qty_delivered: ["pod qty", "signed qty", "qty delivered", "quantity delivered"],
    price_invoiced: ["price invoiced", "invoice price"],
    price_agreed: ["price agreed", "agreed price", "po price"],
    asn_sent: ["asn sent", "asn sent at", "ship notice sent"],
    delivered: ["delivered at", "delivery date", "delivered", "arrival"],
    promo_agreed: ["promo agreed", "promotion agreed", "allowance agreed"],
  };
  const DATES = ["deduction_date", "claim_date", "invoice_date", "ship_date", "asn_sent", "delivered"];
  // A status column must say the line is still open. Any other word means someone has already acted on it.
  const STATE = /^(claim |dispute |deduction |line |case )?(status|state|outcome|resolution|result|decision)$/;
  const OPEN = /^(open|new|unpaid|not (yet )?disputed|undisputed|outstanding|deducted|active|none|n a|na)?$/;
  const BACK = /\b(recovered|recovery|repaid|repayment|refunded|credited)\b|^approved (dispute )?amount$/;
  const FILED = /^disputed? (amount|id|pkg #|package|package number|number|no|#|date|reference)$/; // filled in only once someone has filed
  const NOTES = ["type", "transaction type", "document type", "doc type", "deduction type", "comment", "comments", "notes"];
  const SETTLED = /(?<!\b(short|not|un|under)[- ]?)\bpaid\b|\bapproved?\b|\bclosed\b|\bresolved\b|\bsettled\b|\brepa(y|id)|\brevers|\brefund|\bcredit|\bwon\b|\bdenied\b|\bcancel|\brecovered\b|\bwritten off\b|\bcleared\b|\brejected\b|\bcollected\b/i;
  const KNOWN = ["walmart", "target", "lowes", "home depot", "amazon uk", "amazon us", "amazon"];
  const REQUIRED = ["amount", "deduction_date"];
  const DISPUTE = "Dispute", CORRECT = "Looks correct", PROOF = "Missing proof", LATE = "Maybe too late", PERSON = "Needs a person";
  const ORDER = [DISPUTE, LATE, PROOF, PERSON, CORRECT];
  const CATEGORY_WORDS = [ // first match wins, so narrow terms come first
    ["late_or_missing_asn", /\basn\b|ship notice|advance ship/i],
    ["compliance_fine", /\botif\b|on[- ]time|fill rate|\bsqep\b/i],
    ["duplicate", /\bduplicate\b/i],
    ["damage_defective", /damage|defect|concealed/i],
    ["promotion_allowance", /promo|allowance|co-?op|markdown|rebate/i],
    ["return", /\breturns?\b|\brtv\b/i],
    ["freight", /freight|routing|carrier/i],
    ["pricing", /pric|cost difference/i],
    ["shortage", /\bshort(age|ages|ed)?\b|not received|carton count/i],
    ["compliance_fine", /\bfines?\b|complian|label|penalt|violation/i],
  ];
  const CREDIT = /\brepa(y|id)|\brevers|\brefund|\bcredit(ed|s)?\b/i;
  const baseOf = (invoice) => norm(invoice).replace(/(?<=\d.*)[ -]?((sc|pc)r?)+$/, ""); // the invoice behind an Amazon claim number
  const paidBack = (row) => CREDIT.test(row.reason || "") || (store(row.retailer).startsWith("amazon") && (/^(scr|pcr)$/.test(norm(row.code)) || /\d.*(scr|pcr)$/i.test((row.invoice || "").trim())));
  const TESTED = ["shortage", "pricing", "late_or_missing_asn", "promotion_allowance"];
  // Without a code, a test runs only when the reason says one plain thing. "Short payment" is not a shortage.
  const PLAIN = {
    shortage: /^((prepaid|collect|carton|case|qty|quantity|merchandise|goods) )*(shortages?)( (claim|deduction|chargeback|\d+ (cartons?|cases?|units?|pcs|pieces|ea)))*$|^short shipments?$|^(goods|merchandise|cartons|cases) (billed )?not (received|shipped)$/,
    pricing: /^(unit )?(price|pricing|cost) (differences?|discrepanc(y|ies)|variance|error)( (claim|deduction|chargeback))*$/,
    late_or_missing_asn: /^(late|missing|no) (asn|ship notice|advance ship(ping|ment)? notice)( (fine|charge|chargeback|deduction|violation))*$|^(asn|ship notice) (late|missing|not (received|sent|on time))( (fine|charge|chargeback|deduction|violation))*$/,
  };
  const plainly = (row) => Object.keys(PLAIN).find((k) => PLAIN[k].test(norm(row.reason)));
  // Shortage codes that a delivery count can settle. Concealed, internal and damage codes are not here on purpose.
  const COUNTABLE = { walmart: ["22", "23", "24", "25"], target: ["a030"], lowes: ["dt"], "home depot": ["shortage"], "amazon uk": ["sc"] };
  class InputError extends Error {}
  const norm = (t) => (t || "").toLowerCase().replace(/['\u2018\u2019]/g, "").replace(/[^a-z0-9#]+/g, " ").trim();

  // Money is exact: BigInt in millionths, never floating point. Euros are not read, because 1.234 can mean 1234.
  const SCALE = 1000000n;
  function money(text) {
    const bare = (text || "").replace(/\s/g, "").replace(/^([(-]*)(usd|us(?=\$)|gbp)/i, "$1").replace(/(usd|gbp)(\)?)$/i, "$2");
    if (!bare) return null;
    const m = /^(\()?(-)?[$\u00a3]?(-)?(\d{1,3}(?:,\d{3})+|\d*)(?:\.(\d{0,6}))?(-)?(\))?$/.exec(bare);
    if (!m || !(m[4] || m[5]) || !m[1] !== !m[7]) throw new InputError(`cannot read number '${text}', write it like 1234.50`);
    const whole = m[4].replace(/,/g, "").replace(/^0+(?=\d)/, "") || "0", v = BigInt(whole) * SCALE + BigInt((m[5] || "").padEnd(6, "0"));
    return { v, s: m[5] ? `${whole}.${m[5]}` : whole, negative: v > 0n && !!(m[1] || m[2] || m[3] || m[6]) };
  }
  const count = (text) => { const m = money(text); if (m && m.negative) throw new InputError(`quantity or price '${text}' is negative`); return m; };
  const some = (text) => { const m = count(text); return m && m.v > 0n ? m : null; }; // a zero price or count is a blank, not evidence
  function dollars(v, scale = SCALE) { // two decimals, half to even
    const unit = scale / 100n;
    let cents = v / unit;
    const twice = (v % unit) * 2n;
    if (twice > unit || (twice === unit && cents % 2n === 1n)) cents += 1n;
    const text = String(cents).padStart(3, "0");
    return text.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ",") + "." + text.slice(-2);
  }
  // One file, one currency. Symbols in cells or headings and Currency columns decide it, then the retailer's own country.
  const SYMBOL = { USD: "$", GBP: "\u00a3" };
  const HOME = { walmart: "USD", target: "USD", lowes: "USD", "home depot": "USD", "amazon us": "USD", "amazon uk": "GBP" };
  const MARK = /[$\u00a3\u20ac\u20b9]|(?<![a-z])(usd|gbp|eur|inr|cad|aud|nzd|sgd|hkd|mxn)(?![a-z])/gi;
  function named(text) {
    const t = (text || "").trim().toLowerCase();
    if (!/[a-z$\u00a3\u20ac\u20b9]/.test(t) || /^(n\/?a|none|no?|y(es)?|true|false)$/.test(t)) return [];
    if (/\u00a3|\bgbp\b|\bsterling\b|^((great )?british |uk )?pounds?$/.test(t)) return ["GBP"];
    return /\busd\b|^(u ?sa?|united states)? ?(dollars?)? ?\$?$/.test(t.replace(/[().]/g, " ").replace(/\s+/g, " ").trim()) ? ["USD"] : [text.trim()];
  }
  const isTotal = (row) => [row.retailer, row.invoice, row.reason].some((t) => /^(grand |sub[- ]?)?totals?( (deductions?|amount|for\b.*))?:?$/i.test((t || "").trim()));
  function symbolOf(rows, currency) { // currency: "USD" or "GBP", for lines that name none
    currency = (currency || "").toUpperCase();
    const seen = new Set(), silent = new Set();
    for (const row of rows) {
      const own = [row.amount, row.price_invoiced, row.price_agreed].flatMap((t) => (t || "").match(MARK) || []).concat(row.currency || []).flatMap(named), home = HOME[store(row.retailer)] || currency;
      if (!own.length && !home) { if (norm(row.retailer) && norm(row.amount) && !isTotal(row)) silent.add(row.retailer); } else for (const c of own.length ? own : [home]) seen.add(c);
    }
    const odd = [...seen].find((c) => !SYMBOL[c]);
    if (odd) throw new InputError(`it has amounts in ${odd}. We read US dollars and pounds only`);
    if (seen.size > 1) throw new InputError("it mixes dollars and pounds. Check one currency at a time");
    if (!seen.size && !silent.size) return { symbol: "", notice: "" };
    return silent.size ? { symbol: "", notice: `Lines for ${[...silent].slice(0, 3).join(", ")} do not say their currency, so none is shown. The totals add up only if every line uses the same one.` } : { symbol: SYMBOL[[...seen][0]], notice: "" };
  }
  // Dates are plain calendar values held as UTC milliseconds, so time zones cannot shift them.
  const DAY = 86400000;
  function when(text) {
    text = (text || "").trim();
    if (!text) return null;
    const bad = () => { throw new InputError(`cannot read date '${text}', use YYYY-MM-DD`); };
    text = text.replace(/^(\d{1,2})[- ]([a-z]{3})[a-z]*[- ,]+(\d{4}|\d{2})\b/i, (all, d, name, y) => { // 20-Nov-2026 or 20-Nov-26
      const at = "janfebmaraprmayjunjulaugsepoctnovdec".indexOf(name.toLowerCase());
      return at % 3 ? all : `${y.length === 2 ? "20" + y : y}-${at / 3 + 1}-${d}`;
    });
    const m = /^(?:(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2}))(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*([AP]M)?)?$/i.exec(text);
    if (!m) bad();
    const y = +(m[1] || (m[6].length === 2 ? "20" + m[6] : m[6])), mo = +(m[2] || m[4]), d = +(m[3] || m[5]);
    let h = +(m[7] || 0);
    if (m[10]) { if (h < 1 || h > 12) bad(); h = (h % 12) + (/p/i.test(m[10]) ? 12 : 0); }
    const ms = Date.UTC(y, mo - 1, d, h, +(m[8] || 0), +(m[9] || 0));
    if (y < 2010 || new Date(ms).getUTCMonth() !== mo - 1 || h > 23 || +(m[8] || 0) > 59 || +(m[9] || 0) > 59) bad();
    return ms;
  }
  const dayOf = (ms) => Math.floor(ms / DAY) * DAY;
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  const hasTime = (t) => when(t) % DAY !== 0; // exports write midnight when they have no time

  // Excel in the UK saves CSV files in an older encoding where a pound sign is not valid UTF-8, and "Unicode text" as UTF-16.
  function textOf(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch (e) { return new TextDecoder("windows-1252").decode(bytes); }
  }
  function parseCsv(text, comma = ",", limit = Infinity) {
    text = text.replace(/^\uFEFF/, "");
    const rows = [];
    let row = [], cell = "", quoted = false, line = 1, start = 1;
    const endRow = () => { row.push(cell); rows.push({ line: start, cells: row }); row = []; cell = ""; start = line; };
    for (let i = 0; i < text.length && rows.length < limit; i++) {
      const c = text[i];
      if (c === "\n") line++;
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
      } else if (c === '"' && cell === "") quoted = true;
      else if (c === comma) { row.push(cell); cell = ""; }
      else if (c === "\n") endRow();
      else if (c === "\r") { if (text[i + 1] !== "\n") { line++; endRow(); } }
      else cell += c;
    }
    if (quoted) throw new InputError("a quote mark is never closed");
    if (cell || row.length) endRow();
    return rows;
  }
  // Commas, tabs or semicolons: whichever one makes the headings readable.
  function separatorOf(text) {
    let best = ",", most = 0;
    for (const s of [",", "\t", ";"]) {
      let found = 0;
      try { found = Math.max(0, ...parseCsv(text, s, 15).map((r) => Object.keys(columnsOf(r.cells).columns).length)); } catch (e) { if (!(e instanceof InputError)) throw e; }
      if (found > most) [best, most] = [s, found];
    }
    return best;
  }
  function columnsOf(cells) {
    const heads = cells.map((c) => norm(c.replace(MARK, " "))), columns = {}, twice = [];
    for (const [field, names] of Object.entries(HEADERS))
      for (const n of names) {
        const at = heads.indexOf(norm(n));
        if (at < 0) continue;
        columns[field] = at;
        if (heads.indexOf(norm(n), at + 1) >= 0) twice.push(cells[at].trim() + (/amount|date/.test(field) ? ". Rename the ones about the deduction to Deduction Amount and Deduction Date" : ". Rename or remove one"));
        break;
      }
    // A plain Amount or Date next to a column that names the deduction, but in words we do not know, is a guess we refuse.
    const rivals = [["amount", ["amount", "amt"], /^(?!.*\b(date|code|codes|reason|type|id|no|number|status|description|name|#)\b).*(deduct|chargeback|claim|disput|short|balance|paid|payment|difference|variance|\bnet\b|gross|remit|\bdue\b)/],
      ["deduction_date", ["date"], /^(?=.*\bdate\b).*(deduct|chargeback|short)/]].flatMap(([field, generic, rival]) =>
      field in columns && generic.includes(heads[columns[field]]) ? heads.filter((h) => rival.test(h)) : []);
    if (["payment date", "paid date", "remittance date"].includes(heads[columns.deduction_date]) && heads.includes("date")) rivals.push("payment date");
    return { columns, twice, rivals, absent: REQUIRED.filter((f) => !(f in columns)) };
  }
  // Slash dates: a day above 12 shows the order for its own column only, because one file can hold dates from two systems.
  // A column with no such day is asked about by name. order: "day" or "month" for every unclear column, or { field: "day" }.
  const SLASH = /^(\d{1,2})(?:\/(\d{1,2})\/(\d{4}|\d{2})|([.-])(\d{1,2})\4(\d{4}))(?=$|[ T]+\d{1,2}:)/; // 5/12/26, 05/12/2026, 05-12-2026 or 05.12.2026
  const parts = (t) => { const m = SLASH.exec(t); return m && [m[0], m[1], m[2] || m[5], m[3] || m[6]]; };
  function turn(t, order) { // to YYYY-MM-DD
    const p = parts(t);
    if (!p) return t;
    const [all, a, b, y] = p, [d, m] = order === "day" ? [a, b] : [b, a];
    return `${y.length === 2 ? "20" + y : y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}` + t.slice(all.length);
  }
  const REAL = /^(\d{4})-(\d{1,2})-(\d{1,2})/;
  function readDates(rows, heading, order) {
    const seen = {}, swapped = (text) => { throw new InputError(`some dates are real dates and some are text such as ${text}, so the spreadsheet program may have swapped day and month in the real ones. Export the file again, or write every date as YYYY-MM-DD`); };
    for (const f of DATES) {
      const x = { day: null, month: null, unsure: "", early: new Set(), late: new Set() };
      for (const row of rows) {
        const text = row[f] || "", real = REAL.exec(text), m = parts(text);
        if (+(real ? real[1] : m ? m[3].padStart(4, "20") : 0) < 2010) continue; // no date, or a filler such as 31/12/1899, which its own line reports
        if (real) { if (+real[3] > 12) x.late.add(real[0]); else if (+real[2] !== +real[3]) x.early.add(real[0]); }
        if (m && +m[1] === +m[2] && !text.includes("/")) row[f] = turn(text, "day"); // 12-12-2026 reads the same both ways
        if (!m || +m[1] === +m[2] || (+m[1] > 12 && +m[2] > 12)) continue;
        if (+m[1] > 12) x.day = x.day || { text: m[0], line: row.line };
        else if (+m[2] > 12) x.month = x.month || { text: m[0], line: row.line };
        else x.unsure = x.unsure || m[0];
      }
      if (x.day && x.month) throw new InputError(`in ${heading[f]}, ${x.day.text} on line ${x.day.line} is day first, but ${x.month.text} on line ${x.month.line} is month first. Write every date as YYYY-MM-DD`);
      seen[f] = x;
    }
    // Excel set to another country turns 05/12 into a real date the wrong way round, and leaves 25/11 as text.
    const clue = Object.values(seen).some((x) => x.day || x.month), said = { day: [], month: [], swapped: [] }, back = (t) => t.replace(REAL, (all, y, m, d) => (+y < 2010 || +d > 12 ? all : `${y}-${d}-${m}`)); // a day after the 12th was never swapped
    for (const f of DATES) {
      const x = seen[f], key = "real_" + f, asked = (order || {})[key], [early] = x.early;
      if (early && (x.day || x.month)) swapped((x.day || x.month).text);
      // Most real columns have plenty of days after the 12th. One or two among many earlier ones may have been typed in later. With no early date there is nothing to ask.
      if (x.late.size * 4 >= x.early.size || !clue || asked === "right") continue;
      if (asked !== "swapped") throw Object.assign(new InputError(`${heading[f]} holds real dates, such as ${early}, but other dates in the file are text, so the spreadsheet program may have swapped day and month`), { dates: { field: key, heading: heading[f], text: early, choices: [["right", iso(when(early))], ["swapped", iso(when(back(early)))]] } });
      for (const row of rows) row[f] = back(row[f] || "");
      said.swapped.push(heading[f]);
    }
    for (const f of DATES) {
      const x = seen[f], known = x.day ? "day" : x.month ? "month" : "", asked = typeof order === "string" ? order : (order || {})[f];
      if (!known && !x.unsure) continue;
      if (!known && !["day", "month"].includes(asked)) throw Object.assign(new InputError(`it is not clear whether ${x.unsure} in ${heading[f]} is day first or month first`), { dates: { field: f, heading: heading[f], text: x.unsure, choices: ["day", "month"].map((o) => [o, iso(when(turn(x.unsure, o)))]) } });
      const use = known || asked;
      for (const row of rows) { const text = turn(row[f] || "", use); try { when(text); row[f] = text; } catch (e) { if (!(e instanceof InputError)) throw e; } } // an impossible date stays as written, and its line says so
      said[use].push(heading[f]);
    }
    return ["day", "month", "swapped"].filter((k) => said[k].length).map((k) => said[k].join(", ") + (k === "swapped" ? ": day and month swapped back." : ` read ${k} first.`)).join(" ");
  }
  // Amazon's remittance export stacks two tables: payments with their dates, then the lines each payment covers.
  // Layout from two public copies of real exports, neither from the UK. Money taken is negative, money paid is positive.
  // Only a line that plainly pays an invoice is left out, and the money on those lines is reported. Everything else stays in view.
  const CLAIMS = [[/^shortage claim\b/i, "SC"], [/^missed adjustment claim\b/i, "MAC"], [/^price claim\b/i, "PC"], [/^disaster recovery claim\b/i, "DSC"], [/^payment ahead matching\b/i, "PAM"], [/^return-id\b/i, "RETURN-ID"]];
  const ORDERED = /^(?=.*\d)[A-Z0-9]{8}\/[A-Z0-9]{3,5}\/?(\s*,\s*[A-Z0-9]{8}\/[A-Z0-9]{3,5}\/?)*$/; // purchase order and warehouse: 4KQ2LMNP/LTN4/
  const filled = (t) => /[1-9\p{L}]/iu.test(t) && !/^(no|none|n\/?a)$/i.test(t);
  const worded = (t) => (/[\p{L}\p{N}\p{Sc}]/u.test(t) && !/^(none|n\/?a)$/i.test(t) ? t : ""); // a dash or N/A is the same as an empty cell
  function amazonCode(invoice, text) {
    const end = (/\d.*?(scr|pcr|dsc|pam|vcbsinv|sc|pc)$/i.exec(invoice) || ["", ""])[1].toUpperCase(), told = CLAIMS.find(([words]) => words.test(text));
    const held = /provision_for_(aged_)?receivable/i.exec(invoice);
    if (/^(SCR|PCR|VCBSINV)$/.test(end)) return { code: end, sure: true };
    if (/^vcbscb/i.test(invoice)) return { code: "VCBSINV", sure: true };
    if (held) return { code: held[0].toUpperCase(), sure: true };
    if (/^(ipapaud|ipapde|apaudit)/i.test(invoice)) return { code: "IPAPAUD / APAUDIT", sure: true };
    return told ? { code: told[1], sure: true } : { code: end, sure: false }; // an ending alone could be part of your own invoice number
  }
  // Amazon's own data model knows three states: in progress, successful, failed. The export's words are not published, so a word we do not know is asked about.
  const DONE = /^(success(ful)?|succeeded|complete(d)?|cleared|paid|settled|processed|reconciled|negotiable)$/, UNDONE = /fail|void|cancel|reject|stop|hold|pend|progress|return|revers|declin|expire|\bnot\b|\bno\b|^un/;
  const SIGNATURE = ["invoice number", "description", "invoice amount", "amount paid"], AMOUNTS = ["invoice amount", "amount paid", "remaining amount", "withholding amount", "terms discount taken"];
  function remittance(all, retailer, order) {
    const has = (heads, ...names) => names.every((n) => heads.includes(n)), pays = new Map(), lines = [], afresh = "Export the file again, as CSV if you can, and open it here before any other program changes it";
    const amount = (t) => { try { return money(t); } catch (e) { if (!(e instanceof InputError)) throw e; return undefined; } }; // undefined: cannot be read
    let table = "", heads = [], payments = false, found = false, owned = false, strange = 0;
    for (const { line, cells } of all) {
      const texts = cells.map((c) => (c || "").trim());
      if (texts.some((c) => /^payment number$/i.test(c))) {
        heads = texts.map(norm);
        table = has(heads, ...SIGNATURE) && (has(heads, "remaining amount") || has(heads, "terms discount taken")) ? "lines" : has(heads, "payment date") && !has(heads, "invoice number") ? "payments" : "";
        if (table === "payments") payments = true; else if (table) { found = true; owned = owned || HEADERS.retailer.some((n) => heads.includes(n)); } else strange = strange || line;
        continue;
      }
      if (!table) continue;
      const at = (name) => texts[heads.indexOf(name)] || "", number = at("payment number"), key = unpad(norm(number));
      if (/^\d(\.\d+)?e\+?\d+$/i.test(number)) throw new InputError(`payment number ${number} was shortened by a spreadsheet program. ${afresh}`);
      if (table === "payments") {
        const day = at("payment date"), known = pays.get(key), status = worded(at("payment status")), reason = at("payment voided reason");
        if (!key || !day) continue; // a blank row, or the title of the next table
        if (known && known.day !== day) throw new InputError(`payment ${number} has two dates, ${known.day} and ${day}. ${afresh}`);
        pays.set(key, { day, doubt: (known && known.doubt) || (UNDONE.test(norm(status)) ? status : filled(reason) ? "voided: " + reason : ""), word: known && !DONE.test(norm(known.word)) ? known.word : status, billed: worded(at("invoice currency")), sent: worded(at("payment currency")) });
      } else if (at("invoice number") || at("description") || AMOUNTS.some((n) => filled(at(n)))) lines.push({ line, number, key, invoice: at("invoice number"), text: at("description"), day: at("invoice date"), currency: worded(at("invoice currency")), raw: JSON.stringify(texts), who: HEADERS.retailer.map(at).find(Boolean) || "",
        paid: at("amount paid"), took: amount(at("amount paid")), whole: amount(at("invoice amount")), open: amount(at("remaining amount")), off: ["terms discount taken", "withholding amount"].reduce((sum, n) => sum + ((amount(at(n)) || { v: 0n }).v), 0n) });
    }
    if (found && owned && !payments) return null; // a Retailer column someone added is fine only where the payments table shows this is Amazon's export
    if (!found) {
      if (payments && all.some(({ cells }) => has(cells.map(norm), "payment number", "amount in payment currency"))) throw new InputError("this is only the payments part of an Amazon remittance. We need the Invoices table from the same export too, on the same sheet");
      if (all.slice(0, 15).some(({ cells }) => has(cells.map(norm), "quantity variance amount", "actual paid amount"))) throw new InputError("this looks like Amazon's Invoices download, which has no column for the date of a deduction. Use the remittance instead: in Vendor Central, Payments, Remittance, Export to a spreadsheet");
      return null;
    }
    if (!retailer) throw Object.assign(new InputError("it does not say which Amazon the deductions are from"), { needsRetailer: true, retailers: ["Amazon UK", "Amazon US", "Another retailer"] });
    if (!store(retailer).startsWith("amazon")) return null;
    if (!payments) throw new InputError("the payments table is missing, so nothing says when the money was taken. Export the whole Amazon remittance again");
    if (strange) throw new InputError(`line ${strange} starts a table we do not know, so some lines could be missed. Email us and a person will look at the layout`);
    for (const x of lines) {
      const pay = pays.get(x.key), word = pay ? norm(pay.word) || pay.word : "", field = "status_" + word.replace(/ /g, "_"), said = (order || {})[field];
      if (!pay || pay.doubt || !word || DONE.test(word) || said === "done") continue;
      if (said === "doubt") pay.doubt = pay.word;
      else throw Object.assign(new InputError(`Amazon marks payments as "${pay.word}", and we do not know that word`), { choice: { field, question: `Amazon marks payments as "${pay.word}". Has that money moved?`, choices: [["done", "Yes, it has moved"], ["doubt", "No, or not sure"]] } });
    }
    const isClaim = (x) => CLAIMS.some(([words, code]) => code !== "PAM" && words.test(x.text)) && !/(scr|pcr)$/i.test(x.invoice), told = lines.filter((x) => x.took && x.took.v > 0n && isClaim(x));
    for (const x of lines) Object.assign(x, amazonCode(x.invoice, x.text), { plain: ORDERED.test(x.text), minus: !!x.took && x.took.negative, plus: !!x.took && !x.took.negative });
    if (told.length && !lines.some((x) => x.minus && x.sure && !/^(SCR|PCR|PAM)$/.test(x.code))) throw new InputError(`line ${told[0].line} is a claim shown as money paid to you, and no claim shows money taken, so we cannot tell which way the money moved. Email us and a person will look at the layout`);
    // Which numbers had money taken by a claim. Money taken back on an order line is not a claim, so what paid that invoice is not a repayment.
    const taken = lines.filter((x) => x.minus && (x.sure || !x.plain)), claimed = new Set(taken.map((x) => norm(x.invoice))), bases = new Set(taken.map((x) => baseOf(x.invoice))), moved = lines.filter((x) => norm(x.invoice) && !(pays.get(x.key) || { doubt: "?" }).doubt), undone = new Set(moved.filter((x) => x.minus && x.plain && !x.sure).map((x) => norm(x.invoice))), given = new Set(moved.filter((x) => x.plus && x.took.v).map((x) => norm(x.invoice)));
    const extra = new Map(), paid = new Map(), orders = new Map(), rows = [{ line: 0, cells: ["Invoice Number", "Code", "Reason", "Deduction Amount", "Payment Date", "Invoice Date", "Currency"] }];
    const differ = (a, b) => a && b && named(a).join() !== named(b).join(), who = store(retailer), once = new Map(), off = new Map(), blank = lines.some((x) => pays.get(x.key) && !pays.get(x.key).word);
    let left = 0, again = 0;
    for (const x of lines) {
      const { code, sure, plain, minus, plus, took, whole, open } = x, pay = pays.get(x.key), said = { remit: true, sure }, currency = x.currency || (pay ? pay.billed || pay.sent : "");
      const own = norm(x.invoice), twin = undone.has(own) && plain && !sure, ours = plus && plain && !sure && !claimed.has(own) && !twin, advance = plus && code === "PAM" && sure && took.v > 0n, back = /^(SCR|PCR)$/.test(code);
      x.id = own ? `${own}|${currency}` : `line ${x.line}`;
      if (KNOWN.includes(store(x.who)) && store(x.who) !== who && store(x.who) !== "amazon") said.problem = `it names ${x.who}, not ${retailer}`;
      else if (!x.key) said.problem = "it has no payment number, so we cannot say when the money moved";
      else if (!pay) said.problem = `payment ${x.number} has no date in the payments table`;
      else if (differ(pay.billed, pay.sent)) said.problem = `it was invoiced in ${pay.billed} and paid in ${pay.sent}, so we cannot be sure which currency the amount is in`;
      else if (differ(x.currency, pay.billed)) said.problem = `it says ${x.currency}, but its payment says ${pay.billed}`;
      else if ((ours || advance) && !pay.doubt) {
        said.dropped = true;
        if (once.has(x.raw)) { // two exports joined together, a row pasted twice, or two equal payments
          const o = orders.get(x.id);
          again++; if (o) o.maybe += took.v + x.off;
        }
        else {
          left++;
          paid.set(currency, (paid.get(currency) || 0n) + took.v);
          if (ours && x.off) off.set(currency, (off.get(currency) || 0n) + x.off);
          if (ours) { // one invoice can be paid in several parts, so add them up before calling it short
            const o = orders.get(x.id) || { name: x.invoice || `line ${x.line}`, currency, got: 0n, maybe: 0n, whole: 0n };
            o.got += took.v + x.off; if (whole && !whole.negative && whole.v > o.whole) o.whole = whole.v;
            orders.set(x.id, o);
          }
        }
      } else if (took && took.v === 0n) said.problem = `no money moved on it in this payment${whole && whole.v ? `, but Amazon lists ${dollars(whole.v)} for it, which it may take or pay later` : ""}`;
      else {
        said.voided = pay.doubt;
        const partly = took && ((open && open.v) || (whole && whole.v !== took.v)) ? ` Amazon moved ${dollars(took.v)} here${whole ? ` out of ${dollars(whole.v)}` : ""}${open && open.v ? ` and shows ${dollars(open.v)} remaining` : ""}.` : "";
        if (plus) said.more = partly + (once.has(x.raw) ? ` It is identical to line ${once.get(x.raw)}, so it may be a repeated row.` : "");
        said.unsure = plus && (!sure || (back && plain && !bases.has(baseOf(x.invoice))));
        if (minus && code === "PAM") said.hold = "Amazon took back money it had paid you in advance. Look for the invoice itself on another line.";
        else if (minus && plain && !sure) said.hold = `Money was taken on a line that names an order, not a claim, so the file does not say why.${given.has(own) ? " The file also shows money paid to you under this number, so compare the dates and amounts." : ""}`;
        else if (plus && twin) said.twin = "Amazon paid you this, and also took money under the same number. Compare the dates and amounts.";
        else if (partly) said.hold = `${partly.trim()} Put this together with every other line for the same number before you decide.`;
      }
      once.set(x.raw, x.line);
      extra.set(x.line, said);
      rows.push({ line: x.line, cells: [x.invoice, plain && !sure ? "" : code, x.text, x.paid, pay ? pay.day : "", x.day, currency] });
    }
    // Money paid under the same number on a line we kept in view counts too, or an invoice would be called short beside its own balance.
    for (const x of lines) {
      const o = orders.get(x.id), said = extra.get(x.line);
      if (o && x.plus && !said.dropped && !said.problem && !said.voided) o.got += x.took.v + x.off;
    }
    const cash = (c, v) => `${c ? c + " " : ""}${dollars(v)}`, total = (sums) => [...sums].map(([c, v]) => cash(c, v)).join(" and "), gap = (o) => { const g = o.whole - o.got; return g >= o.maybe ? g - o.maybe : g; }, // the least it can be, if a repeat was a real payment
      sums = new Map();
    const short = [...orders.values()].filter((o) => gap(o) > 0n).sort((a, b) => (gap(b) > gap(a) ? 1 : gap(b) < gap(a) ? -1 : 0));
    for (const o of short) sums.set(o.currency, (sums.get(o.currency) || 0n) + gap(o));
    const about = ["Read as an Amazon remittance.",
      left ? `${left} ${left === 1 ? "line that pays your own invoice or an advance was" : "lines that pay your own invoices or an advance were"} left out, ${total(paid)} in all.` : "",
      again ? `${again} of your invoice lines ${again === 1 ? "is identical to another, so it was" : "are identical to others, so they were"} counted once. Check whether ${again === 1 ? "it is a repeat or a second payment" : "they are repeats or second payments"}.` : "",
      off.size ? `The file lists ${total(off)} of discount or tax withheld on them.` : "",
      short.length ? `In this file ${short.length === 1 ? "one invoice was" : short.length + " invoices were"} paid less than the invoice amount, even after any discount and tax listed: ${short.slice(0, 10).map((o) => `${o.name} by ${gap(o) < o.whole - o.got ? "at least " : ""}${cash(o.currency, gap(o))}`).join(", ")}${short.length > 10 ? ` and ${short.length - 10} smaller ones` : ""}${short.length > 1 ? `, ${total(sums)} in all` : ""}. An earlier part payment may explain it.` : "",
      blank ? "Some payments have no status, so check that they went through." : ""].filter(Boolean).join(" ");
    return { rows, extra, about };
  }
  // A file from one retailer's portal has no retailer column, so the caller must say which retailer it is.
  const readRows = (text, retailer, order) => rowsFrom(parseCsv(text, separatorOf(text)), retailer, order);
  function rowsFrom(all, retailer, order) {
    if (!all.length) throw new InputError("the file is empty");
    // Exports often start with a title, so the headings may sit a few rows down.
    const tried = all.slice(0, 15).map((r) => columnsOf(r.cells)), width = (t) => Object.keys(t.columns).length;
    const best = tried.reduce((x, y) => (y.absent.length < x.absent.length || (y.absent.length === x.absent.length && width(y) > width(x)) ? y : x));
    const { columns, absent, twice, rivals } = best, top = tried.indexOf(best), amazon = absent.length ? remittance(all, retailer, order) : null;
    if (amazon) {
      const rows = rowsFrom(amazon.rows, retailer, order); // every line helps to show the date order, even the ones left out
      for (const r of rows) Object.assign(r, amazon.extra.get(r.line));
      return Object.assign(rows.filter((r) => !r.dropped), { notice: rows.notice, about: amazon.about, sign: "negative" });
    }
    const at = (test) => all[top].cells.map((c, i) => (test(norm(c)) ? i : -1)).filter((i) => i >= 0);
    const marks = ["amount", "price_invoiced", "price_agreed"].flatMap((f) => (all[top].cells[columns[f]] || "").match(MARK) || []);
    const own = at((h) => /^(deduction |chargeback )?currency( code)?$/.test(h)), money = own.length ? own : at((h) => /\bcurrency\b/.test(h));
    const carriers = at((h) => /carrier|courier|\bvia\b|ship method/.test(h));
    const notes = at((h) => NOTES.includes(h)), state = at((h) => STATE.test(h)), back = at((h) => BACK.test(h) && !NOTES.includes(h)), filed = at((h) => FILED.test(h));
    if (absent.length) throw new InputError("missing columns: " + absent.join(", ").replace(/_/g, " "));
    if (!("retailer" in columns) && !retailer) throw Object.assign(new InputError("it does not say which retailer the deductions are from"), { needsRetailer: true });
    if (rivals.length) throw new InputError(`it has a plain Amount or Date column as well as "${rivals[0]}". Rename the one about the deduction to Deduction Amount or Deduction Date`);
    if (twice.length) throw new InputError(`two columns are called ${twice[0]}`);
    const rows = [];
    for (const { line, cells } of all.slice(top + 1)) {
      const row = {};
      for (const [f, at] of Object.entries(columns)) row[f] = (cells[at] || "").trim();
      const said = (list, test) => list.map((i) => (cells[i] || "").trim()).filter(test);
      row.status = [...said(notes, (t) => SETTLED.test(t)), ...said(state, (t) => !OPEN.test(norm(t))), ...said(back, (t) => /[1-9a-z]/i.test(t) && !/^(no|none|n\/?a)$/i.test(t)).map((t) => "recovered: " + t), ...said(filed, (t) => /[1-9a-z]/i.test(t) && !/^(no|none|n\/?a)$/i.test(t)).map((t) => "dispute: " + t)].join("; ");
      if (!("retailer" in columns)) for (const [i, c] of cells.entries()) { const other = carriers.includes(i) ? "" : store(c); if (KNOWN.includes(other) && other !== store(retailer) && !(other === "amazon" && store(retailer).startsWith("amazon"))) throw new InputError(`line ${line} names ${c.trim()}, not ${retailer}. Add a Retailer column, or check one retailer at a time`); }
      if (Object.values(row).some(Boolean)) rows.push({ ...row, currency: [...marks, ...money.map((i) => cells[i] || "")], ...("retailer" in columns ? {} : { retailer }), line });
    }
    if (!rows.length) return Object.assign(rows, { notice: "" });
    const heading = Object.fromEntries(DATES.map((f) => [f, (all[top].cells[columns[f]] || "").trim()]));
    return Object.assign(rows, { notice: readDates(rows, heading, order) });
  }

  function categoryOf(row, rule) {
    if (rule && rule.category === "compliance_fine" && plainly(row) === "late_or_missing_asn") return "late_or_missing_asn";
    if (rule && rule.category && rule.category !== "other") return rule.category;
    if (plainly(row)) return plainly(row);
    for (const [name, pattern] of CATEGORY_WORDS) if (pattern.test(row.reason || "")) return name;
    return "other";
  }
  const unpad = (c) => c.replace(/^0+(?=.)/, "");
  const NAMES = [[/\bwal mart\b/, "walmart"], [/\bhomedepot\b|\bthd\b/, "home depot"], [/\blowe s\b/, "lowes"]];
  // The rules are for the US retailer. Other countries and unrelated companies with a similar name are left out.
  const OTHER = /\b(canada|canadian|mexico|chile|china|india|uk|brasil|brazil|guatemala|costa rica|puerto rico|centroamerica|international|foods|marketplace|fulfillment|hotels?)\b/;
  const TARGET = /^(the|inc|corp|corporation|co|company|stores?|us|usa|u|s|a|com|dc|rdc|general|merchandise|dept|plus|#?\d+)$/; // an ordinary word, so stricter
  const AMAZON = /^(amazon|us|usa|eu|s|a|r|l|sarl|uk|co|com|gb|united|kingdom|branch|ltd|limited|llc|inc|services|fresh|retail|vendor|central|1p)$/; // "Amazon rainforest honey" is a product
  function store(text) {
    const name = NAMES.reduce((n, [from, to]) => n.replace(from, to), norm(text)), words = name.split(" ");
    if (words.includes("amazon") && words.every((w) => AMAZON.test(w))) return /\b(uk|gb|united kingdom)\b/.test(name) ? "amazon uk" : /\b(com|us|usa)\b/.test(name) ? "amazon us" : "amazon";
    for (const known of ["walmart", "lowes", "home depot"]) if (new RegExp(`\\b${known}\\b`).test(name)) return OTHER.test(name) ? name : known;
    return words.includes("target") && words.every((w) => w === "target" || TARGET.test(w)) ? "target" : name;
  }
  // Exports write "22 - Goods billed not shipped", "LOWDT4471", "*SHORTAGES", or a number after *R. This finds the family.
  const HOME_DEPOT = [[/^r\d{6,}$/, "r"], [/^shortages$/, "shortage"], [/^(dsfr|dsv)\w*$/, "ds"], [/^dsom\d*$/, "dsom"], [/^(rdc|dts|dqc|flu|tran|dfc)\w*\d\w*$/, "$1"],
    [/^pa\d{8,10}r?$/, "pa"], [/^a\d{7,8}$/, "a"], [/^po 1sku\d*$/, "po 1sku"], [/^rtvallow cb ?\d*$/, "rtvallow cb"], [/^newstrd.*$/, "newstrd"], [/^(thd|rev)\w+$/, "thd"]];
  function codeOf(row) {
    const code = unpad(norm((row.code || "").split(/\s+[-:\u2013]\s*|:\s+/)[0])), known = store(row.retailer);
    if (known === "lowes") { const m = /^(?:low)?(m2o|m20|6no|[a-z]{2,3})(?:\d+)?$/.exec(code); return m ? m[1].replace("m20", "m2o") : code; }
    if (known === "amazon uk") return code.replace(/^pqv$/, "sc").replace(/^ppv$/, "pc"); // Amazon's names for the same two claims
    if (known === "target") { const m = /^(vc|viap|vcna|vsup|vcpn|vonl|trt|cpn)(?=[ \d]|tr)[\w ]*$/.exec(code); return m ? m[1] : code; }
    if (known === "home depot") for (const [from, to] of HOME_DEPOT) if (from.test(code)) return code.replace(from, to);
    return code;
  }
  // An exact code gives one rule. Without a code, the rules for that type are used, and
  // if they disagree the result is marked unclear instead of picking one.
  function findRule(row, rules) {
    const mine = rules.filter((r) => store(row.retailer) === store(r.retailer));
    const code = codeOf(row);
    const exact = code && mine.find((r) => r.code && codeOf(r) === code);
    if (exact) return exact;
    const category = categoryOf(row, null);
    if (category === "other") return null;
    const all = mine.filter((r) => r.category === category), plain = all.filter((r) => !r.code);
    const same = plain.length ? plain : all, known = same.filter((r) => r.window_days);
    if (!same.length) return null;
    const disputable = same.every((r) => r.disputable === false) ? false : null;
    if (!known.length) return { ...same[0], disputable };
    const first = known.reduce((x, y) => (y.window_days < x.window_days ? y : x));
    const unclear = known.some((r) => r.window_days !== first.window_days || r.window_starts_from !== first.window_starts_from);
    return { ...first, disputable, unclear };
  }
  // Which column a window counts from. A start that is not listed here is explained, never guessed.
  const STARTS = {
    "deduction date": ["deduction_date"], "collection date": ["deduction_date"], "chargeback date": ["deduction_date"],
    "claim date": ["claim_date", "deduction_date"], "document date": ["claim_date", "deduction_date"],
    "invoice date": ["invoice_date"], "shipping date": ["ship_date"],
  };
  function deadline(row, rule) {
    if (rule && rule.advice) return [null, rule.advice];
    if (!rule || !rule.window_days) return [null, "Filing window not known. Check with the retailer."];
    const from = rule.window_starts_from, span = `${rule.window_days} days from the ${from}`;
    if (rule.unclear) return [null, `Depends on the deduction code. The shortest window we know of is ${span}.`];
    const field = (STARTS[from] || []).find((f) => row[f]);
    if (!field) return [null, STARTS[from] ? `Add the ${from} to work out the filing window.` : `Window is ${span}.`];
    const notes = [];
    if (field === "deduction_date" && STARTS[from].length > 1) notes.push(`Counted from your deduction date. The retailer counts from the ${from}, which can be earlier.`);
    if (rule.confidence !== "high" || rule.conflicts) notes.push(rule.conflicts ? "Sources disagree, and some give less time. File as soon as you can." : "Not confirmed by the retailer.");
    return [dayOf(when(row[field])) + rule.window_days * DAY, notes.join(" ")];
  }

  // What is left of a deduction after the part the retailer was right to take, rounded so we never overclaim.
  const excess = (amount, units, price) => {
    const cent = SCALE / 100n, step = SCALE * cent, owed = ((units * price + step - 1n) / step) * cent;
    return { owed, claim: amount > owed ? amount - owed : 0n };
  };
  // Outside the US a deduction may include VAT while the unit price does not, so a part claim could be nothing but tax.
  const VAT = "One figure may include tax such as VAT and the other not, so check that before you claim any difference.";
  const taxed = (a, b) => { const gap = a * 100n - b * 120n, size = gap < 0n ? -gap : gap; return size <= SCALE || size * 2n <= a; }; // a is b plus 20% VAT, within a penny or 0.5%
  const maybeTax = (amount, owed) => amount !== owed && amount * 120n > owed * 100n; // correct only if both figures treat tax the same way
  // Evidence only: [finding, why, proof needed, amount worth disputing if not all of it]
  const packed = (amount, owed) => owed > 0n && amount >= owed * 2n;
  function judge(row, category, rule, sign) {
    const cash = (v) => sign + dollars(v);
    const amount = money(row.amount), said = categoryOf(row, null), code = codeOf(row), coded = rule && rule.code && code === codeOf(rule);
    const mentions = CATEGORY_WORDS.some(([k, pattern]) => k === category && pattern.test(row.reason || ""));
    if (coded && TESTED.includes(category) && said !== "other" && said !== category && (said === "compliance_fine" || !mentions))
      return [PERSON, "The deduction code and the reason describe different things.", "Deduction notice"];
    if (coded && rule.category === "other") return [PERSON, "This code does not say enough to test it.", "Deduction notice"];
    if (code && !coded && COUNTABLE[store(row.retailer)]) return [PERSON, "We do not know this deduction code. If it is your own code and not the retailer's, leave the Code column out.", "Deduction notice"];
    if (!coded && PLAIN[category] && plainly(row) !== category && !(row.sure && { sc: "shortage", pc: "pricing" }[code] === category)) return [PERSON, row.remit ? "We have no rule for this kind of line, so read the notice behind it." : "The reason does not say plainly what was taken. Add the deduction code.", "Deduction notice"];
    if (category === "shortage") {
      if (coded && !(COUNTABLE[store(row.retailer)] || []).includes(code)) return [PERSON, "A delivery count does not settle this type of shortage.", "Deduction notice and related records"];
      const billed = some(row.qty_invoiced), got = count(row.qty_delivered);
      if (!billed || !got) return [PROOF, "No delivery count to compare.", "Invoice, bill of lading, signed delivery receipt"];
      const shows = `Your file shows ${got.s} of ${billed.s} units delivered`;
      if (got.v > billed.v) return [PERSON, `${shows}, which is more than you invoiced. Check that both counts use the same unit, such as cases.`, "Delivery receipt"];
      if (got.v * 2n <= billed.v) return [PERSON, `${shows}. That is a large gap. One may be counted in cases and the other in single units, so check before you use them.`, "Delivery receipt, pack size"];
      if (got.v === billed.v) return [DISPUTE, shows + ".", "Signed delivery receipt showing that count"];
      const price = some(row.price_invoiced);
      if (!price) return [PERSON, shows + ", so some shortage looks real. Add the unit price to check the amount.", "Unit price"];
      const { owed, claim } = excess(amount.v, billed.v - got.v, price.v);
      if (packed(amount.v, owed)) return [PERSON, `${shows}. The amount taken is at least twice the gap, so the price may be per unit and the count in cases.`, "Pack size, unit price"];
      if (claim && sign !== "$") return [PERSON, `${shows}. The gap is worth ${cash(owed)}, but ${cash(amount.v)} was taken. ${VAT}`, "Invoice showing VAT, deduction notice"];
      if (claim) return [DISPUTE, `${shows}. The gap is worth ${cash(owed)}, but ${cash(amount.v)} was taken. Dispute the ${cash(claim)} difference. Check that both counts use the same unit.`, "Signed delivery receipt showing that count", claim];
      if (sign !== "$" && maybeTax(amount.v, owed)) return [PERSON, `${shows}. The gap is worth ${cash(owed)}, and ${cash(amount.v)} was taken. ${VAT}`, "Invoice showing VAT, deduction notice"];
      return [CORRECT, shows + ". Check that both counts use the same unit.", ""];
    }
    if (category === "pricing") {
      const billed = some(row.price_invoiced), agreed = some(row.price_agreed);
      if (!billed || !agreed) return [PROOF, "No agreed price to compare.", "Purchase order or signed price list"];
      if (billed.v >= agreed.v * 2n || agreed.v >= billed.v * 2n) return [PERSON, `Invoiced ${sign}${billed.s} against an agreed ${sign}${agreed.s}. One may be per unit and the other per case.`, "Purchase order, pack size"];
      if (sign !== "$" && (billed.v < agreed.v || taxed(billed.v, agreed.v))) return [PERSON, `Invoiced ${sign}${billed.s} against an agreed ${sign}${agreed.s}. ${VAT}`, "Purchase order or signed price list, invoice showing VAT"];
      if (billed.v <= agreed.v) return [DISPUTE, `Invoiced ${sign}${billed.s} against an agreed ${sign}${agreed.s}.`, "Purchase order or signed price list"];
      const units = some(row.qty_invoiced), above = `Invoiced ${sign}${billed.s}, above the agreed ${sign}${agreed.s}`;
      if (!units) return [PROOF, above + ". Add the quantity to check the amount taken.", "Quantity invoiced"];
      const { owed, claim } = excess(amount.v, units.v, billed.v - agreed.v);
      if (packed(amount.v, owed)) return [PERSON, `${above}. The amount taken is at least twice the difference, so the quantity may be in cases.`, "Pack size, quantity invoiced"];
      if (claim && sign !== "$") return [PERSON, `${above}. That is worth ${cash(owed)}, but ${cash(amount.v)} was taken. ${VAT}`, "Purchase order or signed price list, invoice showing VAT"];
      if (claim) return [DISPUTE, `${above}. That is worth ${cash(owed)}, but ${cash(amount.v)} was taken. Dispute the ${cash(claim)} difference.`, "Purchase order or signed price list", claim];
      if (sign !== "$" && maybeTax(amount.v, owed)) return [PERSON, `${above}. That is worth ${cash(owed)}, and ${cash(amount.v)} was taken. ${VAT}`, "Purchase order or signed price list, invoice showing VAT"];
      return [CORRECT, above + ".", ""];
    }
    if (category === "late_or_missing_asn") {
      if (!/\blate\b|missing|not (received|sent|on time)|\bno asn\b|timel|\bafter\b/i.test(row.reason || "") || /mismatch|quantit|\bqty\b|wrong|incorrect|invalid|reject|accura|\bids?\b|label|content|sscc|data|field|error|status|download|carton|count/i.test(row.reason))
        return [PERSON, "This is about what the ship notice said, not when it was sent.", "Ship notice (EDI 856) and the retailer's error message"];
      const sent = when(row.asn_sent), arrived = when(row.delivered);
      if (sent === null || arrived === null) return [PROOF, "No ship notice time to compare.", "Ship notice log, delivery receipt"];
      if (dayOf(sent) === dayOf(arrived) && !(hasTime(row.asn_sent) && hasTime(row.delivered)))
        return [PROOF, "Notice and delivery were the same day. Exact times needed.", "Ship notice log with times"];
      if (sent < arrived) return [DISPUTE, "Ship notice was sent before delivery. Confirm the retailer's required lead time.", "Ship notice log with times, delivery receipt"];
      if (sent - arrived <= DAY) return [PERSON, "Ship notice was sent soon after delivery. Some retailers allow a margin, so check the rule.", "Ship notice log with times"];
      return [CORRECT, "Ship notice was sent more than a day after delivery.", ""];
    }
    if (category === "promotion_allowance") {
      const agreed = norm(row.promo_agreed);
      if (["yes", "y", "true"].includes(agreed)) return [PERSON, "Your records show this was agreed. The amount was not checked, so compare it with the agreement.", "Agreement, and the orders it was charged on"];
      if (["no", "n", "false"].includes(agreed)) return [DISPUTE, "Your records show no agreement for this promotion.", "Supplier agreement"];
      return [PROOF, "Agreement not stated.", "Promotion agreement"];
    }
    return [PERSON, "No automatic test for this type.", "Deduction notice and related records"];
  }

  // Looks at the whole file: which lines are credits, and which repeat an earlier deduction.
  function compare(rows, sign, symbol) {
    if (rows.sign) sign = rows.sign; // the layout itself says which lines are credits
    const info = new Map(), groups = new Map(), credits = new Set(), shared = new Map(), equal = new Map();
    for (const row of rows) {
      try {
        const m = money(row.amount), date = when(row.deduction_date);
        if (m && m.v > 0n && date !== null) info.set(row, { m, day: dayOf(date) });
      } catch (e) { if (!(e instanceof InputError)) throw e; }
    }
    const signs = new Set([...info.values()].map((x) => (x.m.negative ? "negative" : "positive")));
    if (signs.size > 1 && !sign) throw Object.assign(new InputError("it has both positive and negative amounts, so some are probably credits. Say which ones are deductions"), { signs: true });
    const real = (t) => /\d/.test(norm(t)) && !/^0+$/.test(norm(t)); // "N/A" or "various" is not a number
    // A credit often carries its own number, so the same amount from the same retailer is enough to ask.
    // Money that only may be a repayment counts against the very same number or amount, not against the invoice behind it.
    const marks = (row, x) => [["amount", x.m.v], ["same", real(row.invoice) ? norm(row.invoice) : ""], ...["invoice", "po"].map((k) => [k, !real(row[k]) || row.unsure ? "" : k === "invoice" && store(row.retailer).startsWith("amazon") ? baseOf(row[k]) : norm(row[k])])].filter(([, v]) => v !== "").map(([k, v]) => `${store(row.retailer)}|${k}|${v}`);
    for (const [row, x] of info) {
      if (!((rows.sign || signs.size > 1) && x.m.negative !== (sign === "negative")) && (rows.sign || !paidBack(row))) continue; // when the layout shows the direction, words do not change it
      x.credit = true;
      if (!row.voided && !row.twin) marks(row, x).forEach((k) => credits.add(k));
    }
    const taken = new Set([...info].filter(([row, x]) => !x.credit && !row.voided).flatMap(([row, x]) => marks(row, x)));
    const loose = [...info].filter(([row, x]) => x.credit && !row.voided && !row.unsure && !marks(row, x).some((k) => taken.has(k))).map(([, x]) => x.m.v);
    info.notice = loose.length ? `${loose.length} ${loose.length === 1 ? "credit" : "credits"} worth ${symbol}${dollars(loose.reduce((a, b) => a + b, 0n))} ${loose.length === 1 ? "matches" : "match"} no single line. One credit can repay several deductions, so check what it covers before you dispute anything.` : "";
    for (const [row, x] of info) {
      if (x.credit || row.voided) continue; // a voided payment took nothing, so nothing can repeat it
      x.credited = marks(row, x).some((k) => credits.has(k));
      if (!real(row.invoice)) continue;
      const counts = ["qty_invoiced", "qty_delivered", "price_invoiced", "price_agreed"].map((k) => norm(row[k]));
      const gap = JSON.stringify([store(row.retailer), norm(row.invoice), norm(row.po), ...counts]);
      if (counts.some(Boolean)) { x.gap = shared.get(gap) || { lines: 0, sum: 0n }; x.gap.lines++; x.gap.sum += x.m.v; shared.set(gap, x.gap); }
      // One total printed on every item line looks like several equal deductions. Different counts give it away, whatever the reason says.
      const total = JSON.stringify([store(row.retailer), norm(row.invoice), String(x.m.v), x.day]);
      x.totals = (equal.get(total) || new Set()).add(counts.join("|")); equal.set(total, x.totals);
      const key = JSON.stringify([store(row.retailer), norm(row.invoice), norm(row.po), norm(row.code), norm(row.reason), String(x.m.v)]);
      groups.set(key, [...(groups.get(key) || []), { row, x }]);
    }
    for (const list of groups.values()) {
      list.sort((a, b) => a.x.day - b.x.day || a.row.line - b.row.line);
      list.forEach(({ x }, i) => {
        if (!i) return;
        const twin = list.slice(0, i).find((o) => o.x.day === x.day);
        x.first = (twin || list[0]).row; x.sameDay = !!twin;
      });
    }
    return info;
  }

  // sign: "positive" or "negative", needed only when a file holds both, because then one of them is credits.
  function review(rows, rules, todayText, sign, currency) {
    const today = when(todayText), { symbol, notice: unsaid } = symbolOf(rows, currency), info = compare(rows, sign, symbol);
    const results = rows.map((row) => {
      let amount = null, category = "", finding, why, need = "", part, merit = "", due = null, note = "", first = null, read = true;
      try {
        if (isTotal(row)) throw new InputError("looks like a total, not a deduction");
        if (row.problem) throw new InputError(row.problem);
        if (!norm(row.retailer)) throw new InputError("retailer is empty");
        const m = money(row.amount);
        if (!m) throw new InputError("amount is empty");
        if (m.v === 0n) throw new InputError("amount is zero");
        if (when(row.deduction_date) === null) throw new InputError("deduction date is empty");
        for (const f of DATES) { const at = when(row[f]); if (at !== null && dayOf(at) > today) throw new InputError(`${f.replace(/_/g, " ")} is in the future`); }
        const rule = findRule(row, rules), cat = categoryOf(row, rule), seen = info.get(row);
        [finding, why, need, part] = judge(row, cat, rule, symbol);
        [due, note] = deadline(row, rule);
        if (row.voided) {
          [finding, why, need, part] = [PERSON, `Amazon marks its payment "${row.voided}", so this money may not have moved. Look for the same number on a later payment.`, "Remittance", undefined];
        } else if (row.twin) {
          [finding, why, need, part, due, note] = [PERSON, row.twin + row.more, "Remittance", undefined, null, ""];
        } else if (seen.credit && row.unsure) {
          [finding, why, need, part, due, note] = [PERSON, "Amazon paid you this. It may pay your own invoice or give back a deduction, and the file does not say which." + row.more, "Remittance", undefined, null, ""];
        } else if (seen.credit) {
          [finding, why, need, part, due, note] = [PERSON, "This looks like a credit or repayment, not a deduction." + (row.more || ""), "Remittance", undefined, null, ""];
        } else if (rows.sign && paidBack(row)) {
          [finding, why, need, part] = [PERSON, "Money was taken here, although the line speaks of a repayment. It may undo an earlier one.", "Remittance", undefined];
        } else if (row.hold) {
          [finding, why, need, part] = [PERSON, row.hold, "Remittance", undefined];
        } else if (seen.totals && seen.totals.size > 1) {
          [finding, why, need, part] = [PERSON, "Other lines show the same amount for this invoice and date but different counts. It may be one total repeated on each item line.", "Deduction notice", undefined];
        } else if (seen.first && seen.sameDay) {
          [finding, why, need, part] = [PERSON, `Same as line ${seen.first.line}, on the same date. It may be a repeated row in the export, not a second deduction.`, "Remittance", undefined];
        } else if (row.status) {
          [finding, why, need, part] = [PERSON, `Your file marks this line "${row.status}", so someone may already have dealt with it.`, "Remittance or dispute record", undefined];
        } else if (seen.credited && finding !== PERSON) {
          [finding, why, need, part] = [PERSON, "The file also shows a credit for the same amount, invoice or order. Check whether this was already repaid.", "Remittance", undefined];
        } else if (seen.first && cat === "promotion_allowance") {
          [finding, why, need, part] = [PERSON, `Same as line ${seen.first.line}. Allowances are often taken every month, so check the period before you call it a repeat.`, "Remittance", undefined];
        } else if (!seen.first && seen.gap && seen.gap.lines > 1 && (finding === CORRECT || part)) {
          [finding, why, need, part] = [PERSON, `${seen.gap.lines} deductions on this invoice rest on the same counts or prices. Together they took ${symbol}${dollars(seen.gap.sum)}. Add them up before you accept or dispute one.`, "All deduction notices for this invoice", undefined];
        } else if (seen.first && rows.sign) {
          [finding, why, need, part] = [PERSON, `Same number and amount as line ${seen.first.line}, taken on ${iso(when(seen.first.deduction_date))}. It may be charged twice, or one payment may have been sent again.`, "Both remittances", undefined];
        } else if (seen.first) {
          first = seen.first;
          [finding, why, need, part] = [DISPUTE, `Same invoice, order, reason and amount as line ${first.line}, taken on ${iso(when(first.deduction_date))}. Confirm it is not a second real event.`, "Both deduction notices", undefined];
        }
        if (seen.credited && finding === PERSON && !/credit/.test(why)) why += " The file also shows a credit for the same amount, invoice or order, so check whether this was already repaid.";
        merit = finding;
        if ([DISPUTE, PROOF].includes(finding) && rule && rule.disputable === false) {
          finding = PERSON; why += " A source says this type cannot be disputed.";
        } else if (finding !== CORRECT && due !== null && due < today) {
          finding = LATE; why = `The window we use closed ${iso(due)}, but sources differ. Ask the retailer before you write this off. ` + why;
        }
        amount = m; category = cat;
      } catch (e) {
        if (!(e instanceof InputError)) throw e;
        [finding, why, need, part, due, note, read] = [PERSON, `Line not read: ${e.message}.`, "", undefined, null, "", false];
      }
      const on = read ? iso(when(row.deduction_date)) : "";
      return { line: row.line, deduction_date: on, retailer: row.retailer || "", invoice: row.invoice || "", code: row.code || "", reason: row.reason || "",
        amount: amount ? amount.s : "", worth_disputing: merit === DISPUTE && finding !== PERSON ? dollars(part ?? amount.v).replace(/,/g, "") : "", type: category, finding, why, proof_needed: need,
        file_by: due === null ? "" : iso(due), note: finding === CORRECT ? "" : note, cents: amount ? amount.v : 0n, claim: amount ? part ?? amount.v : 0n, dispute: merit === DISPUTE, first, read, paid: !!rows.sign && read && info.get(row).credit === true, voided: !!row.voided && read };
    });
    const by = (r) => r.file_by || "9999";
    Object.assign(results, { notice: info.notice, unsaid, symbol, about: rows.sign ? rows.about : "" });
    return results.sort((a, b) => ORDER.indexOf(a.finding) - ORDER.indexOf(b.finding) ||
      (by(a) < by(b) ? -1 : by(a) > by(b) ? 1 : 0) || (a.cents > b.cents ? -1 : a.cents < b.cents ? 1 : 0) || a.line - b.line);
  }
  function totals(results) { // the rightly taken part of a disputed line counts as correct, so totals still add up
    const sum = (list, f) => list.reduce((s, r) => s + f(r), 0n), rightly = sum(results, (r) => r.cents - r.claim);
    // A remittance also holds money paid to you and money on payments that may not have gone through. Neither may swell the deductions.
    const doubt = results.filter((r) => r.voided), back = results.filter((r) => r.paid && !r.voided), extra = (name, list) => (list.length ? [{ name, lines: list.length, amount: dollars(sum(list, (r) => r.cents)) }] : []);
    return ORDER.map((name) => {
      const mine = results.filter((r) => r.finding === name && !r.paid && !r.voided);
      return { name, lines: mine.length, amount: dollars(sum(mine, (r) => r.claim) + (name === CORRECT ? rightly : 0n)) };
    }).concat(extra("Paid to you", back), extra("Payment in doubt", doubt));
  }
  const FIELDS = ["line", "retailer", "invoice", "deduction_date", "code", "reason", "amount", "worth_disputing", "type", "finding", "why", "proof_needed", "file_by", "note"];
  function toCsv(results) { // a leading quote stops spreadsheets running text as a formula
    const cell = (v) => { let t = String(v).replace(/([;\t\r\n]\s*)(?=[=+\-@])/g, "$1'"); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const fields = results.about ? [...FIELDS, "direction"] : FIELDS, way = (r) => (!r.read ? "not read" : r.voided ? "payment in doubt" : r.paid ? "paid to you" : "taken from you");
    const lines = results.map((r) => fields.map((f) => cell(f === "direction" ? way(r) : r[f])).join(","));
    if (results.about) lines.push(fields.map((f) => (f === "why" ? cell(results.about) : "")).join(",")); // what was left out belongs with the list
    return [fields.join(","), ...lines].join("\r\n") + "\r\n";
  }
  // Command line answer to the date question: day, or deduction_date=day,asn_sent=month
  const orderOf = (text) => (text && text.includes("=") ? Object.fromEntries(text.split(",").map((x) => x.split("=").map((t) => t.trim()))) : text);
  const api = { orderOf, InputError, textOf, iso, money, dollars, when, readRows, rowsFrom, findRule, review, totals, toCsv, DISPUTE, CORRECT, PROOF, LATE, PERSON };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Vendorwright = api;
})(this);
