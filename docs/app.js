(async function () {
  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => {
    const n = Object.assign(document.createElement(tag), props);
    kids.forEach((k) => n.append(k));
    return n;
  };
  const fmtSize = (b) => (b >= 1048576 ? (b / 1048576).toFixed(1) + " MB" : Math.ceil(b / 1024) + " KB");

  let def;
  try {
    def = await (await fetch("form.json", { cache: "no-cache" })).json();
  } catch {
    $("title").textContent = "Form tidak dapat dimuat";
    return;
  }
  document.title = def.title;
  $("title").textContent = def.title;
  $("desc").textContent = def.description || "";

  const state = {}; // id -> getter
  const boxes = {};

  for (const q of def.questions) {
    const box = el("div", { className: "card q" });
    const lbl = el("div", { className: "lbl" }, q.label);
    if (q.required) lbl.append(el("span", { className: "req", textContent: "*" }));
    box.append(lbl);
    if (q.description) box.append(el("p", { className: "hint", textContent: q.description }));

    if (["text", "email", "number", "date"].includes(q.type)) {
      const i = el("input", { type: q.type, name: q.id });
      box.append(i);
      state[q.id] = () => i.value.trim();
    } else if (q.type === "textarea") {
      const t = el("textarea", { name: q.id });
      box.append(t);
      state[q.id] = () => t.value.trim();
    } else if (q.type === "select") {
      const s = el("select", { name: q.id }, el("option", { value: "", textContent: "Pilih…" }));
      q.options.forEach((o) => s.append(el("option", { value: o, textContent: o })));
      box.append(s);
      state[q.id] = () => s.value;
    } else if (q.type === "radio" || q.type === "checkbox") {
      const inputs = q.options.map((o) => {
        const i = el("input", { type: q.type, name: q.id, value: o });
        box.append(el("label", { className: "opt" }, i, o));
        return i;
      });
      state[q.id] = () =>
        q.type === "radio" ? (inputs.find((i) => i.checked) || {}).value || "" : inputs.filter((i) => i.checked).map((i) => i.value);
    } else if (q.type === "file") {
      const accept = (q.accept || []).map((e) => "." + e.replace(/^\./, ""));
      const i = el("input", { type: "file", name: q.id, multiple: (q.maxFiles || 1) > 1 });
      if (accept.length) i.accept = accept.join(",");
      const list = el("div", { className: "files" });
      i.addEventListener("change", () => {
        list.textContent = [...i.files].map((f) => `${f.name} (${fmtSize(f.size)})`).join(", ");
      });
      box.append(el("label", { className: "file-btn" }, "Pilih file", i), list);
      state[q.id] = () => [...i.files];
    }
    boxes[q.id] = box;
    $("questions").append(box);
  }
  $("form").classList.remove("hidden");

  function fail(box, text) {
    box.classList.add("invalid");
    box.querySelector(".msg")?.remove();
    box.append(el("div", { className: "msg", textContent: text }));
  }

  function validate() {
    let first = null;
    for (const q of def.questions) {
      const box = boxes[q.id];
      box.classList.remove("invalid");
      box.querySelector(".msg")?.remove();
      const v = state[q.id]();
      const empty = Array.isArray(v) ? v.length === 0 : v === "";
      let problem = "";
      if (empty) {
        if (q.required) problem = "Pertanyaan ini wajib diisi";
      } else if (q.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) problem = "Email tidak valid";
      else if (q.type === "number" && !Number.isFinite(Number(v))) problem = "Harus berupa angka";
      else if (q.type === "file") {
        const exts = (q.accept || []).map((e) => e.replace(/^\./, "").toLowerCase());
        if (v.length > (q.maxFiles || 1)) problem = `Maksimal ${q.maxFiles || 1} file`;
        for (const f of v) {
          const ext = f.name.split(".").pop().toLowerCase();
          if (exts.length && !exts.includes(ext)) problem = `Tipe file harus: ${exts.join(", ")}`;
          else if (q.maxMB && f.size > q.maxMB * 1048576) problem = `Ukuran file maksimal ${q.maxMB} MB`;
        }
      }
      if (problem) {
        fail(box, problem);
        first = first || box;
      }
    }
    if (first) first.scrollIntoView({ behavior: "smooth", block: "center" });
    return !first;
  }

  $("form").addEventListener("submit", (e) => {
    e.preventDefault();
    $("error").classList.add("hidden");
    if (!validate()) return;

    const fd = new FormData();
    const answers = {};
    for (const q of def.questions) {
      const v = state[q.id]();
      if (q.type === "file") v.forEach((f) => fd.append("file:" + q.id, f, f.name));
      else answers[q.id] = v;
    }
    fd.append("answers", JSON.stringify(answers));
    fd.append("website", new FormData($("form")).get("website") || "");

    const btn = $("submit");
    btn.disabled = true;
    btn.textContent = "Mengirim…";
    $("progress").classList.remove("hidden");

    const showErr = (msg) => {
      $("error").textContent = msg;
      $("error").classList.remove("hidden");
      btn.disabled = false;
      btn.textContent = "Kirim";
      $("progress").classList.add("hidden");
    };

    const xhr = new XMLHttpRequest();
    xhr.open("POST", window.FORM_CONFIG.endpoint.replace(/\/$/, "") + "/submit");
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) $("bar").style.width = (ev.loaded / ev.total) * 100 + "%";
    };
    xhr.onerror = () => showErr("Gagal terhubung ke server. Periksa koneksi lalu coba lagi.");
    xhr.onload = () => {
      let r = {};
      try { r = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status === 200 && r.ok) {
        $("form").classList.add("hidden");
        $("doneMsg").textContent = def.successMessage || "Terkirim. Terima kasih!";
        $("done").classList.remove("hidden");
        window.scrollTo({ top: 0, behavior: "smooth" });
      } else {
        showErr(r.error || "Pengiriman gagal. Coba lagi nanti.");
      }
    };
    xhr.send(fd);
  });
})();
