# Form dengan upload file → OneDrive (tanpa login responden)

```
Responden ──▶ GitHub Pages (docs/)  ──▶  Cloudflare Worker (worker/)  ──▶  OneDrive-mu (Microsoft Graph)
              form statis, tanpa login     menyimpan kredensialmu            Form Responses/<form>/<waktu>_<id>/
                                           & memvalidasi                       ├─ response.json
                                                                               └─ file yang diunggah
```

GitHub Pages hanya hosting statis, jadi tidak bisa menyimpan kredensial Microsoft dengan aman.
Karena itu ada Worker kecil (gratis) sebagai perantara. Kredensial **tidak pernah** ada di repo / browser responden.

## Setup (sekali, ±15 menit)

### 1. Daftarkan aplikasi di Azure
1. Buka <https://entra.microsoft.com> → **App registrations** → **New registration**.
2. Supported account types:
   - akun pribadi (outlook/hotmail) atau campuran → *"Accounts in any organizational directory and personal Microsoft accounts"*
   - akun kantor/kampus saja → *single tenant* juga boleh (isi `TENANT` di `wrangler.toml` dengan Tenant ID).
3. Setelah dibuat, salin **Application (client) ID**.
4. **Authentication** → *Advanced settings* → **Allow public client flows = Yes** → Save.
5. **API permissions** → Add → Microsoft Graph → **Delegated** → `Files.ReadWrite` (dan `offline_access`). Tidak perlu admin consent.

> Jika akun kantor/kampusmu memblokir pendaftaran aplikasi atau consent, minta admin IT, atau pakai akun Microsoft pribadi.

### 2. Dapatkan refresh token (login sekali sebagai pemilik OneDrive)
```bash
CLIENT_ID=<client-id-mu> TENANT=common node scripts/get-token.mjs
```
Ikuti instruksi di layar (buka link, masukkan kode, login). Skrip akan mencetak perintah `wrangler kv key put …`; simpan dulu perintah itu untuk langkah 4.

### 3. Deploy Worker
```bash
cd worker
npm i -g wrangler        # atau pakai npx wrangler
wrangler login
wrangler kv namespace create KV     # salin id yang muncul ke wrangler.toml
```
Edit `worker/wrangler.toml`: `CLIENT_ID`, `TENANT`, `ALLOWED_ORIGIN` (mis. `https://usernamemu.github.io`), `FORM_URL` (mis. `https://usernamemu.github.io/nama-repo/form.json`), `KV id`.
```bash
wrangler deploy
```
Salin URL Worker (`https://onedrive-form.xxx.workers.dev`).

### 4. Simpan refresh token
Jalankan perintah `wrangler kv key put --binding=KV refresh_token "…" --remote` dari langkah 2 (di folder `worker/`).

### 5. Publikasikan form di GitHub Pages
1. Isi `docs/config.js` dengan URL Worker.
2. Push repo ke GitHub → **Settings → Pages → Deploy from branch → `main` / `/docs`**.
3. Buka `https://usernamemu.github.io/nama-repo/`.

## Mengubah pertanyaan
Edit `docs/form.json`, commit, push. Tipe: `text`, `email`, `number`, `date`, `textarea`, `radio`, `checkbox`, `select`, `file`.
Untuk `file`: `accept` (daftar ekstensi), `maxMB`, `maxFiles`, `required`.
Worker membaca `form.json` yang sama untuk memvalidasi, jadi aturan wajib/tipe file ditegakkan di server juga (bukan hanya di browser).

## Hasil di OneDrive
`Form Responses/<id-form>/<tanggal-jam>_<kode>/` berisi `response.json` (semua jawaban) + file unggahan.
Mau satu tabel Excel? Bisa ditambahkan nanti (Graph mendukung menambah baris ke tabel Excel) atau gabungkan semua `response.json` dengan skrip.

## Perlindungan penyalahgunaan (karena tanpa login)
Sudah ada: cek Origin, batas ukuran & tipe file, validasi server, honeypot anti-bot.
Opsional bila form disebar luas: tambahkan Cloudflare Turnstile (CAPTCHA gratis) dan/atau Rate Limiting rule di dashboard Cloudflare.
Batas: ±100 MB per request (Cloudflare free), default 25 MB per file.

## Catatan
- Refresh token Microsoft kedaluwarsa bila tidak dipakai 90 hari; cron mingguan di Worker menjaganya tetap aktif. Jika pernah mati/password diganti, ulangi langkah 2 & 4.
- Pantau `wrangler tail` untuk melihat error saat uji coba.
