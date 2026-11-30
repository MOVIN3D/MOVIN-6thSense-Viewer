// Electron shell. The viewer itself is a plain web app (src/), so this file only opens a window.
const { app, BrowserWindow } = require('electron');
const path = require('path');

function createWindow() {
  const win = new BrowserWindow({
    width: 1600,
    height: 900,
    useContentSize: true,
    backgroundColor: '#0b0c0f',
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  win.setAspectRatio(16 / 9); // the app is laid out for 16:9
  win.setMenuBarVisibility(false); // Alt must not steal focus from the alignment shortcuts
  if (process.argv.includes('--dev')) win.loadURL('http://localhost:5173');
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
