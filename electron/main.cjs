// Electron shell. The viewer itself is a plain web app (src/), so this file only opens a window.
const { app, BrowserWindow, dialog, ipcMain, screen } = require('electron');
const path = require('path');
const MIN_CONTENT_WIDTH = 1600;
const MIN_CONTENT_HEIGHT = 760;

// A laptop with two graphics chips gives a new program the slow one unless it asks. The viewer decodes two
// videos and draws 3D at once, so it asks for the fast one (Windows; and Macs that still have two).
app.commandLine.appendSwitch('force_high_performance_gpu');

function createWindow() {
  const win = new BrowserWindow({
    width: MIN_CONTENT_WIDTH,
    height: 900,
    useContentSize: true,
    backgroundColor: '#0b0c0f',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  });
  let requiredContentHeight = MIN_CONTENT_HEIGHT;
  const updateMinimumSize = () => {
    const bounds = win.getBounds();
    const [contentWidth, contentHeight] = win.getContentSize();
    const { workArea } = screen.getDisplayMatching(bounds);
    const width = Math.min(workArea.width, MIN_CONTENT_WIDTH + bounds.width - contentWidth);
    const height = Math.min(workArea.height, requiredContentHeight + bounds.height - contentHeight);
    const [minWidth, minHeight] = win.getMinimumSize();
    if (width !== minWidth || height !== minHeight) win.setMinimumSize(width, height);

    if (win.isMaximized() || win.isFullScreen() || win.isMinimized()) return;
    if (bounds.width >= width && bounds.height >= height) return;
    const nextWidth = Math.max(bounds.width, width);
    const nextHeight = Math.max(bounds.height, height);
    win.setBounds({
      x: Math.max(workArea.x, Math.min(bounds.x, workArea.x + workArea.width - nextWidth)),
      y: Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - nextHeight)),
      width: nextWidth,
      height: nextHeight,
    });
  };
  const onContentHeight = (event, height) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return;
    if (!Number.isSafeInteger(height) || height < 0) return;
    requiredContentHeight = Math.max(MIN_CONTENT_HEIGHT, height);
    updateMinimumSize();
  };
  ipcMain.on('viewer:inspector-min-height', onContentHeight);
  win.on('move', updateMinimumSize);
  win.on('restore', updateMinimumSize);
  win.on('unmaximize', updateMinimumSize);
  win.on('leave-full-screen', updateMinimumSize);
  screen.on('display-metrics-changed', updateMinimumSize);
  win.once('closed', () => {
    ipcMain.off('viewer:inspector-min-height', onContentHeight);
    screen.off('display-metrics-changed', updateMinimumSize);
  });
  updateMinimumSize();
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
