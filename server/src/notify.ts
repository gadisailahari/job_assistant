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
  const phone = process.env.WHATSAPP_PHONE;
  const apikey = process.env.CALLMEBOT_APIKEY;
  if (!phone || !apikey) return;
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
    if (!res.ok) console.error("WhatsApp (CallMeBot) error", res.status, (await res.text()).slice(0, 200));
    await new Promise((r) => setTimeout(r, 3000)); // be gentle with the free service
  }
}

/** Send to every channel that is configured. */
export async function notifyAll(text: string): Promise<void> {
  await Promise.allSettled([telegram(text), whatsapp(text)]);
}
