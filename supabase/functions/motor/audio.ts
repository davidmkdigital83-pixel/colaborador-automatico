// Áudio recebido (WhatsApp): transcreve com a chave OpenAI do workspace para a IA entender o que a pessoa falou.
import { secrets } from "./engine.ts";

/** dataURL (base64) → texto. Devolve null se não deu para transcrever (a conversa segue com o aviso de áudio). */
export async function transcribe(ws: string, dataUrl: string): Promise<string | null> {
  const m = String(dataUrl || "").match(/^data:([^;,]+)?(?:;[^,]*)?;base64,(.+)$/);
  if (!m) return null;
  const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
  if (!bytes.length || bytes.length > 4 * 1024 * 1024) return null;
  const sec = await secrets(ws);
  if (!sec.openai_key) return null;
  const mime = (m[1] || "audio/ogg").split(";")[0];
  const ext = mime.includes("mpeg") ? "mp3" : mime.includes("mp4") || mime.includes("m4a") ? "m4a" : mime.includes("wav") ? "wav" : mime.includes("webm") ? "webm" : "ogg";
  for (const model of ["gpt-4o-mini-transcribe", "whisper-1"]) {
    const fd = new FormData();
    fd.append("file", new Blob([bytes], { type: mime }), `audio.${ext}`);
    fd.append("model", model);
    fd.append("language", "pt");
    const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), 30_000);
    try {
      const r = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${sec.openai_key}` }, body: fd, signal: ctrl.signal });
      const j = await r.json().catch(() => ({}));
      if (r.ok && typeof j.text === "string") return j.text.trim() || null;
      console.error("transcrição", model, r.status, JSON.stringify(j).slice(0, 200));
    } catch (e) { console.error("transcrição", model, (e as Error).message); }
    finally { clearTimeout(tm); }
  }
  return null;
}
