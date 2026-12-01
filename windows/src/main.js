'use strict';
const { app, BrowserWindow, Menu, shell, ipcMain } = require('electron');
const path = require('path');

const APP_URL = 'https://qcsanatgostar-ai.github.io/modiriyat-shakhteman/';
const APP_ORIGIN = new URL(APP_URL).origin;
const APP_PATH = new URL(APP_URL).pathname;
const OFFLINE_PAGE = path.join(__dirname, 'offline.html');

// Firebase sign-in popups/redirects need to stay inside the app.
const AUTH_HOSTS = [
  'accounts.google.com',
  'firebaseapp.com',
  'web.app',
  'googleapis.com'
];

let win = null;

function isAppUrl(url) {
  try {
    const u = new URL(url);
    return u.origin === APP_ORIGIN && u.pathname.startsWith(APP_PATH);
  } catch (e) {
    return false;
  }
}

function isAuthUrl(url) {
  try {
    const h = new URL(url).hostname;
    return AUTH_HOSTS.some((d) => h === d || h.endsWith('.' + d));
  } catch (e) {
    return false;
  }
}

function openExternal(url) {
  if (/^(https?|mailto|tel):/i.test(url)) shell.openExternal(url);
}

function loadApp() {
  if (!win) return;
  win.loadURL(APP_URL).catch(() => { /* handled by did-fail-load */ });
}

function showOffline() {
  if (!win) return;
  win.loadFile(OFFLINE_PAGE).catch(() => {});
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'مدیریت ساختمان',
    icon: path.join(__dirname, 'icon.png'),
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  win.setMenuBarVisibility(false);
  win.once('ready-to-show', () => win.show());

  // Keep our Persian title instead of the page's <title>.
  win.on('page-title-updated', (e) => {
    e.preventDefault();
    win.setTitle('مدیریت ساختمان');
  });

  const wc = win.webContents;

  wc.on('did-fail-load', (_e, errorCode, _desc, validatedURL, isMainFrame) => {
    // -3 = ERR_ABORTED (e.g. navigation replaced); ignore it.
    if (!isMainFrame || errorCode === -3) return;
    if (validatedURL && validatedURL.startsWith('file:')) return;
    showOffline();
  });

  wc.on('render-process-gone', () => showOffline());

  // New windows: allow Firebase/Google sign-in popups, send everything else to the browser.
  wc.setWindowOpenHandler(({ url }) => {
    if (isAuthUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          autoHideMenuBar: true,
          parent: win,
          modal: false
        }
      };
    }
    if (isAppUrl(url)) {
      win.loadURL(url);
      return { action: 'deny' };
    }
    openExternal(url);
    return { action: 'deny' };
  });

  // In-page navigation to foreign sites opens in the system browser.
  wc.on('will-navigate', (e, url) => {
    if (url.startsWith('file:') || isAppUrl(url) || isAuthUrl(url)) return;
    e.preventDefault();
    openExternal(url);
  });

  win.on('closed', () => { win = null; });

  loadApp();
}

// Offline page asks to retry.
ipcMain.on('retry', () => loadApp());

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

  app.setAppUserModelId('ir.almas8.sakhteman.desktop');
  Menu.setApplicationMenu(null);

  app.whenReady().then(createWindow);

  app.on('window-all-closed', () => app.quit());
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}
