// Electron shell. The viewer itself is a plain web app (src/), so this file only opens a window.
const { app, BrowserWindow, dialog } = require('electron');
const path = require('path');

// A laptop with two graphics chips gives a new program the slow one unless it asks. The viewer decodes two
// videos and draws 3D at once, so it asks for the fast one (Windows; and Macs that still have two).
app.commandLine.appendSwitch('force_high_performance_gpu');

function createWindow() {
  const win = new BrowserWindow({
    width: 1600,
    height: 900,
    useContentSize: true,
    backgroundColor: '#0b0c0f',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  win.setAspectRatio(16 / 9); // the app is laid out for 16:9
  win.setMenuBarVisibility(false); // Alt must not steal focus from the alignment shortcuts
  // The page asks to stay open while an alignment is confirmed but not exported. Electron shows no
  // prompt for that on its own (the window just refuses to close), so ask here.
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question', buttons: ['Close anyway', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'This alignment has not been exported yet.', detail: 'Closing now discards it.',
    });
    if (choice === 0) event.preventDefault(); // preventDefault here lets the window close
  });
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
