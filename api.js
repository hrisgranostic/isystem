// Klien untuk backend Apps Script. POST text/plain supaya tidak kena preflight CORS.
const MCUApi = (function () {
  const TOKEN_KEY = 'monitoring_mcu_token_v1';
  const url = () => (window.MCU_CONFIG && window.MCU_CONFIG.API_URL || '').trim();
  const enabled = () => !!url();
  const getToken = () => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } };
  const setToken = t => { try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch (e) { /* abaikan */ } };

  async function call(action, payload = {}) {
    let res;
    try {
      res = await fetch(url(), {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action, token: getToken(), ...payload })
      });
    } catch (e) {
      const err = new Error('Tidak bisa terhubung ke backend. Cek internet atau API_URL di config.js.');
      err.code = 'network';
      throw err;
    }
    let out;
    try { out = await res.json(); } catch (e) {
      const err = new Error('Balasan backend tidak terbaca. Pastikan deploy Web app diset "Siapa saja" (Anyone).');
      err.code = 'badresponse';
      throw err;
    }
    if (!out.ok) {
      const err = new Error(out.error || 'Gagal.');
      err.code = out.code || 'error';
      if (err.code === 'auth') setToken('');
      throw err;
    }
    return out;
  }
  return { enabled, call, getToken, setToken };
})();
if (typeof module !== 'undefined') module.exports = MCUApi;
