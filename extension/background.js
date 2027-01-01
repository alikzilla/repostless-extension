// Открывает вкладку TikTok для игры и пересылает найденное странице ведущего.
// Состояния не хранит: номер вкладки ведущего лежит в адресе вкладки TikTok.
async function handle(message, tab) {
  if (message.e === 'open') {
    if (!/^[\w.]{1,32}$/.test(message.nick)) return null;
    // Сколько собирать, вкладка узнаёт из адреса. Старая страница игры количества не присылает.
    const count = (name) => (Number.isInteger(message.limits?.[name]) ? `&${name}=${message.limits[name]}` : '');
    const opened = await chrome.tabs.create({
      url: `https://www.tiktok.com/@${message.nick}#repostless=${tab.id}${count('reposts')}${count('likes')}`,
      openerTabId: tab.id,
      active: true,
    });
    return { e: 'opened', nick: message.nick, tabId: opened.id };
  }
  if (message.e === 'close') {
    await chrome.tabs.remove(message.tabId);
    return null;
  }
  if (message.e === 'toHost') {
    await chrome.tabs.sendMessage(message.host, message.payload);
    if (message.payload.e === 'done') {
      await chrome.tabs.update(message.host, { active: true });
      await chrome.tabs.remove(tab.id);
    }
  }
  return null;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      sendResponse(await handle(message, sender.tab));
    } catch (error) {
      // Вкладку ведущего или TikTok уже закрыли.
      console.warn('[repost-collector]', error);
      sendResponse(null);
    }
  })();
  return true;
});
