import { assetUrl } from './core.js';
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
document.getElementById('grant').onclick = async () => {
  try {
    const u = assetUrl(`https://${document.getElementById('host').value.trim()}/`);
    const ok = await chrome.permissions.request({ origins: [`${u.origin}/*`] });
    status.textContent = ok ? 'Izin host diberikan.' : 'Izin host tidak diberikan.';
  } catch {
    status.textContent = 'Hostname tidak valid.';
  }
};
void action('status');

setInterval(() => void action('status'), 1000);
