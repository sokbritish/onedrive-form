// Login sekali (device code flow) untuk mendapatkan refresh token OneDrive.
// Pakai:  CLIENT_ID=xxxx TENANT=common node scripts/get-token.mjs
const clientId = process.env.CLIENT_ID;
const tenant = process.env.TENANT || "common";
if (!clientId) {
  console.error("Set CLIENT_ID dulu. Lihat README.");
  process.exit(1);
}
const base = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`;
const scope = "Files.ReadWrite offline_access";

const dc = await (await fetch(`${base}/devicecode`, { method: "POST", body: new URLSearchParams({ client_id: clientId, scope }) })).json();
if (!dc.device_code) {
  console.error(dc);
  process.exit(1);
}
console.log("\n" + dc.message + "\n");

for (;;) {
  await new Promise((r) => setTimeout(r, (dc.interval || 5) * 1000));
  const r = await fetch(`${base}/token`, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      client_id: clientId,
      device_code: dc.device_code,
    }),
  });
  const j = await r.json();
  if (j.refresh_token) {
    console.log("Berhasil! Simpan ke Cloudflare KV dengan perintah ini (jalankan di folder worker/):\n");
    console.log(`npx wrangler kv key put --binding=KV refresh_token "${j.refresh_token}" --remote\n`);
    break;
  }
  if (j.error !== "authorization_pending" && j.error !== "slow_down") {
    console.error(j);
    process.exit(1);
  }
}
