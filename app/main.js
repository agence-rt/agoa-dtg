// Atelier DTG — application Windows (version de test 0.1)
// Agence Rémi Thollet Architecte
const { app, BrowserWindow, ipcMain, dialog, Menu, shell, safeStorage } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");

app.setPath("userData", path.join(app.getPath("appData"), "Atelier DTG"));   // dossier des données conservé d'une version à l'autre
const USER = app.getPath("userData");
const STORE_FILE = path.join(USER, "atelier-store.json");
const CFG_FILE = path.join(USER, "parametres.json");
let win = null, settingsWin = null, pendingOpen = [], pageReady = false;

/* ---------- paramètres ---------- */
const DEFAULTS = { dropboxRoot: path.join(os.homedir(), "T&K Dropbox"), model: "claude-sonnet-5-5", ragicHost: "eu2.ragic.com", ragicAp: "agoa", ragicSheet: "/agoa/3", anthropicKey: "", ragicKey: "", lastPaths: {}, googleClientId: "", googleClientSecret: "", googleDomain: "", google: null };
function enc(s) { if (!s) return ""; try { return safeStorage.isEncryptionAvailable() ? "enc:" + safeStorage.encryptString(s).toString("base64") : s; } catch { return s; } }
function dec(s) { if (!s) return ""; if (!String(s).startsWith("enc:")) return s; try { return safeStorage.decryptString(Buffer.from(s.slice(4), "base64")); } catch { return ""; } }
const cleanSheet = v => { const m = String(v || "").match(/\/?([\w-]+)\/(\d+)/); return m ? "/" + m[1] + "/" + m[2] : "/agoa/3"; };   // « /agoa/3?PAGEID=… » ou lien complet → « /agoa/3 »
const cleanHost = h => String(h || "").trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "") || "eu2.ragic.com";
function loadCfg() { let c = {}; try { c = JSON.parse(fs.readFileSync(CFG_FILE, "utf8")); } catch {} c = { ...DEFAULTS, ...c }; if (!c.ragicHost || c.ragicHost === "www.ragic.com") c.ragicHost = "eu2.ragic.com"; c.ragicHost = cleanHost(c.ragicHost); c.ragicSheet = cleanSheet(c.ragicSheet); const raw = { anthropicKey: c.anthropicKey, ragicKey: c.ragicKey, googleClientSecret: c.googleClientSecret, refresh: c.google && c.google.refresh }; c.anthropicKey = dec(c.anthropicKey); c.ragicKey = dec(c.ragicKey); c.googleClientSecret = dec(c.googleClientSecret); if (c.google) c.google = { ...c.google, refresh: dec(c.google.refresh) }; Object.defineProperty(c, "_raw", { value: raw, enumerable: false, writable: true }); return c; }
let cfgReady = false;
/* ---------- connexions partagées (AGOA Launcher > CONNEXIONS) : clé Ragic, clé Claude, compte Google ---------- */
const { readShared } = require("./shared");
let OVER = {};   // valeurs reprises du launcher (non recopiées dans le fichier de paramètres de ce poste)
let launcherUser = null;   // compte Google du launcher (AGOA Launcher > CONNEXIONS), autorisé : seule source d'authentification
function applyShared(sh) {
  OVER = {}; launcherUser = null;
  if (sh.ragic && sh.ragic.key && sh.ragic.host) { cfg.ragicKey = OVER.ragicKey = sh.ragic.key; cfg.ragicHost = cleanHost(sh.ragic.host); }
  if (sh.anthropic && sh.anthropic.key) cfg.anthropicKey = OVER.anthropicKey = sh.anthropic.key;
  const g = sh.google;
  if (g && g.email) { const c0 = googleClient(); if (G.emailAllowed(g.email, c0.allowed, c0.domain)) launcherUser = { email: String(g.email).toLowerCase(), name: g.name || g.email }; }   // authentification : compte du launcher autorisé
  // jeton utilisable seulement s'il couvre Google Agenda (portée calendar.readonly) et vient du même client
  if (g && g.refresh_token && g.email && /calendar\.readonly/.test(g.scopes || "")) {
    const c = googleClient();
    if ((!g.client_id || g.client_id === c.clientId) && G.emailAllowed(g.email, c.allowed, c.domain) && !(cfg.google && cfg.google.refresh === g.refresh_token))
      cfg.google = { email: String(g.email).toLowerCase(), name: g.name || g.email, refresh: g.refresh_token, ver: "launcher" };   // revérifié au démarrage (ver ≠ version)
  }
}
function saveCfg(c) { if (!cfgReady) return;   // jamais d'écriture avant le chargement complet (évite d'effacer les clés)
  const R = c._raw || {}; const keep = (v, r) => (v ? enc(v) : (r || ""));
  const o = { ...c, anthropicKey: keep(c.anthropicKey === OVER.anthropicKey ? "" : c.anthropicKey, R.anthropicKey), ragicKey: keep(c.ragicKey === OVER.ragicKey ? "" : c.ragicKey, R.ragicKey), googleClientSecret: keep(c.googleClientSecret, R.googleClientSecret), google: c.google ? { email: c.google.email, name: c.google.name, ver: c.google.ver, refresh: keep(c.google.refresh, R.refresh) } : null }; fs.mkdirSync(USER, { recursive: true }); fs.writeFileSync(CFG_FILE, JSON.stringify(o, null, 2)); }
let cfg = { ...DEFAULTS };   // rechargé après app.whenReady (le chiffrement des clés n'est disponible qu'ensuite)

/* ---------- fenêtre ---------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 950, minWidth: 1100, minHeight: 700, title: "AGOA DTG " + app.getVersion(), show: false, icon: path.join(__dirname, "build", "app.ico"),
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: false, nodeIntegration: false, sandbox: false, spellcheck: true }
  });
  win.webContents.session.setSpellCheckerLanguages(["fr"]);
  pageReady = false; win.loadFile(path.join(__dirname, "renderer", "index.html"));
  win.webContents.on("did-finish-load", () => { if (win && !win.isVisible()) { win.show(); } closeSplash(); pageReady = true; flushOpen(); if (!cfg.anthropicKey || !fs.existsSync(cfg.dropboxRoot)) openSettings(); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (/^https?:/.test(url)) { e.preventDefault(); shell.openExternal(url); } });
  let closing = false;   // fermeture : l'interface enregistre le .dtg (et demande confirmation si une sauvegarde ancienne est ouverte)
  win.on("close", e => {
    if (closing || !pageReady) { releaseAll(); return; }
    e.preventDefault(); closing = true;
    const done = () => { releaseAll(); if (win && !win.isDestroyed()) win.destroy(); };
    const to = setTimeout(done, 10 * 60 * 1000);
    win.webContents.executeJavaScript("window.dtgBeforeClose ? window.dtgBeforeClose() : true", true)
      .then(r => { clearTimeout(to); if (r === false) { closing = false; return; } done(); })
      .catch(() => { clearTimeout(to); done(); });
  });
  buildMenu();
  setupSpellcheck();
}
// Correcteur orthographique : langue française, menu clic droit avec propositions de correction
function setupSpellcheck() {
  const ses = win.webContents.session;
  try { const av = ses.availableSpellCheckerLanguages || []; const fr = av.find(l => l === "fr") || av.find(l => l === "fr-FR") || av.find(l => /^fr/i.test(l)); ses.setSpellCheckerLanguages(fr ? [fr] : ["fr-FR"]); ses.setSpellCheckerEnabled(true); } catch {}
  win.webContents.on("context-menu", (e, params) => {
    const T = [];
    if (params.misspelledWord) {
      const sug = (params.dictionarySuggestions || []).slice(0, 7);
      for (const sgg of sug) T.push({ label: sgg, click: () => win.webContents.replaceMisspelling(sgg) });
      if (!sug.length) T.push({ label: "Aucune suggestion", enabled: false });
      T.push({ type: "separator" }, { label: "Ajouter « " + params.misspelledWord + " » au dictionnaire", click: () => ses.addWordToSpellCheckerDictionary(params.misspelledWord) }, { type: "separator" });
    }
    if (params.isEditable) T.push({ role: "undo", label: "Annuler" }, { role: "redo", label: "Rétablir" }, { type: "separator" }, { role: "cut", label: "Couper" }, { role: "copy", label: "Copier" }, { role: "paste", label: "Coller" }, { type: "separator" }, { role: "selectAll", label: "Tout sélectionner" });
    else if (params.selectionText) T.push({ role: "copy", label: "Copier" });
    if (T.length) Menu.buildFromTemplate(T).popup({ window: win });
  });
}
function openSettings() {
  if (settingsWin) { settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({ width: 640, height: 640, parent: win || undefined, modal: false, title: "Paramètres — AGOA DTG", icon: path.join(__dirname, "build", "app.ico"), webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: false, nodeIntegration: false, sandbox: false } });
  settingsWin.setMenuBarVisibility(false);
  settingsWin.loadFile(path.join(__dirname, "settings.html"));
  settingsWin.on("closed", () => { settingsWin = null; });
}
function buildMenu() {
  const tpl = [
    { label: "Fichier", submenu: [
      { label: "Ouvrir un fichier .dtg…", accelerator: "CmdOrCtrl+O", click: async () => { const r = await dialog.showOpenDialog(win, { filters: [{ name: "Dossier DTG", extensions: ["dtg"] }], properties: ["openFile"], defaultPath: cfg.dropboxRoot }); if (!r.canceled && r.filePaths[0]) queueOpen(r.filePaths[0]); } },
      { label: "Enregistrer le dossier (.dtg)", accelerator: "CmdOrCtrl+S", click: () => win && win.webContents.executeJavaScript("window.dtgSaveCurrent && window.dtgSaveCurrent()") },
      { type: "separator" },
      { label: "Paramètres…", accelerator: "CmdOrCtrl+,", click: openSettings },
      { type: "separator" },
      { role: "quit", label: "Quitter" }
    ] },
    { label: "Édition", submenu: [{ role: "undo", label: "Annuler" }, { role: "redo", label: "Rétablir" }, { type: "separator" }, { role: "cut", label: "Couper" }, { role: "copy", label: "Copier" }, { role: "paste", label: "Coller" }, { role: "selectAll", label: "Tout sélectionner" }] },
    { label: "Affichage", submenu: [{ role: "reload", label: "Recharger" }, { role: "zoomIn", label: "Zoom +" }, { role: "zoomOut", label: "Zoom −" }, { role: "resetZoom", label: "Taille normale" }, { type: "separator" }, { role: "toggleDevTools", label: "Outils de développement" }] },
    { label: "Aide", submenu: [{ label: "AGOA DTG v" + app.getVersion(), enabled: false }, { label: launcherUser ? "Connecté (AGOA Launcher) : " + launcherUser.email : "Non identifié", enabled: false }, { type: "separator" }, { label: "Dossier des données de l'application", click: () => shell.openPath(USER) }] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

/* ---------- ouverture des fichiers .dtg (double-clic) ---------- */
function dtgArg(argv) { return (argv || []).find(a => /\.dtg$/i.test(a) && fs.existsSync(a)); }
function queueOpen(p) { pendingOpen.push(p); flushOpen(); }
function flushOpen() {
  if (!win || !pageReady) return;
  while (pendingOpen.length) {
    const p = pendingOpen.shift();
    try { const buf = fs.readFileSync(p); win.webContents.send("open-dtg", { name: path.basename(p), path: p, buf }); }
    catch (e) { dialog.showErrorBox("AGOA DTG", "Impossible d'ouvrir " + p + "\n" + e.message); }
  }
}
// référence de dossier utilisable comme nom de fichier ou de dossier (ex. « DESGRAIS1/7 » → « DESGRAIS1-7 »)
const refKey = r => String(r || "").replace(/\.dtg$/i, "").toUpperCase().replace(/[\\/:*?"<>|]+/g, "-").trim();
// anciennes versions : la partie après une barre oblique servait de nom au dossier des sauvegardes (« DESGRAIS1/7 » → « 7 »)
function migrateBackups(raw, ref, p) {
  try { const legacy = path.basename(String(raw || "").replace(/\.dtg$/i, "") + ".dtg", ".dtg").toUpperCase(); if (!legacy || legacy === ref) return;
    const root = path.join(path.dirname(p), "Sauvegardes DTG"), from = path.join(root, legacy), to = path.join(root, ref);
    if (fs.existsSync(from) && !fs.existsSync(to)) fs.renameSync(from, to); } catch (e) { console.error("Reprise des anciennes sauvegardes impossible", e); }
}
function rememberPath(ref, p) { cfg.lastPaths = cfg.lastPaths || {}; cfg.lastPaths[ref.toUpperCase()] = p; saveCfg(cfg); }

/* ---------- identification Google + Google Agenda ---------- */
const G = require("./google");
function googleClient() {
  let f = {}; try { f = JSON.parse(fs.readFileSync(path.join(__dirname, "google-client.json"), "utf8")); } catch {}
  let pg = {}; try { pg = (JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).agoa || {}).google || {}; } catch {}   // même convention que les autres applications AGOA
  return { clientId: cfg.googleClientId || f.clientId || pg.clientId || "", clientSecret: cfg.googleClientSecret || f.clientSecret || pg.clientSecret || "", domain: (cfg.googleDomain || "").replace(/^@/, ""), allowed: Array.isArray(pg.allowed) ? pg.allowed : [] };
}
const googleSigned = () => { const c = googleClient(); return !!(cfg.google && cfg.google.email && cfg.google.refresh && G.emailAllowed(cfg.google.email, c.allowed, c.domain)); };
let gSess = null;   // jeton d'accès en mémoire
const googleConfigured = () => { const c = googleClient(); return !!(c.clientId && c.clientSecret); };   // un client « application de bureau » exige son code secret
ipcMain.on("temps:log", (e, ref, sec) => { try { require("./temps").logTime("dtg", ref, sec); } catch {} });   // temps de rédaction -> journal du launcher
async function googleCalendar(tool, input) {
  if (tool !== "list_events") throw { code: "tool_error", message: "Outil Google Agenda inconnu : " + tool };
  if (!googleSigned()) throw { code: "server_not_connected", message: "Google Agenda non relié : autorisez Google Agenda dans AGOA Launcher › CONNEXIONS." };
  const c = googleClient(); gSess = gSess || { refresh: cfg.google.refresh };
  try { return await G.listEvents(await G.accessToken(gSess, c), input); }
  catch (e) { if (e.code === "relogin") { gSess = null; throw { code: "server_not_connected", message: "Connexion Google expirée : reconnectez le compte dans AGOA Launcher › CONNEXIONS." }; } throw { code: e.code || "tool_error", message: e.message }; }
}

/* ---------- écran de démarrage + mise à jour automatique ---------- */
let splash = null, splashHidden = false;
const wait = ms => new Promise(r => setTimeout(r, ms));
function createSplash() {
  splash = new BrowserWindow({ width: 520, height: 330, frame: false, resizable: false, movable: true, show: false, center: true, alwaysOnTop: false, skipTaskbar: false, title: "AGOA DTG", icon: path.join(__dirname, "build", "app.ico"), backgroundColor: "#ffffff", webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false } });
  splash.loadFile(path.join(__dirname, "splash.html"));
  splash.on("closed", () => { if (!win) app.quit(); });
  splash.webContents.on("did-finish-load", () => { splashSet({ version: app.getVersion(), text: "Recherche de mise à jour…" }); if (!splashHidden) splash.show(); });
}
function splashSet(o) { try { if (splash && !splash.isDestroyed()) splash.webContents.send("splash", o); } catch {} }
function closeSplash() { try { if (splash && !splash.isDestroyed()) splash.close(); } catch {} splash = null; }
// Vérifie les mises à jour (publiées dans les Releases GitHub). Renvoie true si une mise à jour est en cours d'installation.
function checkAndUpdate() {
  return new Promise(resolve => {
    let autoUpdater; try { autoUpdater = require("electron-updater").autoUpdater; } catch { return resolve(false); }
    autoUpdater.autoDownload = true; autoUpdater.autoInstallOnAppQuit = false; autoUpdater.logger = null;
    let done = false; const fin = v => { if (!done) { done = true; clearTimeout(to); resolve(v); } };
    let to = setTimeout(() => fin(false), 12000);                       // pas de réseau : on démarre quand même
    autoUpdater.on("update-available", i => { clearTimeout(to); splashSet({ text: "Mise à jour " + i.version + " : téléchargement…", pct: 0 }); });
    autoUpdater.on("download-progress", p => splashSet({ text: "Téléchargement de la mise à jour… " + Math.round(p.percent) + " %", pct: p.percent }));
    autoUpdater.on("update-not-available", () => fin(false));
    autoUpdater.on("error", () => fin(false));
    autoUpdater.on("update-downloaded", () => { splashSet({ text: "Installation de la mise à jour…", pct: 100 }); fin(true); setTimeout(() => autoUpdater.quitAndInstall(true, true), 900); });
    autoUpdater.checkForUpdates().catch(() => fin(false));
  });
}
async function startup() {
  createSplash(); const t0 = Date.now();
  let updating = false;
  if (app.isPackaged && !process.env.AGOA_NO_UPDATE) { try { updating = await checkAndUpdate(); } catch {} }
  if (updating) return;
  splashSet({ text: "Vérification de l'identification (AGOA Launcher)…" });
  if (!launcherUser) {   // pas de fenêtre de connexion : l'authentification vient du launcher
    closeSplash();
    dialog.showErrorBox("AGOA DTG — identification requise", "Aucun compte Google autorisé n'est connecté dans AGOA Launcher.\n\nOuvrez AGOA Launcher, bouton CONNEXIONS, connectez le compte Google de l'agence, puis relancez AGOA DTG.");
    app.quit(); return;
  }
  splashSet({ text: "Démarrage…", pct: 100 });
  await wait(Math.max(0, 1800 - (Date.now() - t0)));
  createWindow();
}

if (!app.requestSingleInstanceLock()) { app.quit(); }
else {
  app.on("second-instance", (e, argv) => { const f = dtgArg(argv); if (win) { if (win.isMinimized()) win.restore(); win.focus(); } if (f) queueOpen(f); });
  app.whenReady().then(async () => { cfg = loadCfg(); cfgReady = true; try { applyShared(await readShared()); } catch {} const f = dtgArg(process.argv); if (f) pendingOpen.push(f); startup(); });
  app.on("window-all-closed", () => { if (!splash) app.quit(); });
}

/* ---------- utilitaires ---------- */
const ok = v => ({ ok: true, value: v });
const ko = (code, message) => ({ ok: false, error: { code, message: String(message || code) } });
function wrap(fn) { return async (e, arg) => { try { return ok(await fn(arg)); } catch (err) { return ko(err && err.code || "error", err && err.message || err); } }; }
function toLocal(p) { const fq = String(p || "").replace(/^ns:\d+\/\//, "/"); return path.join(cfg.dropboxRoot, ...fq.split("/").filter(Boolean)); }
function toFq(local) { return "/" + path.relative(cfg.dropboxRoot, local).split(path.sep).join("/"); }
function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch { return false; } }
function entry(local, st) {
  st = st || fs.statSync(local); const fq = toFq(local); const dir = st.isDirectory();
  return { name: path.basename(local), title: path.basename(local), object_type: dir ? "folder" : "file", path: fq, path_display: fq, id: fq, file_id: fq, size: dir ? undefined : st.size, file: dir ? undefined : { size: st.size }, folder: dir ? {} : undefined };
}

ipcMain.on("app:version", e => { e.returnValue = app.getVersion(); });
/* ---------- stockage local (remplace la base claude.ai) ---------- */
ipcMain.handle("store:load", wrap(async () => { dailyCopy(); try { return JSON.parse(fs.readFileSync(STORE_FILE, "utf8")); } catch { return {}; } }));
// copies de sécurité de la copie de travail : l'état du début de chaque journée d'utilisation, 10 jours conservés
const COPIES = path.join(USER, "Copies de sécurité"); const KEEP_COPIES = 10; let copyDay = "";
function dailyCopy() {
  const d = new Date(), z = n => String(n).padStart(2, "0"), day = d.getFullYear() + "-" + z(d.getMonth() + 1) + "-" + z(d.getDate());
  if (copyDay === day) return;
  try {
    if (fs.existsSync(STORE_FILE)) {
      fs.mkdirSync(COPIES, { recursive: true }); const f = path.join(COPIES, "atelier-store_" + day + ".json");
      if (!fs.existsSync(f)) { fs.copyFileSync(STORE_FILE, f + ".tmp"); fs.renameSync(f + ".tmp", f); }
      const old = fs.readdirSync(COPIES).filter(n => /^atelier-store_\d{4}-\d\d-\d\d\.json$/.test(n)).sort().reverse().slice(KEEP_COPIES);
      for (const n of old) fs.unlinkSync(path.join(COPIES, n));
    }
    copyDay = day;
  } catch (e) { console.error("Copie de sécurité impossible", e); }
}
ipcMain.handle("store:save", wrap(async (data) => { fs.mkdirSync(USER, { recursive: true }); dailyCopy(); const tmp = STORE_FILE + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(data)); fs.renameSync(tmp, STORE_FILE); return true; }));

/* ---------- paramètres ---------- */
ipcMain.handle("cfg:get", wrap(async () => ({ ...cfg, anthropicKey: cfg.anthropicKey ? "••••" + cfg.anthropicKey.slice(-4) : "", ragicKey: cfg.ragicKey ? "••••" + cfg.ragicKey.slice(-4) : "", googleClientSecret: cfg.googleClientSecret ? "••••" + cfg.googleClientSecret.slice(-4) : "", google: cfg.google ? { email: cfg.google.email, name: cfg.google.name } : null, dropboxExists: fs.existsSync(cfg.dropboxRoot) })));
ipcMain.handle("cfg:set", wrap(async (c) => { if (c.googleClientSecret && !c.googleClientSecret.startsWith("••••")) cfg.googleClientSecret = c.googleClientSecret.trim(); for (const k of ["dropboxRoot", "model", "ragicHost", "ragicAp", "ragicSheet", "googleClientId", "googleDomain"]) if (c[k] !== undefined) cfg[k] = k === "ragicHost" ? cleanHost(c[k]) : k === "ragicSheet" ? cleanSheet(c[k]) : (typeof c[k] === "string" ? c[k].trim() : c[k]); if (c.anthropicKey && !c.anthropicKey.startsWith("••••")) cfg.anthropicKey = cleanKey(c.anthropicKey); if (c.ragicKey && !c.ragicKey.startsWith("••••")) cfg.ragicKey = cleanKey(c.ragicKey); saveCfg(cfg); return true; }));
ipcMain.handle("cfg:pickDropbox", wrap(async () => { const r = await dialog.showOpenDialog(settingsWin || win, { properties: ["openDirectory"], defaultPath: cfg.dropboxRoot, title: "Dossier racine de la Dropbox (celui qui contient « Agence T&K »)" }); return r.canceled ? null : r.filePaths[0]; }));
const cleanKey = k => String(k || "").replace(/[\s"'`]+/g, "");
ipcMain.handle("cfg:testRagic", wrap(async () => { const r = await ragic("get_records", { sheet_id: "/operations/10", filters: { 1000278: { op: "like", value: "a" } }, count: 5 }); return { host: cfg.ragicHost, ap: cfg.ragicAp, n: (r.records || []).length }; }));
ipcMain.handle("cfg:testAI", wrap(async () => { const t = await aiComplete({ prompt: "Réponds simplement : OK", maxTokens: 20 }); return t; }));
ipcMain.handle("pdf:render", wrap(async (html) => require("./pdf").renderPdf(String(html || ""))));
ipcMain.handle("app:openSettings", wrap(async () => { openSettings(); return true; }));
ipcMain.handle("google:info", wrap(async () => ({ configured: true, signed: googleSigned(), authed: !!launcherUser, email: (launcherUser && launcherUser.email) || (cfg.google && cfg.google.email) || "", viaLauncher: true })));

/* ---------- fichiers ---------- */
ipcMain.handle("dtg:remember", wrap(async ({ ref, path: p }) => { if (ref && p) rememberPath(String(ref), p); return true; }));
ipcMain.handle("file:readDropbox", wrap(async (p) => fs.readFileSync(toLocal(p))));
// Lecture / inventaire d'un dossier de photos choisi sur le poste (chemin absolu mémorisé avec le dossier DTG)
const MEDIA_RE = /\.(jpe?g|png|webp|gif|bmp|tiff?|hei[cf]|mp4|mov|m4v|webm|avi|mkv)$/i;
ipcMain.handle("file:readAbs", wrap(async (p) => { p = String(p || ""); if (!path.isAbsolute(p) || !MEDIA_RE.test(p)) throw new Error("Chemin non autorisé"); return fs.readFileSync(p); }));
ipcMain.handle("file:scanAbs", wrap(async (dir) => {
  dir = String(dir || ""); if (!path.isAbsolute(dir) || !isDir(dir)) return null;
  const out = []; const rec = (d, rel) => { let list = []; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) { if (out.length >= 20000 || e.name.startsWith(".")) continue; const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) rec(path.join(d, e.name), r); else if (MEDIA_RE.test(e.name)) out.push(r); } };
  rec(dir, ""); return out;
}));
ipcMain.handle("file:saveAs", wrap(async ({ filename, buf }) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath("documents"), filename) });
  if (r.canceled || !r.filePath) return null; fs.writeFileSync(r.filePath, Buffer.from(buf)); shell.showItemInFolder(r.filePath); return r.filePath;
}));
// empreinte du contenu d'un fichier : repère qu'un .dtg a été modifié par un autre poste (la date seule ne suffit pas)
const hashOf = buf => crypto.createHash("sha1").update(buf).digest("hex");
ipcMain.handle("dtg:hash", wrap(async ({ buf }) => hashOf(Buffer.from(buf))));
// expected : empreinte du fichier que ce poste connaît (null : jamais lu ni enregistré ici). Si le fichier est différent, rien n'est écrit.
ipcMain.handle("dtg:save", wrap(async ({ fname, buf, opDisplay, pathHint, backup, expected }) => {
  const raw = fname; const ref = refKey(fname); fname = ref + ".dtg";
  let target = held.get(ref) || dtgPathFor(ref, pathHint), chosen = false;
  if (!target || !fs.existsSync(path.dirname(target))) {
    let dir = opDisplay ? toLocal(opDisplay) : cfg.dropboxRoot; const etude = fs.existsSync(dir) ? fs.readdirSync(dir).find(n => /ETUDE/i.test(n) && isDir(path.join(dir, n))) : null; if (etude) dir = path.join(dir, etude);
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(fs.existsSync(dir) ? dir : app.getPath("documents"), fname), filters: [{ name: "Dossier DTG", extensions: ["dtg"] }] });
    if (r.canceled || !r.filePath) return null; target = r.filePath; chosen = true;   // remplacement confirmé dans la fenêtre Windows
  }
  const l = readLock(target);   // nouveau fichier ou fichier repris : vérifier que personne d'autre ne l'a ouvert
  if (l && !isMine(l) && held.get(ref) !== target && Date.now() - (l.beat || 0) < LOCK_STALE) throw { code: "locked", message: "Le fichier " + path.basename(target) + " est ouvert par " + lockWho(l) + " : enregistrement impossible." };
  if (!chosen && expected !== undefined && fs.existsSync(target)) { const cur = fs.readFileSync(target), h = hashOf(cur); if (h !== expected) return { conflict: true, path: target, hash: h, buf: cur }; }
  // historique : la version précédente du fichier est conservée avant d'être remplacée
  migrateBackups(raw, ref, target);
  if (backup !== false && fs.existsSync(target)) try { addBackup(ref, target); } catch (e) { console.error("Sauvegarde de l'historique impossible", e); }
  const tmp = target + ".tmp"; fs.writeFileSync(tmp, Buffer.from(buf)); fs.renameSync(tmp, target);
  rememberPath(ref, target); takeLock(ref, target);
  try { setCurrentInfo(ref, target); } catch {}
  return { path: target, mtime: fs.statSync(target).mtimeMs, hash: hashOf(Buffer.from(buf)) };
}));
// conflit : premier indice libre (REF_2, REF_3…) à côté du .dtg, puis écriture sans jamais remplacer un fichier existant
ipcMain.handle("dtg:conflictName", wrap(async ({ base, path: p, from }) => {
  for (let n = Math.max(2, from || 2); n < 1000; n++) { const ref = base + "_" + n; const f = p ? path.join(path.dirname(p), refKey(ref) + ".dtg") : ""; if (!f || !fs.existsSync(f)) return { ref, n, path: f }; }
  throw new Error("aucun indice libre");
}));
ipcMain.handle("dtg:saveNew", wrap(async ({ ref, path: p, buf }) => {
  if (!/\.dtg$/i.test(String(p || ""))) throw new Error("Chemin invalide");
  try { fs.writeFileSync(p, Buffer.from(buf), { flag: "wx" }); } catch (e) { if (e.code === "EEXIST") throw { code: "exists", message: "Ce fichier existe déjà" }; try { fs.unlinkSync(p); } catch {} throw e; }
  rememberPath(refKey(ref), p); return { path: p, hash: hashOf(Buffer.from(buf)) };
}));

/* ---------- verrou des fichiers .dtg (fichier « REF.dtg.lock » à côté du .dtg, synchronisé par la Dropbox) ---------- */
const LOCK_STALE = 15 * 60 * 1000;   // sans signe de vie depuis 15 min : verrou abandonné (application fermée brutalement)
const LOCK_BEAT = 60 * 1000;         // signe de vie toutes les minutes
const held = new Map();              // REF -> chemin du .dtg verrouillé par ce poste
const lockFile = p => p + ".lock";
const me = () => ({ email: (launcherUser && launcherUser.email) || "", name: (launcherUser && launcherUser.name) || os.userInfo().username, user: os.userInfo().username, machine: os.hostname() });
const isMine = l => !!l && l.machine === os.hostname() && l.user === os.userInfo().username;
const lockWho = l => (l.name || l.email || l.user || "un autre utilisateur") + (l.machine ? " (poste " + l.machine + ")" : "");
function readLock(p) {
  const f = lockFile(p); if (!fs.existsSync(f)) return null;
  try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { try { const m = fs.statSync(f).mtimeMs; return { name: "un autre utilisateur", since: m, beat: m }; } catch { return null; } }
}
function writeLock(p, since) { fs.writeFileSync(lockFile(p), JSON.stringify({ ...me(), app: "AGOA DTG " + app.getVersion(), since: since || Date.now(), beat: Date.now() })); }
function takeLock(ref, p) { const prev = held.get(ref); if (prev && prev !== p) releaseLock(ref); const l = readLock(p); try { writeLock(p, isMine(l) ? l.since : Date.now()); } catch {} held.set(ref, p); }
function releaseLock(ref) { const p = held.get(ref); held.delete(ref); if (!p) return; try { if (isMine(readLock(p))) fs.unlinkSync(lockFile(p)); } catch {} }
function releaseAll() { for (const ref of [...held.keys()]) releaseLock(ref); }
// chemin du .dtg d'un dossier : chemin indiqué, dernier chemin connu sur ce poste, ou chemin d'un autre poste replacé dans la Dropbox locale
function dtgPathFor(ref, hint) {
  const cands = [hint, cfg.lastPaths && cfg.lastPaths[ref]];
  if (hint) { const parts = String(hint).split(/[\\/]+/); const i = parts.findIndex(x => /^Agence T&K$/i.test(x)); if (i >= 0) cands.push(path.join(cfg.dropboxRoot, ...parts.slice(i))); }
  return cands.find(c => c && /\.dtg$/i.test(c) && fs.existsSync(c)) || null;
}
setInterval(() => {
  for (const [ref, p] of held) {
    const l = readLock(p);
    if (l && !isMine(l)) { held.delete(ref); if (win) win.webContents.send("dtg-lock-lost", { ref, by: lockWho(l) }); continue; }
    try { writeLock(p, l && l.since); } catch {}
  }
}, LOCK_BEAT);
app.on("will-quit", releaseAll);
ipcMain.handle("dtg:lock", wrap(async ({ ref, path: hint, force }) => {
  ref = refKey(ref); const p = held.get(ref) && fs.existsSync(held.get(ref)) ? held.get(ref) : dtgPathFor(ref, hint);
  if (!p) return { path: null };
  const l = readLock(p);
  if (l && !isMine(l) && !force) return { locked: true, path: p, by: lockWho(l), since: l.since || 0, beat: l.beat || 0, stale: Date.now() - (l.beat || 0) > LOCK_STALE };
  takeLock(ref, p); if (hint === p) rememberPath(ref, p);
  return { path: p, mtime: fs.statSync(p).mtimeMs, hash: hashOf(fs.readFileSync(p)) };
}));
ipcMain.handle("dtg:unlock", wrap(async ({ ref }) => { releaseLock(refKey(ref)); return true; }));
ipcMain.handle("dtg:readCurrent", wrap(async ({ ref }) => { const p = held.get(refKey(ref)); if (!p || !fs.existsSync(p)) throw new Error("Fichier .dtg introuvable"); return fs.readFileSync(p); }));

/* ---------- historique : les 5 derniers enregistrements, dans « Sauvegardes DTG\REF » à côté du .dtg ---------- */
const KEEP_RECENT = 5;   // les 5 dernières versions
const KEEP_DAYS = 5;     // + la dernière version de chacun des 5 jours de travail précédents
const dayKey = t => { const d = new Date(t); return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); };
function pruneList(idx) {   // idx : du plus récent au plus ancien
  idx.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  const keep = new Set(idx.slice(0, KEEP_RECENT).map(x => x.file));
  const seen = new Set(idx.length ? [dayKey(idx[0].savedAt)] : []); let n = 0;
  for (const x of idx) { if (n >= KEEP_DAYS) break; const d = dayKey(x.savedAt); if (seen.has(d)) continue; seen.add(d); keep.add(x.file); n++; }
  return idx.filter(x => keep.has(x.file));
}
const backupDir = (ref, p) => path.join(path.dirname(p), "Sauvegardes DTG", ref);
function readIndex(dir) { try { const j = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8")); return Array.isArray(j) ? j : (j.list || []); } catch { return []; } }
function readCurrentInfo(dir) { try { const j = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8")); return Array.isArray(j) ? null : j.current || null; } catch { return null; } }
function writeIndex(dir, list, current) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ current: current || null, list }, null, 1)); }
// auteur et date de la version actuelle du fichier (reprise dans l'historique quand elle sera remplacée)
function setCurrentInfo(ref, p) { const dir = backupDir(ref, p); writeIndex(dir, readIndex(dir).filter(x => fs.existsSync(path.join(dir, x.file))), { savedAt: fs.statSync(p).mtimeMs, by: me().name, machine: os.hostname() }); }
function addBackup(ref, p) {
  const dir = backupDir(ref, p); fs.mkdirSync(dir, { recursive: true });
  const cur = readCurrentInfo(dir); const mt = fs.statSync(p).mtimeMs;
  const known = cur && Math.abs((cur.savedAt || 0) - mt) < 5000;   // auteur connu seulement si le fichier n'a pas changé depuis
  const d = new Date(mt), z = n => String(n).padStart(2, "0");
  const file = ref + "_" + d.getFullYear() + "-" + z(d.getMonth() + 1) + "-" + z(d.getDate()) + "_" + z(d.getHours()) + "h" + z(d.getMinutes()) + "m" + z(d.getSeconds()) + ".dtgsav";
  fs.copyFileSync(p, path.join(dir, file));
  let idx = readIndex(dir).filter(x => fs.existsSync(path.join(dir, x.file)));
  if (idx.some(x => x.file === file)) return;   // cette version est déjà dans l'historique
  idx.unshift({ file, savedAt: mt, by: known ? cur.by : "", machine: known ? cur.machine : "", size: fs.statSync(p).size });
  const kept = pruneList(idx.slice());
  for (const x of idx) if (!kept.includes(x)) { try { fs.unlinkSync(path.join(dir, x.file)); } catch {} }
  idx = kept;
  for (const f of fs.readdirSync(dir)) if (/\.dtgsav$/i.test(f) && !idx.some(x => x.file === f)) { try { fs.unlinkSync(path.join(dir, f)); } catch {} }   // fichiers orphelins
  writeIndex(dir, idx, cur);
}
ipcMain.handle("dtg:backups", wrap(async ({ ref }) => {
  const raw = ref; ref = refKey(ref); const p = held.get(ref); if (!p) return { path: null, list: [] };
  migrateBackups(raw, ref, p);
  const dir = backupDir(ref, p);
  return { path: p, list: readIndex(dir).filter(x => fs.existsSync(path.join(dir, x.file))).map(x => ({ id: x.file, savedAt: x.savedAt, by: x.by, machine: x.machine, size: x.size })) };
}));
ipcMain.handle("dtg:readBackup", wrap(async ({ ref, id }) => {
  ref = refKey(ref); const p = held.get(ref); if (!p) throw new Error("Fichier .dtg introuvable");
  if (!/^[^\\/]+\.dtgsav$/i.test(String(id || ""))) throw new Error("Sauvegarde inconnue");
  return fs.readFileSync(path.join(backupDir(ref, p), id));
}));

/* ---------- connecteurs : Dropbox (dossier synchronisé local), Ragic (API) ---------- */
function walk(dir, recursive, out, max) {
  let list = []; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const d of list) {
    if (out.length >= max) return; if (d.name.startsWith(".") || d.name === "desktop.ini") continue;
    const p = path.join(dir, d.name); let st; try { st = fs.statSync(p); } catch { continue; }
    out.push(entry(p, st)); if (recursive && st.isDirectory()) walk(p, true, out, max);
  }
}
async function dbx(tool, input) {
  if (!fs.existsSync(cfg.dropboxRoot)) throw { code: "server_not_connected", message: "Dossier Dropbox introuvable : " + cfg.dropboxRoot + " (menu Fichier > Paramètres)" };
  if (tool === "search") {
    const q = String(input.query || "").trim(); const results = [];
    const ops = path.join(cfg.dropboxRoot, "Agence T&K", "01-OPERATIONS");
    // nom de dossier d'opération : égalité exacte, ou à la barre oblique/espace près, ou suivi d'un suffixe (« DESGRAIS1/7 » → « DESGRAIS1-7-75019 »)
    const norm = t => String(t).toUpperCase().replace(/[\\/\s_]+/g, "-"); const qn = norm(q); const exact = [], near = [];
    if (isDir(ops)) for (const L of fs.readdirSync(ops)) { const d = path.join(ops, L); if (!isDir(d)) continue; for (const n of fs.readdirSync(d)) { const nn = norm(n); if ((nn === qn || nn.startsWith(qn + "-")) && isDir(path.join(d, n))) (nn === qn ? exact : near).push(entry(path.join(d, n))); } }
    results.push(...exact, ...near);
    if (/DTG-REF/i.test(q)) { const f = path.join(cfg.dropboxRoot, "Agence T&K", "09 - BDD", "DTG", "REF txt", "DTG-REF.docx"); if (fs.existsSync(f)) results.push(entry(f)); }
    return { results };
  }
  if (tool === "list_folder") {
    const out = []; walk(toLocal(input.path), !!input.recursive, out, 20000);
    const types = input.object_types; const entries = types && types.length ? out.filter(e => types.includes(e.object_type)) : out;
    return { entries, has_more: false, cursor: "" };
  }
  if (tool === "fetch") {
    const p = toLocal(input.id); const ext = path.extname(p).toLowerCase(); let text = "";
    if (ext === ".txt" || ext === ".md" || ext === ".csv") text = fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "");
    else if (ext === ".docx") text = (await require("mammoth").extractRawText({ path: p })).value;
    else if (ext === ".pdf") text = (await require("pdf-parse")(fs.readFileSync(p))).text;
    else throw { code: "tool_error", message: "Type de fichier non lisible : " + ext };
    return { id: input.id, title: path.basename(p), text };
  }
  throw { code: "tool_error", message: "Outil Dropbox inconnu : " + tool };
}
const RAGIC_OPS = { "=": "eq", like: "like", ">=": "gte", "<=": "lte", ">": "gt", "<": "lt", regex: "regex" };
function ragicWhere(filters) {   // { "1000295": {op:"=", value:"X"} } → &where=1000295,eq,X (syntaxe de l'API HTTP Ragic)
  return Object.entries(filters || {}).map(([fid, f]) => { const o = typeof f === "string" ? { op: "like", value: f } : f; return "&where=" + encodeURIComponent(fid) + "," + (RAGIC_OPS[o.op] || "like") + "," + encodeURIComponent(String(o.value ?? "")); }).join("");
}
async function ragic(tool, input) {
  if (!cfg.ragicKey) throw { code: "server_not_connected", message: "Clé API Ragic absente (menu Fichier > Paramètres)" };
  const KEY = encodeURIComponent(String(cfg.ragicKey).replace(/[^A-Za-z0-9+\/=_-]/g, ""));   // clé dans l'adresse : méthode documentée par Ragic pour une clé API seule
  const rf = async url => { let r; try { r = await fetch(url + (url.includes("?") ? "&" : "?") + "APIKey=" + KEY); } catch (e) { throw { code: "tool_error", message: "Ragic injoignable (" + cfg.ragicHost + ") : " + (e.cause?.code || e.message) }; } if (r.status === 401 || r.status === 403) throw { code: "tool_error", message: "Ragic a refusé la clé API (" + r.status + ") : vérifiez la clé dans Fichier > Paramètres." }; if (!r.ok) throw { code: "tool_error", message: "Ragic " + r.status + " sur " + cfg.ragicHost + " : vérifiez le serveur (eu2.ragic.com)." }; const j = await r.json(); if (j && j.status === "ERROR") throw { code: "tool_error", message: "Ragic : " + (j.msg || "erreur") }; return j; };
  const ap = input.apname || cfg.ragicAp; cfg.ragicSheet = cleanSheet(cfg.ragicSheet);
  if (tool === "full_text_search") {
    const url = `https://${cfg.ragicHost}/${ap}${cfg.ragicSheet}?api&v=3&limit=20&fts=${encodeURIComponent(input.query || "")}`;
    const j = await rf(url);
    return { hits: Object.entries(j || {}).filter(([k]) => /^\d+$/.test(k)).map(([id, rec]) => ({ apname: ap, sheet_id: cfg.ragicSheet, record_id: +id, sheet_display_name: "Immeubles", entry_name: rec.code || rec._index_title_ || "", record_url: `/${ap}${cfg.ragicSheet}/${id}` })) };
  }
  if (tool === "get_records" && (input.record_id === undefined || input.record_id === null)) {   // recherche par filtres (ex. feuille OPERATIONS : « Code travaux », « Immeuble »)
    const sheet = cleanSheet(input.sheet_id || cfg.ragicSheet);
    const url = `https://${cfg.ragicHost}/${ap}${sheet}?api&v=3&limit=${Math.min(+input.count || 50, 200)}${ragicWhere(input.filters)}`;
    const j = await rf(url);
    return { records: Object.entries(j || {}).filter(([k]) => /^\d+$/.test(k)).map(([id, rec]) => ({ record_id: +id, record: rec })) };
  }
  if (tool === "get_records") {
    const url = `https://${cfg.ragicHost}/${ap}${input.sheet_id}/${input.record_id}?api&v=3`;
    let j = await rf(url); const rec = j && j[String(input.record_id)] ? j[String(input.record_id)] : j;
    return { records: [{ record_id: input.record_id, record: rec }] };
  }
  throw { code: "tool_error", message: "Outil Ragic inconnu : " + tool };
}
ipcMain.handle("mcp:call", wrap(async ({ server, tool, input }) => {
  if (server === "Dropbox") return dbx(tool, input || {});
  if (server === "Ragic") return ragic(tool, input || {});
  if (server === "Google Calendar") return googleCalendar(tool, input || {});
  throw { code: "server_not_connected", message: "Connecteur inconnu : " + server };
}));

/* ---------- IA (API Anthropic) ---------- */
async function aiComplete({ prompt, json, maxTokens }) {
  if (!cfg.anthropicKey) throw { code: "not_granted", message: "Clé API Anthropic absente (menu Fichier > Paramètres)" };
  const body = { model: cfg.model || DEFAULTS.model, max_tokens: maxTokens || 4096, messages: [{ role: "user", content: prompt }] };
  if (json) body.system = "Réponds uniquement avec un objet JSON valide, sans texte autour et sans balises de code.";
  const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": cfg.anthropicKey, "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) { const t = await r.text(); throw { code: r.status === 429 ? "rate_limited" : (r.status === 401 || r.status === 403) ? "not_granted" : r.status === 413 ? "prompt_too_large" : "api_error", message: (r.status === 401 ? "Clé API refusée par Anthropic : vérifiez qu'elle est complète (sk-ant-…), active et copiée sans espace (console.anthropic.com › API keys). Détail : " : "API Anthropic " + r.status + " : ") + t.slice(0, 300) }; }
  const d = await r.json(); return (d.content || []).filter(c => c.type === "text").map(c => c.text).join("");
}
ipcMain.handle("ai:complete", wrap(aiComplete));
