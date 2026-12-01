export async function telegram(text: string): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) return;
  // Telegram messages max out at 4096 chars
  for (let i = 0; i < text.length; i += 4000) {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chat,
        text: text.slice(i, i + 4000),
        disable_web_page_preview: true,
      }),
    });
    if (!res.ok) console.error("Telegram error", res.status, await res.text());
  }
}

/** WhatsApp via CallMeBot (free, personal use). Needs WHATSAPP_PHONE (+countrycode) and CALLMEBOT_APIKEY. */
export async function whatsapp(text: string): Promise<void> {
  const phone = process.env.WHATSAPP_PHONE?.replace(/[^\d+]/g, "");
  const apikey = process.env.CALLMEBOT_APIKEY?.trim();
  if (!phone || !apikey) {
    console.log("WhatsApp: off (set WHATSAPP_PHONE and CALLMEBOT_APIKEY on this service)");
    return;
  }
  // Keep each message short; the free gateway is happiest with small texts.
  const chunks: string[] = [];
  let cur = "";
  for (const block of text.split("\n\n")) {
    if (cur && (cur + "\n\n" + block).length > 1200) {
      chunks.push(cur);
      cur = block;
    } else cur = cur ? `${cur}\n\n${block}` : block;
  }
  if (cur) chunks.push(cur);
  for (const chunk of chunks) {
    const url =
      `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(phone)}` +
      `&text=${encodeURIComponent(chunk)}&apikey=${encodeURIComponent(apikey)}`;
    const res = await fetch(url);
    // CallMeBot answers with a short HTML/text note even on errors, so always log it.
    const note = (await res.text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    console.log(`WhatsApp (CallMeBot) -> HTTP ${res.status}: ${note}`);
    await new Promise((r) => setTimeout(r, 3000)); // be gentle with the free service
  }
}

/** Send to every channel that is configured. */
export async function notifyAll(text: string): Promise<void> {
  await Promise.allSettled([telegram(text), whatsapp(text)]);
}
