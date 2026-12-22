// The only external operation is admission. A page cannot select the
// native host, enroll a history or send a wallet payload through this API.
const digest = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
chrome.runtime.onMessageExternal.addListener((message, sender, respond) => {
  if (
    sender.id ||
    sender.origin !== "https://gloam.trade" ||
    sender.frameId !== 0 ||
    !sender.url ||
    new URL(sender.url).origin !== sender.origin ||
    message?.version !== 1 ||
    !digest(message.nonce) ||
    !digest(message.predicate) ||
    !Array.isArray(message.subjects) ||
    !message.subjects.length ||
    message.subjects.length > 32 ||
    !message.subjects.every(digest) ||
    new Set(message.subjects).size !== message.subjects.length
  ) {
    respond(null);
    return false;
  }
  const { version, nonce, subjects, predicate } = message;
  chrome.runtime.sendNativeMessage("org.raspel.gloam", { version, nonce, subjects, predicate }, (reply) => {
    if (
      chrome.runtime.lastError ||
      reply?.version !== 1 ||
      reply.nonce !== nonce ||
      typeof reply.allowed !== "boolean"
    ) {
      respond(null);
    } else {
      respond({ version, nonce, allowed: reply.allowed });
    }
  });
  return true;
});
