import { assetUrl } from './core.js';
const status = document.getElementById('status');
async function action(type) {
  try {
    const result = await chrome.runtime.sendMessage({ type });
    status.textContent = result.status;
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
