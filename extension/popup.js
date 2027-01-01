const input = document.querySelector('#nick');

document.querySelector('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const value = input.value.trim();
  const nick = value.match(/tiktok\.com\/@([\w.]+)/)?.[1] ?? value.match(/^@?([\w.]+)$/)?.[1];
  if (!nick) {
    document.querySelector('p').textContent = 'Нужен ник или ссылка вида tiktok.com/@ник.';
    return;
  }
  const count = document.querySelector('#count').value;
  await chrome.tabs.create({ url: `https://www.tiktok.com/@${nick}#collect-reposts${count && `=${count}`}` });
  window.close();
});
