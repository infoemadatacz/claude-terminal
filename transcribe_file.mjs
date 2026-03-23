#!/usr/bin/env node
// Standalone transcription script — uses same Gemini logic as bot.mjs
import { readFileSync, writeFileSync } from "fs";
import { resolve, dirname, basename, extname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Load .env
function loadEnv() {
  try {
    const lines = readFileSync(resolve(__dirname, ".env"), "utf-8").split("\n");
    for (const line of lines) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const eq = t.indexOf("=");
      if (eq === -1) continue;
      const key = t.slice(0, eq).trim();
      let val = t.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
        val = val.slice(1, -1);
      if (!process.env[key]) process.env[key] = val;
    }
  } catch {}
}
loadEnv();

const geminiKey = process.env.GEMINI_API_KEY;
if (!geminiKey) {
  console.error("GEMINI_API_KEY not set in .env");
  process.exit(1);
}

const audioPath = process.argv[2];
if (!audioPath) {
  console.error("Usage: node transcribe_file.mjs <path-to-audio>");
  process.exit(1);
}

const speakers = process.argv[3] || null; // optional: "Jan Kluz, Pavel Novák"

async function uploadToGeminiFiles(buffer, mimeType, filename, key) {
  const startRes = await fetch(
    `https://generativelanguage.googleapis.com/upload/v1beta/files?uploadType=resumable&key=${key}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(buffer.length),
        "X-Goog-Upload-Header-Content-Type": mimeType,
      },
      body: JSON.stringify({ file: { display_name: filename } }),
    }
  );
  if (!startRes.ok) {
    const txt = await startRes.text();
    throw new Error(`Gemini Files start failed: ${txt.slice(0, 300)}`);
  }
  const uploadUrl = startRes.headers.get("x-goog-upload-url");
  if (!uploadUrl) throw new Error("No upload URL from Gemini Files API");

  const uploadRes = await fetch(uploadUrl, {
    method: "POST",
    headers: {
      "Content-Length": String(buffer.length),
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
    },
    body: buffer,
  });
  if (!uploadRes.ok) {
    const txt = await uploadRes.text();
    throw new Error(`Gemini Files upload failed: ${txt.slice(0, 300)}`);
  }
  const data = await uploadRes.json();
  return data.file?.uri || data.uri;
}

async function waitForFileActive(fileUri, key, maxWaitMs = 120000) {
  const name = fileUri.split("/files/")[1];
  if (!name) return; // can't poll without name
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/files/${name}?key=${key}`
    );
    const data = await res.json();
    const state = data?.state || data?.file?.state;
    if (state === "ACTIVE") return;
    if (state === "FAILED") throw new Error("Gemini file processing FAILED");
    console.log(`  File state: ${state} — čekám...`);
    await new Promise(r => setTimeout(r, 5000));
  }
  throw new Error("Timeout waiting for Gemini file to become ACTIVE");
}

async function transcribeMeeting(fileUri, mimeType, speakers, key) {
  const speakerInfo = speakers
    ? `Mluvčí v nahrávce jsou: ${speakers}.`
    : "Automaticky pojmenuj mluvčí jako Speaker A, Speaker B atd.";

  const prompt = `Přepiš tuto nahrávku. ${speakerInfo}\nVýstup ve formátu:\n## Summary (3-5 vět)\n## Akční kroky (bullet list, každý s: kdo / co / deadline odhad)\n## Plná transkripce (Speaker A: "...")`;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${key}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{
          parts: [
            { fileData: { mimeType, fileUri } },
            { text: prompt },
          ],
        }],
        generationConfig: { maxOutputTokens: 65536 },
      }),
    }
  );
  const data = await res.json();
  if (data.error) throw new Error(`Gemini error: ${data.error.message}`);
  return (data.candidates?.[0]?.content?.parts?.find(p => p.text)?.text || "").trim();
}

// ── Main ──
const audioBuffer = readFileSync(audioPath);
const fileName = basename(audioPath);
const mimeType = "audio/mp4"; // .m4a = audio/mp4

console.log(`Nahrávám do Gemini Files API: ${fileName} (${(audioBuffer.length / 1024 / 1024).toFixed(1)} MB)...`);
const fileUri = await uploadToGeminiFiles(audioBuffer, mimeType, fileName, geminiKey);
console.log(`Soubor nahrán: ${fileUri}`);

console.log("Čekám na zpracování souboru...");
await waitForFileActive(fileUri, geminiKey);

console.log("Přepisuji...");
const markdown = await transcribeMeeting(fileUri, mimeType, speakers, geminiKey);
if (!markdown) throw new Error("Gemini vrátil prázdný přepis");

const outPath = audioPath.replace(/\.[^.]+$/, "") + "-transkripce.md";
writeFileSync(outPath, markdown, "utf-8");
console.log(`\nHotovo! Přepis uložen: ${outPath}`);
console.log(`\n--- PREVIEW (prvních 500 znaků) ---\n${markdown.slice(0, 500)}...`);
