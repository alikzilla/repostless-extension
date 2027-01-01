// Страница ведущего в игре Repostless ⇄ расширение. Сам ничего не делает, только передаёт сообщения.
window.addEventListener('message', async ({ source, data }) => {
  if (source !== window || data?.to !== 'repost-collector') return;
  if (data.e === 'ping') {
    window.postMessage({ from: 'repost-collector', e: 'ready', protocol: 2 }, location.origin);
    return;
  }
  try {
    const answer = await chrome.runtime.sendMessage({ e: data.e, nick: data.nick, tabId: data.tabId, limits: data.limits });
    if (answer) window.postMessage({ from: 'repost-collector', ...answer }, location.origin);
  } catch {
    // Расширение обновили, а страницу нет.
    window.postMessage({ from: 'repost-collector', e: 'gone' }, location.origin);
  }
});

chrome.runtime.onMessage.addListener((message) => {
  window.postMessage({ from: 'repost-collector', ...message }, location.origin);
});
