// Runs `download.ts` in a bare Electron: the page stays empty, nothing leaves this machine.
const { app, session } = require('electron');
global.load = async () => {
  const { fetchWithoutPassingAuth } = await import('../../../src/main/sync/download.ts');
  const own = session.fromPartition('download-check', { cache: false });
  return (url, headers) => fetchWithoutPassingAuth(own, url, headers);
};
app.on('window-all-closed', () => undefined);
