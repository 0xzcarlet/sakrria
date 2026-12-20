const status = document.getElementById('status');
async function action(type) {
  try {
    const result = await chrome.runtime.sendMessage({ type });
    status.textContent = result.status;
    const list = document.getElementById('workers');
    list.replaceChildren();
    for (const worker of result.workers ?? []) {
      const button = document.createElement('button');
      button.textContent = `${worker.workerId}: ${worker.phase}`;
      button.onclick = () =>
        chrome.runtime.sendMessage({ type: 'focus-worker', workerId: worker.workerId });
      list.append(button);
    }
  } catch {
    status.textContent = 'Koneksi ekstensi gagal.';
  }
}
document.getElementById('connect').onclick = () => action('connect');
document.getElementById('disconnect').onclick = () => action('disconnect');
void action('status');

setInterval(() => void action('status'), 1000);
