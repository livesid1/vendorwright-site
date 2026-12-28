(function () {
  "use strict";
  const vw = window.Vendorwright, rules = window.VENDORWRIGHT_RULES || [], $ = (id) => document.getElementById(id);
  const MAX = 20 * 1024 * 1024, SHOW = 500;
  let results = [], hidden = 0;
  const el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
  const tr = (cells, tag = "td") => { const r = el("tr"); for (const c of cells) r.append(c instanceof Node ? c : el(tag, c)); for (const h of r.querySelectorAll("th")) h.scope = "col"; return r; };
  const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-"); };
  const long = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  function fail(message) { $("result").hidden = true; $("ask").hidden = true; $("status").className = "bad"; $("status").textContent = message; }
  function ask(question, answers) { // answers: [label, what to do]
    fail(question);
    $("status").className = "question";
    $("ask").replaceChildren(...answers.map(([label, go]) => { const b = el("button", label, "btn"); b.type = "button"; b.addEventListener("click", go); return b; }));
    $("ask").hidden = false;
  }
  async function show(load, name, chosen = {}) { // chosen: retailer, order, sign, each filled in only after we ask
    const again = (more) => () => show(load, name, { ...chosen, ...more });
    $("ask").hidden = true;
    $("status").className = ""; $("status").textContent = `Checking ${name}`;
    hidden = 0;
    let rows;
    try { rows = await load(chosen); results = vw.review(rows, rules, today(), chosen.sign, chosen.currency); }
    catch (e) {
      if (e.needsRetailer) return ask(`Which retailer is ${name} from?`, (e.retailers || ["Amazon UK", "Amazon US", "Walmart", "Target", "Lowe's", "Home Depot", "Another retailer"]).map((r) => [r, again({ retailer: r })]));
      if (e.signs) return ask(`${name} has both positive and negative amounts. Which ones are deductions?`, [["The positive amounts", again({ sign: "positive" })], ["The negative amounts", again({ sign: "negative" })]]);
      if (e.choice) return ask(e.choice.question, e.choice.choices.map(([value, label]) => [label, again({ order: { ...chosen.order, [e.choice.field]: value } })]));
      if (e.dates) return ask(`In ${name}, ${e.dates.heading} has the date ${e.dates.text}. Which day is that?`, e.dates.choices.map(([o, date]) => [long(date), again({ order: { ...chosen.order, [e.dates.field]: o } })]));
      if (!(e instanceof vw.InputError)) { fail(`Could not read ${name}. Save it as CSV and try again.`); throw e; }
      return fail(`Could not read ${name}: ${e.message}.${/missing columns/.test(e.message) ? " Compare it with the template." : ""}`);
    }
    if (results.unsaid) return ask(`Which currency are the amounts in ${name}?`, [["US dollars", again({ currency: "USD" })], ["Pounds", again({ currency: "GBP" })], ["Another currency", () => fail("We read US dollars and pounds only for now.")]]);
    if (!results.length) return fail(`${name} has headings but no deduction lines.${rows.about ? " " + rows.about : ""}`);
    const cash = (t) => results.symbol + t;
    const unread = results.filter((r) => !r.read).length;
    $("status").className = unread || results.notice ? "bad" : "";
    $("status").textContent = `Checked ${results.length} ${results.length === 1 ? "line" : "lines"} from ${name}.` + (results.length > SHOW ? ` Showing the first ${SHOW}. The download has all of them.` : "")
      + (unread ? ` ${unread} could not be read, so their amounts are not in the totals.` : "") + (hidden ? ` ${hidden} hidden ${hidden === 1 ? "row was" : "rows were"} included.` : "") + (rows.about ? " " + rows.about : "") + (rows.notice ? " " + rows.notice : "") + (results.notice ? " " + results.notice : "");
    $("totals").replaceChildren(tr(["Finding", el("th", "Lines", "n"), el("th", "Amount", "n")], "th"),
      ...vw.totals(results).map((t) => tr([t.name, el("td", String(t.lines), "n"), el("td", cash(t.amount), "n")])));
    $("lines").replaceChildren(tr(["Retailer, invoice", "Reason", el("th", "Amount", "n"), "Finding", "Proof needed", "File by"], "th"),
      ...results.slice(0, SHOW).map((r) => {
        const who = el("td", r.retailer); who.append(el("br"), r.invoice); if (r.deduction_date) who.append(el("br"), el("small", `Deducted ${long(r.deduction_date)}`));
        const what = el("td"); what.append(el("strong", r.finding), el("br"), r.why);
        const by = el("td", r.finding === vw.CORRECT ? "" : r.file_by || (r.note ? "" : "Unknown")); if (r.note) by.append(el("br"), el("small", r.note));
        return tr([who, r.reason || r.code, el("td", !r.amount ? "" : r.claim < r.cents ? `${cash(vw.dollars(r.claim))} of ${cash(vw.dollars(r.cents))}` : cash(vw.dollars(r.cents)), "n"), what, r.proof_needed, by]);
      }));
    $("result").hidden = false; $("title").focus();
  }
  async function excelRows(file) { const all = await vw.readXlsx(new Uint8Array(await file.arrayBuffer())); hidden = all.hidden; return all; }
  async function read(file) {
    if (!file) return;
    if (/\.(xls|pdf|numbers|zip)$/i.test(file.name)) return fail(`${file.name} is not an Excel (.xlsx), CSV or text file. Save it as one of those, then try again.`);
    if (file.size > MAX) return fail(`${file.name} is over 20 MB. Split it and check one part at a time.`);
    const excel = /\.xls[xm]$/i.test(file.name);
    show(async ({ retailer, order }) => (excel ? vw.rowsFrom(await excelRows(file), retailer, order) : vw.readRows(vw.textOf(new Uint8Array(await file.arrayBuffer())), retailer, order)), file.name);
  }
  $("file").addEventListener("change", (e) => { read(e.target.files[0]); e.target.value = ""; });
  const drop = $("drop");
  for (const n of ["dragover", "dragleave", "drop"]) drop.addEventListener(n, (e) => { e.preventDefault(); drop.classList.toggle("over", n === "dragover"); if (n === "drop") read(e.dataTransfer.files[0]); });
  $("sample").addEventListener("click", () => show(() => vw.readRows(window.VENDORWRIGHT_SAMPLE), "sample data"));
  $("save").addEventListener("click", () => {
    const a = el("a"); a.href = URL.createObjectURL(new Blob(["\uFEFF" + vw.toCsv(results)], { type: "text/csv" }));
    a.download = "deduction-review.csv"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
})();
