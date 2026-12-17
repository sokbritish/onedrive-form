// Cloudflare Worker: menerima submit form (tanpa login) dan menyimpannya ke OneDrive
// pemilik form lewat Microsoft Graph. Kredensial hanya ada di sini, bukan di GitHub Pages.

const GRAPH = "https://graph.microsoft.com/v1.0";
const CHUNK = 327680 * 10; // kelipatan 320 KiB (syarat Graph) ~ 3,1 MB
const SIMPLE_LIMIT = 4 * 1024 * 1024;

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGIN || "").split(",").map((s) => s.trim()).filter(Boolean);
    const originOk = allowed.includes(origin);
    const cors = {
      "Access-Control-Allow-Origin": originOk ? origin : allowed[0] || "",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      Vary: "Origin",
    };
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json" } });

    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    if (req.method !== "POST" || url.pathname !== "/submit") return json({ ok: false, error: "Not found" }, 404);
    if (!originOk) return json({ ok: false, error: "Origin tidak diizinkan" }, 403);

    try {
      return json(await handleSubmit(req, env));
    } catch (e) {
      if (e instanceof UserError) return json({ ok: false, error: e.message }, 400);
      console.error(e);
      return json({ ok: false, error: "Terjadi kesalahan di server. Coba lagi nanti." }, 500);
    }
  },

  // Cron mingguan: menjaga refresh token tetap aktif (kedaluwarsa jika 90 hari tidak dipakai)
  async scheduled(_event, env) {
    await getAccessToken(env, true);
  },
};

class UserError extends Error {}

async function handleSubmit(req, env) {
  const fd = await req.formData();
  if (fd.get("website")) return { ok: true, id: "ignored" }; // honeypot untuk bot

  const form = await loadForm(env);
  let raw;
  try {
    raw = JSON.parse(fd.get("answers") || "{}");
  } catch {
    throw new UserError("Data jawaban tidak valid");
  }

  const maxMB = Number(env.MAX_FILE_MB || 25);
  const defaultExt = (env.ALLOWED_EXT || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const answers = [];
  const filesToUpload = [];

  for (const q of form.questions) {
    if (q.type === "file") {
      const files = fd.getAll("file:" + q.id).filter((f) => typeof f !== "string" && f.size >= 0 && f.name);
      if (q.required && files.length === 0) throw new UserError(`Pertanyaan wajib diisi: ${q.label}`);
      if (files.length > (q.maxFiles || 1)) throw new UserError(`Terlalu banyak file untuk: ${q.label}`);
      const exts = (q.accept || defaultExt).map((s) => s.replace(/^\./, "").toLowerCase());
      const limit = (q.maxMB || maxMB) * 1024 * 1024;
      for (const f of files) {
        const ext = (f.name.split(".").pop() || "").toLowerCase();
        if (exts.length && !exts.includes(ext)) throw new UserError(`Tipe file .${ext} tidak diizinkan (${q.label})`);
        if (f.size > limit) throw new UserError(`File "${f.name}" melebihi ${q.maxMB || maxMB} MB`);
        filesToUpload.push({ q, file: f });
      }
      answers.push({ id: q.id, question: q.label, type: q.type, answer: files.map((f) => f.name) });
      continue;
    }

    let v = raw[q.id];
    const empty = v == null || v === "" || (Array.isArray(v) && v.length === 0);
    if (empty) {
      if (q.required) throw new UserError(`Pertanyaan wajib diisi: ${q.label}`);
      answers.push({ id: q.id, question: q.label, type: q.type, answer: q.type === "checkbox" ? [] : "" });
      continue;
    }
    if (q.type === "checkbox") {
      if (!Array.isArray(v) || !v.every((x) => q.options.includes(x))) throw new UserError(`Pilihan tidak valid: ${q.label}`);
    } else if (q.type === "radio" || q.type === "select") {
      if (typeof v !== "string" || !q.options.includes(v)) throw new UserError(`Pilihan tidak valid: ${q.label}`);
    } else {
      if (typeof v !== "string" || v.length > 5000) throw new UserError(`Jawaban tidak valid: ${q.label}`);
      if (q.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new UserError(`Email tidak valid: ${q.label}`);
      if (q.type === "number" && !Number.isFinite(Number(v))) throw new UserError(`Angka tidak valid: ${q.label}`);
    }
    answers.push({ id: q.id, question: q.label, type: q.type, answer: v });
  }

  const token = await getAccessToken(env);
  const id = crypto.randomUUID().slice(0, 8);
  const now = new Date();
  const stamp = now.toISOString().replace(/[:T]/g, "-").slice(0, 19);
  const root = (env.ONEDRIVE_FOLDER || "Form Responses").replace(/^\/+|\/+$/g, "");
  const folder = `${root}/${safeName(form.id || "form")}/${stamp}_${id}`;

  const uploaded = [];
  for (const { q, file } of filesToUpload) {
    const path = `${folder}/${q.id}-${safeName(file.name)}`;
    const item = await uploadFile(token, path, file);
    uploaded.push({ questionId: q.id, name: item.name, size: file.size, webUrl: item.webUrl });
  }

  const record = { id, formId: form.id, submittedAt: now.toISOString(), answers, files: uploaded };
  await graphPutSmall(token, `${folder}/response.json`, JSON.stringify(record, null, 2));
  return { ok: true, id };
}

// ---------- form definition ----------
async function loadForm(env) {
  const r = await fetch(env.FORM_URL, { cf: { cacheTtl: 60, cacheEverything: true } });
  if (!r.ok) throw new Error("Gagal memuat form.json dari FORM_URL");
  return r.json();
}

// ---------- Microsoft Graph ----------
async function getAccessToken(env, force = false) {
  if (!force) {
    const c = await env.KV.get("access_token", { type: "json" });
    if (c && c.exp > Date.now() + 60000) return c.token;
  }
  const rt = await env.KV.get("refresh_token");
  if (!rt) throw new Error("refresh_token belum diisi di KV");
  const r = await fetch(`https://login.microsoftonline.com/${env.TENANT || "common"}/oauth2/v2.0/token`, {
    method: "POST",
    body: new URLSearchParams({
      client_id: env.CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: rt,
      scope: "Files.ReadWrite offline_access",
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error("Refresh token gagal: " + JSON.stringify(j));
  if (j.refresh_token) await env.KV.put("refresh_token", j.refresh_token);
  await env.KV.put("access_token", JSON.stringify({ token: j.access_token, exp: Date.now() + j.expires_in * 1000 }), {
    expirationTtl: Math.max(60, j.expires_in - 60),
  });
  return j.access_token;
}

const encPath = (p) => p.split("/").map(encodeURIComponent).join("/");

async function graphPutSmall(token, path, body) {
  const r = await fetch(`${GRAPH}/me/drive/root:/${encPath(path)}:/content?@microsoft.graph.conflictBehavior=rename`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
    body,
  });
  if (!r.ok) throw new Error(`Graph PUT gagal ${r.status}: ${await r.text()}`);
  return r.json();
}

async function uploadFile(token, path, file) {
  if (file.size <= SIMPLE_LIMIT) return graphPutSmall(token, path, await file.arrayBuffer());

  const s = await fetch(`${GRAPH}/me/drive/root:/${encPath(path)}:/createUploadSession`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "rename" } }),
  });
  if (!s.ok) throw new Error(`createUploadSession gagal ${s.status}: ${await s.text()}`);
  const { uploadUrl } = await s.json();

  let last;
  for (let start = 0; start < file.size; start += CHUNK) {
    const end = Math.min(start + CHUNK, file.size);
    const r = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Range": `bytes ${start}-${end - 1}/${file.size}` },
      body: await file.slice(start, end).arrayBuffer(),
    });
    if (!r.ok) throw new Error(`Upload chunk gagal ${r.status}: ${await r.text()}`);
    last = r;
  }
  return last.json();
}

function safeName(name) {
  let n = String(name).replace(/[\u0000-\u001f"*:<>?/\\|#%~]/g, "_").trim().replace(/^\.+|\.+$/g, "");
  if (!n) n = "file";
  if (n.length > 120) {
    const ext = n.includes(".") ? "." + n.split(".").pop().slice(0, 10) : "";
    n = n.slice(0, 110) + ext;
  }
  return n;
}
